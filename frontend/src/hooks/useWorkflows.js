import { useEffect, useMemo, useRef, useState } from 'react'
import { get, post } from '../api.js'

export const USE_LABEL = { image: '图片', video: '视频', audio: '音频' }

/* 工作流库：列表筛选 / 选中 / 参数与参考图 / 运行 / 最近一次结果 */
export default function useWorkflows({ pid, ensureProject, now, query }) {
  const qs = new URLSearchParams(query || '')
  const initialUse = ['image', 'video', 'audio'].includes(qs.get('use')) ? qs.get('use') : 'all'
  const wantSelect = qs.get('select') || ''
  const [list, setList] = useState([])
  const [use, setUse] = useState(initialUse)
  const [onlyReady, setOnlyReady] = useState(false)
  const [q, setQ] = useState('')
  const [sel, setSel] = useState(null)
  const [prompt, setPrompt] = useState('')
  const [aspect, setAspect] = useState('1:1')
  const [seconds, setSeconds] = useState(5)
  const [images, setImages] = useState([])
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [tasks, setTasks] = useState([])
  const fileRef = useRef(null)

  const loadList = async () => { try { const l = await get('/api/workflows'); setList(l) } catch (e) { setErr(e.message) } }
  const loadTasks = async () => {
    try {
      const all = await get('/api/tasks' + (pid ? '?project_id=' + pid : ''))
      setTasks(all.filter(t => t.type === 'workflow'))
    } catch (e) {}
  }
  useEffect(() => { loadList() }, [])
  useEffect(() => { setUse(initialUse) }, [initialUse])
  useEffect(() => {
    if (!wantSelect || !list.length) return
    const w = list.find(x => x.id === wantSelect)
    if (w) open(w)
  }, [list, wantSelect])
  useEffect(() => { loadTasks(); const t = setInterval(loadTasks, 3000); return () => clearInterval(t) }, [pid])

  const filtered = useMemo(() => list.filter(w =>
    (use === 'all' || w.use === use) && (!onlyReady || w.runnable) &&
    (!q.trim() || (w.name + ' ' + w.description).toLowerCase().includes(q.trim().toLowerCase()))
  ), [list, use, onlyReady, q])

  const open = (w) => {
    setSel(w); setErr(''); setImages([])
    setPrompt('')
    const asp = Object.keys(w.aspects || {})
    setAspect(asp.includes('1:1') ? '1:1' : (asp[0] || ''))
    setSeconds(w.defaultSeconds || w.durationMin || 5)
  }

  const onFiles = (e) => {
    const fs = Array.from(e.target.files || []).slice(0, 6)
    Promise.all(fs.map(f => new Promise(res => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(f) })))
      .then(arr => setImages(prev => [...prev, ...arr].slice(0, Math.max(1, sel?.required?.images || 1) + 5)))
    e.target.value = ''
  }

  const run = async () => {
    if (!sel || busy) return
    if (!prompt.trim()) { setErr('请输入提示词 / 描述'); return }
    const need = sel.required?.images || 0
    if (need && images.length < need) { setErr(`此工作流需要至少 ${need} 张参考图`); return }
    setErr(''); setBusy(true)
    try {
      const projectId = await ensureProject()
      const body = { project_id: projectId, prompt: prompt.trim(), aspect, seconds: Number(seconds) }
      if (images.length) body.images = images
      await post(`/api/workflows/${sel.id}/run`, body)
      now && now(); loadTasks()
    } catch (e) { setErr(e.message) }
    setBusy(false)
  }

  const latest = tasks[0]
  const selAspects = Object.keys(sel?.aspects || {})
  const durText = sel ? (sel.durationMin ? `${sel.durationMin}–${sel.durationMax || sel.durationMin} 秒` : '') : ''

  return {
    list, filtered, use, setUse, onlyReady, setOnlyReady, q, setQ, sel, open, prompt, setPrompt, aspect, setAspect,
    seconds, setSeconds, images, setImages, err, busy, latest, selAspects, durText, fileRef, onFiles, run,
  }
}
