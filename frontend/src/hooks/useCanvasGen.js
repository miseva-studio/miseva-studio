import { useEffect, useRef, useState } from 'react'
import { get, post } from '../api.js'
import { STYLE_LIST, COLOR_LIST, COMP_LIST, cinemaTokens, splitImageToDataUrls } from '../canvasTools.js'

const sleep = (ms) => new Promise(ok => setTimeout(ok, ms))

const toDataURL = async (url) => {
  if (!url || url.startsWith('data:')) return url
  try {
    const r = await fetch(url)
    const b = await r.blob()
    return await new Promise((res, rej) => {
      const fr = new FileReader()
      fr.onload = () => res(fr.result)
      fr.onerror = rej
      fr.readAsDataURL(b)
    })
  } catch (e) { return url }
}
const getAspect = (url) => new Promise(res => {
  const im = new Image()
  im.onload = () => {
    const r = im.width / im.height
    res({ aspect: Math.abs(r - 1) < 0.08 ? '1:1' : (r > 1 ? '16:9' : '9:16'), mp: 1 })
  }
  im.onerror = () => res({ aspect: '1:1', mp: 1 })
  im.src = url
})

const OP_LABEL = { upscale: '超清放大', cutout: '抠图去背景', outpaint: '扩图', angles: '多角度', edit: '智能编辑', inpaint: '局部重绘', layers: '图层分离' }

/* 即梦式工具定义：点击工具 → 激活吸底生成器的对应模式（不新建待生成节点），确认参数后直接生成 */
export const TOOL_DEFS = {
  edit: { label: '智能改图', op: 'edit', prompt: '', hint: '基于当前图按描述修改；可选 自动 / 本机 / API 通道，支持一次生成多张。', hasPrompt: true, hasModel: true, hasCount: true },
  panorama: { label: '全景', op: 'outpaint', prompt: '扩展为超宽全景画面，补全左右两侧场景与环境，主体保持原样，画面连贯自然，光影一致。', aspect: '21:9', hint: '按 21:9 超宽画幅扩展画面（先扩画布再补全场景），可修改提示词。', hasPrompt: true, hasAspect: true },
  outpaint: { label: '扩图', op: 'outpaint', prompt: '把画面向外扩展、补全周围环境与背景，主体保持原样，构图自然延伸，光影与质感一致。', aspect: '16:9', hint: '选择目标画幅后扩展画面（先按画幅扩展空白画布，再补全场景），可修改提示词。', hasPrompt: true, hasAspect: true },
  upscale: { label: '超清', op: 'upscale', prompt: '', hint: '4x-UltraSharp 超分放大 4 倍，无需提示词，点击生成即可。', hasPrompt: false },
  cutout: { label: '抠图', op: 'cutout', prompt: '', hint: 'BiRefNet 抠图去背景，输出透明 PNG，无需提示词，点击生成即可。', hasPrompt: false },
  angles: { label: '多角度', op: 'angles', prompt: '生成同一角色/物体的多角度设定图：正面、45°侧面、侧面、背面，统一光照、比例与画风，纯色干净背景，无文字。', hint: 'Qwen-Image 图生图按参考图生成多角度；可修改提示词。', hasPrompt: true },
  layers: { label: '图层分离', op: 'layers', prompt: '', hint: 'BiRefNet 分离前景与蒙版：输出「前景图层(透明)」+「前景蒙版」两个节点。', hasPrompt: false },
}

export const TOOL_PRESETS = [
  { label: '人像写真', p: '超写实真人商业摄影，柔和侧光，浅灰色无缝背景，半身构图，高清细节，自然肤色' },
  { label: '武侠夜景', p: '雨夜古建筑天台，黑衣剑客执剑而立，冷蓝色电影光，武侠电影质感，广角，胶片颗粒' },
  { label: '短剧分镜', p: '现代都市夜景天台，男女主角对视，霓虹灯倒影，电影分镜构图，35mm 镜头，高动态范围' },
  { label: '产品静物', p: '高端产品静物摄影，水珠与大理石台面，柔光箱布光，极简高级感，8k 细节' },
  { label: '赛博朋克', p: '赛博朋克霓虹街道，全息广告牌，雨夜反光路面，远景人物剪影，电影级调色' },
  { label: '动漫插画', p: '日系动漫插画风格，干净的线条，通透的光影，丰富细节，高完成度' },
]
export const MARKETING_PRESETS = [
  { label: '电商主图', p: '电商商品主图，浅色干净背景，主体居中突出，棚拍柔光，高清细节，预留文案空间' },
  { label: '促销海报', p: '电商促销海报视觉，强对比配色，动态构图，鲜明主体，预留标题与卖点文案区域' },
  { label: '种草图', p: '小红书风格种草图，生活化场景，自然光，真实质感，主体突出，氛围感强' },
  { label: '品牌 Banner', p: '品牌横版 Banner，极简高级排版，留白构图，高级配色，预留文案区域' },
]

/* 画布节点的生成类操作：文生图/改图/分镜出图/剧本拆镜 + 图像工具（超清·抠图·扩图·多角度）+ 视频/音频节点 */
export default function useCanvasGen({ pid, ensureProject, nodes, setNodes, edges, setEdges, nodeSize, flashTip, setSelNode, getInputs, impShot, mergeIntoCanvas }) {
  const [editFor, setEditFor] = useState(null)
  const [editPrompt, setEditPrompt] = useState('')
  const [genBusy, setGenBusy] = useState(false)
  const [jobs, setJobs] = useState({})       // nodeId -> { label, state: running|error, progress, error }
  const [opFor, setOpFor] = useState(null)   // { node, op }
  const [opPrompt, setOpPrompt] = useState('')
  const [opAspect, setOpAspect] = useState('16:9')
  /* 即梦式吸底生成器：跟随当前选中节点；mode = create | edit | panorama | outpaint | upscale | cutout | angles | layers | video | audio */
  const [gen, setGen] = useState({ nodeId: null, mode: 'create', op: '', label: '', hint: '', prompt: '', aspect: '', model: 'auto', modelKey: '', count: 1, seconds: 5, resolution: '720p', audioKind: 'music', style: '', color: '', comp: '', cinema: null, planLocked: false })

  const resetGenFor = (n) => {
    if (!n) { setGen(g => ({ ...g, nodeId: null })); return }
    if (n.type === 'image') {
      const lm = String(n.lastModel || '')
      setGen({ nodeId: n.id, mode: 'create', op: '', label: n.url ? '图片生成' : '文生图', hint: '', prompt: n.lastPrompt || '', aspect: n.lastAspect || '', model: 'auto', modelKey: lm.includes(':') ? lm : '', count: Number(n.lastCount || 1), seconds: 5, resolution: '720p', audioKind: 'music', style: n.lastStyle || '', color: n.lastColor || '', comp: n.lastComp || '', cinema: n.cinema || null, planLocked: !!(n.planLocked || n.source === 'studio' || n.type === 'shot' || n.type === 'script') })
    } else if (n.type === 'video') {
      const lm = String(n.lastModel || '')
      setGen({ nodeId: n.id, mode: 'video', op: '', label: '视频生成', hint: '', prompt: n.lastPrompt || '', aspect: n.lastAspect || '', model: 'auto', modelKey: lm.includes(':') ? lm : '', count: 1, seconds: Number(n.lastSeconds || 5), resolution: n.lastResolution || '720p', audioKind: 'music', style: '', color: '', comp: '', cinema: null, planLocked: !!(n.planLocked || n.source === 'studio' || n.type === 'shot' || n.type === 'script') })
    } else if (n.type === 'audio') {
      setGen({ nodeId: n.id, mode: 'audio', op: '', label: n.url ? '音频生成' : '生成配乐', hint: '', prompt: n.lastPrompt || '', aspect: '', model: 'auto', modelKey: '', count: 1, seconds: Number(n.lastSeconds || 30), resolution: '720p', audioKind: n.lastAudioKind || 'music', style: '', color: '', comp: '', cinema: null, planLocked: false })
    } else if (n.type === 'shot') {
      /* 分镜节点（即梦式）：选中后吸底生成器显示视频生成 —— 模型 / 画幅 / 时长跟随项目方案；出静帧用节点上的「生成画面」 */
      setGen({ nodeId: n.id, mode: 'video', op: '', label: '分镜视频', hint: '分镜节点：提示词来自本镜描述（可改）；点 ↑ 生成视频（连线图片作为参考图）；出静帧用节点上的「▶ 生成画面」', prompt: n.prompt || n.description || '', aspect: '', model: 'auto', modelKey: '', count: 1, seconds: 5, resolution: '720p', audioKind: 'music', style: '', color: '', comp: '', cinema: null, planLocked: true })
    } else if (n.type === 'text') {
      setGen({ nodeId: n.id, mode: 'text', op: '', label: '文本提示词', hint: '输入提示词后点 ↑ 生成图片；连接图片节点可作为参考图（图生图）', prompt: n.text || '', aspect: '', model: 'auto', modelKey: '', count: 1, seconds: 5, resolution: '720p', audioKind: 'music', style: '', color: '', comp: '', cinema: null, planLocked: false })
    } else {
      setGen(g => ({ ...g, nodeId: null }))
    }
  }
  const closeGen = () => setGen(g => ({ ...g, nodeId: null, mode: 'create', op: '', label: '', hint: '', prompt: '', style: '', color: '', comp: '', cinema: null }))

  /* 目标节点被删除/撤销后，底部生成器自动关闭并清空模式与提示词 */
  useEffect(() => {
    if (!gen.nodeId) return
    if (!(nodes || []).some(n => n.id === gen.nodeId)) closeGen()
  }, [nodes, gen.nodeId])

  const ensurePid = async () => {
    let p = pid
    if (!p && ensureProject) p = await ensureProject()
    return p
  }
  const setJob = (nid, job) => setJobs(j => {
    const n = { ...j }
    if (job) n[nid] = job
    else delete n[nid]
    return n
  })
  const pollTask = async (tid, onProg) => {
    for (let i = 0; i < 900; i++) {
      await sleep(1500)
      try {
        const ts = await get('/api/tasks')
        const tk = (ts || []).find(x => x.id === tid)
        if (!tk) continue
        if (onProg && tk.progress != null) onProg(tk.progress)
        if (tk.status === 'failed') return { status: 'failed', error: tk.error || '任务失败' }
        if (tk.status === 'cancelled') return { status: 'failed', error: '任务已停止' }
        if (tk.status === 'done') return { status: 'done', result: tk.result || {} }
      } catch (e) {}
    }
    return { status: 'failed', error: '任务超时' }
  }

  /* 在源节点右侧新建结果节点并连线 */
  /* 附近空白处放置：优先源节点右侧 → 下方 → 上方 → 左侧 → 向外扩展；带尺寸判定不重叠（同批多结果也会错开） */
  const placedRef = useRef([])
  useEffect(() => { placedRef.current = [] }, [nodes])
  const dimsOf = (type) => type === 'image' ? { w: 360, h: 300 } : type === 'video' ? { w: 380, h: 280 } : type === 'audio' ? { w: 360, h: 120 } : { w: 330, h: 190 }
  const findFreeSpot = (src, w, h) => {
    const s = nodeSize(src)
    const gap = 110
    const rects = (nodes || []).map(n => { const z = nodeSize(n); return { x: n.x, y: n.y, w: z.w, h: z.h } }).concat(placedRef.current || [])
    const overlap = (px, py) => rects.some(r => px < r.x + r.w + 24 && px + w + 24 > r.x && py < r.y + r.h + 24 && py + h + 24 > r.y)
    const cands = [
      { x: src.x + s.w + gap, y: src.y },
      { x: src.x, y: src.y + s.h + 70 },
      { x: src.x, y: src.y - h - 70 },
      { x: src.x - w - gap, y: src.y },
    ]
    for (let ring = 1; ring <= 6; ring++) {
      const dy = ring * (h + 80)
      cands.push({ x: src.x + s.w + gap, y: src.y + dy })
      cands.push({ x: src.x + s.w + gap, y: src.y - dy })
      cands.push({ x: src.x - w - gap, y: src.y + dy })
      cands.push({ x: src.x, y: src.y + s.h + 70 + (ring - 1) * (h + 70) })
    }
    for (const c of cands) { if (!overlap(c.x, c.y)) return { x: Math.round(c.x), y: Math.round(c.y) } }
    let y = src.y
    for (let k = 0; k < 20; k++) { if (!overlap(src.x + s.w + gap, y)) break; y += h + 60 }
    return { x: Math.round(src.x + s.w + gap), y: Math.round(y) }
  }
  const reserveSpot = (pt, w, h) => { placedRef.current = [...(placedRef.current || []), { x: pt.x, y: pt.y, w, h }] }

  const addResultNode = (src, type, url, name, extra) => {
    const nid = 'n' + Date.now() + Math.floor(Math.random() * 1000)
    const dm = dimsOf(type)
    const spot = findFreeSpot(src, dm.w, dm.h)
    reserveSpot(spot, dm.w, dm.h)
    setNodes(ns => [...ns, { id: nid, type, x: spot.x, y: spot.y, url, name, ...((src.planLocked || src.source === 'studio') ? { planLocked: !!src.planLocked, source: src.source || 'studio' } : {}), ...(extra || {}) }])
    setEdges(es => es.some(e => e.from === src.id && e.to === nid) ? es : [...es, { id: 'e_' + src.id + '_' + nid, from: src.id, to: nid }])
    return nid
  }

  const runFlow = async (node, label, submit, pick) => {
    try {
      setJob(node.id, { label, state: 'running', progress: 5 })
      const tid = await submit()
      let res = null
      const r = await pollTask(tid, (p) => setJob(node.id, { label, state: 'running', progress: p }))
      if (r.status !== 'done') {
        setJob(node.id, { label, state: 'error', error: r.error })
        flashTip(label + '失败：' + r.error)
        return null
      }
      try {
        res = await pick(r.result || {})
        setJob(node.id, null)
        flashTip(label + '完成，已生成新节点')
        return res
      } catch (e) {
        setJob(node.id, { label, state: 'error', error: e.message || String(e) })
        flashTip(label + '失败：' + (e.message || e))
      }
    } catch (e) {
      setJob(node.id, { label, state: 'error', error: e.message || String(e) })
      flashTip(label + '提交失败：' + (e.message || e))
    }
    return null
  }

  /* 图像工具：upscale 超清 / cutout 抠图 / outpaint 扩图 / angles 多角度 / layers 图层分离 → 结果落新节点 */
  const runOp = async (n, op, extra) => {
    if (!n) return
    if (jobs[n.id] && jobs[n.id].state === 'running') { flashTip('该节点已有任务在进行中'); return }
    if (!n.url) { flashTip('该节点还没有图片'); return }
    const label = (extra && extra.label) || OP_LABEL[op] || '图像处理'
    await runFlow(n, label,
      async () => {
        const projectId = await ensurePid()
        const r = await post('/api/canvas/op', {
          op, project_id: projectId, image: n.url,
          prompt: (extra && extra.prompt) || '', aspect: (extra && extra.aspect) || '', wid: (extra && extra.wid) || '',
          mask: (extra && extra.mask) || '',
        })
        return r.task_id
      },
      async (res) => {
        const arr = res.assets || []
        const a = (op === 'layers' ? arr.find(x => x.role === 'fg') : null) || arr.find(x => (x.kind || 'image') === 'image') || arr[0]
        if (!a || !a.url) throw new Error('任务完成但没有返回图片')
        addResultNode(n, 'image', a.url, label + '.png')
        if (op === 'layers') {
          const mk = arr.find(x => x.role === 'mask')
          if (mk && mk.url) {
            const sz = nodeSize(n)
            const mid = 'n' + Date.now() + Math.floor(Math.random() * 1000)
            setNodes(ns => [...ns, { id: mid, type: 'image', x: Math.round(n.x + sz.w + 72), y: Math.round(n.y + sz.h + 56), url: mk.url, name: '前景蒙版.png' }])
            setEdges(es => es.some(e => e.from === n.id && e.to === mid) ? es : [...es, { id: 'e_' + n.id + '_' + mid, from: n.id, to: mid }])
          }
        }
        return a
      })
  }

  /* 拼接提示词前缀：Cinema Kit（相机/镜头/焦段/光圈/配色/风格）+ 风格卡 + 配色卡 + 构图卡 */
  const composePrompt = (g, base) => {
    const pre = []
    const push = (p) => { if (p && !pre.includes(p)) pre.push(p) }
    if (g.cinema) cinemaTokens(g.cinema).split('，').forEach(push)
    const pick = (arr, label) => { const x = (arr || []).find(i => i.label === label); return x ? x.p : '' }
    push(pick(STYLE_LIST, g.style))
    push(pick(COLOR_LIST, g.color))
    push(pick(COMP_LIST, g.comp))
    return [...pre, String(base || '').trim()].filter(Boolean).join('，')
  }

  /* ---------- 工具激活：只切换生成器模式与提示词，不新建节点 ---------- */
  const activateTool = (src, key, extra) => {
    const def = TOOL_DEFS[key]
    if (!def) return
    if (!src || !src.url) { flashTip('请先选择一张有画面的图片节点'); return }
    if (jobs[src.id] && jobs[src.id].state === 'running') { flashTip('该节点已有任务在进行中'); return }
    if (setSelNode) setSelNode(src.id)
    setEditFor(null)
    setGen(g => ({
      ...g, nodeId: src.id, mode: key, op: def.op, label: (extra && extra.label) || def.label,
      hint: (extra && extra.hint) || '',
      prompt: (extra && extra.prompt !== undefined) ? extra.prompt : (def.prompt || ''),
      aspect: (extra && extra.aspect) || def.aspect || '',
      model: (extra && extra.model) || 'auto', modelKey: '', count: 1,
    }))
  }

  /* ---------- 图片生成：空节点直接回填；已有画面的节点生成新版本（右侧新节点，保留原图） ---------- */
  const runImageInto = async (target, g) => {
    if (jobs[target.id] && jobs[target.id].state === 'running') { flashTip('该节点已有任务在进行中'); return }
    const prompt = String(g.prompt || '').trim()
    /* 连线生效：上游文本 / 主体名拼进提示词，上游图片 / 角色节点作为参考图（先看旧节点自身参考） */
    const inp = getInputs(target.id)
    const fullPrompt = composePrompt(g, prompt || inp.prompt)
    const refs = []
    if (target.url) refs.push(target.url)
    inp.imgs.slice(-2).forEach(u => { if (u.url && !refs.includes(u.url)) refs.push(u.url) })
    if (!fullPrompt && !refs.length) { flashTip('请输入提示词，或连接文本 / 图片 / 角色节点'); return }
    const label = g.label || '图片生成'
    const count = Math.max(1, Math.min(4, Number(g.count || 1)))
    const isEmpty = !target.url
    try {
      setJob(target.id, { label, state: 'running', progress: 5 })
      const projectId = await ensurePid()
      const durls = []
      for (const u of refs.slice(0, 3)) durls.push(await toDataURL(u))
      let aspect = g.aspect || '', mp = 1
      if (!aspect && durls.length) { const a = await getAspect(durls[0]); aspect = a.aspect; mp = a.mp }
      if (!aspect) aspect = '1:1'
      const urls = []
      for (let i = 0; i < count; i++) {
        const body = { project_id: projectId, prompt: fullPrompt || '在参考图基础上自然延展画面，保持主体一致', images: durls.length ? durls : undefined, aspect, mp }
        const mk = String(g.modelKey || '')
        if (mk.startsWith('local:')) { body.mode = 'local'; body.local_model = mk.slice(6) }
        else if (mk.startsWith('api:')) {
          const rest = mk.slice(4); const i = rest.indexOf('|')
          body.mode = 'api'; body.provider_id = i >= 0 ? rest.slice(0, i) : rest; body.model = i >= 0 ? rest.slice(i + 1) : ''
        } else if (g.model && g.model !== 'auto') body.mode = g.model
        const r = await post('/api/images/generate', body)
        const pr = await pollTask(r.task_id, (p) => setJob(target.id, { label: label + (count > 1 ? ` ${i + 1}/${count}` : ''), state: 'running', progress: p }))
        if (pr.status !== 'done') throw new Error(pr.error || '生成失败')
        const res = pr.result || {}
        let url = ''
        try {
          const as = await get('/api/assets' + (projectId ? '?project_id=' + projectId : ''))
          const a2 = (as || []).find(x => x.id === res.asset_id)
          if (a2 && a2.url) url = a2.url
        } catch (e) {}
        if (!url && res.path) url = '/media/' + res.path
        if (!url) throw new Error('未获取到生成结果')
        urls.push(url)
      }
      setNodes(ns => ns.map(x => x.id === target.id ? { ...x, lastPrompt: prompt, lastAspect: aspect, lastModel: (g.modelKey || g.model || 'auto'), lastCount: count, lastStyle: g.style || '', lastColor: g.color || '', lastComp: g.comp || '', cinema: g.cinema || null } : x))
      if (isEmpty) {
        setNodes(ns => ns.map(x => x.id === target.id ? { ...x, url: urls[0], name: (x.name && x.name !== '图片') ? x.name : (prompt ? prompt.slice(0, 18) : '生成图片') } : x))
        urls.slice(1).forEach(u => addResultNode(target, 'image', u, label))
      } else {
        urls.forEach(u => addResultNode(target, 'image', u, label + '.png'))
      }
      setJob(target.id, null)
      flashTip('生成完成' + (isEmpty ? '，已回填到当前节点' : '，已生成新节点'))
    } catch (e) {
      setJob(target.id, { label, state: 'error', error: e.message || String(e) })
      flashTip(label + '失败：' + (e.message || e))
    }
  }

  /* ---------- 吸底生成器「生成」按钮：按节点类型与模式分派；结束后自动收起生成器并取消选中 ---------- */
  const generate = async () => {
    const g = gen
    const node = nodes.find(n => n.id === g.nodeId)
    if (!node) { flashTip('请先选择一个节点'); return }
    if (jobs[node.id] && jobs[node.id].state === 'running') { flashTip('该节点已有任务在进行中'); return }
    const finish = () => { closeGen(); if (setSelNode) setSelNode(null) }
    if (node.type === 'image') {
      const opModes = { panorama: 'outpaint', outpaint: 'outpaint', upscale: 'upscale', cutout: 'cutout', angles: 'angles', layers: 'layers' }
      if (opModes[g.mode]) {
        if (!node.url) { flashTip('该节点还没有图片，先生成一张'); return }
        const def = TOOL_DEFS[g.mode]
        if (g.mode === 'angles' && !String(g.prompt || '').trim()) { flashTip('请输入提示词'); return }
        await runOp(node, def.op, { prompt: composePrompt(g, g.prompt), aspect: def.aspect || g.aspect, label: g.label || def.label })
        finish()
        return
      }
      await runImageInto(node, g)
      finish()
      return
    }
    if (node.type === 'video') {
      await runMediaGen(node, 'video', { prompt: g.prompt, seconds: g.seconds, modelKey: g.modelKey, aspect: g.aspect, resolution: g.resolution, planLocked: g.planLocked })
      finish()
      return
    }
    if (node.type === 'audio') {
      await runMediaGen(node, g.audioKind || 'music', { prompt: g.prompt, seconds: g.seconds })
      finish()
      return
    }
    if (node.type === 'shot') {
      /* 分镜节点吸底生成器（即梦式）：按视频节点生成（提示词取生成器里可编辑的 prompt；参考图来自上游连线） */
      await runMediaGen(node, 'video', { prompt: g.prompt, seconds: g.seconds, modelKey: g.modelKey, aspect: g.aspect, resolution: g.resolution, planLocked: true })
      finish()
      return
    }
    if (node.type === 'text') {
      const p = String(g.prompt || '').trim()
      if (!p) { flashTip('请输入提示词'); return }
      setNodes(ns => ns.map(x => x.id === node.id ? { ...x, text: p } : x))
      const inp = getInputs(node.id)
      const refUrl = inp.refNode ? inp.refNode.url : ''
      finish()
      await doGenerate({ prompt: p, refUrl, placeX: node.x + 330, placeY: node.y, linkFrom: node.id, note: refUrl ? '上游图片作参考' : '' })
      if (setSelNode) setSelNode(null)
      return
    }
    flashTip('该节点类型暂不支持直接生成')
  }

  /* 宫格切分：客户端切图 → 逐张上传 → 在右侧成网格生成新节点（连线源节点） */
  const gridSplit = async (n, rows, cols) => {
    if (!n || !n.url) { flashTip('该节点还没有图片'); return }
    try {
      flashTip('正在切分…')
      const out = await splitImageToDataUrls(n.url, rows, cols)
      const sz = nodeSize(n)
      const baseX = n.x + sz.w + 110, baseY = n.y
      const add = [], eadd = []
      let k = 0
      for (const item of out) {
        let url = item.data
        try { const r = await post('/api/uploads/image', { data: item.data, name: 'split_' + item.idx + '.png' }); if (r && r.url) url = r.url } catch (e) {}
        const nid = 'n' + Date.now() + k + Math.floor(Math.random() * 1000)
        add.push({ id: nid, type: 'image', x: Math.round(baseX + (k % cols) * 384), y: Math.round(baseY + Math.floor(k / cols) * 384), url, name: (n.name || '图片') + ' · 切分 ' + item.idx })
        eadd.push({ id: 'e_' + n.id + '_' + nid, from: n.id, to: nid })
        k++
      }
      setNodes(ns => [...ns, ...add])
      setEdges(es => [...es, ...eadd])
      flashTip('已切分为 ' + out.length + ' 个图片节点')
    } catch (e) { flashTip('宫格切分失败：' + (e.message || e)) }
  }

  /* 智能多尺寸：按 1:1 / 16:9 / 9:16 依次扩图，结果成一排新节点 */
  const multiSize = async (n) => {
    if (!n || !n.url) { flashTip('该节点还没有图片'); return }
    if (jobs[n.id] && jobs[n.id].state === 'running') { flashTip('该节点已有任务在进行中'); return }
    const aspects = ['1:1', '16:9', '9:16']
    try {
      setJob(n.id, { label: '智能多尺寸', state: 'running', progress: 5 })
      const projectId = await ensurePid()
      const sz = nodeSize(n)
      const baseX = n.x + sz.w + 110, baseY = n.y
      const urls = []
      for (let i = 0; i < aspects.length; i++) {
        const aspect = aspects[i]
        setJob(n.id, { label: '智能多尺寸 ' + (i + 1) + '/3 · ' + aspect, state: 'running', progress: Math.round((i / 3) * 80 + 5) })
        const r = await post('/api/canvas/op', { op: 'outpaint', project_id: projectId, image: n.url, prompt: '自然扩展画幅并补全周围场景，主体保持原样，构图完整，光影与质感一致。', aspect })
        const pr = await pollTask(r.task_id, (p) => setJob(n.id, { label: '智能多尺寸 ' + (i + 1) + '/3 · ' + aspect, state: 'running', progress: Math.max(5, Math.round((i / 3 + (p || 0) / 300) * 100)) }))
        if (pr.status !== 'done') throw new Error(pr.error || '生成失败')
        const arr = (pr.result || {}).assets || []
        const a = arr.find(x => (x.kind || 'image') === 'image') || arr[0]
        if (!a || !a.url) throw new Error('任务完成但没有返回图片')
        urls.push({ aspect, url: a.url })
      }
      const add = [], eadd = []
      urls.forEach((u, i) => {
        const nid = 'n' + Date.now() + i + Math.floor(Math.random() * 1000)
        add.push({ id: nid, type: 'image', x: Math.round(baseX + i * 384), y: Math.round(baseY), url: u.url, name: (n.name || '图片') + ' · ' + u.aspect })
        eadd.push({ id: 'e_' + n.id + '_' + nid, from: n.id, to: nid })
      })
      setNodes(ns => [...ns, ...add])
      setEdges(es => [...es, ...eadd])
      setJob(n.id, null)
      flashTip('已生成 3 个尺寸版本（1:1 / 16:9 / 9:16）')
    } catch (e) {
      setJob(n.id, { label: '智能多尺寸', state: 'error', error: e.message || String(e) })
      flashTip('智能多尺寸失败：' + (e.message || e))
    }
  }

  const openOpDialog = (n, op) => {
    setEditFor(null)
    setOpFor({ node: n, op })
    setOpPrompt('')
    setOpAspect('16:9')
  }
  const runOpDialog = async () => {
    if (!opFor) return
    const { node, op } = opFor
    const extra = { prompt: opPrompt.trim(), aspect: op === 'outpaint' ? opAspect : '' }
    setOpFor(null)
    await runOp(node, op, extra)
  }

  /* 视频 / 音频节点：走本机工作流（pika-h3-flex-t2v / fl2va、ACE-Step 配乐、Stable Audio 音效） */
  const runMediaGen = async (n, kind, extra) => {
    if (!n) return
    if (jobs[n.id] && jobs[n.id].state === 'running') { flashTip('该节点已有任务在进行中'); return }
    const inp = getInputs(n.id)
    const ex = extra || {}
    const label = kind === 'video' ? '生成视频' : (kind === 'sfx' ? '生成音效' : '生成配乐')
    const imgUrls = []
    const addImg = (u) => { if (u && !imgUrls.includes(u)) imgUrls.push(u) }
    if (n.type === 'image' && n.url) addImg(n.url)
    if (n.type === 'shot' && n.thumb) addImg(n.thumb)
    if (n.type === 'video' && n.url) addImg(n.url)
    inp.imgs.forEach(x => { if (x.url) addImg(x.url) })
    const prompt = (ex.prompt || n.text || (n.type === 'shot' ? (n.prompt || n.description) : '') || inp.prompt || (n.type === 'subject' ? n.name : '') || '').trim()
    const widSet = ex.wid || ''
    if (kind === 'video') {
      if (!prompt && !imgUrls.length) { flashTip('请先连接文本节点或添加图片'); return }
      /* 来自项目 / 短剧工作室的节点（planLocked）：生成参数跟随项目创作方案；自由画布节点可选任意模型 */
      const locked = !!(ex.planLocked || n.planLocked || n.source === 'studio' || n.type === 'shot' || n.type === 'script')
      let plan = null
      if (locked) {
        try {
          let planPid = pid
          if (!planPid && ensureProject) planPid = await ensureProject()
          if (planPid) plan = await get('/api/projects/' + encodeURIComponent(planPid) + '/plan')
        } catch (e) {}
      }
      const seconds = Number(ex.seconds || 5)
      const aspect = (locked && plan && plan.aspect) ? plan.aspect : (ex.aspect || n.lastAspect || '16:9')
      const resolution = ex.resolution || '720p'
      const mk = String(ex.modelKey != null ? (ex.modelKey || '') : (gen.nodeId === n.id ? (gen.modelKey || '') : ''))
      let apiPid = '', apiModel = '', wid = ''
      if (locked) {
        const pw = String((plan && plan.videoModel) || widSet || '')
        if (pw.startsWith('api:')) { const r0 = pw.slice(4); const i0 = r0.indexOf('|'); apiPid = i0 >= 0 ? r0.slice(0, i0) : r0; apiModel = i0 >= 0 ? r0.slice(i0 + 1) : '' }
        else wid = pw
      } else if (mk.startsWith('wf:')) wid = mk.slice(3)
      else if (mk.startsWith('api:')) { const r0 = mk.slice(4); const i0 = r0.indexOf('|'); apiPid = i0 >= 0 ? r0.slice(0, i0) : r0; apiModel = i0 >= 0 ? r0.slice(i0 + 1) : '' }
      if (apiPid && apiModel) {
        const params = { project_id: await ensurePid(), prompt: prompt || '镜头自然推进，电影质感，画面稳定', provider_id: apiPid, model: apiModel, duration: seconds, ratio: aspect, resolution, seconds }
        if (imgUrls.length) params.images = imgUrls.slice(0, 4)
        setNodes(ns => ns.map(x => x.id === n.id ? { ...x, lastPrompt: prompt, lastSeconds: seconds, lastModel: mk || ('api:' + apiPid + '|' + apiModel), lastAspect: aspect, lastResolution: resolution } : x))
        await runFlow(n, label,
          async () => (await post('/api/videos/generate', params)).task_id,
          async (res) => {
            const arr = res.assets || []
            const a = arr.find(x => x.kind === 'video') || arr[0]
            if (!a || !a.url) throw new Error('任务完成但没有返回视频')
            addResultNode(n, 'video', a.url, label + '.mp4')
            return a
          })
        return
      }
      const effWid = wid || widSet || (imgUrls.length ? 'pika-h3-flex-fl2va' : 'pika-h3-flex-t2v')
      const params = { project_id: await ensurePid(), prompt: prompt || '镜头自然推进，电影质感，画面稳定', seconds, aspect }
      if (imgUrls.length) params.images = imgUrls.slice(0, 2)
      setNodes(ns => ns.map(x => x.id === n.id ? { ...x, lastPrompt: prompt, lastSeconds: seconds, lastModel: locked ? ('wf:' + effWid) : (mk || 'auto'), lastAspect: aspect, lastResolution: resolution } : x))
      await runFlow(n, label,
        async () => (await post('/api/workflows/' + effWid + '/run', params)).task_id,
        async (res) => {
          const arr = res.assets || []
          const a = arr.find(x => x.kind === 'video') || arr[0]
          if (!a || !a.url) throw new Error('任务完成但没有返回视频')
          addResultNode(n, 'video', a.url, label + '.mp4')
          return a
        })
      return
    }
    if (!prompt) { flashTip('请先连接文本节点或在文本节点里输入描述'); return }
    const wid = widSet || (kind === 'sfx' ? 'cinecore-a03-sa3-sfx' : 'cinecore-a02-acestep15')
    const params = { project_id: await ensurePid(), prompt, seconds: Number(ex.seconds || (kind === 'sfx' ? 8 : 30)) }
    setNodes(ns => ns.map(x => x.id === n.id ? { ...x, lastPrompt: prompt, lastSeconds: Number(ex.seconds || (kind === 'sfx' ? 8 : 30)), lastAudioKind: kind } : x))
    await runFlow(n, label,
      async () => (await post('/api/workflows/' + wid + '/run', params)).task_id,
      async (res) => {
        const arr = res.assets || []
        const a = arr.find(x => x.kind === 'audio') || arr[0]
        if (!a || !a.url) throw new Error('任务完成但没有返回音频')
        addResultNode(n, 'audio', a.url, label + '.mp3')
        return a
      })
  }

  /* ---------- 视频节点拼接导出（服务端 ffmpeg 统一 1280x720@24fps 后拼接） ---------- */
  const runConcat = async (videos) => {
    if (!videos || videos.length < 1) { flashTip('至少需要 1 个有画面的视频节点'); return }
    if (jobs.__concat__ && jobs.__concat__.state === 'running') { flashTip('正在拼接中，请稍等…'); return }
    const label = '拼接导出视频'
    try {
      setJob('__concat__', { label, state: 'running', progress: 5 })
      const projectId = await ensurePid()
      const r = await post('/api/canvas/concat', { project_id: projectId, videos })
      const pr = await pollTask(r.task_id, (p) => setJob('__concat__', { label, state: 'running', progress: p }))
      if (pr.status !== 'done') {
        setJob('__concat__', { label, state: 'error', error: pr.error })
        flashTip(label + '失败：' + pr.error)
        return
      }
      const arr = (pr.result || {}).assets || []
      const a = arr.find(x => x.kind === 'video') || arr[0]
      setJob('__concat__', null)
      if (a && a.url) {
        const maxX = Math.max(0, ...nodes.map(n => n.x + nodeSize(n).w))
        const nid = 'n' + Date.now() + Math.floor(Math.random() * 1000)
        setNodes(ns => [...ns, { id: nid, type: 'video', x: Math.round(maxX + 90), y: 120, url: a.url, name: '拼接成片.mp4' }])
        setSelNode(nid)
        flashTip('拼接完成，已生成新视频节点（共 ' + videos.length + ' 段）')
      } else flashTip('拼接完成但未返回视频')
    } catch (e) {
      setJob('__concat__', { label, state: 'error', error: e.message || String(e) })
      flashTip(label + '提交失败：' + (e.message || e))
    }
  }

  /* ---------- 原有：文生图 / 智能改图 / 分镜出图 / 剧本拆镜 ---------- */
  const openEdit = (n) => {
    const inp = getInputs(n.id)
    setEditPrompt(inp.prompt || '')
    setEditFor(n)
  }

  const doGenerate = async (opts) => {
    if (genBusy) return
    const { prompt, refUrl, placeX, placeY, linkFrom, note } = opts
    setGenBusy(true)
    flashTip('已提交生成任务，生成中…')
    let doneUrl = '', failed = ''
    try {
      let projectId = pid
      if (!projectId && ensureProject) projectId = await ensureProject()
      const body = { project_id: projectId, prompt }
      if (refUrl) {
        const durl = await toDataURL(refUrl)
        const { aspect, mp } = await getAspect(durl)
        body.images = [durl]; body.aspect = aspect; body.mp = mp
      } else { body.aspect = '1:1'; body.mp = 1 }
      const r = await post('/api/images/generate', body)
      const tid = r.task_id
      if (linkFrom) setJob(linkFrom, { label: refUrl ? '智能改图' : '文生图', state: 'running', progress: 10 })
      for (let i = 0; i < 160; i++) {
        await new Promise(ok => setTimeout(ok, 1500))
        try {
          const ts = await get('/api/tasks')
          const tk = (ts || []).find(x => x.id === tid)
          if (!tk) continue
          if (tk.status === 'failed') { failed = tk.error || '未知错误'; break }
          if (tk.status === 'done') {
            const res = tk.result || {}
            try {
              const as = await get('/api/assets' + (projectId ? '?project_id=' + projectId : ''))
              const a2 = (as || []).find(x => x.id === res.asset_id)
              if (a2 && a2.url) doneUrl = a2.url
            } catch (e) {}
            break
          }
        } catch (e) {}
      }
      if (doneUrl) {
        const nid = 'n' + Date.now() + Math.floor(Math.random() * 1000)
        setNodes(ns => [...ns, { id: nid, type: 'image', x: Math.round(placeX), y: Math.round(placeY), url: doneUrl, name: refUrl ? '智能改图' : '文生图' }])
        if (linkFrom) setEdges(es => [...es, { id: 'e' + Date.now() + Math.floor(Math.random() * 1000), from: linkFrom, to: nid }])
        setSelNode(nid)
        if (linkFrom) setJob(linkFrom, null)
        flashTip('生成完成，已创建新节点' + (note ? '（' + note + '）' : ''))
      } else {
        if (linkFrom) setJob(linkFrom, { label: refUrl ? '智能改图' : '文生图', state: 'error', error: failed || '未获取到生成结果' })
        flashTip(failed ? '生成失败：' + failed : '未获取到生成结果，请查看任务列表')
      }
    } catch (e) { flashTip('提交失败：' + e.message) }
    setGenBusy(false)
  }

  const runEdit = async () => {
    const prompt = editPrompt.trim()
    if (!prompt || genBusy || !editFor) return
    const target = editFor
    const inp = getInputs(target.id)
    const refNode = inp.refNode || target
    const notes = []
    if (inp.refNode) notes.push('上游图片作参考')
    if (inp.prompt) notes.push('连线文本')
    if (inp.subs.length) notes.push('主体 ' + inp.subs.map(s => s.name).filter(Boolean).join('、'))
    setEditFor(null); setEditPrompt('')
    await doGenerate({ prompt, refUrl: refNode.url, placeX: target.x + 236, placeY: target.y, linkFrom: target.id, note: notes.join(' · ') })
  }

  const runFromNode = async (n) => {
    if (genBusy) return
    const inp = getInputs(n.id)
    if (n.type === 'text') {
      const p = (n.text || '').trim()
      if (!p) return flashTip('请先在文本节点里输入提示词')
      const refUrl = inp.refNode ? inp.refNode.url : ''
      const note = inp.refNode ? '上游图片作参考' : ''
      await doGenerate({ prompt: p, refUrl, placeX: n.x + 330, placeY: n.y, linkFrom: n.id, note })
    } else if (n.type === 'image' && n.url) {
      activateTool(n, 'edit')
      return flashTip('已切换到下方智能改图，输入修改描述后点 ↑ 生成')
    }
  }

  const runScriptGen = async (n) => {
    if (genBusy) return
    setGenBusy(true)
    flashTip('正在拆解分镜…')
    try {
      let projectId = pid
      if (!projectId && ensureProject) projectId = await ensureProject()
      const r = await post('/api/projects/' + projectId + '/storyboard/generate', { script_id: n.scriptId })
      const list = (r && r.shots) || []
      if (list.length) {
        const sz = nodeSize(n)
        const baseX = Math.round(n.x + sz.w + 70), baseY = Math.round(n.y - 20)
        const add = list.map((s, i) => impShot(s, baseX + (i % 3) * 250, baseY + Math.floor(i / 3) * 300))
        mergeIntoCanvas(add)
        setEdges(es => {
          const out = [...es]
          list.forEach(s => {
            const to = 'nh_' + s.id
            if (!out.some(e => e.from === n.id && e.to === to)) out.push({ id: 'e_' + n.id + '_' + to, from: n.id, to })
          })
          return out
        })
        flashTip('已生成 ' + list.length + ' 个分镜并排入画布')
      } else flashTip('没有生成新的分镜')
    } catch (e) { flashTip('生成分镜失败：' + e.message) }
    setGenBusy(false)
  }

  const runShotGen = async (n) => {
    if (genBusy) return
    setGenBusy(true)
    flashTip('已提交分镜出图任务，生成中…')
    let doneUrl = '', failed = ''
    try {
      let projectId = pid
      if (!projectId && ensureProject) projectId = await ensureProject()
      /* 连线生效：上游图片 / 角色节点 → 参考图；上游文本 / 角色名 → 拼进本镜提示词 */
      const inp = getInputs(n.id)
      const body = {}
      const extra = String(inp.prompt || '').trim()
      if (extra) body.prompt = [String(n.prompt || n.description || '').trim(), extra].filter(Boolean).join('，')
      const refImgs = (inp.imgs || []).slice(0, 3)
      if (refImgs.length) {
        const durls = []
        for (const im of refImgs) {
          try { const u = im.url || im.thumb; if (u) durls.push(await toDataURL(u)) } catch (e) {}
        }
        if (durls.length) body.images = durls
      }
      if (extra || body.images) flashTip('已提交分镜出图任务（连线引用：' + [extra ? '连线提示词' : '', body.images ? body.images.length + ' 张参考图' : ''].filter(Boolean).join(' + ') + '），生成中…')
      const r = await post('/api/shots/' + n.shotId + '/generate', body)
      const tid = r.task_id
      for (let i = 0; i < 180; i++) {
        await new Promise(ok => setTimeout(ok, 1500))
        try {
          const ts = await get('/api/tasks')
          const tk = (ts || []).find(x => x.id === tid)
          if (!tk) continue
          if (tk.status === 'failed') { failed = tk.error || '未知错误'; break }
          if (tk.status === 'done') {
            const res = tk.result || {}
            try {
              const as = await get('/api/assets' + (projectId ? '?project_id=' + projectId : ''))
              const a2 = (as || []).find(x => x.id === res.asset_id)
              if (a2 && a2.url) doneUrl = a2.url
            } catch (e) {}
            if (res.asset_id) setNodes(ns => ns.map(x => x.id === n.id ? { ...x, assetId: res.asset_id, thumb: doneUrl || x.thumb } : x))
            break
          }
        } catch (e) {}
      }
      if (doneUrl) {
        const imgId = 'ni_' + n.shotId
        const spot = findFreeSpot(n, 360, 300)
        reserveSpot(spot, 360, 300)
        setNodes(ns => {
          const ix = ns.findIndex(x => x.id === imgId)
          if (ix >= 0) return ns.map(x => x.id === imgId ? { ...x, url: doneUrl, thumb: doneUrl } : x)
          return [...ns, { id: imgId, type: 'image', x: spot.x, y: spot.y, url: doneUrl, name: (n.title || '镜头') + ' 画面', planLocked: true, source: 'studio' }]
        })
        setEdges(es => es.some(e => e.from === n.id && e.to === imgId) ? es : [...es, { id: 'e_' + n.id + '_' + imgId, from: n.id, to: imgId }])
        flashTip('分镜画面已生成，并同步回分镜台')
      } else flashTip(failed ? '生成失败：' + failed : '未获取到生成结果，请查看任务列表')
    } catch (e) { flashTip('提交失败：' + e.message) }
    setGenBusy(false)
  }

  return {
    editFor, setEditFor, editPrompt, setEditPrompt, genBusy, openEdit, doGenerate, runEdit, runFromNode, runScriptGen, runShotGen,
    jobs, runOp, openOpDialog, runOpDialog, runMediaGen, runConcat, opFor, setOpFor, opPrompt, setOpPrompt, opAspect, setOpAspect, clearJob: (nid) => setJob(nid, null),
    gen, setGen, resetGenFor, closeGen, activateTool, generate, gridSplit, multiSize,
  }
}
