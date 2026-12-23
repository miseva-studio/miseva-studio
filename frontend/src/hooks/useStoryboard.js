import { useEffect, useMemo, useRef, useState } from 'react'
import { get, post, patch, del } from '../api.js'
import { uiTypeConfirm } from '../ui.js'
import { cvFindBySource, cvCreate, cvNodes, cvEdges, cvSave, cvOpen, cvShotNode, cvMergeNodes } from '../canvasStore.js'
import { durationSec, exportScript, fmtDur, isVideo, kindName, pad2 } from '../storyboardConstants.js'

/* 分镜台：集列表（批量生成/删除）与单集编辑（提示词草稿自动保存/单镜生成/素材插入） */
export default function useStoryboard({ pid, now, query }) {
  const [scripts, setScripts] = useState([])
  const [shots, setShots] = useState([])
  const [assets, setAssets] = useState([])
  const [projects, setProjects] = useState([])
  const [busy, setBusy] = useState({})
  const [toast, setToast] = useState('')
  const [batch, setBatch] = useState(false)
  const [selEp, setSelEp] = useState(() => new Set())
  const [delArm, setDelArm] = useState('')
  const [curIdx, setCurIdx] = useState(0)
  const [draft, setDraft] = useState('')
  const [draftShotId, setDraftShotId] = useState('')
  const [libQ, setLibQ] = useState('')
  const delTimer = useRef(null)
  const toastTimer = useRef(null)

  const params = useMemo(() => new URLSearchParams(query || ''), [query])
  const editSid = params.get('script') || ''

  const say = (t) => {
    setToast(t)
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(''), 2600)
  }

  const load = async () => {
    if (!pid) return
    try {
      const [sc, sh, as, ps] = await Promise.all([
        get(`/api/projects/${pid}/scripts?light=1`),
        get(`/api/projects/${pid}/shots`),
        get('/api/assets'),
        get('/api/projects'),
      ])
      setScripts(Array.isArray(sc) ? sc : [])
      setShots(Array.isArray(sh) ? sh : [])
      setAssets(Array.isArray(as) ? as : [])
      setProjects(Array.isArray(ps) ? ps : [])
    } catch (e) {}
  }
  useEffect(() => { setDraft(''); setDraftShotId(''); setCurIdx(0); load() }, [pid, editSid])
  useEffect(() => {
    const t = setInterval(load, 3000)
    return () => { clearInterval(t); clearTimeout(delTimer.current); clearTimeout(toastTimer.current) }
  }, [pid])

  const assetMap = useMemo(() => {
    const m = {}
    for (const a of assets) m[a.id] = a
    return m
  }, [assets])

  const projectAssets = useMemo(() => assets.filter(a => {
    if (a.exists === false) return false
    return a.project_id === pid || !a.project_id
  }), [assets, pid])

  const scriptsShots = useMemo(() => {
    const m = {}
    for (const s of shots) {
      if (!m[s.script_id]) m[s.script_id] = []
      m[s.script_id].push(s)
    }
    for (const k of Object.keys(m)) m[k].sort((a, b) => (a.idx || 0) - (b.idx || 0))
    return m
  }, [shots])

  const roleCount = useMemo(() => projectAssets.filter(a => a.kind === 'CHR').length, [projectAssets])

  const openEditor = (sid) => { location.hash = '#/storyboard?script=' + encodeURIComponent(sid) }
  const backList = () => { location.hash = '#/storyboard' }

  const epIdx = scripts.findIndex(x => x.id === editSid)
  const editList = editSid ? (scriptsShots[editSid] || []) : []
  const curShot = editList[Math.min(curIdx, Math.max(0, editList.length - 1))] || null
  const curShotId = curShot ? curShot.id : ''

  useEffect(() => {
    if (curShot && curShot.id !== draftShotId) {
      setDraft(curShot.prompt || curShot.description || '')
      setDraftShotId(curShot.id)
    }
    if (!curShot && draftShotId) { setDraft(''); setDraftShotId('') }
  }, [curShotId])

  useEffect(() => {
    if (!draftShotId) return
    const s = shots.find(x => x.id === draftShotId)
    if (!s || (s.prompt || '') === draft) return
    const t = setTimeout(() => {
      patch('/api/shots/' + draftShotId, { prompt: draft }).then(() => load()).catch(() => {})
    }, 900)
    return () => clearTimeout(t)
  }, [draft, draftShotId, shots])

  const allShotsOf = (sid) => scriptsShots[sid] || []

  const sendShots = async (list) => {
    if (!list || !list.length) return
    const first = list[0]
    const scriptId = first.script_id || ''
    const sc = scripts.find(x => x.id === scriptId)
    let c = scriptId ? cvFindBySource('script', scriptId) : cvFindBySource('project', pid)
    if (!c) c = cvCreate(sc ? (sc.title || '剧本') + ' · 画布' : '分镜画布', scriptId ? 'script' : 'project', scriptId || pid)
    const oldNodes = cvNodes(c.id), oldEdges = cvEdges(c.id)
    let k = oldNodes.filter(n => n.type === 'shot').length
    const add = []
    list.forEach(s => {
      const ex = oldNodes.find(n => n.id === 'nh_' + s.id)
      const a = s.asset_id ? assetMap[s.asset_id] : null
      const x = ex ? ex.x : 390 + (k % 3) * 250
      const y = ex ? ex.y : 90 + Math.floor(k / 3) * 300
      if (!ex) k++
      add.push(cvShotNode(s, x, y, a ? a.url : ''))
    })
    cvSave(c.id, cvMergeNodes(oldNodes, add), oldEdges)
    cvOpen(c.id)
  }

  /* ================= 列表视图数据 ================= */
  const episodes = scripts.map((sc, i) => {
    const list = allShotsOf(sc.id)
    const done = list.filter(s => s.status === 'done').length
    const generating = list.some(s => s.status === 'generating')
    const scenes = new Set(list.map(s => (s.scene || '').trim()).filter(Boolean)).size
    const asset = list.map(s => s.asset_id && assetMap[s.asset_id]).find(Boolean)
    const cover = (asset && asset.url) || (projectAssets.find(a => a.kind === 'CHR' && a.url) || {}).url || (projectAssets.find(a => a.url) || {}).url || ''
    let st = '待生成'
    if (generating) st = '生成中'
    else if (list.length && done === list.length) st = '已完成'
    else if (done > 0) st = '部分完成'
    return { sc, list, done, scenes, cover, st, ep: i + 1 }
  })

  const createEp = async () => {
    // fix-F7: 不再创建空剧本（空内容不能保存）。一集分镜必须先有剧本内容。
    say('一集分镜要先有剧本：请到「剧本」页新建或上传，写完内容保存后再回来生成分镜')
    location.hash = '#/scripts'
  }

  const toggleSel = (id) => setSelEp(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n })

  const removeEp = async (id) => {
    const ep = scripts.findIndex(x => x.id === id)
    const fullName = (scripts.find(x => x.id === id) || {}).title || '未命名'
    const ok = await uiTypeConfirm(`确定删除第 ${ep >= 0 ? ep + 1 : '?'} 集剧本「${fullName}」吗？该集分镜也会一并删除。请输入该集完整名称以确认。`, fullName, '确认删除')
    if (!ok) return
    try {
      await del('/api/scripts/' + id)
      setSelEp(prev => { const n = new Set(prev); n.delete(id); return n })
      await load()
    } catch (e) { say('删除失败：' + e.message) }
  }
  const armDeleteEp = (id) => { removeEp(id) }
  const batchDelete = async () => {
    const ids = [...selEp]
    if (!ids.length) return
    const pj = (projects || []).find(p => p.id === pid)
    const pname = (pj && pj.name) || '当前项目'
    const ok = await uiTypeConfirm(`将删除选中的 ${ids.length} 集剧本（分镜一并删除）。请输入完整名称「${pname}」以确认：`, pname, '确认删除')
    if (!ok) return
    Promise.all(ids.map(id => del('/api/scripts/' + id).catch(() => {}))).then(() => { setSelEp(new Set()); setBatch(false); load() })
  }
  const batchGen = async () => {
    const ids = [...selEp]
    let n = 0
    for (const sc of episodes) {
      if (!ids.includes(sc.sc.id)) continue
      for (const s of sc.list) {
        if (s.status === 'done' || s.status === 'generating' || busy[s.id]) continue
        setBusy(b => ({ ...b, [s.id]: true }))
        try { await post(`/api/shots/${s.id}/generate`, {}); n++ } catch (e) {}
        setBusy(b => ({ ...b, [s.id]: false }))
      }
    }
    say(n ? `已提交 ${n} 个分镜生成任务` : '所选集没有需要生成的分镜')
    if (now && n) now()
  }

  /* ================= 编辑视图数据 ================= */
  const script = epIdx >= 0 ? scripts[epIdx] : null
  const list = editList
  const cur = curShot
  const projectName = (projects.find(p => p.id === pid) || {}).name || ''

  const gen = async (s, withDraft) => {
    if (!s || busy[s.id] || s.status === 'generating') return
    setBusy(b => ({ ...b, [s.id]: true }))
    try {
      const body = {}
      if (withDraft && s.id === draftShotId && draft.trim()) body.prompt = draft
      await post(`/api/shots/${s.id}/generate`, body)
      say('已提交生成任务，完成后自动显示')
      if (now) now()
      setTimeout(load, 1200)
    } catch (e) { say('生成失败：' + e.message) }
    setBusy(b => ({ ...b, [s.id]: false }))
  }

  const batchGenAll = async () => {
    const todo = list.filter(s => s.status !== 'done' && s.status !== 'generating' && !busy[s.id])
    if (!todo.length) { say('本集全部分镜都有画面了'); return }
    for (const s of todo) {
      setBusy(b => ({ ...b, [s.id]: true }))
      try { await post(`/api/shots/${s.id}/generate`, {}) } catch (e) {}
      setBusy(b => ({ ...b, [s.id]: false }))
    }
    say(`已提交 ${todo.length} 个分镜生成任务`)
    if (now) now()
  }

  const asset = cur && cur.asset_id ? assetMap[cur.asset_id] : null
  const curSec = cur ? durationSec(cur) : 0
  const refAssets = projectAssets.filter(a => a.url).slice(0, 4)
  const libList = projectAssets.filter(a => {
    const kw = libQ.trim().toLowerCase()
    if (!kw) return true
    return `${a.name || ''} ${a.path || ''} ${kindName(a.kind)}`.toLowerCase().includes(kw)
  })
  const libGroups = []
  for (const a of libList) {
    const k = a.kind || 'IMG'
    let g = libGroups.find(x => x.k === k)
    if (!g) { g = { k, items: [] }; libGroups.push(g) }
    g.items.push(a)
  }

  const insertAsset = (a) => {
    if (!cur) return
    const tag = `【${a.name || a.kind || '素材'}】`
    setDraft(d => (d ? d + ' ' : '') + tag)
  }
  const applyAssistant = (text) => {
    if (!cur) return
    const m = String(text).match(/```[a-zA-Z]*\s*([\s\S]*?)```/)
    const clean = (m ? m[1] : text).trim()
    setDraft(d => (d ? d + '\n' : '') + clean)
    say('已写入当前镜头提示词')
  }
  const toastTip = (t) => say(t)

  return {
    editSid, script, missingScript: !!editSid && !script, projectName,
    listP: { armDeleteEp, batch, batchDelete, batchGen, createEp, delArm, episodes, exportScript, openEditor, roleCount, selEp, setBatch, setSelEp, toast, toggleSel },
    editorP: { applyAssistant, asset, assetMap, backList, batchGenAll, busy, cur, curSec, draft, durationSec, epIdx, exportScript, fmtDur, gen, insertAsset, isVideo, kindName, libGroups, libQ, list, pad2, pid, projectAssets, projectName, refAssets, script, sendShots, setCurIdx, setDraft, setLibQ, toast, toastTip },
  }
}
