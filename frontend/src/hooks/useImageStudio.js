import { useEffect, useRef, useState } from 'react'
import { get, post } from '../api.js'
import { SLOTS, compressImage } from '../imageStudioConstants.js'

/* 图片工坊：通道/参数/参考图槽位/提交生成/生成记录轮询 */
export default function useImageStudio({ pid, settings, ensureProject, now }) {
  const [mode, setMode] = useState('local')
  const [genMode, setGenMode] = useState('t2i')
  const [aspect, setAspect] = useState('1:1')
  const [mp, setMp] = useState(2)
  const [steps, setSteps] = useState(20)
  const [count, setCount] = useState(1)
  const [prompt, setPrompt] = useState('')
  const [negative, setNegative] = useState('')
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

  /* 图片工坊适配多图片接口：读取 /api/images/models（本机 Qwen/Checkpoint + 已保存的 API 图片模型） */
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
  const localOptions = models.local || []
  const apiOptions = (models.api || []).flatMap(p => (p.models || []).map(m => ({ provider_id: p.provider_id, provider_name: p.provider_name || '', model: m })))
  const curLocal = localOptions.find(x => x.id === localModel) || localOptions[0] || { id: 'qwen', name: 'Qwen-Image 2512' }
  const aiActive = settings?.active_image || {}
  const activeApi = (apiPickState && apiOptions.some(o => o.provider_id === apiPickState.provider_id && o.model === apiPickState.model))
    ? apiPickState
    : (aiActive.provider_id && aiActive.model
      ? { provider_id: aiActive.provider_id, model: aiActive.model, provider_name: (apiOptions.find(o => o.provider_id === aiActive.provider_id) || {}).provider_name || '' }
      : null)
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
    const usedRefs = genMode === 'i2i' ? refs.filter(Boolean).map(r => r.url) : []
    if (genMode === 'i2i' && !usedRefs.length) { setErr('图生图需要至少上传 1 张参考图（图1 作为底图）'); return }
    setErr(''); setToast(`已提交 ${count} 个生成任务`)
    try {
      const projectId = await ensureProject()
      for (let i = 0; i < count; i++) {
        const payload = {
          project_id: projectId, prompt: prompt.trim(), negative: negative.trim(),
          mode, aspect, mp, steps: Number(steps) || 20,
          images: usedRefs,
        }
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
    mode, setMode, genMode, setGenMode, aspect, setAspect, mp, setMp, steps, setSteps, count, setCount,
    prompt, setPrompt, negative, setNegative, refs, assets, tasks, err, setErr, toast, fileRef,
    apiModel, activeApi, localReady, activeModel, pickSlot, onFiles, removeRef, clearRefs, submit, running, latestErr, flash,
    localOptions, apiOptions, localModel, setLocalModel, setApiPick, loadModels,
  }
}
