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
  const apiModel = settings?.active_image?.model || ''
  const localReady = !!settings?.comfyui?.enabled
  const activeModel = mode === 'local' ? 'Qwen-Image 2512 · 本地' : (apiModel || '未配置 API 模型')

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
    if (mode === 'api' && !apiModel) { setErr('未配置 API 图片模型，请到 设置 → 模型供应商 添加并设为当前图片模型'); return }
    if (mode === 'local' && !localReady) { setErr('本地出图未开启，请到 设置 → 本地模型 启用 ComfyUI'); return }
    const usedRefs = genMode === 'i2i' ? refs.filter(Boolean).map(r => r.url) : []
    if (genMode === 'i2i' && !usedRefs.length) { setErr('图生图需要至少上传 1 张参考图（图1 作为底图）'); return }
    setErr(''); setToast(`已提交 ${count} 个生成任务`)
    try {
      const projectId = await ensureProject()
      for (let i = 0; i < count; i++) {
        await post('/api/images/generate', {
          project_id: projectId, prompt: prompt.trim(), negative: negative.trim(),
          mode, aspect, mp, steps: Number(steps) || 20,
          images: usedRefs,
        })
      }
      now && now(); load()
    } catch (ex) { setErr(ex.message) }
  }

  const running = tasks.filter(t => t.status === 'running' || t.status === 'pending')
  const latestErr = tasks.find(t => t.status === 'failed')?.error || ''

  return {
    mode, setMode, genMode, setGenMode, aspect, setAspect, mp, setMp, steps, setSteps, count, setCount,
    prompt, setPrompt, negative, setNegative, refs, assets, tasks, err, setErr, toast, fileRef,
    apiModel, localReady, activeModel, pickSlot, onFiles, removeRef, clearRefs, submit, running, latestErr, flash,
  }
}
