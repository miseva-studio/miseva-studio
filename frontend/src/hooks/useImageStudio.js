import { useEffect, useMemo, useRef, useState } from 'react'
import { get, post } from '../api.js'
import { SLOTS, compressImage } from '../imageStudioConstants.js'

/* 后端 /api/images/models 尚未返回 caps 时的兜底能力 */
const FALLBACK_LOCAL = {
  family: 'local-qwen', familyLabel: '本机 · Qwen-Image 2512', local: true,
  refsMax: 1, refsNote: '本机图生图仅使用 图1 作为底图按重绘幅度重绘',
  negative: true, steps: true, cfg: true, denoise: true,
  sizeKind: 'aspect-mp', aspects: ['1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3'],
  levels: [{ v: 1, label: '1 MP' }, { v: 2, label: '2 MP' }, { v: 4, label: '4 MP' }, { v: 8, label: '8 MP' }],
  defaults: { aspect: '1:1', mp: 2, steps: 30, cfg: 3, denoise: 0.65 },
  stepsMin: 4, stepsMax: 60, cfgMin: 1, cfgMax: 20, items: [], notes: [],
}
const FALLBACK_API = {
  family: 'openai-compat', familyLabel: 'OpenAI 兼容图片接口',
  refsMax: 6, refsNote: '参考图先走 /images/edits，不支持编辑端点时回退 /images/generations（image 参数）',
  negative: true, steps: false, cfg: false, denoise: false,
  sizeKind: 'aspect-level', aspects: ['1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3'],
  levels: [{ v: '1K', label: '1K（1024）' }, { v: '2K', label: '2K（2048）' }],
  defaults: { aspect: '1:1', level: '1K' }, items: [], notes: [],
}

/* 图片工坊：通道/按模型适配的参数/参考图槽位/提交生成/生成记录轮询 */
export default function useImageStudio({ pid, settings, ensureProject, now }) {
  const [mode, setMode] = useState('local')
  const [genMode, setGenMode] = useState('t2i')
  const [count, setCount] = useState(1)
  const [prompt, setPrompt] = useState('')
  const [negative, setNegative] = useState('')
  const [params, setParams] = useState({ aspect: '1:1', mp: 2, steps: 20, cfg: 3, denoise: 0.65, level: '', size: '', extras: {} })
  const [refs, setRefs] = useState([])
  const [assets, setAssets] = useState([])
  const [tasks, setTasks] = useState([])
  const [err, setErr] = useState('')
  const [toast, setToast] = useState('')
  const [models, setModels] = useState({ local: [], api: [] })
  const [localModel, setLocalModelState] = useState(() => { try { return localStorage.getItem('aistudio_images_local_model') || 'qwen' } catch (e) { return 'qwen' } })
  const [apiPickState, setApiPickState] = useState(() => { try { const s = JSON.parse(localStorage.getItem('aistudio_images_api_pick') || 'null'); return s && s.provider_id ? s : null } catch (e) { return null } })
  const fileRef = useRef(null)
  const slotRef = useRef(0)

  const load = async () => {
    if (!pid) return
    try {
      const [a, t] = await Promise.all([get('/api/assets?project_id=' + pid), get('/api/tasks?project_id=' + pid)])
      setAssets((a || []).filter(x => (x.kind || 'image') === 'image'))
      setTasks((t || []).filter(x => x.type === 'image'))
    } catch (e) {}
  }
  useEffect(() => { load() }, [pid])
  useEffect(() => {
    const t = setInterval(load, 3000)
    return () => clearInterval(t)
  }, [pid])

  const flash = (m) => { setToast(m); setTimeout(() => setToast(''), 2200) }

  /* 图片工坊适配多图片接口：读取 /api/images/models（本机 Qwen/Checkpoint + 已保存的 API 图片模型，每个模型带 caps） */
  const loadModels = async () => {
    try {
      const m = await get('/api/images/models')
      setModels({ local: (m && m.local) || [], api: (m && m.api) || [] })
    } catch (e) {}
  }
  useEffect(() => { loadModels() }, [])
  useEffect(() => { loadModels() }, [settings && settings.active_image && settings.active_image.provider_id, settings && settings.active_image && settings.active_image.model])
  const setLocalModel = (id) => {
    const v = id || 'qwen'
    setLocalModelState(v)
    try { localStorage.setItem('aistudio_images_local_model', v) } catch (e) {}
  }
  const setApiPick = (p) => {
    const v = p && p.provider_id && p.model ? { provider_id: p.provider_id, provider_name: p.provider_name || '', model: p.model } : null
    setApiPickState(v)
    try { if (v) localStorage.setItem('aistudio_images_api_pick', JSON.stringify(v)); else localStorage.removeItem('aistudio_images_api_pick') } catch (e) {}
  }
  const localOptions = (models && models.local) || []
  const apiOptions = useMemo(() => ((models && models.api) || []).flatMap(p => (p.models || []).map(m => ({
    provider_id: p.provider_id, provider_name: p.provider_name || '', model: m, caps: (p.capsByModel || {})[m] || null,
  }))), [models])
  const curLocal = useMemo(() => localOptions.find(x => x.id === localModel) || localOptions[0] || { id: 'qwen', name: 'Qwen-Image 2512' }, [localOptions, localModel])
  const aiActive = (settings && settings.active_image) || {}
  const activeApi = useMemo(() => {
    if (apiPickState) {
      const hit = apiOptions.find(o => o.provider_id === apiPickState.provider_id && o.model === apiPickState.model)
      if (hit) return hit
    }
    if (aiActive.provider_id && aiActive.model) {
      return apiOptions.find(o => o.provider_id === aiActive.provider_id && o.model === aiActive.model)
        || { provider_id: aiActive.provider_id, model: aiActive.model, provider_name: '', caps: null }
    }
    return null
  }, [apiOptions, apiPickState, aiActive.provider_id, aiActive.model])
  const curCaps = useMemo(() => {
    if (mode === 'local') return (curLocal && curLocal.caps) || FALLBACK_LOCAL
    return (activeApi && activeApi.caps) || FALLBACK_API
  }, [mode, curLocal, activeApi])

  /* 切换通道 / 模型族（参数界面不同）时：把设置项重置为该模型的默认值 */
  const capsKey = `${mode}|${curCaps.family}|${curCaps.sizeKind}`
  const lastCapsKey = useRef('')
  useEffect(() => {
    if (lastCapsKey.current === capsKey) return
    lastCapsKey.current = capsKey
    const d = curCaps.defaults || {}
    const aspects = (curCaps.aspects || []).map(a => (typeof a === 'string' ? a : a.v))
    const levels = curCaps.levels || []
    const sizes = curCaps.sizes || []
    setParams({
      aspect: aspects.includes(d.aspect) ? d.aspect : (aspects[0] || '1:1'),
      mp: d.mp != null ? d.mp : 2,
      steps: d.steps != null ? d.steps : 20,
      cfg: d.cfg != null ? d.cfg : 3,
      denoise: d.denoise != null ? d.denoise : 0.65,
      level: d.level != null ? d.level : (levels[0] ? levels[0].v : ''),
      size: d.size != null ? d.size : (sizes[0] ? sizes[0].v : ''),
      extras: Object.fromEntries((curCaps.items || []).map(it => [it.key, d[it.key] != null ? d[it.key] : (it.default != null ? it.default : (it.options && it.options[0] ? it.options[0].v : ''))])),
    })
    if (!curCaps.negative) setNegative('')
    setGenMode(g => (g === 'i2i' && !(Number(curCaps.refsMax) > 0) ? 't2i' : g))
  }, [capsKey, curCaps])

  const setField = (k, v) => setParams(p => ({ ...p, [k]: v }))
  const setExtra = (k, v) => setParams(p => ({ ...p, extras: { ...(p.extras || {}), [k]: v } }))

  const apiModel = (activeApi && activeApi.model) || ''
  const localReady = !!settings?.comfyui?.enabled
  const activeModel = mode === 'local' ? (curLocal.name || 'Qwen-Image 2512') : (activeApi ? `${activeApi.provider_name ? activeApi.provider_name + ' · ' : ''}${activeApi.model}` : '未配置 API 模型')

  const pickSlot = (i) => { slotRef.current = i; fileRef.current?.click() }
  const onFiles = async (e) => {
    const files = Array.from(e.target.files || [])
    e.target.value = ''
    if (!files.length) return
    try {
      const next = [...refs]
      let idx = slotRef.current
      for (const f of files) {
        while (idx < SLOTS && next[idx]) idx++
        if (idx >= SLOTS) break
        next[idx] = { url: await compressImage(f), name: f.name }
        idx++
      }
      setRefs(next)
      if (next.some(Boolean)) setGenMode('i2i')
    } catch (ex) { setErr(ex.message) }
  }
  const removeRef = (i) => setRefs(refs.map((r, x) => x === i ? null : r))
  const clearRefs = () => setRefs([])

  const submit = async () => {
    if (!prompt.trim()) { setErr('请输入提示词'); return }
    if (mode === 'api' && !activeApi) { setErr('未选择 API 图片模型：请在顶部模型菜单选择，或到「服务与接口 → 图片生成与编辑」配置即梦 / 通义 / GPT-Image 等并设为默认'); return }
    if (mode === 'local' && !localReady) { setErr('本地出图未开启：请到「服务与接口 → 图片生成与编辑」开启本地出图'); return }
    const caps = curCaps || {}
    const maxRefs = Math.max(1, Number(caps.refsMax || 1))
    const allRefs = refs.filter(Boolean)
    const usedRefs = genMode === 'i2i' ? allRefs.slice(0, maxRefs).map(r => r.url) : []
    if (genMode === 'i2i' && !usedRefs.length) { setErr('图生图需要至少上传 1 张参考图（图1 作为底图）'); return }
    setErr(''); setToast(`已提交 ${count} 个生成任务`)
    try {
      const projectId = await ensureProject()
      for (let i = 0; i < count; i++) {
        const payload = { project_id: projectId, prompt: prompt.trim(), mode, images: usedRefs }
        if (caps.negative && negative.trim()) payload.negative = negative.trim()
        if (caps.sizeKind === 'preset') {
          payload.size = params.size
        } else if (caps.sizeKind === 'enum-aspect') {
          payload.aspect = params.aspect
        } else {
          payload.aspect = params.aspect
          if (caps.sizeKind === 'aspect-mp') payload.mp = Number(params.mp)
          else payload.level = params.level
        }
        if (caps.steps && Number(params.steps)) payload.steps = Number(params.steps)
        if (caps.cfg && Number(params.cfg)) payload.cfg = Number(params.cfg)
        if (caps.denoise && genMode === 'i2i' && Number(params.denoise)) payload.denoise = Number(params.denoise)
        if ((caps.items || []).length) payload.extras = params.extras
        if (mode === 'api') { payload.provider_id = activeApi.provider_id; payload.model = activeApi.model }
        else payload.local_model = localModel || 'qwen'
        await post('/api/images/generate', payload)
      }
      now && now(); load()
    } catch (ex) { setErr(ex.message) }
  }

  const running = tasks.filter(t => t.status === 'running' || t.status === 'pending')
  const latestErr = tasks.find(t => t.status === 'failed')?.error || ''

  return {
    mode, setMode, genMode, setGenMode, count, setCount,
    prompt, setPrompt, negative, setNegative, refs, assets, tasks, err, setErr, toast, fileRef,
    curCaps, params, setField, setExtra,
    apiModel, activeApi, localReady, activeModel, pickSlot, onFiles, removeRef, clearRefs, submit, running, latestErr, flash,
    localOptions, apiOptions, localModel, setLocalModel, setApiPick, loadModels,
  }
}
