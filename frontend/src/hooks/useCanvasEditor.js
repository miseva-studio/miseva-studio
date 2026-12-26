import { useEffect, useRef, useState } from 'react'
import { get, post } from '../api.js'
import { Arrow, CTX_NODES, SEC_TOOLS, STARTERS, TOOLS, compress } from '../canvasConstants.jsx'
import { cvDelete, cvFetchOne, cvSave } from '../canvasStore.js'
import useCanvasGen from './useCanvasGen.js'

/* 按类型自动编号命名：文本 1 / 文本 2、图片 1 / 图片 2、视频 1… */
const NODE_PREFIX = { text: '文本', image: '图片', video: '视频', audio: '音频', subject: '主体', script: '剧本', shot: '分镜' }
const nextNodeName = (type, list) => {
  const prefix = NODE_PREFIX[type] || '节点'
  let max = 0
  ;(list || []).forEach(n => {
    if (n.type !== type) return
    const m = /^(.+?)\s*(\d+)$/.exec(String(n.name || '').trim())
    if (m && m[1] === prefix) max = Math.max(max, Number(m[2]))
  })
  return prefix + ' ' + (max + 1)
}

/* 画布编辑器：节点 / 连线 / 缩放平移 / 撤销重做 / 右键菜单 / 导入分镜 / 生成 */
export default function useCanvasEditor({ pid, ensureProject, active, setActive, canvases, saveCanvases, setExpanded, taRef, collectUsedUploads }) {
  const [nodes, setNodes] = useState([])
  const [zoom, setZoom] = useState(1)
  const [showGrid, setShowGrid] = useState(true)
  const [toast, setToast] = useState('')
  const stageRef = useRef(null)
  const uploadRef = useRef(null)
  const loadedFor = useRef(null)
  const readyRef = useRef(false)
  const histVerRef = useRef(0)
  const [sel, setSel] = useState([])
  const selNode = sel.length ? sel[sel.length - 1] : null
  const setSelNode = (v) => {
    if (typeof v === 'function') setSel(prev => { const cur = prev.length ? prev[prev.length - 1] : null; const nv = v(cur); return nv ? [nv] : [] })
    else setSel(v ? [v] : [])
  }
  const [marquee, setMarquee] = useState(null)
  const clipRef = useRef(null)
  const [versionsOpen, setVersionsOpen] = useState(false)
  const [compareOpen, setCompareOpen] = useState(false)
  const [maskFor, setMaskFor] = useState(null)
  const [preview, setPreview] = useState('')
  const [addMenu, setAddMenu] = useState(null)   // 节点左右 ⊕ 菜单：{ nodeId, side: 'before'|'after', dropX?, dropY? }
  const [nodeCtx, setNodeCtx] = useState(null)   // 节点右键菜单：{ sx, sy, nodeId }
  const [dragging, setDragging] = useState(false) // 拖动节点中：隐藏底部输入框与浮动工具条
  const [edges, setEdges] = useState([])
  const [draft, setDraft] = useState(null)
  const [sizes, setSizes] = useState({})
  const [ctx, setCtx] = useState(null)
  const [ctxSub, setCtxSub] = useState(null)
  const [pickOpen, setPickOpen] = useState(false)
  const [pickAssets, setPickAssets] = useState([])
  const [histVer, setHistVer] = useState(0)
  const pendingPosRef = useRef(null)
  const pickPosRef = useRef(null)
  const histRef = useRef({ past: [], future: [], last: '' })
  const restoringRef = useRef(false)
  const [impOpen, setImpOpen] = useState(false)
  const [impTab, setImpTab] = useState('shot')
  const [impScripts, setImpScripts] = useState([])
  const [impShots, setImpShots] = useState([])
  const [impAssets, setImpAssets] = useState({})
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [zoomShow, setZoomShow] = useState(false)
  const zoomTimer = useRef(null)
  const zoomRef = useRef(1)
  const panRef = useRef({ x: 0, y: 0 })
  zoomRef.current = zoom
  panRef.current = pan

  useEffect(() => {
    if (!active) return
    const el = stageRef.current
    if (!el) return
    const bump = () => {
      setZoomShow(true)
      if (zoomTimer.current) clearTimeout(zoomTimer.current)
      zoomTimer.current = setTimeout(() => setZoomShow(false), 5000)
    }
    const h = (e) => {
      /* 生成器 / 模型菜单 / 弹窗等画布内浮层：滚轮用于它们自己的滚动，不缩放画布 */
      if (e.target && e.target.closest && e.target.closest('.cxe-genpanel, .cxe-timeline, .cxe-node-menu, .cxe-addmenu, .cxe-more-menu, .cxe-submenu, .cxe-3d-help, .cxe-tv-mask, .cxe-mask')) return
      e.preventDefault()
      const p = panRef.current
      if (e.shiftKey) { setPan({ x: p.x - e.deltaY, y: p.y }); bump(); return }
      /* 鼠标滚轮 = 以鼠标位置为中心放大 / 缩小（左键按住空白处拖动 = 平移画布） */
      const z = zoomRef.current
      const rect = el.getBoundingClientRect()
      const mx = e.clientX - rect.left, my = e.clientY - rect.top
      const step = Math.abs(e.deltaY) >= 100 ? 1.12 : 1.06
      const nz = Math.max(0.25, Math.min(2.5, +(z * (e.deltaY < 0 ? step : 1 / step)).toFixed(3)))
      if (nz !== z) {
        const k = nz / z
        setPan({ x: mx - (mx - p.x) * k, y: my - (my - p.y) * k })
        setZoom(nz)
      }
      bump()
    }
    el.addEventListener('wheel', h, { passive: false })
    return () => el.removeEventListener('wheel', h)
  }, [active])

  const flashTip = (m) => { setToast(m); setTimeout(() => setToast(''), 2200) }

  const addNode = (type, x, y, extra) => {
    const id = 'n' + Date.now() + Math.floor(Math.random() * 1000)
    const n0 = nodes.length
    const px = x == null ? 300 + (n0 * 48) % 520 : x
    const py = y == null ? 200 + (n0 * 40) % 300 : y
    setNodes(ns => [...ns, { id, type, x: Math.round(px), y: Math.round(py), ...((extra && extra.name) ? {} : { name: nextNodeName(type, ns) }), ...(extra || {}) }])
    return id
  }
  const nodeSize = (n) => {
    const s = sizes[n.id]
    if (s && s.w) return s
    if (n.type === 'image') return { w: 360, h: 300 }
    if (n.type === 'subject') return { w: 340, h: 360 }
    if (n.type === 'text') return { w: 330, h: 190 }
    if (n.type === 'script') return { w: 360, h: 260 }
    if (n.type === 'shot') return { w: 860, h: 430 }
    if (n.type === 'video') return { w: 860, h: 430 }
    if (n.type === 'audio') return { w: 360, h: 120 }
    if (n.type === 'director3d') return { w: 320, h: 300 }
    if (n.type === 'folder') return { w: 390, h: 200 }
    if (n.type === 'projectref') return { w: 360, h: 210 }
    return { w: 330, h: 110 }
  }
  const getInputs = (nodeId) => {
    const ins = edges.filter(e => e.to === nodeId).map(e => nodes.find(n => n.id === e.from)).filter(Boolean)
    const texts = ins.filter(n => n.type === 'text').map(n => (n.text || '').trim()).filter(Boolean)
    const imgs = ins.filter(n => n.type === 'image' && n.url)
    const subs = ins.filter(n => n.type === 'subject')
    /* 主体（角色）节点自带形象图：作为参考图一并传入，连线即生效 */
    const subImgs = subs.filter(s => s.thumb || s.url).map(s => ({ id: s.id, url: s.thumb || s.url, name: s.name || '主体', type: 'subject' }))
    const names = subs.map(s => s.name ? '@' + s.name : '').filter(Boolean)
    const prompt = [...texts, ...names].join('，')
    const allImgs = [...imgs, ...subImgs]
    const refNode = allImgs[allImgs.length - 1] || null
    return { prompt, refNode, imgs: allImgs, subs, texts, count: ins.length }
  }
  const impShot = (sh, x, y) => ({
    id: 'nh_' + sh.id, type: 'shot', x: Math.round(x), y: Math.round(y),
    shotId: sh.id, idx: sh.idx, title: sh.title || '', scene: sh.scene || '', shotSize: sh.shot_size || '',
    prompt: sh.prompt || '', description: sh.description || '', dialogue: sh.dialogue || '',
    assetId: sh.asset_id || '', thumb: sh.asset_id && impAssets[sh.asset_id] ? impAssets[sh.asset_id] : '',
    source: 'studio', planLocked: true,
  })
  const mergeIntoCanvas = (add) => {
    setNodes(ns => {
      const out = [...ns]
      add.forEach(nn => { const i = out.findIndex(x => x.id === nn.id); if (i >= 0) out[i] = { ...out[i], ...nn, x: out[i].x, y: out[i].y }; else out.push(nn) })
      return out
    })
  }
  const viewCenter = (lift) => {
    const el = stageRef.current
    const w = el ? el.clientWidth : 1100, h = el ? el.clientHeight : 640
    const panel = lift ? 360 : 0
    const cx = (w / 2 - pan.x) / zoom - 180
    const cy = ((h - panel) / 2 - pan.y) / zoom - 150
    const j = (nodes.length % 6) * 26
    return { x: cx + j, y: Math.max((46 - pan.y) / zoom, cy + j) }
  }

  const { editFor, setEditFor, editPrompt, setEditPrompt, genBusy, openEdit, runEdit, runFromNode, runScriptGen, runShotGen,
    jobs, runOp, openOpDialog, runOpDialog, runMediaGen, runConcat, opFor, setOpFor, opPrompt, setOpPrompt, opAspect, setOpAspect, clearJob,
    gen, setGen, resetGenFor, closeGen, activateTool, generate, gridSplit, multiSize } = useCanvasGen({
    pid, ensureProject, nodes, setNodes, edges, setEdges, nodeSize, flashTip, setSelNode, getInputs, impShot, mergeIntoCanvas,
  })

  /* 选中节点变化 → 吸底生成器切换为该节点的配置 */
  useEffect(() => {
    const n = nodes.find(x => x.id === selNode)
    resetGenFor(n || null)
    /* 视频 / 分镜节点：提示词自动带入（节点已有描述 → 直接用；否则用连线文本节点的内容；都没有就留空，由「生成提示词」补） */
    if (n && (n.type === 'video' || n.type === 'shot')) {
      const inp = getInputs(n.id)
      const hasV = n.vprompt !== undefined && n.vprompt !== null
      const base = hasV ? String(n.vprompt || '').trim() : (n.type === 'shot' ? String(n.prompt || n.description || '').trim() : String(n.lastPrompt || n.text || '').trim())
      const auto = base || inp.prompt
      if (auto) setGen(g => (g.nodeId === n.id && !String(g.prompt || '').trim()) ? { ...g, prompt: auto } : g)
    }
    if (!n) setAddMenu(null)
  }, [selNode])
  /* 连线变化：选中的视频 / 分镜节点提示词为空时，自动把新连上的文本 / 角色节点内容填进去 */
  useEffect(() => {
    const n = nodes.find(x => x.id === gen.nodeId)
    if (!n || (n.type !== 'video' && n.type !== 'shot')) return
    if (String(gen.prompt || '').trim()) return
    const inp = getInputs(n.id)
    if (inp.prompt) setGen(g => (g.nodeId === n.id && !String(g.prompt || '').trim()) ? { ...g, prompt: inp.prompt } : g)
  }, [edges])

  /* 主体节点被删除/撤销后：绑定它的生成器、编辑弹窗、扩图弹窗、蒙版弹窗一并自动关闭 */
  useEffect(() => {
    const has = (id) => (nodes || []).some(n => n.id === id)
    setAddMenu(m => (m && !has(m.nodeId) ? null : m))
    setNodeCtx(c => (c && !has(c.nodeId) ? null : c))
    if (editFor && !has(editFor.id)) setEditFor(null)
    if (opFor && opFor.node && !has(opFor.node.id)) setOpFor(null)
    if (maskFor && !has(maskFor.id)) setMaskFor(null)
    if (gen.nodeId && !has(gen.nodeId)) closeGen()
    setAddMenu(m => (m && !has(m.nodeId) ? null : m))
  }, [nodes])

  useEffect(() => {
    if (!active) return
    let cancelled = false
    let hadLocal = false   // fix-F1: 进入画布时本地缓存是否本来就有节点
    readyRef.current = false
    loadedFor.current = active.id
    try {
      const d = JSON.parse(localStorage.getItem('aistudio_canvas_nodes_' + active.id) || '[]')
      const ed = JSON.parse(localStorage.getItem('aistudio_canvas_edges_' + active.id) || '[]')
      hadLocal = Array.isArray(d) && d.length > 0
      setNodes(Array.isArray(d) ? d : [])
      setEdges(Array.isArray(ed) ? ed : [])
    } catch (e) { setNodes([]); setEdges([]) }
    setDraft(null); setSel([]); setMarquee(null); setAddMenu(null); setNodeCtx(null); closeGen()
    setPan({ x: 0, y: 0 }); setZoom(1); setZoomShow(false)
    histRef.current = { past: [], future: [], last: '' }
    // 拉取服务端最新画布（如果比本地新会回填本地缓存）
    cvFetchOne(active.id).then(() => {
      if (cancelled || loadedFor.current !== active.id) return
      try {
        const d = JSON.parse(localStorage.getItem('aistudio_canvas_nodes_' + active.id) || '[]')
        const ed = JSON.parse(localStorage.getItem('aistudio_canvas_edges_' + active.id) || '[]')
        // fix-F1: 旧判据 !histRef.current.last 在首次渲染后恒为 false（history effect 已把 last 写成空快照），
        // 换设备/清 localStorage 时服务端节点从不回填 → 编辑器显示「0 个节点」。改为按「本地本来为空」判定。
        if (Array.isArray(d) && d.length && !hadLocal) {
          setNodes(d); setEdges(Array.isArray(ed) ? ed : [])
        }
      } catch (err) {}
    }).catch(() => {}).finally(() => { if (!cancelled) readyRef.current = true })
    return () => { cancelled = true }
  }, [active && active.id])
  // 统一保存：本地缓存 + 服务端异步同步（防抖 700ms）；空白画布不保存
  useEffect(() => {
    if (!active || loadedFor.current !== active.id || !readyRef.current) return
    const blank = !(nodes && nodes.length)
    if (blank) {
      // 空白：若之前已落库（有内容后又被清空），删除本地与服务端记录，仅保留内存草稿
      if (!active.draft) {
        cvDelete(active.id)
        saveCanvases(canvases.filter(c => c.id !== active.id))
        setActive({ ...active, draft: true })
      }
      return
    }
    if (active.draft) {
      // 首次有内容：草稿转正，写入列表（随后 cvSave 生成/更新服务端记录）
      const rec = { ...active, at: Date.now() }
      delete rec.draft
      saveCanvases([rec, ...canvases.filter(c => c.id !== active.id)])
      setActive(rec)
    }
    cvSave(active.id, nodes, edges)
  }, [nodes, edges])
  useEffect(() => {
    const m = {}
    nodes.forEach(n => {
      const el = document.querySelector('[data-id="' + n.id + '"]')
      if (el) m[n.id] = { w: el.offsetWidth, h: el.offsetHeight }
    })
    setSizes(prev => JSON.stringify(prev) === JSON.stringify(m) ? prev : m)
  }, [nodes, active && active.id])
  useEffect(() => {
    if (!active || loadedFor.current !== active.id) return
    const snap = JSON.stringify({ nodes, edges })
    if (restoringRef.current) { restoringRef.current = false; histRef.current.last = snap; return }
    if (histRef.current.last && histRef.current.last !== snap) {
      histRef.current.past.push(histRef.current.last)
      if (histRef.current.past.length > 40) histRef.current.past.shift()
      histRef.current.future = []
      setHistVer(v => v + 1)
    }
    histRef.current.last = snap
  }, [nodes, edges])
  useEffect(() => {
    if (!active) return
    const h = (ev) => {
      const tag = ((ev.target && ev.target.tagName) || '').toLowerCase()
      const editing = tag === 'input' || tag === 'textarea' || (ev.target && ev.target.isContentEditable)
      const mod = ev.ctrlKey || ev.metaKey
      const k = (ev.key || '').toLowerCase()
      if (mod && k === 'z') { if (editing) return; ev.preventDefault(); if (ev.shiftKey) redo(); else undo(); return }
      if (mod && k === 'y') { if (editing) return; ev.preventDefault(); redo(); return }
      if (editing) return
      if (mod && k === 'a') { ev.preventDefault(); setSel(nodes.map(n => n.id)); return }
      if (mod && k === 'c') { if (sel.length) { ev.preventDefault(); copySelected() } return }
      if (mod && k === 'v') { if (clipRef.current && clipRef.current.nodes && clipRef.current.nodes.length) { ev.preventDefault(); pasteSelected() } return }
      if (mod && k === 'd') { if (sel.length) { ev.preventDefault(); duplicateSelected() } return }
      if (k === 'delete' || k === 'backspace') { if (sel.length) { ev.preventDefault(); deleteSelected() } return }
      if (k === 'escape') { setSel([]); setCtx(null); setCtxSub(null); setPickOpen(false); setImpOpen(false); setPreview(''); setEditFor(null); setOpFor(null); setVersionsOpen(false); setCompareOpen(false); setMaskFor(null); setAddMenu(null); setNodeCtx(null); closeGen(); return }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [active, nodes, edges, sel])
  useEffect(() => {
    if (!active) return
    let ns0 = []
    try { ns0 = JSON.parse(localStorage.getItem('aistudio_canvas_nodes_' + active.id) || '[]') } catch (e) {}
    const dn = (Array.isArray(ns0) ? ns0 : []).filter(n => n.type === 'image' && n.url && n.url.startsWith('data:image'))
    if (!dn.length) return
    let stop = false
    ;(async () => {
      const map = {}
      for (const n of dn) {
        try {
          const r = await post('/api/uploads/image', { data: n.url, name: n.name || 'image' })
          if (r && r.url) map[n.id] = r.url
        } catch (e) {}
      }
      if (!stop && Object.keys(map).length) setNodes(ns => ns.map(x => map[x.id] ? { ...x, url: map[x.id] } : x))
    })()
    return () => { stop = true }
  }, [active && active.id])

  const onUploadNode = async (files) => {
    const pos = pendingPosRef.current
    pendingPosRef.current = null
    const arr = Array.from(files || []).filter(f => f.type.startsWith('image/'))
    let i = 0
    for (const f of arr) {
      const dataUrl = await compress(f)
      let url = dataUrl
      try {
        const r = await post('/api/uploads/image', { data: dataUrl, name: f.name })
        if (r && r.url) url = r.url
      } catch (e) {}
      addNode('image', pos ? Math.round(pos.x) + i * 36 : 190 + i * 36, pos ? Math.round(pos.y) + i * 36 : 130 + i * 36, { url, name: f.name })
      i++
    }
  }
  const pickSubjectNode = (pos) => {
    let subs = []
    try { subs = JSON.parse(localStorage.getItem('aistudio_subjects') || '[]') } catch (e) {}
    const s = (Array.isArray(subs) ? subs : []).find(x => x.thumb) || null
    const id = addNode('subject', pos ? Math.round(pos.x) : null, pos ? Math.round(pos.y) : null, s ? { name: s.name, thumb: s.thumb } : {})
    setSelNode(id)
  }
  const startFrom = (k) => {
    if (k === '素材') { pendingPosRef.current = null; uploadRef.current?.click() }
    else if (k === '模板') { location.hash = '#/workflows' }
    else if (k === '角色') pickSubjectNode()
    else if (k === '灵感') { setActive(null); setExpanded(true); setTimeout(() => taRef.current?.focus(), 150) }
  }
  const toolAction = (k) => {
    if (k === 'text') { const p = viewCenter(true); const id = addNode('text', p.x + 24, p.y, { text: '' }); setSelNode(id) }
    else if (k === 'image') {
      const p = viewCenter(true)
      const id = addNode('image', p.x, p.y, {})
      setSelNode(id)
    }
    else if (k === 'upload') { pendingPosRef.current = null; uploadRef.current?.click() }
    else if (k === 'video') { const p = viewCenter(true); const id = addNode('video', p.x + 24, p.y, {}); setSelNode(id) }
    else if (k === 'audio') { const p = viewCenter(true); const id = addNode('audio', p.x + 24, p.y, {}); setSelNode(id) }
    else if (k === 'subject') pickSubjectNode()
    else if (k === 'inspire') startFrom('灵感')
    else if (k === 'template') location.hash = '#/workflows'
    else if (k === 'assets') location.hash = '#/assets'
  }

  /* 节点左右 ⊕：拖出连线接另一个节点；拖到空白→弹类型菜单在落点新建相连节点；单击→弹类型菜单 */
  const startConnect = (e, n, side) => {
    e.stopPropagation(); e.preventDefault()
    if (e.button !== 0 || !stageRef.current) return
    const rect = stageRef.current.getBoundingClientRect()
    const sz = nodeSize(n)
    const x1 = side === 'after' ? n.x + sz.w + 28 : n.x - 32
    const y1 = n.y + sz.h / 2
    const sx = e.clientX, sy = e.clientY
    let moved = false
    const mv = (ev) => {
      if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 6) moved = true
      const x2 = (ev.clientX - rect.left - pan.x) / zoom
      const y2 = (ev.clientY - rect.top - pan.y) / zoom
      setDraft({ fromId: n.id, side, x1, y1, x2, y2 })
    }
    const up = (ev) => {
      window.removeEventListener('mousemove', mv)
      window.removeEventListener('mouseup', up)
      if (!moved) {
        setDraft(null)
        setAddMenu({ nodeId: n.id, side })
        return
      }
      const el = document.elementFromPoint(ev.clientX, ev.clientY)
      const tn = el && el.closest('.cxe-node')
      const tid = tn && tn.getAttribute('data-id')
      const x2 = Math.round((ev.clientX - rect.left - pan.x) / zoom)
      const y2 = Math.round((ev.clientY - rect.top - pan.y) / zoom)
      setDraft(null)
      if (tid && tid !== n.id) {
        const from = side === 'after' ? n.id : tid
        const to = side === 'after' ? tid : n.id
        if (edges.some(x => x.from === from && x.to === to)) { flashTip('这两个节点已经连过线了'); return }
        setEdges(es => es.some(x => x.from === from && x.to === to) ? es : [...es.filter(x => !(x.from === to && x.to === from)), { id: 'e' + Date.now() + Math.floor(Math.random() * 1000), from, to }])
        flashTip('已连线：拖入的节点会作为输入')
      } else if (!tid) {
        setAddMenu({ nodeId: n.id, side, dropX: x2, dropY: y2 })
      }
    }
    window.addEventListener('mousemove', mv)
    window.addEventListener('mouseup', up)
  }

  /* 节点左右 ⊕：点击后菜单在节点上游/下游创建相连节点（图片/视频/音频/文本） */
  const addConnectedNode = (nodeId, side, type) => {
    const src = nodes.find(n => n.id === nodeId)
    const drop = addMenu && addMenu.nodeId === nodeId && addMenu.side === side ? addMenu : null
    setAddMenu(null)
    if (!src) return
    const sz = nodeSize(src)
    const nid = 'n' + Date.now() + Math.floor(Math.random() * 1000)
    const gap = 120
    const w = type === 'image' ? 360 : (type === 'text' ? 330 : 380)
    const hh = type === 'image' ? 300 : (type === 'text' ? 190 : 110)
    let x = side === 'after' ? src.x + sz.w + gap : src.x - w - gap
    let y = src.y
    if (drop && drop.dropX != null) {
      x = side === 'after' ? drop.dropX : drop.dropX - w
      y = drop.dropY - Math.round(hh / 2)
    } else {
      for (let k = 0; k < 12; k++) {
        const hit = nodes.some(n => Math.abs(n.x - x) < 140 && Math.abs(n.y - y) < 110)
        if (!hit) break
        y += 170
      }
    }
    const extra = type === 'text' ? { text: '' } : {}
    setNodes(ns => [...ns, { id: nid, type, x: Math.round(x), y: Math.round(y), name: nextNodeName(type, ns), ...extra }])
    setEdges(es => [...es, { id: 'e_' + (side === 'after' ? src.id + '_' + nid : nid + '_' + src.id), from: side === 'after' ? src.id : nid, to: side === 'after' ? nid : src.id }])
    setSel([nid])
    return nid
  }
  /* 找一个不与现有节点重叠的空位：优先放在原节点右侧，否则往下错开 */
  const findFreePos = (x, y, w, h, list) => {
    const overlap = (px, py) => (list || []).some(n => { const s = nodeSize(n); return px < n.x + s.w + 24 && px + w + 24 > n.x && py < n.y + s.h + 24 && py + h + 24 > n.y })
    let px = x + w + 90, py = y
    for (let k = 0; k < 20; k++) { if (!overlap(px, py)) break; py += h + 60 }
    return { x: Math.round(px), y: Math.round(py) }
  }
  const cloneNode = (n) => {
    const { id, name, x, y, ...rest } = n
    const sz = nodeSize(n)
    const p = findFreePos(n.x, n.y, sz.w, sz.h, nodes)
    addNode(n.type, p.x, p.y, rest)
  }
  const downloadNode = (n) => {
    const u = n.url || n.thumb
    if (!u) return
    const a = document.createElement('a')
    a.href = u
    a.download = (n.name || 'canvas-image').replace(/\.[a-z0-9]+$/i, '') + '.jpg'
    document.body.appendChild(a); a.click(); a.remove()
  }
  const delNode = (id) => {
    const n = nodes.find(x => x.id === id)
    if (n && (n.type === 'folder' || n.type === 'projectref')) { flashTip('目录 / 项目引用节点由「发送项目到画布」生成，不能删除'); return }
    if (n && n.readonly) { flashTip('只读引用节点来自项目资料，不能删除'); return }
    setNodes(ns => ns.filter(x => x.id !== id))
    setEdges(es => es.filter(e => e.from !== id && e.to !== id))
    setSel(prev => prev.filter(x => x !== id))
    if (n && n.url && String(n.url).includes('/media/uploads/')) {
      setTimeout(async () => {
        try { await post('/api/uploads/cleanup', { keep: collectUsedUploads() }) } catch (e) {}
      }, 500)
    }
  }
  const startLink = (e, n) => {
    e.stopPropagation(); e.preventDefault()
    if (!stageRef.current) return
    const rect = stageRef.current.getBoundingClientRect()
    const sz = nodeSize(n)
    const x1 = n.x + sz.w
    const y1 = n.y + sz.h / 2
    const mv = (ev) => { setDraft({ fromId: n.id, x1, y1, x2: (ev.clientX - rect.left - pan.x) / zoom, y2: (ev.clientY - rect.top - pan.y) / zoom }) }
    const up = (ev) => {
      window.removeEventListener('mousemove', mv)
      window.removeEventListener('mouseup', up)
      const el = document.elementFromPoint(ev.clientX, ev.clientY)
      const tn = el && el.closest('.cxe-node')
      const tid = tn && tn.getAttribute('data-id')
      setDraft(null)
      if (tid && tid !== n.id) {
        if (!edges.some(x => (x.from === n.id && x.to === tid) || (x.from === tid && x.to === n.id))) {
          setEdges(es => [...es, { id: 'e' + Date.now() + Math.floor(Math.random() * 1000), from: n.id, to: tid }])
          flashTip('已连线：拖入的节点会作为输入')
        } else flashTip('这两个节点已经连过线了')
      }
    }
    window.addEventListener('mousemove', mv)
    window.addEventListener('mouseup', up)
  }

  const undo = () => {
    const h = histRef.current
    if (!h.past.length) return flashTip('没有可撤销的操作')
    const cur = JSON.stringify({ nodes, edges })
    const prev = h.past.pop()
    h.future.push(cur)
    const d = JSON.parse(prev)
    restoringRef.current = true
    setNodes(d.nodes || []); setEdges(d.edges || [])
    setHistVer(v => v + 1)
    flashTip('已撤销')
  }
  const redo = () => {
    const h = histRef.current
    if (!h.future.length) return flashTip('没有可重做的操作')
    const cur = JSON.stringify({ nodes, edges })
    const next = h.future.pop()
    h.past.push(cur)
    const d = JSON.parse(next)
    restoringRef.current = true
    setNodes(d.nodes || []); setEdges(d.edges || [])
    setHistVer(v => v + 1)
    flashTip('已重做')
  }
  const pasteClip = async () => {
    const cx0 = ctx ? Math.round(ctx.cx) : null
    const cy0 = ctx ? Math.round(ctx.cy) : null
    setCtx(null); setCtxSub(null)
    try {
      const txt = await navigator.clipboard.readText()
      if (txt && txt.trim()) addNode('text', cx0, cy0, { text: txt.slice(0, 2000) })
      else flashTip('剪贴板里没有文本')
    } catch (e) { flashTip('无法读取剪贴板，请允许浏览器的剪贴板权限') }
  }
  const openAssetPick = async () => {
    pickPosRef.current = ctx ? { x: ctx.cx, y: ctx.cy } : null
    setCtx(null); setCtxSub(null)
    try {
      const a = await get('/api/assets' + (pid ? '?project_id=' + pid : ''))
      setPickAssets((a || []).filter(x => (x.kind || 'image') === 'image').slice(0, 40))
    } catch (e) { setPickAssets([]) }
    setPickOpen(true)
  }
  const ctxAdd = (k) => {
    const x = ctx ? Math.round(ctx.cx) : null
    const y = ctx ? Math.round(ctx.cy) : null
    setCtx(null); setCtxSub(null)
    if (k === 'subject') { pickSubjectNode(ctx ? { x: ctx.cx, y: ctx.cy } : null); return }
    // 新建图片/视频/音频/文本节点：直接建空节点并选中（下方自动弹输入框）；上传走单独的「本地上传」入口
    const id = addNode(k, x, y, k === 'text' ? { text: '' } : {})
    setSelNode(id)
  }
  const bumpZoomBar = () => {
    setZoomShow(true)
    if (zoomTimer.current) clearTimeout(zoomTimer.current)
    zoomTimer.current = setTimeout(() => setZoomShow(false), 5000)
  }
  const zoomBy = (f) => {
    if (!stageRef.current) return
    const rect = stageRef.current.getBoundingClientRect()
    const mx = rect.width / 2, my = rect.height / 2
    const z = zoom, p = pan
    const nz = Math.max(0.25, Math.min(2.5, +(z * f).toFixed(3)))
    const k = nz / z
    setPan({ x: mx - (mx - p.x) * k, y: my - (my - p.y) * k })
    setZoom(nz)
    bumpZoomBar()
  }
  const resetView = () => { setZoom(1); setPan({ x: 0, y: 0 }); bumpZoomBar() }
  const onStageMouseDown = (e) => {
    if (e.button !== 0) return
    if (e.target.closest('.cxe-node, .cxe-selbar, .cxe-plus, .cxe-addbtn, .cxe-addmenu, .cxe-node-menu, .cxe-rail, .cxe-zoom, .cxe-zoomdock, .cxe-genpanel, .cxe-start-card, .cxe-marquee, .cxe-aligntool')) return
    setNodeCtx(null)
    if (e.shiftKey && stageRef.current) {
      // Shift + 拖动空白处：框选节点
      const rect = stageRef.current.getBoundingClientRect()
      const sx0 = e.clientX - rect.left, sy0 = e.clientY - rect.top
      const baseSel = (e.ctrlKey || e.metaKey) ? sel : []
      const mv = (ev) => {
        const x = ev.clientX - rect.left, y = ev.clientY - rect.top
        setMarquee({ x1: Math.min(sx0, x), y1: Math.min(sy0, y), x2: Math.max(sx0, x), y2: Math.max(sy0, y) })
      }
      const up = (ev) => {
        window.removeEventListener('mousemove', mv); window.removeEventListener('mouseup', up)
        const x = ev.clientX - rect.left, y = ev.clientY - rect.top
        const mx1 = Math.min(sx0, x), my1 = Math.min(sy0, y), mx2 = Math.max(sx0, x), my2 = Math.max(sy0, y)
        setMarquee(null)
        if (mx2 - mx1 < 5 && my2 - my1 < 5) return
        const wx1 = (mx1 - pan.x) / zoom, wy1 = (my1 - pan.y) / zoom, wx2 = (mx2 - pan.x) / zoom, wy2 = (my2 - pan.y) / zoom
        const hit = nodes.filter(n => { const s = nodeSize(n); return n.x < wx2 && n.x + s.w > wx1 && n.y < wy2 && n.y + s.h > wy1 }).map(n => n.id)
        setSel(Array.from(new Set([...baseSel, ...hit])))
      }
      window.addEventListener('mousemove', mv); window.addEventListener('mouseup', up)
      return
    }
    setSel([]); setCtx(null); setCtxSub(null); setNodeCtx(null)
    const sx = e.clientX, sy = e.clientY, ox = pan.x, oy = pan.y
    const mv = (ev) => setPan({ x: ox + (ev.clientX - sx), y: oy + (ev.clientY - sy) })
    const up = () => { window.removeEventListener('mousemove', mv); window.removeEventListener('mouseup', up) }
    window.addEventListener('mousemove', mv); window.addEventListener('mouseup', up)
  }
  const openImport = async () => {
    setCtx(null); setCtxSub(null)
    try {
      let projectId = pid
      if (!projectId && ensureProject) projectId = await ensureProject()
      const [sc, sh, as] = await Promise.all([
        get('/api/projects/' + projectId + '/scripts'),
        get('/api/projects/' + projectId + '/shots'),
        get('/api/assets?project_id=' + projectId),
      ])
      setImpScripts(sc || []); setImpShots(sh || [])
      const m = {}; (as || []).forEach(a => { m[a.id] = a.url }); setImpAssets(m)
    } catch (e) { setImpScripts([]); setImpShots([]); setImpAssets({}) }
    setImpTab('shot'); setImpOpen(true)
  }
  const addScriptToCanvas = (s, withShots) => {
    const p = viewCenter()
    const add = [{ id: 'ns_' + s.id, type: 'script', x: Math.round(p.x), y: Math.round(p.y), scriptId: s.id, title: s.title || '未命名剧本', text: String(s.content || '').slice(0, 4000), source: 'studio', planLocked: true }]
    const eadd = []
    if (withShots) {
      const mine = impShots.filter(x => x.script_id === s.id)
      mine.forEach((sh, i) => {
        add.push(impShot(sh, p.x + 340 + (i % 3) * 250, p.y + Math.floor(i / 3) * 300))
        eadd.push({ id: 'e_ns_' + s.id + '_nh_' + sh.id, from: 'ns_' + s.id, to: 'nh_' + sh.id })
      })
    }
    mergeIntoCanvas(add)
    if (eadd.length) setEdges(es => { const out = [...es]; eadd.forEach(e => { if (!out.some(x => x.id === e.id)) out.push(e) }); return out })
    flashTip(withShots ? '已导入剧本及 ' + (add.length - 1) + ' 个分镜' : '已导入剧本节点')
  }
  const addShotToCanvas = (s) => {
    const p = viewCenter()
    mergeIntoCanvas([impShot(s, p.x, p.y)])
    flashTip('已添加分镜节点：' + (s.title || ('镜头 ' + (s.idx || ''))))
  }
  const addAllShotsToCanvas = () => {
    if (!impShots.length) return
    const p = viewCenter()
    const add = []
    let k = nodes.filter(n => n.type === 'shot').length
    impShots.forEach(sh => {
      if (nodes.some(n => n.id === 'nh_' + sh.id)) return
      add.push(impShot(sh, p.x + (k % 3) * 250, p.y + Math.floor(k / 3) * 300))
      k++
    })
    if (!add.length) return flashTip('分镜都已导入画布')
    mergeIntoCanvas(add)
    flashTip('已导入 ' + add.length + ' 个分镜')
  }

  const onStageCtx = (ev) => {
    ev.preventDefault()
    if (ev.target.closest('.cxe-node, .cxe-selbar, .cxe-plus, .cxe-addbtn, .cxe-addmenu, .cxe-node-menu, .cxe-rail, .cxe-zoom, .cxe-genpanel, .cxe-start-card, .cxe-mask')) { setCtx(null); return }
    setNodeCtx(null)
    if (!stageRef.current) return
    const rect = stageRef.current.getBoundingClientRect()
    setCtx({ sx: ev.clientX, sy: ev.clientY, cx: (ev.clientX - rect.left - pan.x) / zoom, cy: (ev.clientY - rect.top - pan.y) / zoom })
    setCtxSub(null); setSelNode(null)
  }

  const onStageDblClick = (e) => {
    setNodeCtx(null)
    if (e.target.closest('.cxe-node, .cxe-selbar, .cxe-plus, .cxe-addbtn, .cxe-addmenu, .cxe-node-menu, .cxe-rail, .cxe-start-card, .cxe-zoom, .cxe-top, .cxe-genpanel, .cxe-aligntool, .cxe-marquee')) return
    const rect = stageRef.current.getBoundingClientRect()
    const x = (e.clientX - rect.left - pan.x) / zoom
    const y = (e.clientY - rect.top - pan.y) / zoom
    addNode('text', x - 110, y - 24, { text: '' })
  }

  /* ---------------- 多选 / 编组拖动 ---------------- */
  const onNodeMouseDown = (e, n) => {
    if (e.button === 2) {
      e.preventDefault(); e.stopPropagation()
      setCtx(null); setCtxSub(null); setAddMenu(null)
      setSel([n.id])
      setNodeCtx({ sx: e.clientX, sy: e.clientY, nodeId: n.id })
      return
    }
    if (e.button !== 0) { e.stopPropagation(); return }
    setNodeCtx(null)
    if (e.target.closest('textarea, button, input, video, audio, a, .cxe-node-tools, .cxe-node-x')) { e.stopPropagation(); return }
    e.stopPropagation()
    setCtx(null); setCtxSub(null)
    const multi = e.shiftKey || e.ctrlKey || e.metaKey
    let next = sel
    if (multi) {
      next = sel.includes(n.id) ? sel.filter(x => x !== n.id) : [...sel, n.id]
      setSel(next)
      if (!next.includes(n.id)) return
    } else if (!sel.includes(n.id)) {
      next = [n.id]
      setSel(next)
    }
    const start = {}
    nodes.forEach(x => { if (next.includes(x.id)) start[x.id] = { x: x.x, y: x.y } })
    const sx = e.clientX, sy = e.clientY
    let moved = false
    const mv = (ev) => {
      if (!moved) { moved = true; setDragging(true) }
      const dx = (ev.clientX - sx) / zoom, dy = (ev.clientY - sy) / zoom
      setNodes(ns => ns.map(x => start[x.id] ? { ...x, x: Math.round(start[x.id].x + dx), y: Math.round(start[x.id].y + dy) } : x))
    }
    const up = () => { window.removeEventListener('mousemove', mv); window.removeEventListener('mouseup', up); setDragging(false) }
    window.addEventListener('mousemove', mv); window.addEventListener('mouseup', up)
  }
  const deleteSelected = () => {
    if (!sel.length) return
    const locked = new Set(nodes.filter(x => x && (x.type === 'folder' || x.type === 'projectref' || x.readonly)).map(x => x.id))
    const ids = new Set(sel.filter(x => !locked.has(x)))
    if (!ids.size) { flashTip('目录 / 项目引用 / 只读节点不能删除'); return }
    setNodes(ns => ns.filter(x => !ids.has(x.id)))
    setEdges(es => es.filter(e => !ids.has(e.from) && !ids.has(e.to)))
    setSel([])
  }
  const copySelected = () => {
    if (!sel.length) return
    const ids = new Set(sel)
    clipRef.current = {
      nodes: nodes.filter(n => ids.has(n.id)).map(n => ({ ...n })),
      edges: edges.filter(e => ids.has(e.from) && ids.has(e.to)).map(e => ({ ...e })),
    }
    flashTip('已复制 ' + sel.length + ' 个节点')
  }
  const pasteSelected = () => {
    const clip = clipRef.current
    if (!clip || !clip.nodes.length) return
    const boxes = clip.nodes.map(n => ({ n, s: nodeSize(n) }))
    const minX = Math.min(...boxes.map(b => b.n.x)), minY = Math.min(...boxes.map(b => b.n.y))
    const maxX = Math.max(...boxes.map(b => b.n.x + b.s.w)), maxY = Math.max(...boxes.map(b => b.n.y + b.s.h))
    const bw = maxX - minX, bh = maxY - minY
    const hit = (ox, oy) => nodes.some(n => { const s = nodeSize(n); return n.x < maxX + ox + 24 && n.x + s.w + 24 > minX + ox && n.y < maxY + oy + 24 && n.y + s.h + 24 > minY + oy })
    let ox = bw + 90, oy = 0
    for (let k = 0; k < 20; k++) { if (!hit(ox, oy)) break; oy += bh + 60 }
    const map = {}
    const add = clip.nodes.map(n => {
      const nid = 'n' + Date.now() + Math.floor(Math.random() * 1e6)
      map[n.id] = nid
      return { ...n, id: nid, x: Math.round(n.x + ox), y: Math.round(n.y + oy) }
    })
    const eadd = clip.edges.filter(e => map[e.from] && map[e.to]).map(e => ({ id: 'e' + Date.now() + Math.floor(Math.random() * 1e5) + Math.random(), from: map[e.from], to: map[e.to] }))
    setNodes(ns => [...ns, ...add])
    if (eadd.length) setEdges(es => [...es, ...eadd])
    setSel(add.map(a => a.id))
    clipRef.current = { nodes: add.map(a => ({ ...a })), edges: eadd.map(e => ({ ...e })) }
  }
  const duplicateSelected = () => {
    if (!sel.length) return
    copySelected()
    pasteSelected()
  }
  const selectAll = () => setSel(nodes.map(n => n.id))
  const alignSel = (kind) => {
    if (sel.length < 2) return
    const boxes = nodes.filter(n => sel.includes(n.id)).map(n => ({ n, s: nodeSize(n) }))
    if (boxes.length < 2) return
    const minX = Math.min(...boxes.map(b => b.n.x)), maxX = Math.max(...boxes.map(b => b.n.x + b.s.w))
    const minY = Math.min(...boxes.map(b => b.n.y)), maxY = Math.max(...boxes.map(b => b.n.y + b.s.h))
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2
    setNodes(ns => ns.map(n => {
      const b = boxes.find(x => x.n.id === n.id)
      if (!b) return n
      let { x, y } = n
      if (kind === 'left') x = minX
      else if (kind === 'right') x = maxX - b.s.w
      else if (kind === 'hcenter') x = cx - b.s.w / 2
      else if (kind === 'top') y = minY
      else if (kind === 'bottom') y = maxY - b.s.h
      else if (kind === 'vcenter') y = cy - b.s.h / 2
      return { ...n, x: Math.round(x), y: Math.round(y) }
    }))
  }
  const distributeSel = (axis) => {
    if (sel.length < 3) { flashTip('至少选 3 个节点才能等距分布'); return }
    const arr = nodes.filter(n => sel.includes(n.id)).map(n => ({ n, s: nodeSize(n) }))
    arr.sort((a, b) => axis === 'h' ? a.n.x - b.n.x : a.n.y - b.n.y)
    const first = arr[0], last = arr[arr.length - 1]
    const inner = arr.slice(1, -1)
    const span = axis === 'h' ? (last.n.x - (first.n.x + first.s.w)) : (last.n.y - (first.n.y + first.s.h))
    const innerSize = inner.reduce((s, b) => s + (axis === 'h' ? b.s.w : b.s.h), 0)
    const gap = (span - innerSize) / (arr.length - 1)
    let cur = (axis === 'h' ? first.n.x + first.s.w : first.n.y + first.s.h) + gap
    const pos = {}
    for (const b of inner) {
      if (axis === 'h') { pos[b.n.id] = { x: Math.round(cur) }; cur += b.s.w + gap }
      else { pos[b.n.id] = { y: Math.round(cur) }; cur += b.s.h + gap }
    }
    setNodes(ns => ns.map(n => pos[n.id] ? { ...n, ...pos[n.id] } : n))
  }
  const layerSelected = (toFront) => {
    if (!sel.length) return
    setNodes(ns => {
      const picked = ns.filter(n => sel.includes(n.id))
      const rest = ns.filter(n => !sel.includes(n.id))
      return toFront ? [...rest, ...picked] : [...picked, ...rest]
    })
  }
  const fitView = () => {
    if (!nodes.length) { resetView(); return }
    const el = stageRef.current
    const w = el ? el.clientWidth : 900, h = el ? el.clientHeight : 520
    let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9
    nodes.forEach(n => { const s = nodeSize(n); minX = Math.min(minX, n.x); minY = Math.min(minY, n.y); maxX = Math.max(maxX, n.x + s.w); maxY = Math.max(maxY, n.y + s.h) })
    const pad = 80
    const z = Math.max(0.25, Math.min(1.25, Math.min((w - pad * 2) / (maxX - minX || 1), (h - pad * 2) / (maxY - minY || 1))))
    const px = (w - (maxX - minX) * z) / 2 - minX * z
    const py = (h - (maxY - minY) * z) / 2 - minY * z
    setZoom(+z.toFixed(3)); setPan({ x: Math.round(px), y: Math.round(py) })
    bumpZoomBar()
  }

  /* ---------------- 版本快照 / JSON 导入导出 ---------------- */
  const restoreSnapshot = (n, e) => {
    if (!Array.isArray(n)) return
    setNodes(n); setEdges(Array.isArray(e) ? e : [])
    setSel([])
    flashTip('已恢复快照（可 Ctrl+Z 撤销）')
  }
  const exportCanvasJSON = () => {
    try {
      const data = JSON.stringify({ title: active.title || '未命名画布', nodes, edges, exported_at: Date.now() }, null, 2)
      const blob = new Blob([data], { type: 'application/json;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a'); a.href = url; a.download = (active.title || 'canvas') + '.json'; a.click()
      setTimeout(() => URL.revokeObjectURL(url), 800)
      flashTip('已导出画布 JSON')
    } catch (err) { flashTip('导出失败：' + err.message) }
  }
  const importCanvasJSON = () => {
    try {
      const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.json,application/json'
      inp.onchange = () => {
        const f = inp.files && inp.files[0]; if (!f) return
        const fr = new FileReader()
        fr.onload = () => {
          try {
            const obj = JSON.parse(String(fr.result || ''))
            const nn = Array.isArray(obj) ? obj : (obj.nodes || [])
            const ee = Array.isArray(obj) ? [] : (obj.edges || [])
            if (!Array.isArray(nn)) throw new Error('不是有效的画布 JSON')
            setNodes(nn); setEdges(ee); setSel([])
            flashTip('已导入 ' + nn.length + ' 个节点（可 Ctrl+Z 撤销）')
          } catch (err) { flashTip('导入失败：' + err.message) }
        }
        fr.readAsText(f)
      }
      inp.click()
    } catch (err) { flashTip('导入失败：' + err.message) }
  }

  return { Arrow, CTX_NODES, SEC_TOOLS, STARTERS, TOOLS, active, pid, addAllShotsToCanvas, addNode, addScriptToCanvas, addShotToCanvas, canvases, cloneNode, ctx, ctxAdd, ctxSub, delNode, downloadNode, draft, edges, editFor, editPrompt, flashTip, genBusy, histRef, impAssets, impOpen, impScripts, impShots, impTab, nodeSize, nodes, onStageCtx, onStageDblClick, onStageMouseDown, onNodeMouseDown, onUploadNode, openAssetPick, openEdit, openImport, pan, pasteClip, pendingPosRef, pickAssets, pickOpen, pickPosRef, pickSubjectNode, preview, redo, resetView, runEdit, runFromNode, runScriptGen, runShotGen, saveCanvases, sel, selNode, setActive, setCtx, setCtxSub, setEdges, setEditFor, setEditPrompt, setImpOpen, setImpTab, setNodes, setPickOpen, setPreview, setSel, setSelNode, setShowGrid, showGrid, stageRef, startFrom, startLink, toast, toolAction, undo, uploadRef, zoom, setPan, zoomBy, zoomShow, marquee, jobs, runOp, openOpDialog, runOpDialog, runMediaGen, runConcat, opFor, setOpFor, opPrompt, setOpPrompt, opAspect, setOpAspect, clearJob, deleteSelected, copySelected, pasteSelected, duplicateSelected, selectAll, alignSel, distributeSel, layerSelected, fitView, versionsOpen, setVersionsOpen, compareOpen, setCompareOpen, maskFor, setMaskFor, restoreSnapshot, exportCanvasJSON, importCanvasJSON, panelFor: gen, setPanelFor: setGen, createToolNode: activateTool, confirmPanel: generate, gen, setGen, generate, closeGen, activateTool, resetGenFor, gridSplit, multiSize, addMenu, setAddMenu, addConnectedNode, nodeCtx, setNodeCtx, startConnect, dragging }
}
