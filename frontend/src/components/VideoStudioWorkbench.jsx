import React, { useEffect, useMemo, useRef, useState } from 'react'
import { get, post } from '../api.js'
import { uiAlert, uiPrompt } from '../ui.js'
import '../videoStudio.css'

const ASPECT_CN = { '16:9': '16:9 横屏', '9:16': '9:16 竖屏', '1:1': '1:1 方形', '4:3': '4:3 横屏', '3:4': '3:4 竖屏', '21:9': '21:9 宽屏' }
const HEAD_CN = {
  subject_definitions: '主体定义', summary: '摘要', retention_analysis: '保留分析', detailed_description: '镜头描述',
  integrated_multimodal_description: '画面描述', overall_soundscape: '环境声音', non_diegetic_music: '背景音乐',
}
const SLOT_META = {
  images: { cn: '图', ic: '🖼' }, audios: { cn: '音', ic: '♪' }, videos: { cn: '视', ic: '▶' },
}
const TOKEN_RE = /(<(?:Picture|Image|Audio|Video|Subject|Speaker|Shot)\s+\d+>|<d>[\s\S]*?<\/d>|<scenetrans>|<!--[\s\S]*?-->|\b(?:subject_definitions|summary|retention_analysis|detailed_description|integrated_multimodal_description|overall_soundscape|non_diegetic_music)\s*:)/gi
const randSeed = () => Math.floor(Math.random() * 2147483646) + 1

const dimsOf = (ratio, mp, multiple) => {
  const p = String(ratio || '16:9').split(':').map(Number)
  const a = p[0] || 16, b = p[1] || 9
  const area = Number(mp || 0) * 1024 * 1024
  const m = Number(multiple) || 32
  if (!area) return [0, 0]
  let w = Math.sqrt(area * a / b), h = Math.sqrt(area * b / a)
  w = Math.max(m, Math.round(w / m) * m)
  h = Math.max(m, Math.round(h / m) * m)
  return [w, h]
}
const fmtMp = (v) => {
  const n = Number(v)
  return isFinite(n) ? String(Math.round(n * 100) / 100) : String(v ?? '')
}
const fmtModel = (it) => {
  if (!it) return ''
  const st = it.structure === 'full' ? '● ' : it.structure === 'pruned' ? '◆ ' : ''
  const gb = Number.isFinite(Number(it.gb)) ? Number(it.gb).toFixed(1) + 'G · ' : ''
  const q = it.quant ? String(it.quant).toUpperCase() + ' · ' : ''
  const base = String(it.base || it.name || '').replace(/\.(safetensors|gguf|pth)$/i, '').replaceAll('_', ' ')
  const s = q && base.toLowerCase().includes(String(it.quant).toLowerCase()) ? base : q + base
  return st + gb + (s.length > 46 ? s.slice(0, 44) + '…' : s)
}
const baseName = (n) => String(n || '').split('/').pop().replace(/\.(safetensors|gguf|pth)$/i, '').replaceAll('_', ' ')
const choiceList = (choices) => (choices || []).map(c => (Array.isArray(c) ? { value: String(c[0]), label: String(c[1]) } : { value: String(c), label: String(c) }))

const aspectKeysOf = (wf) => Object.keys(wf.aspectMap || {})

function buildDefaults(wf) {
  const res = wf.resolution || {}
  const aspects = aspectKeysOf(wf)
  const ratio = aspects.includes('16:9') ? '16:9' : (aspects[0] || '')
  let dur = wf.durationDefault
  if (dur == null && wf.durationMin != null) {
    const lo = Number(wf.durationMin), hi = Number(wf.durationMax || wf.durationMin)
    dur = Math.min(Math.max(5, lo), hi)
  }
  if (dur != null && wf.durationMin != null) {
    const lo = Number(wf.durationMin), hi = Number(wf.durationMax || wf.durationMin)
    dur = Math.min(Math.max(Number(dur), lo), hi)
  }
  const tiers = res.tiers || []
  let mp = ''
  if (res.supported && tiers.length) {
    if (res.megapixels != null) mp = String(res.megapixels)
    else if (tiers.includes(0.98)) mp = '0.98'
    else mp = String(tiers[Math.floor(tiers.length / 2)])
  }
  const p = {
    unetFile: '', clipFile: '', ratio, resolution: mp, duration: dur != null ? String(dur) : '',
    seedMode: '固定', seed: String(randSeed()), upscale: '', audioMode: 'native',
  }
  const chain = res.chain
  if (chain) {
    const key = chain.kind === 'scale' ? 'finalScale' : 'lowresScale'
    p[key] = String(chain.value ?? chain.default ?? (chain.choices || [])[0] ?? '')
  }
  for (const ex of res.extras || []) {
    if (ex.param) p[ex.param] = String(ex.value ?? ex.default ?? '')
  }
  return p
}

function makeSlots(wf) {
  const s = wf.slots || {}
  return {
    images: Array(s.images || 0).fill(null),
    audios: Array(s.audios || 0).fill(null),
    videos: Array(s.videos || 0).fill(null),
  }
}

/* 视频工坊工作台：按当前工作流适配参考素材槽位 / 模型 / 编码器 / 时长 / 画幅 / 分辨率 / 二采低清 / 种子 */
export default function VideoStudioWorkbench({ wf, workflows, gpu, upscaleCap, onSwitch, onBack, now }) {
  const res = wf.resolution || {}
  const [params, setParams] = useState(() => buildDefaults(wf))
  const [slots, setSlots] = useState(() => makeSlots(wf))
  const [prompt, setPrompt] = useState('')
  const [promptCn, setPromptCn] = useState('')
  const [cnFor, setCnFor] = useState('')
  const [lang, setLang] = useState('en')
  const [view, setView] = useState('preview') // preview(模式/引用可视化) | raw(原文)
  const [issues, setIssues] = useState(null)
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')
  const [busyRun, setBusyRun] = useState(false)
  const [activeTid, setActiveTid] = useState('')
  const [fixBusy, setFixBusy] = useState('')
  const [checkBusy, setCheckBusy] = useState(false)
  const [cnBusy, setCnBusy] = useState(false)
  const [uploadBusy, setUploadBusy] = useState('')
  const [keepNo, setKeepNo] = useState(true)
  const [toolsOpen, setToolsOpen] = useState(false)
  const [pickKind, setPickKind] = useState('')
  const [pickItems, setPickItems] = useState([])
  const [pickBusy, setPickBusy] = useState(false)
  const [tasks, setTasks] = useState([])
  const fileRef = useRef(null)
  const taRef = useRef(null)
  const pendingRef = useRef({ kind: 'images', idx: 0 })

  const aspects = aspectKeysOf(wf)
  const models = wf.models || []
  const encoders = wf.encoders || []
  const tiers = res.tiers || []
  const resSupported = !!res.supported && tiers.length > 0
  const chain = res.chain || null
  const chainKey = chain ? (chain.kind === 'scale' ? 'finalScale' : 'lowresScale') : ''
  const extras = res.extras || []
  const c = {
    images: slots.images.filter(Boolean).length,
    audios: slots.audios.filter(Boolean).length,
    videos: slots.videos.filter(Boolean).length,
  }
  const countsObj = () => ({ images: slots.images.filter(Boolean).length, audios: slots.audios.filter(Boolean).length, videos: slots.videos.filter(Boolean).length })

  /* ---- 模型 / 编码器选项（默认值 = 工作流原配） ---- */
  const defModel = models.find(x => x.name === wf.defaultUnet)
  const defModelLabel = defModel ? fmtModel(defModel) + ' · 默认' : (wf.defaultUnet ? baseName(wf.defaultUnet) + ' · 默认' : '使用工作流默认')
  const modelOpts = useMemo(() => {
    const arr = [{ value: '', label: defModelLabel }]
    for (const x of models) {
      if (x.installed === false || x.compatible === false || x.name === wf.defaultUnet) continue
      arr.push({ value: x.name, label: fmtModel(x) })
    }
    if (params.unetFile && params.unetFile !== wf.defaultUnet && !arr.some(x => x.value === params.unetFile)) {
      arr.push({ value: params.unetFile, label: baseName(params.unetFile) })
    }
    return arr
  }, [wf.id, models, params.unetFile])
  const defEnc = encoders.find(x => x.name === wf.defaultClip)
  const defEncLabel = defEnc ? fmtModel(defEnc) + ' · 默认' : (wf.defaultClip ? baseName(wf.defaultClip) + ' · 默认' : '使用工作流默认')
  const encOpts = useMemo(() => {
    const arr = [{ value: '', label: defEncLabel }]
    for (const x of encoders) {
      if (x.installed === false || x.compatible === false || x.name === wf.defaultClip) continue
      arr.push({ value: x.name, label: fmtModel(x) })
    }
    if (params.clipFile && params.clipFile !== wf.defaultClip && !arr.some(x => x.value === params.clipFile)) {
      arr.push({ value: params.clipFile, label: baseName(params.clipFile) })
    }
    return arr
  }, [wf.id, encoders, params.clipFile])

  const durList = useMemo(() => {
    if (!wf.hasSeconds || wf.durationMin == null) return []
    const lo = Math.max(1, Math.round(Number(wf.durationMin))), hi = Math.max(lo, Math.round(Number(wf.durationMax || wf.durationMin)))
    const out = []
    for (let v = lo; v <= hi; v++) out.push(v)
    return out
  }, [wf.id])

  const setP = (k, v) => setParams(prev => ({ ...prev, [k]: v }))

  /* ---- 参考素材槽位 ---- */
  const slotLabel = (kind, i) => {
    if (kind === 'images') {
      if (wf.modeLabel === '首尾帧' && slots.images.length === 2) return i === 0 ? '首帧' : '尾帧'
      if (wf.modeLabel === '首帧' && slots.images.length === 1) return '首帧'
    }
    return (SLOT_META[kind]?.cn || '') + (i + 1)
  }
  const openSlot = (kind, idx) => {
    pendingRef.current = { kind, idx }
    const el = fileRef.current
    if (!el) return
    el.accept = kind === 'images' ? 'image/*' : kind === 'audios' ? 'audio/*' : 'video/*'
    el.value = ''
    el.click()
  }
  const onFilePicked = async (e) => {
    const f = e.target.files && e.target.files[0]
    e.target.value = ''
    if (!f) return
    const { kind, idx } = pendingRef.current
    setUploadBusy(kind + ':' + idx); setErr('')
    try {
      const fd = new FormData()
      fd.append('file', f)
      fd.append('kind', kind === 'images' ? 'image' : kind === 'audios' ? 'audio' : 'video')
      const r = await fetch('/api/video-studio/upload', { method: 'POST', body: fd })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(j.detail || ('上传失败 HTTP ' + r.status))
      setSlots(prev => {
        const arr = (prev[kind] || []).slice()
        const item = { url: j.url, name: j.name || f.name }
        if (keepNo && idx >= 0 && idx < arr.length) arr[idx] = item
        else {
          let i = (idx >= 0 && !arr[idx]) ? idx : arr.findIndex(x => !x)
          if (i < 0) i = Math.min(idx, arr.length - 1)
          if (i >= 0) arr[i] = item
        }
        return { ...prev, [kind]: arr }
      })
    } catch (ex) { setErr(ex.message || '上传失败') }
    setUploadBusy('')
  }
  const clearSlot = (kind, idx) => setSlots(prev => {
    const arr = (prev[kind] || []).slice()
    arr[idx] = null
    return { ...prev, [kind]: arr }
  })
  const clearAllSlots = () => { setSlots(makeSlots(wf)); setToolsOpen(false) }
  const openLib = async (kind) => {
    setToolsOpen(false); setPickKind(kind); setPickBusy(true); setPickItems([])
    try {
      const all = await get('/api/assets')
      setPickItems((all || []).filter(a => a && a.kind === kind && a.path).slice(0, 80))
    } catch (e) { setErr(e.message || '读取素材库失败') }
    setPickBusy(false)
  }
  const pickLib = (a) => {
    const kind = pickKind
    const url = '/media/' + a.path
    setSlots(prev => {
      const arr = (prev[kind] || []).slice()
      const i = arr.findIndex(x => !x)
      if (i < 0) return prev
      arr[i] = { url, name: a.name || '素材' }
      return { ...prev, [kind]: arr }
    })
    setPickKind('')
  }

  /* ---- 提示词工具 ---- */
  const runCheck = async () => {
    if (checkBusy) return
    setCheckBusy(true); setErr('')
    try {
      const r = await post('/api/video-studio/prompt/check', { prompt, workflowId: wf.id, counts: countsObj(), params: { duration: params.duration, unetFile: params.unetFile, clipFile: params.clipFile } })
      setIssues(r.issues || [])
    } catch (e) { setErr(e.message || '检查失败') }
    setCheckBusy(false)
  }
  const doFix = async (mode) => {
    if (fixBusy) return
    if (!prompt.trim()) { setErr('请先输入提示词或一句想法'); return }
    let direction = ''
    if (mode === 'fix') {
      const d = await uiPrompt('定向修正：告诉模型往哪个方向修正（可留空，直接修正格式与英文）')
      if (d === null) return
      direction = d || ''
    }
    setFixBusy(mode); setErr(''); setMsg(''); setIssues(null)
    try {
      const r = await post('/api/video-studio/prompt/fix', { prompt, mode, direction, workflowId: wf.id, counts: countsObj(), params: { ratio: params.ratio, duration: params.duration } })
      if (r.prompt) {
        setPrompt(r.prompt); setLang('en'); setView('preview')
        if (r.prompt_cn) { setPromptCn(r.prompt_cn); setCnFor(r.prompt) }
        setMsg(mode === 'optimize' ? '已智能优化提示词，可切到「原文」继续编辑' : '已定向修正提示词')
      }
    } catch (e) { setErr(e.message || '处理失败') }
    setFixBusy('')
  }
  const doTranslate = async () => {
    if (cnBusy || !prompt.trim()) return
    setCnBusy(true); setErr('')
    try {
      const r = await post('/api/video-studio/prompt/translate', { prompt })
      if (r.prompt_cn) { setPromptCn(r.prompt_cn); setCnFor(prompt); setLang('cn') }
      else setErr('翻译失败：未返回中文对照')
    } catch (e) { setErr(e.message || '翻译失败') }
    setCnBusy(false)
  }
  const onPickCn = () => {
    if (promptCn && cnFor === prompt) { setLang('cn'); return }
    doTranslate()
  }

  /* ---- 预览（引用可视化） ---- */
  const renderPreview = (text) => {
    const parts = []
    let last = 0, m, k = 0
    TOKEN_RE.lastIndex = 0
    while ((m = TOKEN_RE.exec(text))) {
      if (m.index > last) parts.push(text.slice(last, m.index))
      const raw = m[0]
      const low = raw.toLowerCase()
      let node
      if (low.startsWith('<picture') || low.startsWith('<image')) {
        const n = Number(raw.replace(/\D+/g, '')) || 1
        const item = (slots.images || [])[n - 1]
        node = <span key={'t' + (k++)} className={'vs-tok pic' + (item ? '' : ' miss')} title={item ? item.name : '未绑定该参考图'}>{item && <img src={item.url} alt="" />} Picture {n}</span>
      } else if (low.startsWith('<audio')) {
        const n = Number(raw.replace(/\D+/g, '')) || 1
        const item = (slots.audios || [])[n - 1]
        node = <span key={'t' + (k++)} className={'vs-tok aud' + (item ? '' : ' miss')} title={item ? item.name : '未绑定该参考音频'}>Audio {n}</span>
      } else if (low.startsWith('<video')) {
        const n = Number(raw.replace(/\D+/g, '')) || 1
        const item = (slots.videos || [])[n - 1]
        node = <span key={'t' + (k++)} className={'vs-tok vid' + (item ? '' : ' miss')} title={item ? item.name : '未绑定该参考视频'}>Video {n}</span>
      } else if (low.startsWith('<d>')) {
        node = <span key={'t' + (k++)} className="vs-tok dlg">{raw}</span>
      } else if (low.startsWith('<scenetrans')) {
        node = <span key={'t' + (k++)} className="vs-tok shot">场景过渡</span>
      } else if (low.startsWith('<!--')) {
        node = <span key={'t' + (k++)} className="vs-tok warn">{raw.slice(0, 26)}…</span>
      } else if (HEAD_CN[low.trim().replace(/:$/, '')]) {
        node = <span key={'t' + (k++)} className="vs-tok head">{HEAD_CN[low.trim().replace(/:$/, '')]}</span>
      } else {
        node = <span key={'t' + (k++)} className="vs-tok shot">{raw.trim()}</span>
      }
      parts.push(node)
      last = m.index + raw.length
    }
    if (last < text.length) parts.push(text.slice(last))
    return parts
  }

  /* ---- 生成 ---- */
  const pollTick = async (tid) => {
    try {
      const all = await get('/api/tasks')
      const mine = (all || []).filter(t => t && t.type === 'workflow' && ((t.payload || {}).workflow === wf.id || t.id === tid))
      setTasks(mine.slice(0, 6))
      const t = (all || []).find(x => x && x.id === tid)
      if (t && ['done', 'failed', 'cancelled'].includes(t.status)) {
        setActiveTid('')
        if (t.status === 'done') { setMsg('生成完成，结果见下方'); now && now() }
        if (t.status === 'failed') setErr('生成失败：' + String(t.error || '未知错误').slice(0, 300))
      }
    } catch (e) {}
  }
  useEffect(() => {
    let alive = true
    get('/api/tasks').then(all => {
      if (!alive) return
      setTasks((all || []).filter(t => t && t.type === 'workflow' && (t.payload || {}).workflow === wf.id).slice(0, 6))
    }).catch(() => {})
    return () => { alive = false }
  }, [wf.id])
  useEffect(() => {
    if (view === 'raw' && lang === 'en' && taRef.current) {
      try { taRef.current.focus() } catch (e) {}
    }
  }, [view, lang])
  useEffect(() => {
    if (!activeTid) return
    let stop = false
    const tick = async () => { if (stop) return; await pollTick(activeTid) }
    tick()
    const iv = setInterval(tick, 3000)
    return () => { stop = true; clearInterval(iv) }
  }, [activeTid, wf.id])

  const doRun = async () => {
    if (busyRun || !wf.runnable) return
    setErr(''); setMsg('')
    const cc = countsObj()
    if (!prompt.trim() && !cc.images && !cc.audios && !cc.videos) { setErr('请输入提示词或上传参考素材'); return }
    const req = wf.required || {}
    if (req.images && cc.images < req.images) { setErr(`此工作流至少需要 ${req.images} 张参考图（当前 ${cc.images} 张）`); return }
    if (req.videos && cc.videos < req.videos) { setErr(`此工作流至少需要 ${req.videos} 个参考视频（当前 ${cc.videos} 个）`); return }
    if (req.audios && cc.audios < req.audios) { setErr(`此工作流至少需要 ${req.audios} 个参考音频（当前 ${cc.audios} 个）`); return }
    setBusyRun(true)
    try {
      const seed = params.seedMode === '随机' ? randSeed() : (Number(params.seed) || randSeed())
      if (params.seedMode === '随机') setP('seed', String(seed))
      const studio = {
        workflowId: wf.id, ratio: params.ratio || '', resolution: params.resolution || '',
        duration: params.duration !== '' ? Number(params.duration) : '', seed,
        unetFile: params.unetFile || '', clipFile: params.clipFile || '',
        finalScale: params.finalScale, lowresScale: params.lowresScale,
        lowresSteps: params.lowresSteps, pass2Steps: params.pass2Steps, refImageSize: params.refImageSize,
        upscale: params.upscale || '', audioMode: params.audioMode || 'native',
      }
      const body = {
        prompt: prompt.trim(),
        images: slots.images.filter(Boolean).map(x => x.url),
        audios: slots.audios.filter(Boolean).map(x => x.url),
        videos: slots.videos.filter(Boolean).map(x => x.url),
        studio,
      }
      const r = await post(`/api/workflows/${encodeURIComponent(wf.id)}/run`, body)
      if (r && r.task_id) { setActiveTid(r.task_id); setMsg('已提交到本机 ComfyUI 生成队列，完成后自动显示结果'); now && now() }
      else setErr('提交失败：未返回任务 ID')
    } catch (e) { setErr(e.message || '提交失败') }
    setBusyRun(false)
  }

  /* ---- 参数栏控件 ---- */
  const curDim = dimsOf(params.ratio, params.resolution, res.multiple)
  const resLabel = resSupported && params.resolution ? `${curDim[0]}×${curDim[1]} · ${fmtMp(params.resolution)}` : ''
  const gpuTitle = gpu && gpu.name ? `${gpu.name} · 显存 ${gpu.total_gb || gpu.totalGB || '—'}G` : '未检测到显卡'
  const cnStale = !!promptCn && cnFor !== prompt && lang === 'en'
  const shownPrompt = lang === 'cn' ? promptCn : prompt
  const latest = tasks[0] || null
  const activeTask = tasks.find(t => t.id === activeTid) || null
  const slotGroups = ['images', 'audios', 'videos'].filter(k => (slots[k] || []).length > 0)

  return (
    <div className="page vs-page">
      {/* 顶部返回 / 工作流信息 */}
      <div className="vs-top">
        <button className="btn small vs-back" onClick={onBack}>← 返回全部工作流</button>
        <div className="vs-top-title">
          <b>{wf.name}</b>
          <span className="vs-mode-tag">{wf.modeLabel || '视频工作流'}</span>
          {wf.runnable ? <span className="vs-st ok">● 可运行</span> : <span className="vs-st bad">● 缺 {(wf.missingNodes || []).length + (wf.missingModels || []).length} 项依赖</span>}
        </div>
        <button className="btn small" onClick={() => { location.hash = '#/workflows?use=video&select=' + wf.id }}>在工作流库中查看 →</button>
      </div>

      {/* 参考素材 */}
      {slotGroups.length === 0 ? (
        <div className="vs-ref vs-ref-empty">
          <b>参考素材</b>
          <span className="vs-ref-note">{wf.modeLabel || '文生视频'} · 当前工作流无需参考素材，直接写提示词生成</span>
        </div>
      ) : (
        <div className="vs-ref">
          <div className="vs-ref-head">
            <b>参考素材</b>
            <span className="vs-ref-mode">{wf.modeLabel}</span>
            <label className="vs-keep"><input type="checkbox" checked={keepNo} onChange={e => setKeepNo(e.target.checked)} /> 换图时不改图号</label>
            <span className="vs-ref-count">已选 {c.images} 图 / {c.audios} 音 / {c.videos} 视</span>
            <div className="vs-tools" onMouseLeave={() => setToolsOpen(false)}>
              <button className="btn small" onClick={() => setToolsOpen(v => !v)}>素材工具 ▾</button>
              {toolsOpen && (
                <div className="vs-menu">
                  {slots.images.length > 0 && <button onClick={() => openLib('image')}>从素材库选择 · 图片</button>}
                  {slots.audios.length > 0 && <button onClick={() => openLib('audio')}>从素材库选择 · 音频</button>}
                  {slots.videos.length > 0 && <button onClick={() => openLib('video')}>从素材库选择 · 视频</button>}
                  <button className="danger" onClick={clearAllSlots}>清空参考素材</button>
                </div>
              )}
            </div>
          </div>
          <div className="vs-slots">
            {slotGroups.map(kind => (
              <div className="vs-slot-group" key={kind}>
                {(slots[kind] || []).map((item, i) => {
                  const busyKey = kind + ':' + i
                  return (
                    <div key={kind + i} className={'vs-slot' + (item ? ' filled' : '')} onClick={() => openSlot(kind, i)}
                      title={item ? `${item.name || ''}（点击替换）` : `点击上传${SLOT_META[kind].cn}${i + 1}`}>
                      {item && kind === 'images' && <img src={item.url} alt={item.name || ''} />}
                      {item && kind === 'audios' && <span className="vs-slot-file">♪<em>{String(item.name || '音频').slice(0, 8)}</em></span>}
                      {item && kind === 'videos' && <span className="vs-slot-file">▶<em>{String(item.name || '视频').slice(0, 8)}</em></span>}
                      {!item && <span className="vs-slot-add">{uploadBusy === busyKey ? '…' : '＋'}</span>}
                      <span className="vs-slot-no">{slotLabel(kind, i)}</span>
                      {item && <button className="vs-slot-x" title="移除" onClick={e => { e.stopPropagation(); clearSlot(kind, i) }}>×</button>}
                    </div>
                  )
                })}
              </div>
            ))}
          </div>
        </div>
      )}
      <input ref={fileRef} type="file" style={{ display: 'none' }} onChange={onFilePicked} />

      {/* 提示词 */}
      <div className="vs-prompt">
        <div className="vs-prompt-head">
          <b>提示词</b>
          {(issues && issues.length > 0) ? <span className="vs-prompt-badge">待修正 {issues.length}</span> : (cnStale ? <span className="vs-prompt-badge cn">原文已更新</span> : null)}
        </div>
        <div className="vs-ptools">
          <button className="vs-pbtn" disabled={!!fixBusy} onClick={() => doFix('optimize')}>{fixBusy === 'optimize' ? '优化中…' : '智能优化提示词'}</button>
          <button className="vs-pbtn" disabled={checkBusy} onClick={runCheck}>{checkBusy ? '检查中…' : '检查提示词格式'}</button>
          <button className="vs-pbtn" disabled={!!fixBusy} onClick={() => doFix('fix')}>{fixBusy === 'fix' ? '修正中…' : '定向修正'}</button>
          <span className="vs-psep" />
          <button className={'vs-pbtn' + (lang === 'en' ? ' on' : '')} onClick={() => setLang('en')}>英文</button>
          <button className={'vs-pbtn' + (lang === 'cn' ? ' on' : '')} disabled={cnBusy || !prompt.trim()} onClick={onPickCn}>{cnBusy ? '翻译中…' : '中文'}</button>
          <span className="vs-psep" />
          <button className={'vs-pbtn' + (view === 'preview' ? ' on' : '')} onClick={() => setView('preview')}>模式</button>
          <button className={'vs-pbtn' + (view === 'raw' ? ' on' : '')} onClick={() => setView('raw')}>原文</button>
        </div>

        {lang === 'cn' ? (
          <div className={'vs-parea vs-cn' + (view === 'raw' ? '' : ' preview')}>
            {!promptCn ? <div className="vs-ph">暂无中文对照：点「中文」可翻译当前提示词。</div>
              : view === 'raw' ? <textarea readOnly value={promptCn} rows={10} />
                : <div className="vs-preview">{renderPreview(promptCn)}</div>}
          </div>
        ) : (view === 'raw' ? (
          <textarea ref={taRef} className="vs-parea vs-ta" rows={10} value={prompt} onChange={e => setPrompt(e.target.value)} spellCheck={false}
            placeholder="写一句想法，再点「智能优化提示词」；也可以粘贴完整提示词。参考图用 <Picture 1>、<Picture 2>，音频用 <Audio 1>。" />
        ) : (
          <div className="vs-parea vs-preview" onClick={() => setView('raw')} title="点击编辑提示词（切到「原文」）">
            {prompt.trim() ? renderPreview(prompt) : <div className="vs-ph">写一句想法，再点「智能优化提示词」；也可以粘贴完整提示词。</div>}
          </div>
        ))}

        {issues && (
          <div className={'vs-issues' + (issues.length ? '' : ' ok')}>
            {issues.length === 0 && <div className="vs-issue ok">✓ 格式检查通过，没有发现问题</div>}
            {issues.map((it, i) => (
              <div key={i} className={'vs-issue ' + (it.level || 'info')}>
                <b>{it.level === 'error' ? '错误' : it.level === 'warn' ? '提醒' : '提示'}</b>
                <span>{it.message}</span>
              </div>
            ))}
          </div>
        )}
        <div className="vs-pnote">生成后如修改提示词，再点生成会新增一段，不替换原片。</div>
        {msg && <div className="vs-msg">{msg}</div>}
        {err && <div className="vs-err">{err}</div>}
      </div>

      {/* 最近生成结果 */}
      {(latest || activeTid) && (
        <div className="vs-recent">
          <div className="vs-recent-head">
            <b>最近生成</b>
            {activeTid && activeTask && <span className="vs-st warn">● {activeTask.status === 'running' ? '生成中' : '排队中'}…</span>}
            {activeTid && !activeTask && <span className="vs-st warn">● 已提交…</span>}
          </div>
          {activeTid && <div className="vs-running"><span className="vs-spin" /> 正在本机 ComfyUI 生成，完成后自动显示结果</div>}
          {tasks.slice(0, 4).map(t => (
            <div key={t.id} className="vs-task-row">
              <div className="vs-task-head">
                <span className={'vs-st ' + (t.status === 'done' ? 'ok' : t.status === 'failed' ? 'bad' : 'warn')}>
                  ● {t.status === 'done' ? '完成' : t.status === 'failed' ? '失败' : t.status === 'running' ? '生成中' : '排队中'}
                </span>
                <span className="vs-task-time">{t.created_at ? new Date((t.created_at || 0) * 1000).toLocaleTimeString('zh-CN', { hour12: false }) : ''}</span>
              </div>
              {t.status === 'failed' && <div className="vs-err">{String(t.error || '生成失败').slice(0, 300)}</div>}
              {t.status === 'done' && (t.result && (t.result.assets || []).length > 0) && (
                <div className="vs-outs">
                  {(t.result.assets || []).filter(a => a.url).map(a => (
                    <div key={a.id} className="vs-out">
                      <div className="vs-out-stage">
                        {a.kind === 'video' && <video src={a.url} controls />}
                        {a.kind === 'image' && <img src={a.url} alt="" />}
                        {a.kind === 'audio' && <audio src={a.url} controls />}
                      </div>
                      <div className="vs-out-bar">
                        <span>{a.kind === 'video' ? '视频' : a.kind === 'image' ? '图片' : a.kind === 'audio' ? '音频' : a.kind}</span>
                        <a href={a.url} download target="_blank" rel="noreferrer">下载 →</a>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* 底部参数栏（按工作流适配） */}
      <div className="vs-bar">
        <div className="vs-bar-row">
          <button className="vs-bbtn" onClick={() => { setParams(buildDefaults(wf)); uiAlert('已恢复工作流默认参数') }}>恢复工作流默认参数</button>

          <div className="vs-gchip" title={gpuTitle}>
            <span className="vs-gchip-lb">本机能力</span>
            <span className={'vs-gchip-v' + (gpu && gpu.name ? '' : ' none')}>{gpu && gpu.name ? gpu.name : '无显卡'}</span>
          </div>

          <select className="vs-sel vs-wfsel" value={wf.id} onChange={e => onSwitch(e.target.value)} title="切换工作流">
            {workflows.map(x => <option key={x.id} value={x.id}>{`${x.name}${x.runnable ? '' : '（缺依赖）'}`}</option>)}
          </select>

          {models.length > 0 && (
            <select className="vs-sel vs-modelsel" value={params.unetFile} disabled={wf.mode === 'preserve'} onChange={e => setP('unetFile', e.target.value)} title={wf.mode === 'preserve' ? '该工作流使用自带加载器/默认模型，不做模型替换' : '主模型'}>
              {modelOpts.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          )}
          {encoders.length > 0 && (
            <select className="vs-sel vs-encsel" value={params.clipFile} onChange={e => setP('clipFile', e.target.value)} title="文本/视觉编码器">
              {encOpts.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          )}

          {durList.length > 0 && (
            <select className="vs-sel" value={String(params.duration)} onChange={e => setP('duration', e.target.value)} title="时长">
              {durList.map(v => <option key={v} value={String(v)}>{v} 秒</option>)}
            </select>
          )}

          {aspects.length > 0 && (
            <select className="vs-sel" value={params.ratio} onChange={e => setP('ratio', e.target.value)} title="画幅">
              {aspects.map(a => <option key={a} value={a}>{ASPECT_CN[a] || a}</option>)}
            </select>
          )}

          {resSupported && (
            <select className="vs-sel vs-ressel" value={String(params.resolution)} onChange={e => setP('resolution', e.target.value)} title="分辨率（像素量档位）">
              {(tiers.some(t => String(t) === String(params.resolution)) ? tiers : [params.resolution, ...tiers].filter(x => x !== '')).map(t => {
                const d = dimsOf(params.ratio, t, res.multiple)
                return <option key={String(t)} value={String(t)}>{`${d[0]}×${d[1]} · ${fmtMp(t)}`}</option>
              })}
            </select>
          )}

          {chain && (
            <select className="vs-sel" value={String(params[chainKey] ?? '')} onChange={e => setP(chainKey, e.target.value)} title={chain.hint || chain.label}>
              {choiceList(chain.choices).map(o => <option key={o.value} value={o.value}>{`${chain.label} ${o.label}${chain.kind === 'scale' ? '×' : ''}`}</option>)}
            </select>
          )}

          {extras.map(ex => (
            <select key={ex.param} className="vs-sel" value={String(params[ex.param] ?? '')} onChange={e => setP(ex.param, e.target.value)} title={ex.hint || ex.label}>
              {choiceList(ex.choices).map(o => <option key={o.value} value={o.value}>{`${ex.label} ${o.label}`}</option>)}
            </select>
          ))}

          <select className="vs-sel" value={params.upscale || ''} onChange={e => setP('upscale', e.target.value)} title={upscaleCap && upscaleCap.available === false ? `本机未安装超分引擎（${(upscaleCap.missing || []).join('、') || '缺依赖'}）` : `成片超分：${(upscaleCap && upscaleCap.label) || '2× 超分'}（耗时较长、占用显存）`}>
            <option value="">成片超分：关闭</option>
            <option value="2x" disabled={!!(upscaleCap && upscaleCap.available === false)}>成片超分：{((upscaleCap && upscaleCap.label) || '2× 超分')}</option>
          </select>
          <select className="vs-sel" value={params.audioMode || 'native'} onChange={e => setP('audioMode', e.target.value)} title="原生音频：保留工作流生成的音频；静音：生成后去掉音轨（ffmpeg）">
            <option value="native">音频：原生音频（推荐）</option>
            <option value="mute">音频：静音（去音轨）</option>
          </select>

          <div className="vs-seed">
            <select className="vs-sel" value={params.seedMode} onChange={e => setP('seedMode', e.target.value)} title="种子模式">
              <option value="固定">固定</option>
              <option value="随机">随机</option>
            </select>
            <input className="vs-seedin" type="number" value={params.seed} onChange={e => setP('seed', e.target.value)} title="随机种子（0–2147483647）" />
            <button className="vs-bbtn vs-dice" onClick={() => setP('seed', String(randSeed()))} title="换一个种子">🎲</button>
          </div>

          <span className="vs-gpu-st" title={gpuTitle}>{gpu && gpu.name ? `● ${gpu.name}` : '● 无显卡'}</span>

          <button className="vs-go" disabled={busyRun || !wf.runnable} onClick={doRun} title={!wf.runnable ? '该工作流缺少依赖，无法运行' : '提交到本机 ComfyUI 生成'}>
            {busyRun ? '提交中…' : '生成视频'}
          </button>
        </div>
        {!wf.runnable && (
          <div className="vs-bar-warn">此工作流缺少依赖：{(wf.missingNodes || []).slice(0, 5).join('、')}{(wf.missingModels || []).length ? ' ｜ 缺模型：' + (wf.missingModels || []).slice(0, 3).join('、') : ''}</div>
        )}
        {(wf.modelNotes && wf.modelNotes.length > 0) && <div className="vs-bar-hint">{wf.modelNotes.join('；')}</div>}
      </div>

      {/* 素材库选择弹窗 */}
      {pickKind && (
        <div className="vs-mask" onClick={() => setPickKind('')}>
          <div className="vs-modal" onClick={e => e.stopPropagation()}>
            <div className="vs-modal-head">
              <b>从素材库选择 · {pickKind === 'image' ? '图片' : pickKind === 'audio' ? '音频' : '视频'}</b>
              <button className="btn small" onClick={() => setPickKind('')}>关闭</button>
            </div>
            {pickBusy && <div className="vs-ph">加载中…</div>}
            {!pickBusy && pickItems.length === 0 && <div className="vs-ph">素材库里还没有{pickKind === 'image' ? '图片' : pickKind === 'audio' ? '音频' : '视频'}素材。</div>}
            <div className="vs-libgrid">
              {pickItems.map(a => {
                const url = '/media/' + a.path
                return (
                  <button key={a.id} className="vs-libitem" onClick={() => pickLib(a)} title={a.name || a.prompt || ''}>
                    {pickKind === 'image' && <img src={url} alt="" />}
                    {pickKind === 'audio' && <span>♪</span>}
                    {pickKind === 'video' && <video src={url} muted preload="metadata" />}
                    <em>{String(a.name || a.prompt || '素材').slice(0, 12)}</em>
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
