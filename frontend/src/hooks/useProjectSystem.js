import { useEffect, useRef, useState } from 'react'
import { get, post, patch, del } from '../api.js'
import { uiConfirm } from '../ui.js'
import { cvOpen, cvNodes, cvRootId } from '../canvasStore.js'
import { sendProjectToCanvas, openProjectCanvas, refreshProjectCanvases } from '../projectCanvas.js'
import { AGENT_SKILLS, QUICK_CARDS, ICONS, Icon, fmtFull, catOf, kindLabel } from '../projectConstants.jsx'
import useProjectData from './useProjectData.js'
import useProjectOutline from './useProjectOutline.js'
import useProjectTransitions from './useProjectTransitions.js'
import useProjectChat from './useProjectChat.js'

/* 项目系统：组合数据 / 大纲 / 镜头衔接 / 短剧助手，并承载剧本与画布相关操作 */
export default function useProjectSystem({ pid, project, settings, now, query }) {
  const [mode, setMode] = useState('script')
  const [segBusy, setSegBusy] = useState('')
  const [segOpen, setSegOpen] = useState('')
  const [segExpandAll, setSegExpandAll] = useState(false)
  const [epMenu, setEpMenu] = useState(false)
  const [segManage, setSegManage] = useState(false)
  const [addSegOpen, setAddSegOpen] = useState(false)
  const [addSeg, setAddSeg] = useState({ script_id: '', title: '', content: '' })
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState('')
  const [menuOpen, setMenuOpen] = useState(false)
  const [histOpen, setHistOpen] = useState('')
  const [uploading, setUploading] = useState(false)
  const [delTarget, setDelTarget] = useState(null)
  const [upNotice, setUpNotice] = useState(null)
  const upRef = useRef(null)
  const [editing, setEditing] = useState(false)
  const [edT, setEdT] = useState('')
  const [edC, setEdC] = useState('')
  const [edBusy, setEdBusy] = useState(false)
  /* 项目是否已发送到画布（决定按钮文案：发送到画布 / 在画布里编辑 → 在画布里打开） */
  const [hasCanvas, setHasCanvas] = useState(false)
  useEffect(() => { try { setHasCanvas(!!(pid && cvNodes(cvRootId(pid)).length)) } catch (e) { setHasCanvas(false) } }, [pid])

  const say = (s) => { setMsg(s); if (s) setTimeout(() => setMsg(m => m === s ? '' : m), 4500) }
  /* 静默同步画布：只有项目已经发过画布时才刷新（剧本 / 分段 / 分镜 / 删集变化后不留残留节点） */
  const touchCanvas = () => { try { refreshProjectCanvases(pid, { projectName: project?.name }) } catch (e) {} }
  const pidRef = useRef(pid)
  pidRef.current = pid
  const onScrollBar = (e) => {
    const el = e.currentTarget
    el.classList.add('scrolling')
    clearTimeout(el._scTimer)
    el._scTimer = setTimeout(() => el.classList.remove('scrolling'), 700)
  }

  const {
    scripts, loading, shots, assets, history, sbScript, setSbScript, segments, scriptTab, setScriptTab, segEp, setSegEp,
    viewId, setViewId, contentMap, setContentMap, contentLoading, activeScript, activeContent, fetchContent, setScripts,
    loadScripts, loadShots, loadSegments, loadAssets, loadHistory, assetMap, resetData,
  } = useProjectData({ pid, mode })
  const { outline, setOutline, outlineBusy, outlineTip, queueOutlineSave, saveOutline } = useProjectOutline({ pid, mode, say })
  const {
    linkOpen, linkMap, linkConfirmed, confirmedScripts, linkBusy, linkTip, openLinks, closeLinks, cycleLink, autoLinks, setAllLinks, confirmLinks,
  } = useProjectTransitions({ pid, mode, segments, shots, loadShots })
  const chat = useProjectChat({ pid, settings, assets, catOf, kindLabel })

  useEffect(() => {
    setMode('script'); setEditing(false); setMenuOpen(false); setHistOpen('')
    setSegOpen(''); setSegManage(false); setAddSegOpen(false)
    resetData(); chat.resetChat()
  }, [pid])
  useEffect(() => {
    const m = new URLSearchParams(query || '').get('mod')
    if (m && ['outline', 'script', 'segments', 'assets', 'storyboard', 'edit', 'history'].includes(m)) setMode(m)
  }, [query, pid])
  /* 左侧项目子菜单点击：即使已在项目页也回到剧本（script）模式 */
  useEffect(() => {
    const h = () => { setMode('script'); setViewId('') }
    window.addEventListener('aistudio:project-script', h)
    return () => window.removeEventListener('aistudio:project-script', h)
  }, [])
  useEffect(() => { setEditing(false) }, [viewId, mode])

  /* ---------------- 画布交互（项目层级：项目画布 > 项目内容 > 单集画布） ---------------- */
  /* 发送整个项目到画布：项目画布（项目目录 → 旁白·世界观 / 剧本大纲 / 人物简介）、项目内容（项目引用 → 各集目录）、
     各集画布（剧本 → 分镜，素材 / 角色 → 分镜：槽位绑定的素材自动连线，生成时作为参考） */
  const sendScriptsToCanvas = async () => {
    if (busy) return
    const forPid = pid
    setBusy('cv')
    say('正在把整个项目发送到画布…')
    try {
      const rootId = await sendProjectToCanvas(forPid, { projectName: project?.name })
      if (pidRef.current !== forPid) { setBusy(''); return }
      if (!rootId) throw new Error('没有可发送的项目内容')
      say('已发送到画布：项目 → 旁白·世界观 / 剧本大纲 / 人物简介；点「项目」进入各集')
      setHasCanvas(true)
      cvOpen(rootId)
    } catch (e) { say('发送到画布失败：' + (e.message || e)) }
    setBusy('')
  }
  /* 在画布里编辑：还没发送过 → 自动发送整个项目；已发送 → 直接打开项目画布 */
  const openCanvas = async () => {
    try { await openProjectCanvas(pid, { projectName: project?.name }); setHasCanvas(true) }
    catch (e) { say('打开画布失败：' + (e.message || e)) }
  }

  /* ---------------- 操作 ---------------- */
  const createScript = async () => {
    // fix-F7: 新建只建本地草稿，写入内容后点「保存」才落库（旧逻辑直接 POST 空剧本 → 0 字空壳 + 项目库空壳 .md）
    const draft = { id: 'draft-' + Date.now(), title: '第' + (scripts.filter(s => !s.__draft).length + 1) + '集', content: '', __draft: true, created_at: Date.now() / 1000 }
    setScripts(prev => [...(prev || []), draft])
    setContentMap(mp => ({ ...mp, [draft.id]: '' }))
    setMode('script'); setViewId(draft.id); setMenuOpen(false)
    if (now) now()
    say('已新建草稿：写入内容后点「保存」才会保存')
  }
  const parseAssets = () => { location.hash = '#/assets' }
  const onUploadScript = async (e) => {
    const f = e.target.files && e.target.files[0]
    e.target.value = ''
    if (!f) return
    const forPid = pid
    setUploading(true); say('正在解析文档…')
    try {
      const fd = new FormData(); fd.append('file', f)
      const r = await fetch('/api/uploads/script', { method: 'POST', body: fd })
      const j = await r.json()
      if (pidRef.current !== forPid) { setUploading(false); return }
      if (!r.ok) throw new Error(j.detail || '上传失败')
      // fix-F7: 解析不出文字的文档不建剧本
      if (!String(j.content || '').trim()) throw new Error('文件里没有文字内容')
      const s = await post('/api/projects/' + forPid + '/scripts', { title: j.title || f.name, content: j.content })
      if (pidRef.current !== forPid) { setUploading(false); return }
      await loadScripts()
      setMode('script'); setViewId(s.id); setMenuOpen(false)
      if (now) now()
      touchCanvas()
      try {
        const g = await post(`/api/scripts/${s.id}/segments/generate`, {})
        if (pidRef.current !== forPid) { setUploading(false); return }
        await loadSegments(); setScriptTab('segments'); setSegEp(s.id)
        say(`已上传「${j.filename || f.name}」· ${j.chars} 字，已自动分为 ${g.count} 段`)
      } catch (eg) { if (pidRef.current === forPid) say(`已上传「${j.filename || f.name}」· ${j.chars} 字（自动分段失败：${eg.message || eg}）`) }
      if (settings?.rules?.auto_check_upload !== false) {
        try {
          const ck = await post(`/api/projects/${forPid}/scripts/check`, { script_id: s.id, content: j.content })
          if (pidRef.current !== forPid) { setUploading(false); return }
          if ((ck.duplicates || []).length || ck.repeated || (ck.check_issues || []).length) setUpNotice({ filename: j.filename || f.name, content: j.content, targetId: s.id, dups: ck.duplicates || [], repeated: ck.repeated || 0, samples: ck.repeated_samples || [], checkIssues: ck.check_issues || [] })
        } catch (err2) {}
      }
    } catch (err) { if (pidRef.current === forPid) say('上传失败：' + (err.message || err)) }
    setUploading(false)
  }
  const askDelete = (s, ep) => {
    if (!s) return
    setMenuOpen(false)
    setDelTarget({ s, ep: ep || (scripts.findIndex(x => x.id === s.id) + 1) })
  }
  const doDelete = async () => {
    const t = delTarget
    if (!t) return
    const forPid = pid
    setDelTarget(null)
    try {
      await del('/api/scripts/' + t.s.id)
      if (pidRef.current !== forPid) return
      if (viewId === t.s.id) setViewId('')
      await loadScripts(); loadShots(); loadHistory()
      say('已删除第 ' + t.ep + ' 集「' + (t.s.title || '未命名') + '」')
      if (now) now()
      touchCanvas()
    } catch (e) { if (pidRef.current === forPid) say('删除失败：' + (e.message || e)) }
  }
  const doResplit = async (content) => {
    const text = (content || '').trim()
    if (!text) { say('剧本内容为空'); return }
    const forPid = pid
    setBusy('resplit'); setUpNotice(null); say('AI 正在重新分集…')
    try {
      const r = await post(`/api/projects/${forPid}/scripts/resplit`, { content: text })
      if (pidRef.current !== forPid) { setBusy(''); return }
      await loadScripts(); loadShots(); setMode('script'); setViewId('')
      say(`已重新分为 ${r.count} 集`); if (now) now()
      touchCanvas()
    } catch (e) { if (pidRef.current === forPid) say('重新分集失败：' + (e.message || e)) }
    setBusy('')
  }
  const genSeg = async (sid) => {
    if (!sid || segBusy) return
    const forPid = pid
    setSegBusy(sid)
    try {
      const r = await post(`/api/scripts/${sid}/segments/generate`, {})
      if (pidRef.current !== forPid) { setSegBusy(''); return }
      await loadSegments(); say(`已分为 ${r.count} 段（${String(r.titles || '').startsWith('llm') ? '大模型起标题' : '规则标题'}）`); if (now) now()
      touchCanvas()
    } catch (e) { if (pidRef.current === forPid) say('分段失败：' + (e.message || e)) }
    setSegBusy('')
  }
  const genAllSeg = async (force) => {
    if (segBusy) return
    const forPid = pid
    setSegBusy('all')
    say(force ? '正在重新分段并由大模型起标题，请稍候…' : '正在全部分段并由大模型起标题，请稍候…')
    try {
      const r = await post(`/api/projects/${forPid}/segments/generate-all`, { force: !!force })
      if (pidRef.current !== forPid) { setSegBusy(''); return }
      await loadSegments()
      say(r.count ? `已为 ${r.episodes} 集完成分段，共 ${r.count} 段（${String(r.titles || '').startsWith('llm') ? '大模型起标题' : '规则标题'}）` : (r.note || '所有集都已分段'))
      if (now && r.count) now()
      if (r.count) touchCanvas()
    } catch (e) { if (pidRef.current === forPid) say('分段失败：' + (e.message || e)) }
    setSegBusy('')
  }
  const addSegSubmit = async () => {
    const sid = addSeg.script_id || (activeScript ? activeScript.id : (scripts[0] && scripts[0].id))
    if (!sid) { say('请先新建或上传一集剧本'); return }
    if (!addSeg.content.trim()) { say('请填写片段内容'); return }
    const forPid = pid
    try {
      await post(`/api/scripts/${sid}/segments`, { title: addSeg.title, content: addSeg.content })
      if (pidRef.current !== forPid) return
      setAddSeg({ script_id: sid, title: '', content: '' }); setAddSegOpen(false)
      setScriptTab('segments'); await loadSegments(); say('已手动补充一段')
      touchCanvas()
    } catch (e) { if (pidRef.current === forPid) say('补充失败：' + (e.message || e)) }
  }
  const delSeg = async (gid) => {
    const forPid = pid
    try { await del('/api/segments/' + gid); if (pidRef.current === forPid) { await loadSegments(); say('已删除该段'); touchCanvas() } } catch (e) { if (pidRef.current === forPid) say('删除失败：' + (e.message || e)) }
  }
  const mergeUploadDups = async () => {
    if (!upNotice) return
    const forPid = pid
    const ids = (upNotice.dups || []).map(d => d.script_id).filter(id => id !== upNotice.targetId)
    for (const id of ids) { try { await del('/api/scripts/' + id) } catch (e) {} }
    if (pidRef.current !== forPid) return
    const keep = upNotice.targetId
    setUpNotice(null); await loadScripts(); setViewId(keep); say('已合并去重：重复分集已删除')
    if (now) now()
    touchCanvas()
  }

  const genShot = async (s) => {
    const forPid = pid
    try {
      await post('/api/shots/' + s.id + '/generate', {})
      if (pidRef.current !== forPid) return
      say('已提交第 ' + ((s.idx || 0) + 1) + ' 镜的画面生成任务')
      setTimeout(loadShots, 2000)
    } catch (e) { if (pidRef.current === forPid) say('生成失败：' + (e.message || e)) }
  }
  const restoreHist = async (h) => {
    if (!(await uiConfirm('恢复剧本「' + (h.title || '') + '」到 ' + fmtFull(h.created_at) + ' 的版本？当前内容会先记入历史。'))) return
    const forPid = pid
    try {
      await patch('/api/scripts/' + h.script_id, { title: h.title || '未命名剧本', content: h.content || '' })
      if (pidRef.current !== forPid) return
      setContentMap(mp => ({ ...mp, [h.script_id]: h.content || '' }))
      say('已恢复到该版本')
      await Promise.all([loadScripts(), loadHistory()])
      if (now) now()
    } catch (e) { if (pidRef.current === forPid) say('恢复失败：' + (e.message || e)) }
  }

  const epLabel = (i, s) => {
    const raw = String(s.title || '').trim()
    const m = raw.match(/^第\s*([0-9一二三四五六七八九十百千]+)\s*[集话章节回][\s·\-—_.:：、]*/i)
    const num = m ? m[1] : String(i + 1)
    const cleaned = m ? raw.slice(m[0].length).trim() : raw
    return '第' + num + '集 · ' + (cleaned || '未命名')
  }
  const startEdit = async (sc) => {
    let c = contentMap[sc.id]
    if (c === undefined) { try { c = await fetchContent(sc.id) } catch (e) { c = '' } }
    setEdT(sc.title || ''); setEdC(c || ''); setEditing(true)
  }
  const saveEdit = async () => {
    if (!activeScript || edBusy) return
    // fix-F7: 空内容不能保存
    if (!String(edC || '').trim()) { say('内容为空，不能保存'); return }
    const forPid = pid
    setEdBusy(true)
    try {
      let sid = activeScript.id
      if (activeScript.__draft) {
        // 草稿首次保存 → 这时才真正创建剧本
        const created = await post('/api/projects/' + forPid + '/scripts', { title: edT.trim(), content: edC })
        if (pidRef.current !== forPid) { setEdBusy(false); return }
        sid = created.id
        setScripts(prev => (prev || []).map(x => x.id === activeScript.id ? created : x))
        setViewId(sid)
        setContentMap(mp => { const n = { ...mp }; delete n[activeScript.id]; n[sid] = edC; return n })
      } else {
        await patch('/api/scripts/' + sid, { title: edT.trim(), content: edC })
        if (pidRef.current !== forPid) { setEdBusy(false); return }
        setContentMap(mp => ({ ...mp, [sid]: edC }))
      }
      setEditing(false)
      await loadScripts()
      if (pidRef.current !== forPid) { setEdBusy(false); return }
      const _m = String(edT || '').match(/第\s*([0-9]+)\s*[集话章节回]/)
      let _dup = false
      if (_m) {
        const _n = parseInt(_m[1], 10)
        _dup = scripts.filter(s2 => s2.id !== activeScript.id && !s2.__draft && (String(s2.title || '').match(/第\s*([0-9]+)\s*[集话章节回]/) || [])[1] === String(_n)).length > 0
      }
      say(_dup ? '已保存（注意：存在重复集号，请检查目录顺序）' : '已保存本集标题与正文')
      if (now) now()
      touchCanvas()
    } catch (e) { if (pidRef.current === forPid) say('保存失败：' + (e.message || e)) }
    setEdBusy(false)
  }
  const paragraphs = (txt) => String(txt || '').split(/\n+/).map(x => x.trim()).filter(Boolean)

  /* ---------------- 各模块 props ---------------- */
  const canvasLabel = hasCanvas ? '在画布里打开' : '在画布里编辑'
  const scriptP = {
    activeScript, activeContent, askDelete, busy, contentLoading, createScript, doResplit, edBusy, edC, edT, editing,
    epLabel, fetchContent, loading, loadScripts, menuOpen, msg, onScrollBar, paragraphs, project, saveEdit, scripts,
    setEdC, setEdT, setMenuOpen, setMode, setUpNotice, startEdit, upNotice, upRef, uploading, mergeUploadDups,
    sendScriptsToCanvas, openCanvas, hasCanvas,
  }
  const chatP = { ...chat, AGENT_SKILLS, QUICK_CARDS, kindLabel }
  const segP = { activeScript, addSeg, addSegOpen, addSegSubmit, confirmedScripts, delSeg, epMenu, genAllSeg, genSeg, linkConfirmed, linkMap, loadSegments, loadShots, msg, openLinks, openCanvas, canvasLabel, parseAssets, project, scripts, segBusy, segEp, segExpandAll, segManage, segOpen, segments, setAddSeg, setAddSegOpen, setEpMenu, setMode, setSegEp, setSegExpandAll, setSegManage, setSegOpen }
  const assetsP = { assets, catOf, kindLabel, loadAssets, openCanvas, canvasLabel }
  const editP = { assets, catOf, kindLabel, openCanvas, canvasLabel }
  const dirP = { activeScript, createScript, epLabel, scripts, setViewId, upRef, uploading, viewId }
  const railP = { Icon, ICONS, mode, openCanvas, setMode }
  const outlineP = { outline, setOutline, queueOutlineSave }

  return {
    mode, setMode, msg, onScrollBar, busy, uploading, upRef, onUploadScript,
    outlineTip, outlineBusy, saveOutline, outlineP,
    linkOpen, linkMap, linkConfirmed, confirmedScripts, linkBusy, linkTip, openLinks, closeLinks, cycleLink, autoLinks, setAllLinks, confirmLinks,
    scripts, loading, shots, assets, history, sbScript, setSbScript, segments, activeScript, contentMap, setContentMap,
    activeContent, contentLoading, fetchContent, loadScripts, loadShots, loadSegments, loadAssets, loadHistory,
    assetMap, epLabel, parseAssets, genShot, restoreHist, histOpen, setHistOpen,
    createScript, sendScriptsToCanvas, openCanvas, canvasLabel, hasCanvas, doResplit, askDelete, doDelete, upNotice, setUpNotice, mergeUploadDups,
    delTarget, setDelTarget, menuOpen, setMenuOpen, scriptP, chatP, segP, assetsP, editP, dirP, railP,
    kindLabel, fmtFull, catOf, Icon, ICONS, AGENT_SKILLS, QUICK_CARDS,
  }
}
