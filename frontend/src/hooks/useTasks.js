import { useEffect, useRef, useState } from 'react'
import { get, post, del } from '../api.js'
import { uiConfirm, uiAlert } from '../ui.js'
import { PAGE_OF, TYPE_LABEL, resultUrl, taskName, typeKey, typeLabel } from '../tasksConstants.js'

/* 任务中心：任务轮询 / 筛选分组 / 展开详情 / 停止·删除·清理 / 引擎控制 */
export default function useTasks({ sys, reloadTasks }) {
  const [tasks, setTasks] = useState([])
  const [projects, setProjects] = useState([])
  const [status, setStatus] = useState('all')
  const [pf, setPf] = useState('')
  const [tf, setTf] = useState('')
  const [q, setQ] = useState('')
  const [openGroups, setOpenGroups] = useState(() => new Set())
  const [exp, setExp] = useState('')
  const [showEngine, setShowEngine] = useState(false)
  const [restarting, setRestarting] = useState(false)
  const [confirmId, setConfirmId] = useState('')
  const [confirmClear, setConfirmClear] = useState(false)
  const armTimer = useRef(null)
  const clearTimer = useRef(null)
  const engineRef = useRef(null)
  useEffect(() => () => { clearTimeout(armTimer.current); clearTimeout(clearTimer.current) }, [])

  const load = async () => {
    try {
      const [t, p] = await Promise.all([get('/api/tasks'), get('/api/projects')])
      setTasks(Array.isArray(t) ? t : [])
      setProjects(Array.isArray(p) ? p : [])
    } catch (e) {}
  }
  useEffect(() => {
    load()
    const iv = setInterval(load, 8000)
    const onState = () => { load() }
    window.addEventListener('aistudio:state', onState)
    return () => { clearInterval(iv); window.removeEventListener('aistudio:state', onState) }
  }, [])

  const counts = { running: 0, pending: 0, done: 0, failed: 0, cancelled: 0 }
  for (const t of tasks) if (counts[t.status] !== undefined) counts[t.status]++

  const pMap = {}
  for (const p of projects) pMap[p.id] = p.name

  const kw = q.trim().toLowerCase()
  const filtered = tasks.filter(t => {
    if (status !== 'all' && t.status !== status) return false
    if (pf === '__none__') { if (t.project_id) return false }
    else if (pf && t.project_id !== pf) return false
    if (tf && typeKey(t) !== tf) return false
    if (kw) {
      const hay = `${taskName(t)} ${typeLabel(t)} ${pMap[t.project_id] || '未关联项目'}`.toLowerCase()
      if (!hay.includes(kw)) return false
    }
    return true
  })

  const groups = []
  const gmap = {}
  for (const t of filtered) {
    const key = t.project_id || '__none__'
    if (!gmap[key]) {
      gmap[key] = { key, name: t.project_id ? (pMap[t.project_id] || t.project_id) : '未关联项目', tasks: [], counts: { running: 0, pending: 0, done: 0, failed: 0, cancelled: 0 } }
      groups.push(gmap[key])
    }
    gmap[key].tasks.push(t)
    if (gmap[key].counts[t.status] !== undefined) gmap[key].counts[t.status]++
  }

  const toggleGroup = (k) => setOpenGroups(prev => {
    const n = new Set(prev)
    if (n.has(k)) n.delete(k); else n.add(k)
    return n
  })

  const remove = async (t) => {
    try {
      await del('/api/tasks/' + t.id)
      if (exp === t.id) setExp('')
      await load()
      if (reloadTasks) reloadTasks()
    } catch (e) { uiAlert(e.message || '删除失败') }
  }

  const armRemove = (t) => {
    if (confirmId !== t.id) {
      setConfirmId(t.id)
      clearTimeout(armTimer.current)
      armTimer.current = setTimeout(() => setConfirmId(''), 3500)
      return
    }
    clearTimeout(armTimer.current)
    setConfirmId('')
    remove(t)
  }

  const stopTask = async (t) => {
    try {
      await post('/api/tasks/' + t.id + '/cancel', {})
      await load()
      if (reloadTasks) reloadTasks()
    } catch (e) { uiAlert(e.message || '停止失败') }
  }

  const clearFinished = async () => {
    if (!confirmClear) {
      setConfirmClear(true)
      clearTimeout(clearTimer.current)
      clearTimer.current = setTimeout(() => setConfirmClear(false), 3500)
      return
    }
    clearTimeout(clearTimer.current)
    setConfirmClear(false)
    try {
      await post('/api/tasks/clear', { status: 'finished' })
      await load()
      if (reloadTasks) reloadTasks()
    } catch (e) { uiAlert(e.message || '清理失败') }
  }

  const openTask = (t) => { location.hash = PAGE_OF[t.type] || '#/home' }
  const viewResult = (t) => {
    const u = resultUrl(t)
    if (u) window.open(u, '_blank')
    else setExp(t.id)
  }
  const openComfy = () => {
    const url = sys?.comfy?.public_url
    if (!sys?.comfy?.online) { uiAlert('ComfyUI 未启动（离线）。'); return }
    if (!url) { uiAlert('当前实例没有 6008 公网映射地址，无法从浏览器打开 ComfyUI。'); return }
    window.open(url, '_blank')
  }
  const restart = async () => {
    if (restarting) return
    if (!(await uiConfirm('重启引擎？将重启应用与 ComfyUI，正在进行的任务会中断。'))) return
    setRestarting(true)
    try { await post('/api/system/restart', {}) } catch (e) {}
    await new Promise(r => setTimeout(r, 1500))
    for (let i = 0; i < 60; i++) {
      await new Promise(r => setTimeout(r, 700))
      try { const r = await fetch('/api/health', { cache: 'no-store' }); if (r.ok) break } catch (e) {}
    }
    setRestarting(false)
    location.reload()
  }
  const gotoEngine = () => {
    setShowEngine(true)
    setTimeout(() => { if (engineRef.current) engineRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' }) }, 60)
  }

  return {
    tasks, projects, status, setStatus, pf, setPf, tf, setTf, q, setQ, openGroups, toggleGroup, exp, setExp,
    showEngine, setShowEngine, restarting, confirmId, confirmClear, engineRef, counts, pMap, filtered, groups,
    load, armRemove, remove, stopTask, clearFinished, openTask, viewResult, openComfy, restart, gotoEngine,
  }
}
