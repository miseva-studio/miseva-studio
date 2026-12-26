import { useEffect, useRef, useState } from 'react'
import { get, post, patch, del } from '../api.js'
import { toast, uiConfirm } from '../ui.js'
import { cvFindBySource, cvCreate, cvNodes, cvEdges, cvSave, cvOpen, cvScriptNode, cvShotNode, cvMergeNodes } from '../canvasStore.js'
import { refreshProjectCanvases } from '../projectCanvas.js'

/* 项目内视图：默认按创作流程排序（概览 → 剧本 → 创作方案 → 故事档案 → 镜头衔接 → 素材 → 导演台 → 项目分工 → 后期工作台 → 交付）；
   页签顺序可在页面「⇅ 排序」里调整（存本机） */
export const SCRIPTS_TABS = [
  ['overview', '概览'],
  ['script', '剧本'],
  ['plan', '创作方案'],
  ['bible', '故事档案'],
  ['links', '镜头衔接'],
  ['assets', '素材'],
  ['director', '导演台'],
  ['team', '项目分工'],
  ['post', '后期工作台'],
  ['deliver', '交付'],
]
export const SCRIPTS_TAB_DEFAULT = SCRIPTS_TABS.map(t => t[0])

const pad2 = (n) => String(n).padStart(2, '0')
const EP_PREFIX_RE = /^第\s*[0-9一二三四五六七八九十百千]+\s*[集话章]\s*[·\-—_.:：、\s]*/
/* 标题只保留「名字」部分（去掉「第N集」前缀）；保存时按当前集数重新拼回「第N集 名字」 */
export const stripEpTitle = (t) => String(t || '').replace(EP_PREFIX_RE, '').trim()
export const epTitle = (n, t) => `第${n}集` + (stripEpTitle(t) ? ' ' + stripEpTitle(t) : '')

/* 短剧工作室：剧本列表 / 编辑保存 / 上传解析 / 重新分集 / 去重合并 / 导入画布 / 创作方案 */
export default function useScriptsStudio({ pid, now, query, settings }) {
  const [list, setList] = useState([])
  const [cur, setCur] = useState(null)
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const [toCvBusy, setToCvBusy] = useState(false)
  const [tab, setTabState] = useState('script')
  const [shots, setShots] = useState([])
  const [assets, setAssets] = useState([])
  const [segments, setSegments] = useState([])
  const [linkMap, setLinkMap] = useState({})
  const [linkConfirmedByScript, setLinkConfirmedByScript] = useState({})
  const [linkBusy, setLinkBusy] = useState('')
  const [linkTip, setLinkTip] = useState('')
  const [plan, setPlan] = useState('')
  const [uploading, setUploading] = useState(false)
  const [flow, setFlow] = useState({ uploaded: '', parsed: false, shots: 0, done: 0 })
  const [delTarget, setDelTarget] = useState(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [notice, setNotice] = useState(null)
  const [resplitting, setResplitting] = useState(false)
  const [resplitTip, setResplitTip] = useState('')
  const [resplitAsk, setResplitAsk] = useState(false)
  const [kbInfo, setKbInfo] = useState(null)
  const [scriptHistOpen, setScriptHistOpen] = useState(false)
  const [scriptHistList, setScriptHistList] = useState([])
  const [scriptHistBusy, setScriptHistBusy] = useState(false)
  const fileRef = useRef(null)
  const menuRef = useRef(null)
  const curRef = useRef(null)
  const dirtyRef = useRef({ title: '', content: '' })
  const pidRef = useRef(pid)
  const queryTabRef = useRef('')
  const tabTouchedRef = useRef(false)

  dirtyRef.current = { title, content }
  curRef.current = cur
  pidRef.current = pid
  /* 静默同步：短剧工作室明面上不碰画布，但如果这个项目已经发过画布，剧本 / 分段变了要清掉画布里的残留节点 */
  const touchCanvas = () => { try { refreshProjectCanvases(pid) } catch (e) {} }
  /* 点击 / 切页签算用户主动切页；自动默认页（有剧本→概览，无剧本→剧本）只在用户没主动切过时生效 */
  const setTab = (t) => { tabTouchedRef.current = true; setTabState(t) }
  /* 镜头衔接确认按集独立：当前集是否已确认 */
  const linkConfirmed = !!(cur && cur.id && linkConfirmedByScript[cur.id])

  const load = async () => {
    if (!pid) return
    const forPid = pid
    try {
      const l = await get(`/api/projects/${forPid}/scripts`)
      if (pidRef.current !== forPid) return
      const arr = Array.isArray(l) ? l : []
      // fix-F7: 保留本地未保存的新建草稿
      setList(prev => [...arr, ...((prev || []).filter(x => x && x.__draft && !arr.some(y => y.id === x.id)))])
      const curNow = curRef.current
      if (arr.length && !curNow) open(arr[0])
      else if (curNow) {
        const fresh = arr.find(x => x.id === curNow.id)
        if (fresh && !dirtyRef.current.content) { setTitle(fresh.title); setContent(fresh.content) }
      }
      /* 进入短剧工作室 / 切换项目：有剧本默认看概览，无剧本默认去剧本页（上传或新建） */
      if (!tabTouchedRef.current && !queryTabRef.current) setTabState(arr.length ? 'overview' : 'script')
    } catch (e) {}
  }
  const loadProjectData = async () => {
    if (!pid) return
    const forPid = pid
    try {
      const [sh, as, sg, tr] = await Promise.all([
        get(`/api/projects/${forPid}/shots`),
        get('/api/assets?project_id=' + forPid),
        get(`/api/projects/${forPid}/segments`),
        get(`/api/projects/${forPid}/transitions`),
      ])
      if (pidRef.current !== forPid) return
      setShots(Array.isArray(sh) ? sh : [])
      setAssets(Array.isArray(as) ? as : [])
      setSegments(Array.isArray(sg) ? sg : [])
      setLinkMap((tr && tr.links) || {})
      setLinkConfirmedByScript((tr && tr.confirmed_scripts) || {})
    } catch (e) {}
  }
  useEffect(() => {
    curRef.current = null
    setList([])
    setCur(null); setTitle(''); setContent('')
    setSegments([]); setLinkMap({}); setLinkConfirmedByScript({})
    setTabState(queryTabRef.current || 'script')
    tabTouchedRef.current = !!queryTabRef.current
    setFlow({ uploaded: '', parsed: false, shots: 0, done: 0 })
    load()
    /* 切换项目 / 离开本页前，把当前集未保存的编辑静默写回，避免丢失 */
    return () => { flushCurrent(true) }
  }, [pid])
  useEffect(() => {
    const m = new URLSearchParams(query || '').get('tab')
    if (m && SCRIPTS_TABS.some(t => t[0] === m)) {
      queryTabRef.current = m
      tabTouchedRef.current = true
      setTabState(m)
    } else {
      queryTabRef.current = ''
    }
  }, [query])
  const loadKbInfo = async () => {
    if (!pid) { setKbInfo(null); return }
    const forPid = pid
    try {
      const kbList = (await get('/api/kb')) || []
      if (pidRef.current !== forPid) return
      setKbInfo(kbList.find(k => k.project_id === forPid) || null)
    } catch (e) { if (pidRef.current === forPid) setKbInfo(null) }
  }
  useEffect(() => { loadProjectData(); loadKbInfo() }, [pid])
  useEffect(() => {
    if (tab !== 'overview' && tab !== 'director' && tab !== 'deliver') return
    const t = setInterval(loadProjectData, 4000)
    return () => clearInterval(t)
  }, [tab, pid])
  useEffect(() => {
    const h = (e) => { if (menuRef.current && !menuRef.current.contains(e.target)) { setMenuOpen(false) } }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [])

  /* 切换分集前把当前集未保存的标题/正文写回，避免切换丢失编辑 */
  const flushCurrent = (silent) => {
    const c = curRef.current
    if (!c || c.__draft || !c.id) return
    const d = dirtyRef.current || {}
    const t = String(d.title === undefined ? '' : d.title)
    const ct = String(d.content === undefined ? '' : d.content)
    if (!ct.trim()) return
    if (t === (c.title || '') && ct === (c.content || '')) return
    patch('/api/scripts/' + c.id, { title: t, content: ct }).then(() => {
      if (silent) return
      setList(prev => (prev || []).map(x => x.id === c.id ? { ...x, title: t, content: ct } : x))
      if (now) now()
    }).catch(() => {})
  }
  const open = (s) => {
    const c = curRef.current
    if (c && s && c.id !== s.id) flushCurrent()
    curRef.current = s
    setCur(s); setTitle(s.title || ''); setContent(s.content || ''); setMsg('')
    const mine = shots.filter(x => x.script_id === s.id)
    setFlow(f => ({ ...f, parsed: mine.length > 0, shots: mine.length }))
  }

  /* 按钮前置甄别：没有内容时统一提示未完成第一步 */
  const needContent = (action) => {
    if (cur && String(content || '').trim()) return true
    const m = `请先完成「上传 / 编写剧本」：当前剧本还没有内容，无法${action}`
    setMsg(m)
    try { toast(m) } catch (e) {}
    return false
  }

  const save = async (extra) => {
    const rawTitle = (extra && extra.title !== undefined) ? extra.title : title
    const contentIn = (extra && extra.content !== undefined) ? extra.content : content
    const idxNow = (list || []).findIndex(x => x && cur && x.id === cur.id)
    const epNoNow = cur ? (idxNow >= 0 ? idxNow + 1 : 1) : ((list || []).length + 1)
    const body = { title: epTitle(epNoNow, rawTitle), content: contentIn }
    if (!String(body.content || '').trim()) {
      const m = '请先粘贴或导入剧本 / 小说原文'
      setMsg(m); try { toast(m) } catch (e) {}
      return null
    }
    if (!cur) {
      try {
        const created = await post(`/api/projects/${pid}/scripts`, body)
        setList(prev => [...(prev || []), created])
        curRef.current = created
        setCur(created); setTitle(created.title || ''); setContent(created.content || '')
        setMsg('已保存 ' + new Date().toLocaleTimeString())
        await load()
        touchCanvas()
        if (now) now()
        return created
      } catch (e) {
        setMsg('保存失败：' + (e.message || e))
        try { toast('保存失败：' + (e.message || e)) } catch (_) {}
        return null
      }
    }
    if (cur.__draft) {
      // 草稿首次保存 → 这时才真正创建剧本
      const created = await post(`/api/projects/${pid}/scripts`, body)
      setList(prev => (prev || []).map(x => x.id === cur.id ? created : x))
      curRef.current = created
      setCur(created); setTitle(created.title || ''); setContent(created.content || '')
      setMsg('已保存 ' + new Date().toLocaleTimeString())
      await load()
      touchCanvas()
      if (now) now()
      return created
    }
    const s = await patch('/api/scripts/' + cur.id, body)
    setMsg('已保存 ' + new Date().toLocaleTimeString())
    setCur(prev => prev ? { ...prev, ...body } : prev)
    load()
    touchCanvas()
    return s
  }

  const create = async () => {
    // fix-F7: 新建只建本地草稿，点「保存」时才落库（避免 0 字空壳 + 项目库空壳 .md）
    const no = (list || []).length + 1
    const draft = { id: 'draft-' + Date.now(), title: `第${no}集`, content: '', __draft: true }
    setList(prev => [...(prev || []), draft])
    open(draft); setTab('script'); setMsg(`已新建第${no}集草稿：写入内容后点「保存第${no}集」`)
  }
  const createNext = async () => {
    const no = (list || []).length + 1
    const draft = { id: 'draft-' + Date.now(), title: `第${no}集`, content: '', __draft: true }
    setList(prev => [...(prev || []), draft])
    open(draft); setTab('script'); setMsg(`已添加第${no}集：写入内容后点「保存第${no}集」`)
  }

  const askRemove = (s) => {
    if (!s) return
    setMenuOpen(false)
    setDelTarget(s)
  }
  const doRemove = async () => {
    const s = delTarget
    if (!s) return
    setDelTarget(null)
    /* 草稿还没落库：只从本地列表移除 */
    if (s.__draft) {
      const rest = (list || []).filter(x => x && x.id !== s.id)
      setList(rest)
      curRef.current = null
      if (rest.length) open(rest[0])
      else { setCur(null); setTitle(''); setContent('') }
      setMsg('已删除草稿')
      return
    }
    try {
      await del('/api/scripts/' + s.id)
      const l = await get(`/api/projects/${pid}/scripts`)
      const arr = Array.isArray(l) ? l : []
      setList(arr)
      curRef.current = null
      if (arr.length) open(arr[0])
      else { curRef.current = null; setCur(null); setTitle(''); setContent('') }
      setMsg('已删除「' + (s.title || '未命名') + '」')
      await loadProjectData()
      touchCanvas()
      if (now) now()
    } catch (e) { setMsg('删除失败：' + e.message) }
  }

  const doResplit = async (rawContent) => {
    const text = (rawContent || content || '').trim()
    if (!text) { needContent('重新分集'); return }
    setResplitting(true); setMenuOpen(false); setMsg('AI 正在重新分集（去重并按剧情分集）…')
    setResplitTip('AI 正在重新分集（去重并按剧情分集）…长剧本需要 1-3 分钟，请勿关闭页面')
    try {
      const r = await post(`/api/projects/${pid}/scripts/resplit`, { content: text })
      const l = await get(`/api/projects/${pid}/scripts`)
      setList(Array.isArray(l) ? l : [])
      curRef.current = null
      if (Array.isArray(l) && l.length) open(l[0])
      setNotice(null); setTab('script'); setMsg(`已重新分为 ${r.count} 集`); setResplitTip('')
      if (now) now(); loadProjectData(); touchCanvas()
    } catch (e) { setMsg('重新分集失败：' + e.message); setResplitTip('重新分集失败：' + (e.message || e)) }
    setResplitting(false)
  }
  const askResplit = () => {
    if (!cur || resplitting) return
    if (!needContent('重新分集')) return
    if (settings?.rules?.confirm_resplit === false) doResplit(content)
    else setResplitAsk(true)
  }

  const mergeDuplicates = async () => {
    if (!notice) return
    const ids = (notice.dups || []).map(d => d.script_id).filter(id => id !== notice.targetId)
    for (const id of ids) { try { await del('/api/scripts/' + id) } catch (e) {} }
    const keepId = notice.targetId
    setNotice(null)
    const l = await get(`/api/projects/${pid}/scripts`)
    const arr = Array.isArray(l) ? l : []
    setList(arr)
    const t = arr.find(x => x.id === keepId) || arr[0]
    curRef.current = null
    if (t) open(t)
    setMsg('已合并去重：重复分集已删除，保留上传的一份')
    await loadProjectData()
    touchCanvas()
    if (now) now()
  }

  /* ---------- 上传剧本 ---------- */
  const onPickFile = async (e) => {
    const f = e.target.files && e.target.files[0]
    e.target.value = ''
    if (!f) return
    setUploading(true); setMsg('正在解析文档…')
    try {
      const fd = new FormData()
      fd.append('file', f)
      const r = await fetch('/api/uploads/script', { method: 'POST', body: fd })
      const j = await r.json()
      if (!r.ok) throw new Error(j.detail || '上传失败')
      if (!String(j.content || '').trim()) throw new Error('文件里没有文字内容')
      let target = (cur && !cur.__draft) ? cur : null   // fix-F7: 草稿不能 PATCH
      if (!target || content.trim()) {
        const upTitle = epTitle((list || []).length + 1, j.title || f.name)
        target = await post(`/api/projects/${pid}/scripts`, { title: upTitle, content: j.content })
      } else {
        const curIdx = (list || []).findIndex(x => cur && x.id === cur.id)
        target = await patch('/api/scripts/' + cur.id, { title: epTitle(curIdx >= 0 ? curIdx + 1 : 1, j.title || cur.title), content: j.content })
      }
      curRef.current = target
      setCur(target); setTitle(target.title || ''); setContent(target.content || '')
      setTab('script'); setFlow({ uploaded: j.filename || f.name, parsed: false, shots: 0, done: 0 })
      setMsg(`已上传「${j.filename || f.name}」· ${j.chars} 字，下一步点「一键解析剧本」`)
      await load()
      await loadProjectData()
      if (settings?.rules?.auto_check_upload !== false) {
        try {
          const ck = await post(`/api/projects/${pid}/scripts/check`, { script_id: target.id, content: j.content })
          if ((ck.duplicates || []).length || ck.repeated || (ck.check_issues || []).length) {
            setNotice({ filename: j.filename || f.name, content: j.content, targetId: target.id, title: target.title || '', dups: ck.duplicates || [], repeated: ck.repeated || 0, samples: ck.repeated_samples || [], checkIssues: ck.check_issues || [] })
          }
        } catch (e) {}
      }
      if (now) now()
    } catch (err) {
      setMsg('上传失败：' + (err.message || err))
    }
    setUploading(false)
  }

  /* ---------- 一键解析剧本 ---------- */
  const toStoryboard = async () => {
    if (!cur || busy) return
    if (!needContent('一键解析剧本')) return
    const curSegs = (segments || []).filter(s => s.script_id === cur.id)
    const curShotList = (shots || []).filter(s => s.script_id === cur.id)
    const writtenN = curShotList.filter(s => String(s.prompt || '').trim()).length
    const takenN = curShotList.filter(s => { try { return !!JSON.parse(s.params || '{}').chosenTakeId } catch (e) { return false } }).length
    if (curSegs.length || writtenN || takenN) {
      const ok = await uiConfirm(`本集已有 ${curSegs.length} 个段落${writtenN ? `、${writtenN} 段提示词` : ''}${takenN ? `、${takenN} 段成片` : ''}。重新解析会清空现有段落，并删除本集已有的分镜提示词与视频版本。继续？`, '重新解析')
      if (!ok) return
    }
    setBusy(true); setMsg('正在解析剧本并拆分段落…')
    try {
      if (!String(content || '').trim()) { needContent('一键解析剧本'); setBusy(false); return }
      let sc = cur
      if (cur.__draft) {
        // fix-F7: 草稿先落库再解析
        sc = await post(`/api/projects/${pid}/scripts`, { title, content })
        curRef.current = sc
        setCur(sc); setList(prev => (prev || []).map(x => x.id === cur.id ? sc : x))
      } else if (title !== sc.title || content !== sc.content) {
        await patch('/api/scripts/' + sc.id, { title, content })
        setCur(prev => prev ? { ...prev, title, content } : prev)
      }
      // 一键解析剧本 → 按剧本正文分段落（每段自动对应一个基础镜头），下一步去「镜头衔接」
      const r = await post(`/api/scripts/${encodeURIComponent(sc.id)}/segments/generate`, {})
      setMsg(`解析完成，已生成 ${r.count} 个段落，下一步到「镜头衔接」确认衔接`)
      setFlow(f => ({ ...f, parsed: true, shots: r.count }))
      await loadProjectData()
      touchCanvas()
      if (now) now()
      setTab('links')
    } catch (e) { setMsg('解析失败：' + e.message) }
    setBusy(false)
  }

  const toCanvas = async () => {
    if (!cur || toCvBusy) return
    if (!needContent('发送到画布')) return
    setToCvBusy(true)
    try {
      let sc = cur
      if (cur.__draft) {
        /* 草稿先落库再发画布 */
        const created = await save()
        if (!created) return
        sc = created
      } else if (title !== cur.title || content !== cur.content) {
        await patch('/api/scripts/' + cur.id, { title, content })
        setCur(prev => prev ? { ...prev, title, content } : prev)
      }
      const [sh, as] = await Promise.all([get(`/api/projects/${pid}/shots`), get('/api/assets?project_id=' + pid)])
      const assetMap = {}; (as || []).forEach(a => { assetMap[a.id] = a })
      const mine = (sh || []).filter(s => s.script_id === sc.id)
      let c = cvFindBySource('script', sc.id)
      if (!c) c = cvCreate((sc.title || '未命名剧本') + ' · 画布', 'script', sc.id)
      const oldNodes = cvNodes(c.id), oldEdges = cvEdges(c.id)
      const add = [cvScriptNode({ id: sc.id, title: sc.title || title, content: sc.content || content }, 80, 120)]
      mine.forEach((s, i) => {
        const isVid = (a) => a && (String(a.kind || '').toLowerCase() === 'video' || /\.(mp4|mov|mkv|webm)$/i.test(String(a.url || a.path || a.name || '')))
        let asx = s.asset_id ? assetMap[s.asset_id] : null
        if (!asx || isVid(asx)) {
          /* 没有图片素材时退回第一张绑定的参考图，避免把视频地址当图片缩略图 */
          let sl = {}
          try { sl = typeof s.slots === 'string' ? JSON.parse(s.slots || '{}') : (s.slots || {}) } catch (e) { sl = {} }
          const firstImg = (sl.img || []).find(Boolean)
          const cand = firstImg ? assetMap[firstImg] : null
          asx = cand && !isVid(cand) ? cand : null
        }
        const thumb = asx ? (asx.url || (asx.path ? '/media/' + asx.path : '')) : ''
        add.push(cvShotNode(s, 390 + (i % 3) * 250, 90 + Math.floor(i / 3) * 300, thumb))
      })
      const nodes = cvMergeNodes(oldNodes, add)
      const edges = [...oldEdges]
      mine.forEach(s => {
        const from = 'ns_' + sc.id, to = 'nh_' + s.id
        if (!edges.some(e => e.from === from && e.to === to)) edges.push({ id: 'e_' + from + '_' + to, from, to })
      })
      cvSave(c.id, nodes, edges)
      cvOpen(c.id)
    } catch (e) { setMsg('导入画布失败：' + e.message) }
    finally { setToCvBusy(false) }
  }

  const applyDoctor = (text, mode, targetSid) => {
    if (!cur) return
    const clean = String(text || '')
      .replace(/<!--\s*options\s*-->[\s\S]*?<!--\s*\/options\s*-->/gi, '')
      .replace(/<!--\s*\/?options\s*-->/gi, '')
      .trim()
    if (mode === 'plan') { setPlan(clean || text || ''); setTab('plan'); setMsg('已生成创作方案'); return }
    if (!clean) return
    // 写回只允许落在发起对话/生成这条回复时的那一集
    if (targetSid && cur.id !== targetSid) { setMsg('已切换到其他集，本次回复未写回；请跳转到该集后再修改'); return }
    const next = mode === 'replace' ? clean : ((content || '').trim() ? content.trim() + '\n\n' + clean : clean)
    const doneMsg = mode === 'replace' ? '已替换为 AI 修改稿（旧版已归档）' : '已追加到剧本末尾（旧版已归档）'
    if (cur.__draft) {
      post(`/api/projects/${pid}/scripts`, { title: title || '未命名剧本', content: next }).then((created) => {
        setList(prev => (prev || []).map(x => x.id === cur.id ? created : x))
        curRef.current = created
        setCur(created); setTitle(created.title || ''); setContent(created.content || '')
        setMsg(doneMsg + '（已保存为新剧本）')
        load(); loadProjectData(); if (now) now()
      }).catch((e) => setMsg('写回失败：' + (e.message || e)))
      return
    }
    setContent(next)
    setCur(prev => prev ? { ...prev, title, content: next } : prev)
    patch('/api/scripts/' + cur.id, { title, content: next }).then(() => { curRef.current = { ...cur, title, content: next }; setMsg(doneMsg); load(); loadProjectData(); if (now) now() }).catch((e) => setMsg('写回失败：' + (e.message || e)))
  }

  const myShots = cur ? shots.filter(s => s.script_id === cur.id).sort((a, b) => a.idx - b.idx) : []
  const shotChosen = (s) => {
    try {
      const p = typeof s.params === 'string' ? JSON.parse(s.params || '{}') : (s.params || {})
      return !!(p && p.chosenTakeId)
    } catch (e) { return false }
  }
  const doneShots = myShots.filter(s => s.status === 'done' || shotChosen(s)).length
  const chars = content.replace(/\s/g, '').length
  const hasCanvas = cur ? !!cvFindBySource('script', cur.id) : false

  const exportShots = () => {
    const lines = [`${title || '剧本'} · 分镜`, '']
    myShots.forEach((s, i) => {
      lines.push(`【片段 ${pad2(i + 1)}】${s.title || ''} ${s.shot_size || ''} ${s.duration || ''}`)
      if (s.scene) lines.push(`场景：${s.scene}`)
      if (s.description) lines.push(`画面：${s.description}`)
      if (s.dialogue) lines.push(`台词：${s.dialogue}`)
      if (s.camera) lines.push(`运镜：${s.camera}`)
      if (s.prompt) lines.push(`提示词：${s.prompt}`)
      lines.push('')
    })
    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a'); a.href = url; a.download = `${title || '剧本'}-分镜.txt`; a.click()
    setTimeout(() => URL.revokeObjectURL(url), 800)
  }

  const openScriptHistory = async () => {
    if (!cur) return
    if (cur.__draft) { toast('草稿还没有历史版本，请先保存'); return }
    setScriptHistOpen(true); setScriptHistBusy(true)
    try {
      const rows = await get(`/api/projects/${pid}/script-history?script_id=${encodeURIComponent(cur.id)}`)
      setScriptHistList(Array.isArray(rows) ? rows : [])
    } catch (e) { setScriptHistList([]) }
    finally { setScriptHistBusy(false) }
  }
  const restoreScriptHistory = async (h) => {
    if (!cur || !h) return
    try {
      const nt = h.title || title
      const nc = h.content || ''
      await patch('/api/scripts/' + cur.id, { title: nt, content: nc })
      setTitle(nt); setContent(nc)
      setCur(prev => prev ? { ...prev, title: nt, content: nc } : prev)
      setScriptHistOpen(false); setMsg('已恢复剧本历史版本'); toast('已恢复剧本历史版本')
      load(); loadProjectData(); touchCanvas(); if (now) now()
    } catch (e) { toast('恢复失败：' + (e.message || e)) }
  }

  /* ---------- 镜头衔接（按集独立确认，操作只影响当前集） ---------- */
  const saveLinks = async (next, confirmed) => {
    setLinkMap(next)
    const sidNow = (curRef.current && curRef.current.id) || (cur && cur.id) || ''
    if (!sidNow) return
    const forPid = pid
    const cf = confirmed !== undefined ? confirmed : linkConfirmed
    if (confirmed !== undefined) setLinkConfirmedByScript(m => ({ ...m, [sidNow]: !!confirmed }))
    try { await post(`/api/projects/${forPid}/transitions`, { links: next, confirmed: cf, script_id: sidNow }) }
    catch (e) { if (pidRef.current === forPid) setLinkTip('保存失败：' + (e.message || e)) }
  }
  const cycleLink = (id) => {
    const curT = linkMap[id] || '待处理'
    const types = ['硬切', '文字承接', '空镜', '尾帧承接', '待处理']
    const next = types[(types.indexOf(curT) + 1) % types.length]
    saveLinks({ ...linkMap, [id]: next }, false)
  }
  const autoLinks = async () => {
    const sidNow = (curRef.current && curRef.current.id) || (cur && cur.id) || ''
    const forPid = pid
    setLinkBusy('auto'); setLinkTip('大模型正在判定本集镜头衔接…')
    try {
      const r = await post(`/api/projects/${forPid}/transitions/auto`, { mode: 'llm', ...(sidNow ? { script_id: sidNow } : {}) })
      if (pidRef.current === forPid) {
        setLinkMap(r.links || {})
        setLinkConfirmedByScript(prev => ({ ...prev, ...((r && r.confirmed_scripts) || {}), ...(sidNow ? { [sidNow]: false } : {}) }))
        setLinkTip((r.mode === 'llm' ? '大模型已判定' : '规则判定') + (r.note ? '：' + r.note : ''))
      }
    } catch (e) { if (pidRef.current === forPid) setLinkTip('判定失败：' + (e.message || e)) }
    setLinkBusy('')
  }
  const setAllLinks = (type) => {
    const sidNow = (curRef.current && curRef.current.id) || (cur && cur.id) || ''
    const m = { ...linkMap }
    const mine = (segments || []).filter(s => s.script_id === sidNow).sort((a, b) => (a.idx || 0) - (b.idx || 0))
    for (let i = 1; i < mine.length; i++) m[mine[i].id] = type
    saveLinks(m, false); setLinkTip('已把本集设为「' + type + '」（首段除外）')
  }
  const confirmLinks = () => { saveLinks({ ...linkMap }, true); setLinkTip('已确认本集衔接') }
  const refreshLinks = async () => {
    const forPid = pid
    try {
      const [sg, tr] = await Promise.all([get(`/api/projects/${forPid}/segments`), get(`/api/projects/${forPid}/transitions`)])
      if (pidRef.current !== forPid) return
      setSegments(Array.isArray(sg) ? sg : []); setLinkMap((tr && tr.links) || {}); setLinkConfirmedByScript((tr && tr.confirmed_scripts) || {})
      setLinkTip('已刷新')
    } catch (e) { if (pidRef.current === forPid) setLinkTip('刷新失败：' + (e.message || e)) }
  }

  const curSegs = cur ? segments.filter(s => s.script_id === cur.id).sort((a, b) => (a.idx || 0) - (b.idx || 0)) : []
  const curSeams = curSegs.slice(1)
  const seamDone = curSegs.length > 0 && (curSeams.length === 0 || !!linkConfirmed)

  const flowSteps = [
    { k: 'up', t: '上传 / 编写剧本', ok: !!content.trim(), cur: !!content.trim() && !curSegs.length },
    { k: 'parse', t: '一键解析剧本', ok: curSegs.length > 0, cur: !!content.trim() && !curSegs.length },
    { k: 'seam', t: '镜头衔接', ok: seamDone, cur: curSegs.length > 0 && !seamDone },
    { k: 'shot', t: '生成分镜', ok: myShots.length > 0 && seamDone, cur: seamDone && myShots.length > 0 && doneShots === 0 },
    { k: 'img', t: '生成成片', ok: myShots.length > 0 && doneShots === myShots.length, cur: myShots.length > 0 && doneShots < myShots.length },
  ]

  return {
    list, cur, title, setTitle, content, setContent, msg, setMsg, busy, toCvBusy, tab, setTab, assets, plan, createNext,
    uploading, delTarget, setDelTarget, menuOpen, setMenuOpen, notice, setNotice, resplitting, resplitTip, setResplitTip,
    resplitAsk, setResplitAsk, fileRef, menuRef, open, save, create, askRemove, doRemove, doResplit, mergeDuplicates,
    onPickFile, toStoryboard, toCanvas, applyDoctor, myShots, allShots: shots, doneShots, chars, hasCanvas, exportShots, flowSteps, loadProjectData, load,
    kbInfo, loadKbInfo, askResplit, needContent,
    segments, linkMap, linkConfirmed, linkConfirmedByScript, linkBusy, linkTip, cycleLink, autoLinks, setAllLinks, confirmLinks, refreshLinks, seamDone,
    scriptHistOpen, setScriptHistOpen, scriptHistList, scriptHistBusy, openScriptHistory, restoreScriptHistory,
  }
}
