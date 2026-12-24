import React, { useEffect, useState, useCallback, useRef } from 'react'
import { get, post, patch, del } from './api.js'
import { uiConfirm, uiPrompt, uiAlert, toast } from './ui.js'
import { syncReminders } from './reminders.js'
import { ACCENT_THEMES, applyAccentTheme, initAccentTheme } from './theme.js'
import Home from './pages/Home.jsx'
import UpdateModal from './UpdateModal.jsx'
import TaskDrawer from './TaskDrawer.jsx'
import NewProjectWizard from './components/NewProjectWizard.jsx'
import AcademicDialog from './components/AcademicDialog.jsx'
import Chat from './pages/Chat.jsx'
import Images from './pages/Images.jsx'
import Video from './pages/Video.jsx'
import Scripts from './pages/Scripts.jsx'
import Storyboard from './pages/Storyboard.jsx'
import Canvas from './pages/Canvas.jsx'
import Assets from './pages/Assets.jsx'
import Tasks from './pages/Tasks.jsx'
import Dispatch from './pages/Dispatch.jsx'
import ProjectSystem from './pages/ProjectSystem.jsx'
import Settings from './pages/Settings.jsx'
import ApiConfig from './pages/ApiConfig.jsx'
import Knowledge from './pages/Knowledge.jsx'
import Skills from './pages/Skills.jsx'
import Workflows from './pages/Workflows.jsx'
import Tools from './pages/Tools.jsx'
import './navGroups.css'

function useRoute() {
  const parse = () => {
    const raw = location.hash.replace(/^#\/?/, '') || 'home'
    const [v, qs] = raw.split('?')
    return { view: v || 'home', query: qs || '' }
  }
  const [route, setRoute] = useState(parse)
  useEffect(() => {
    const h = () => setRoute(parse())
    window.addEventListener('hashchange', h)
    return () => window.removeEventListener('hashchange', h)
  }, [])
  return route
}

const TASK_LABEL = { image: '图片', video: '视频', prompt: '提示词', script: '剧本', asset: '资产', polish: '润色', workflow: '工作流', chat: 'AI 对话', llm: '大模型', canvas: '画布' }
const TASK_KIND_LABEL = { chat: 'AI 对话', wizard_outline: 'AI 编剧', wizard_script: 'AI 编剧', post_mix: '混音', post_audio: '配乐/环境音', post_voice: '配音', storyboard: '剧本', resplit: '剧本', segments: '剧本', segments_all: '剧本', transitions: '剧本', shot_prompt: '提示词', prompt_fix: '提示词', prompt_translate: '提示词', asset_extract: '资产', asset_optimize: '资产', polish: '润色', take: '视频' }
const taskLabel = (t) => (t && TASK_KIND_LABEL[(t.payload || {}).kind]) || TASK_LABEL[t && t.type] || (t && t.type) || '任务'
const TASK_STATUS = { pending: '排队中', running: '进行中', done: '已完成', failed: '失败', cancelled: '已停止' }

const TOOLS = [
  { id: 'cinecore-qwen-turbo-t2i', use: 'image', ic: '✨', name: '文生图 Turbo' },
  { id: 'cinecore-qwen-turbo-edit', use: 'image', ic: '🪄', name: '图片编辑' },
  { id: 'cinecore-upscale4x', use: 'image', ic: '🔍', name: '图片放大 4×' },
  { id: 'pika-h3-flex-t2v', use: 'video', ic: '🎬', name: '文生视频' },
  { id: 'pika-h3-flex-fl2va', use: 'video', ic: '🎞', name: '首尾帧视频' },
  { id: 'cinecore-a02-acestep15', use: 'audio', ic: '🎵', name: 'AI 配乐' },
  { id: 'cinecore-a03-sa3-sfx', use: 'audio', ic: '🔊', name: '音效生成' },
]

export default function App() {
  const { view, query } = useRoute()
  const [gate, setGate] = useState('checking')
  const [gatePw, setGatePw] = useState('')
  const [gateErr, setGateErr] = useState('')
  const [projects, setProjects] = useState([])
  const [pid, setPid] = useState(localStorage.getItem('aistudio_pid') || '')
  const [tasks, setTasks] = useState([])
  const [settings, setSettings] = useState(null)
  const [sys, setSys] = useState(null)
  const [acOpen, setAcOpen] = useState(false)
  const [hoverCard, setHoverCard] = useState(null)
  const [verOpen, setVerOpen] = useState(false)
  const [comfyVers, setComfyVers] = useState([])
  const [verBusy, setVerBusy] = useState('')
  const verRef = useRef(null)
  const [upd, setUpd] = useState(null)
  const [showUpdate, setShowUpdate] = useState(false)
  const footerRef = useRef(null)
  const engineRef = useRef(null)
  const tasksPopRef = useRef(null)
  const tasksBtnRef = useRef(null)
  const sseRef = useRef(false)
  const [showTasks, setShowTasks] = useState(false)
  const [taskDrawer, setTaskDrawer] = useState(null)
  const [mobileNav, setMobileNav] = useState(false)
  const [delProj, setDelProj] = useState(null)
  const [delName, setDelName] = useState('')
  const [restarting, setRestarting] = useState(false)
  const [newName, setNewName] = useState('')
  const [showNew, setShowNew] = useState(false)
  const [wizardOpen, setWizardOpen] = useState(false)
  const [projOpen, setProjOpen] = useState(false)
  const [projFly, setProjFly] = useState(null)   // 侧栏折叠时：项目子菜单以浮层显示（不撑开侧栏、不引起菜单跳动）
  const flyTimer = useRef(null)
  const [collapsed, setCollapsed] = useState(localStorage.getItem('aistudio_side_collapsed') === '1')
  const [theme, setTheme] = useState(localStorage.getItem('aistudio_theme') || 'dark')
  useEffect(() => {
    document.body.classList.toggle('light', theme === 'light')
    localStorage.setItem('aistudio_theme', theme)
  }, [theme])
  const [accent, setAccent] = useState(() => { try { return localStorage.getItem('aistudio_accent') || 'default' } catch (e) { return 'default' } })
  useEffect(() => { initAccentTheme() }, [])
  useEffect(() => { applyAccentTheme(accent) }, [accent])

  const loadProjects = useCallback(async () => {
    try {
      const ps = await get('/api/projects')
      setProjects(ps)
      if (!pid && ps.length) { setPid(ps[0].id); localStorage.setItem('aistudio_pid', ps[0].id) }
      else if (pid && ps.length && !ps.some(p => p.id === pid)) { setPid(ps[0].id); localStorage.setItem('aistudio_pid', ps[0].id) }
    } catch (e) {}
  }, [pid])

  const loadTasks = useCallback(async () => {
    try { setTasks(await get('/api/tasks')) } catch (e) {}
  }, [])

  const loadSettings = useCallback(async () => {
    try {
      const s = await get('/api/settings')
      setSettings(s)
      syncReminders(s && s.rules)
      try {
        const _r = (s && s.rules) || {}
        if (_r.warn_no_model !== false && !(s && s.active_llm && s.active_llm.provider_id) && !sessionStorage.getItem('aistudio_warned_nomodel')) {
          sessionStorage.setItem('aistudio_warned_nomodel', '1')
          setTimeout(() => toast('尚未配置默认写作接口：请到「接口配置 → 写作与分镜」配置'), 900)
        }
        if (_r.self_check_on_start && !sessionStorage.getItem('aistudio_selfcheck_done')) {
          sessionStorage.setItem('aistudio_selfcheck_done', '1')
          get('/api/system/status').then(st => {
            toast('启动自检：本地 ComfyUI ' + (st && st.comfy && st.comfy.online ? '在线' : '离线'))
          }).catch(() => {})
        }
      } catch (e2) {}
    } catch (e) {}
  }, [])

  const loadSys = useCallback(async () => {
    try { setSys(await get('/api/system/status')) } catch (e) {
      // 后端短暂重启/请求失败不代表 ComfyUI 掉线，保留上一次在线状态
      setSys(prev => prev ? { ...prev, stale: true } : prev)
    }
  }, [])
  const checkUpd = useCallback(async () => {
    try { setUpd(await get('/api/update/check')) } catch (e) {}
  }, [])
  useEffect(() => {
    checkUpd()
    const t = setInterval(checkUpd, 600000)
    return () => clearInterval(t)
  }, [checkUpd])

  useEffect(() => { loadProjects(); loadSettings() }, [])
  useEffect(() => {
    const check = () => fetch('/api/access/status').then(r => r.json()).then(d => setGate(!!(d.enabled && !d.authed))).catch(() => setGate(false))
    check()
    const onUnauth = () => setGate(true)
    window.addEventListener('aistudio-unauthorized', onUnauth)
    return () => window.removeEventListener('aistudio-unauthorized', onUnauth)
  }, [])
  useEffect(() => {
    if (gate !== false) return
    loadTasks()
    const fast = setInterval(() => { if (!sseRef.current) loadTasks() }, 2500)
    const slow = setInterval(() => { if (sseRef.current) loadTasks() }, 20000)
    return () => { clearInterval(fast); clearInterval(slow) }
  }, [loadTasks])
  useEffect(() => {
    loadSys()
    // 实时状态：不管 SSE 是否连着，每 2.5 秒都现查一次（ComfyUI 一停/端口一关立即变离线）
    const t = setInterval(loadSys, 2500)
    const onVis = () => { if (!document.hidden) loadSys() }
    window.addEventListener('focus', loadSys)
    document.addEventListener('visibilitychange', onVis)
    return () => { clearInterval(t); window.removeEventListener('focus', loadSys); document.removeEventListener('visibilitychange', onVis) }
  }, [loadSys])
  useEffect(() => {
    let es = null, last = 0
    try { es = new EventSource('/api/events') } catch (e) { return }
    es.addEventListener('open', () => { sseRef.current = true; loadTasks(); loadSys() })
    es.addEventListener('error', () => { sseRef.current = es.readyState === 1 })
    es.addEventListener('state', () => {
      const now = Date.now()
      if (now - last < 200) return
      last = now
      loadTasks(); loadSys()
      try { window.dispatchEvent(new Event('aistudio:state')) } catch (e) {}
    })
    es.onerror = () => { sseRef.current = false }
    return () => { try { if (es) es.close() } catch (e) {} sseRef.current = false }
  }, [loadTasks, loadSys])
  const current = projects.find(p => p.id === pid)

  const createProject = async (nameArg) => {
    const name = (typeof nameArg === 'string' ? nameArg : newName).trim() || '未命名项目'
    const p = await post('/api/projects', { name })
    setNewName(''); setShowNew(false)
    localStorage.setItem('aistudio_pid', p.id)
    setPid(p.id)
    await loadProjects()
    return p
  }
  const openWizard = () => { setProjFly(null); setProjOpen(false); setShowNew(false); setWizardOpen(true) }
  const wizardCreated = async (res) => {
    const p = (res && res.project) || null
    setWizardOpen(false)
    if (p && p.id) { pick(p.id) }
    await loadProjects()
    await loadTasks()
    try { window.dispatchEvent(new Event('aistudio:state')) } catch (e) {}
    if (p && p.id) { setPid(p.id); localStorage.setItem('aistudio_pid', p.id) }
    location.hash = '#/scripts'
  }
  const pick = (id) => { setPid(id); localStorage.setItem('aistudio_pid', id) }
  const togglePin = async (e, p) => {
    e.stopPropagation()
    try {
      await patch('/api/projects/' + encodeURIComponent(p.id), { pinned: p.pinned ? 0 : 1 })
      await loadProjects()
    } catch (err) {}
  }
  const removeProject = (e, id) => {
    e.stopPropagation()
    const p = projects.find(x => x.id === id)
    if (!p) return
    setDelProj(p); setDelName('')
  }
  const confirmDelProj = async () => {
    if (!delProj || delName.trim() !== delProj.name) return
    let r = null
    try {
      r = await del('/api/projects/' + encodeURIComponent(delProj.id) + '?confirm_name=' + encodeURIComponent(delProj.name))
    } catch (err) { alert('删除失败：' + (err.message || err)); return }
    const killedKbs = (r && r.deleted_kb_ids) || []
    try {
      const curKb = localStorage.getItem('aistudio_chat_kb') || ''
      if (curKb && killedKbs.includes(curKb)) localStorage.removeItem('aistudio_chat_kb')
    } catch (e) {}
    if (pid === delProj.id) { setPid(''); localStorage.removeItem('aistudio_pid') }
    setDelProj(null)
    loadProjects()
    loadTasks()
    try { window.dispatchEvent(new Event('aistudio:state')) } catch (e) {}
  }
  const nav = (v) => { location.hash = '#/' + v; setMobileNav(false) }
  // 项目子菜单点击：切换当前项目并打开该项目的剧本页（#/project?mod=script）；点击不折叠，鼠标移开才折叠
  const openProject = (id) => {
    if (id) pick(id)
    if (location.hash === '#/project?mod=script') {
      try { window.dispatchEvent(new CustomEvent('aistudio:project-script')) } catch (e) {}
    } else nav('project?mod=script')
  }

  useEffect(() => {
    if (!showTasks) return
    const onDown = (e) => {
      const p = tasksPopRef.current, b = tasksBtnRef.current
      if (p && p.contains(e.target)) return
      if (b && b.contains(e.target)) return
      setShowTasks(false)
    }
    const onKey = (e) => { if (e.key === 'Escape') setShowTasks(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [showTasks])

  /* 智能调度：点击展开，点外部 / Esc 关闭（不再鼠标悬停就弹出） */
  useEffect(() => {
    if (hoverCard !== 'engine') return
    const onDown = (e) => {
      const el = engineRef.current
      if (el && el.contains(e.target)) return
      setHoverCard(null)
    }
    const onKey = (e) => { if (e.key === 'Escape') setHoverCard(null) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [hoverCard])

  useEffect(() => {
    const h = () => { if (window.innerWidth > 900) setMobileNav(false) }
    window.addEventListener('resize', h)
    return () => window.removeEventListener('resize', h)
  }, [])

  const counts = { running: 0, pending: 0, done: 0, failed: 0, cancelled: 0 }
  for (const t of tasks) {
    if (t.status === 'running') counts.running++
    else if (t.status === 'pending') counts.pending++
    else if (t.status === 'done') counts.done++
    else if (t.status === 'failed') counts.failed++
    else if (t.status === 'cancelled') counts.cancelled++
  }

  const ctx = {
    pid, project: current, projects, setProject: pick, newProject: createProject, openWizard, settings, query, reloadSettings: loadSettings, reloadTasks: loadTasks,
    ensureProject: async () => {
      if (pid) return pid
      const p = await createProject('我的项目')
      return p.id
    },
    now: () => { loadTasks(); loadProjects() },
  }

  const appName = settings?.app?.name || '觅映'
  const llmModel = settings?.active_llm?.model || '未配置'
  const imgModel = settings?.active_image?.model || (settings?.comfyui?.enabled ? '本地 Qwen-Image' : '未配置')
  const comfyUrl = sys?.comfy?.public_url || ''

  const cpuPct = Math.max(0, Math.min(100, Number(sys?.cpu?.percent) || 0))
  const gpuPct = Math.max(0, Math.min(100, Number(sys?.gpu?.util_pct) || 0))
  const diskFreeGb = sys?.disk ? (Number(sys.disk.free_gb) || 0) : null
  const diskTotalGb = sys?.disk ? (Number(sys.disk.total_gb) || 0) : 0
  const diskFreePct = diskTotalGb > 0 ? Math.max(0, Math.min(100, diskFreeGb / diskTotalGb * 100)) : 0
  const vramPct = sys?.gpu?.total_gb ? Math.max(0, Math.min(100, (Number(sys.gpu.used_gb) || 0) / sys.gpu.total_gb * 100)) : 0
  const memPct = sys?.mem?.total_gb ? Math.max(0, Math.min(100, (Number(sys.mem.used_gb) || 0) / sys.mem.total_gb * 100)) : 0
  const diskUsedPct = sys?.disk ? Math.max(0, Math.min(100, 100 - diskFreePct)) : 0
  const diskUsedGb = diskTotalGb - (diskFreeGb || 0)
  const lvOf = (v) => v >= 99.5 ? 'full' : v >= 85 ? 'high' : v >= 60 ? 'warn' : 'ok'
  const vramLv = lvOf(vramPct)

  const teleStyle = () => {
    const fr = footerRef.current
    const b = fr ? fr.getBoundingClientRect() : null
    return { left: ((b ? b.left : 0) + 14) + 'px', bottom: ((b ? b.height : 88) + 10) + 'px' }
  }

  const tmItem = (tag, label, val, note, tone, bar) => (
    <div className={'tm-item ' + (tone || 'info')} key={label}>
      <div className="tm-tag"><i />{tag}</div>
      <div className="tm-lb">{label}</div>
      <div className="tm-val" title={String(val)}>{val}</div>
      {bar != null && <div className="tm-bar"><span style={{ width: Math.max(0, Math.min(100, Number(bar) || 0)) + '%' }} /></div>}
      <div className="tm-note" title={note}>{note}</div>
    </div>
  )

  const link = (k, label, icon, extra, go) => {
    const wantQ = go && go.includes('?') ? go.split('?')[1] : ''
    let active = view === k
    if (active && k === 'dispatch') active = wantQ ? (query || '').includes(wantQ) : !(query || '').includes('focus=rules')
    return (
      <a className={'snav-item' + (active ? ' active' : '')} onClick={() => nav(go || k)}>
        <span className="snav-ic">{icon}</span><span className="snav-tx">{label}</span>{extra}
      </a>
    )
  }

  const openComfy = () => {
    if (!sys?.comfy?.online) { alert('ComfyUI 未启动（离线）。可在底部「详情」查看状态，或点「重启引擎」。'); return }
    if (!comfyUrl) { alert('当前实例没有 6008 公网映射地址，无法从浏览器打开 ComfyUI。'); return }
    window.open(comfyUrl, '_blank')
  }

  const loadComfyVers = async () => {
    try { const d = await get('/api/comfy/versions'); setComfyVers(d.versions || []) } catch (e) { setComfyVers([]) }
  }
  const switchComfy = async (v) => {
    if (verBusy) return
    const cur = sys?.comfy?.version
    if (v === cur) { setVerOpen(false); return }
    if (!(await uiConfirm(`切换到 ComfyUI v${v}？将安装该版本依赖并重启 ComfyUI，进行中的任务会中断。`))) return
    setVerBusy(v)
    try {
      await post('/api/comfy/switch', { version: v })
      setVerOpen(false)
      for (let i = 0; i < 200; i++) {
        await new Promise(r => setTimeout(r, 1500))
        try {
          const d = await get('/api/system/status')
          setSys(d)
          if (d.comfy?.switching) continue
          if (d.comfy?.switch_state === 'rolled_back' || d.comfy?.switch_state === 'failed') {
            alert(d.comfy.switch_state === 'rolled_back' ? '新版本启动失败，已自动回滚到原版本。' : '切换未能生效，请查看 ComfyUI 日志。')
            break
          }
          if (d.comfy?.online && d.comfy?.version === v) break
        } catch (e) {}
      }
    } catch (e) { alert('切换失败：' + e.message) }
    setVerBusy('')
    loadSys()
  }
  useEffect(() => {
    if (!verOpen) return
    const h = (e) => { if (verRef.current && !verRef.current.contains(e.target)) setVerOpen(false) }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [verOpen])

  if (gate === 'checking') return <div className="gate-page"><div className="gate-box"><div className="gate-name">{appName}</div><div className="gate-sub">正在检查访问口令…</div></div></div>
  if (gate === true) return (
    <div className="gate-page">
      <div className="gate-box">
        <div className="gate-name">{appName}</div>
        <div className="gate-sub">请输入访问口令</div>
        <input className="gate-input" type="password" autoFocus value={gatePw} placeholder="访问口令"
          onChange={e => setGatePw(e.target.value)}
          onKeyDown={async e => {
            if (e.key !== 'Enter') return
            try {
              const r = await fetch('/api/access/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: gatePw }) })
              if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.detail || '口令不正确') }
              setGateErr(''); setGate(false)
            } catch (err) { setGateErr(err.message || '口令不正确') }
          }} />
        {gateErr && <div className="gate-err">{gateErr}</div>}
        <button className="gate-btn" onClick={async () => {
          try {
            const r = await fetch('/api/access/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: gatePw }) })
            if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.detail || '口令不正确') }
            setGateErr(''); setGate(false)
          } catch (err) { setGateErr(err.message || '口令不正确') }
        }}>进入</button>
      </div>
    </div>
  )
  return (
    <div className="app">
      <aside className={'sidebar' + (collapsed && !mobileNav ? ' collapsed' : '') + (mobileNav ? ' mobile-open' : '')}>
        <div className="side-top">
          <div className="logo" onClick={() => nav('home')}>
            <span className="logo-mark"><img src="/favicon.svg" alt="觅映" draggable="false" /></span>
            <span className="logo-txt">
              <span className="logo-name">{appName}</span>
              <span className="logo-sub">MISEVA STUDIO</span>
            </span>
          </div>
          <button className="icon-btn side-toggle" title={mobileNav ? '收起菜单' : (collapsed ? '展开导航，给低分辨率腾出空间' : '折叠导航，给低分辨率腾出空间')} aria-label={mobileNav ? '收起菜单' : (collapsed ? '展开导航' : '折叠导航')} onClick={() => {
            if (mobileNav) { setMobileNav(false); return }
            const v = !collapsed; setCollapsed(v); localStorage.setItem('aistudio_side_collapsed', v ? '1' : '0')
          }}>
            <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d={(collapsed && !mobileNav) ? 'M9 5l7 7-7 7' : 'M15 5l-7 7 7 7'} fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
        </div>

        <div className="side-scroll">
        <nav className="side-nav main-nav">
          {link('home', '首页', '✦')}

          <div className="snav-group">
            <div className="snav-group-t">手动生成</div>
            <div className="snav-group-b">
              {link('images', '图片工坊', '🖼')}
              {link('video', '视频工坊', '▶')}
            </div>
          </div>

          <div className="snav-group">
            <div className="snav-group-t">自动 · 工作流项目</div>
            <div className="snav-group-b">
              <div className={'snav-expand' + (projOpen ? ' open' : '')}
                onMouseEnter={(e) => {
                  if (flyTimer.current) { clearTimeout(flyTimer.current); flyTimer.current = null }
                  if (!mobileNav) {
                    const r = e.currentTarget.getBoundingClientRect()
                    const top = Math.max(8, Math.min(Math.round(r.top), Math.max(8, window.innerHeight - 280)))
                    const left = Math.round(r.right + 10)
                    setProjFly({ top, left })
                  } else setProjFly(null)
                  setProjOpen(true)
                }}
                onMouseLeave={() => {
                  if (!mobileNav) {
                    flyTimer.current = setTimeout(() => { setProjFly(null); setProjOpen(false); setShowNew(false) }, 220)
                  } else { setProjOpen(false); setShowNew(false) }
                }}>
                <a className={'snav-item snav-proj' + (projOpen ? ' open' : '')} title="项目">
                  <span className="snav-ic">▤</span><span className="snav-tx">项目</span><span className="snav-caret">▸</span>
                </a>
                {projOpen && !projFly && mobileNav && (
                  <div className="snav-sub">
                    {projects.length ? projects.map(p => (
                      <div key={p.id} className={'snav-sub-item' + (p.pinned ? ' pinned' : '')} onClick={() => openProject(p.id)} title={p.name}>
                        <span className="snav-sub-dot" />{p.name}
                        <button className={'snav-pin' + (p.pinned ? ' on' : '')} title={p.pinned ? '取消置顶' : '置顶'} onClick={e => togglePin(e, p)}>
                          <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 17v5" /><path d="M9 10.8V4h6v6.8l2 2.2H7l2-2.2z" /></svg>
                        </button>
                      </div>
                    )) : <div className="snav-sub-empty">无项目</div>}
                    <button className="snav-new" onClick={openWizard}><span>＋</span>新建项目</button>
                    {false && (
                      <div className="new-proj">
                        <input autoFocus placeholder="项目名称" value={newName}
                          onChange={e => setNewName(e.target.value)} onKeyDown={e => e.key === 'Enter' && createProject()} />
                        <button className="btn small primary" onClick={() => createProject()}>创建</button>
                      </div>
                    )}
                  </div>
                )}
              </div>
              {link('scripts', '短剧工作室', '🎬', <span className="badge new">NEW</span>)}
              {link('workflows', '工作流库', '🧬', <span className="badge hot">影视</span>)}
              {link('canvas', '画布', '❖')}
            </div>
          </div>

          <div className="snav-group">
            <div className="snav-group-t">创作工具</div>
            <div className="snav-group-b">
              {link('tools', 'AI 工具', '🧰', <span className="badge hot">HOT</span>)}
              {link('skillpack', '专家Skill', '🧩')}
            </div>
          </div>

          <div className="snav-group">
            <div className="snav-group-t">全局素材库</div>
            <div className="snav-group-b">
              {link('assets', '素材库', '🗂')}
              {link('knowledge', '知识库', '📚')}
            </div>
          </div>

          <div className="snav-group">
            <div className="snav-group-t">系统</div>
            <div className="snav-group-b">
              {link('tasks', '任务中心', '☰', <span className="snav-badge" title="实时任务数（进行中 + 排队）">{counts.running + counts.pending}</span>)}
              {link('dispatch', '智能调度中心', '◈')}
              {link('dispatch', '调度规则', '⚙', null, 'dispatch?focus=rules')}
              {link('chat', '觅映助手', '💬')}
              {link('settings', '服务与接口', '🔌')}
            </div>
          </div>
        </nav>

        </div>
        <div className="side-bottom">
        <div className="side-sep" />
        <nav className="side-nav">
          <button className="snav-comfy" onClick={openComfy} title={sys?.comfy?.online ? '在新标签打开 ComfyUI' : 'ComfyUI 当前离线，点击查看提示'}>
            <span className="snav-ic">⚡</span><span className="snav-tx">打开 ComfyUI</span>
            <span className={'cfy-dot ' + (sys?.comfy?.online ? 'on' : 'off')} />
          </button>
        </nav>
        <div className="side-sep" />
        <div className="side-swatches" title="整体配色（仅深色模式）">
          {ACCENT_THEMES.map((t, i) => (
            <button key={t.id} className={'sw-dot' + (accent === t.id ? ' on' : '')} style={{ background: t.dot }}
              title={t.name} aria-label={t.name} onClick={() => setAccent(t.id)}>{i === 0 ? <span className="sw-tx">原</span> : null}</button>
          ))}
        </div>
        </div>
      </aside>
      {mobileNav && <div className="side-mask" onClick={() => setMobileNav(false)} />}
      {projFly && projOpen && (
        <div className="snav-fly" style={{ top: projFly.top, left: projFly.left }}
          onMouseEnter={() => { if (flyTimer.current) { clearTimeout(flyTimer.current); flyTimer.current = null } }}
          onMouseLeave={() => { setProjFly(null); setProjOpen(false); setShowNew(false) }}>
          <div className="snav-fly-t">项目</div>
          {projects.length ? projects.map(p => (
            <div key={p.id} className={'snav-sub-item' + (p.pinned ? ' pinned' : '')} onClick={() => openProject(p.id)} title={p.name}>
              <span className="snav-sub-dot" />{p.name}
              <button className={'snav-pin' + (p.pinned ? ' on' : '')} title={p.pinned ? '取消置顶' : '置顶'} onClick={e => togglePin(e, p)}>
                <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 17v5" /><path d="M9 10.8V4h6v6.8l2 2.2H7l2-2.2z" /></svg>
              </button>
            </div>
          )) : <div className="snav-sub-empty">无项目</div>}
          <button className="snav-new" onClick={openWizard}><span>＋</span>新建项目</button>
          {false && (
            <div className="new-proj">
              <input autoFocus placeholder="项目名称" value={newName}
                onChange={e => setNewName(e.target.value)} onKeyDown={e => e.key === 'Enter' && createProject()} />
              <button className="btn small primary" onClick={() => createProject()}>创建</button>
            </div>
          )}
        </div>
      )}

      <div className="right">
        <header className="topbar">
          <div className="tb-left">
            <button className="mob-menu-btn" onClick={() => setMobileNav(v => !v)} title="菜单" aria-label="菜单">☰</button>
          </div>
          <div className="tb-right">
            <button type="button" className={'tb-chip as-btn tb-disk-chip lv-' + vramLv} ref={tasksBtnRef} onClick={() => setShowTasks(v => !v)}
              title={sys?.gpu ? `显存已用 ${sys.gpu.used_gb}G / 共 ${sys.gpu.total_gb}G（${Math.round(vramPct)}%）· 点击查看最近任务与资源占用` : '点击查看最近任务与资源占用'}>
              {(counts.running + counts.pending) > 0 && <span className="tb-disk-run" title={`${counts.running + counts.pending} 个任务进行中`} />}
              <span className="tb-disk-top">
                <span className="tb-disk-lb">显存占用</span>
                <b className="tb-disk-val">{sys?.gpu ? `${sys.gpu.used_gb}/${sys.gpu.total_gb}G` : '—'}</b>
              </span>
              <span className={'tb-disk-bar vram lv-' + vramLv}><i style={{ width: vramPct + '%' }} /></span>
            </button>
            <button className="theme-switch" title={theme === 'light' ? '切换到深色模式' : '切换到浅色模式'}
              onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}>
              <span className="ts-knob">{theme === 'light' ? '☀' : '🌙'}</span>
            </button>
          </div>
        </header>

        {showTasks && (
          <div className="tasks-pop" ref={tasksPopRef} onMouseLeave={() => setShowTasks(false)}>
            <div className="row-between"><b>最近任务</b><button className="mini-btn" onClick={() => setShowTasks(false)}>关闭</button></div>
            {tasks.slice(0, 5).map(t => (
              <div className="task-row" key={t.id}>
                <span className={'task-st ' + t.status}>{TASK_STATUS[t.status] || t.status}</span>
                <span className="task-type">{taskLabel(t)}</span>
                <span className="task-txt">{t.error ? t.error.slice(0, 46) : (t.payload?.prompt || t.payload?.workflow || '')}</span>
              </div>
            ))}
            {!tasks.length && <div className="empty-tip sm">暂无任务</div>}
            <div className="tp-usage">
              <div className="tp-u-row">
                <span className="tp-u-lb">CPU</span>
                <div className={'tp-u-bar lv-' + lvOf(cpuPct)}><i style={{ width: cpuPct + '%' }} /></div>
                <b className="tp-u-val">{sys ? Math.round(cpuPct) + '%' : '—'}</b>
              </div>
              <div className="tp-u-row">
                <span className="tp-u-lb">GPU</span>
                <div className={'tp-u-bar gpu lv-' + lvOf(gpuPct)}><i style={{ width: gpuPct + '%' }} /></div>
                <b className="tp-u-val">{sys ? Math.round(gpuPct) + '%' : '—'}</b>
              </div>
              <div className="tp-u-row">
                <span className="tp-u-lb">显存</span>
                <div className={'tp-u-bar vram lv-' + lvOf(vramPct)}><i style={{ width: vramPct + '%' }} /></div>
                <b className="tp-u-val wide" title={sys?.gpu ? `已用 ${sys.gpu.used_gb}G / 共 ${sys.gpu.total_gb}G` : ''}>{sys?.gpu ? `${sys.gpu.used_gb}/${sys.gpu.total_gb}G` : '—'}</b>
              </div>
              <div className="tp-u-row">
                <span className="tp-u-lb">硬盘</span>
                <div className={'tp-u-bar disk lv-' + lvOf(diskUsedPct)}><i style={{ width: diskUsedPct + '%' }} /></div>
                <b className="tp-u-val wide" title={sys?.disk ? `已用 ${diskUsedGb.toFixed(1)}G / 共 ${diskTotalGb}G（剩余 ${diskFreeGb.toFixed(1)}G · ${Math.round(diskUsedPct)}%）` : ''}>{sys?.disk ? `${diskUsedGb.toFixed(1)}/${diskTotalGb}G` : '—'}</b>
              </div>
              <div className="tp-u-row">
                <span className="tp-u-lb">内存</span>
                <div className={'tp-u-bar mem lv-' + lvOf(memPct)}><i style={{ width: memPct + '%' }} /></div>
                <b className="tp-u-val wide" title={sys?.mem ? `已用 ${sys.mem.used_gb}G / 共 ${sys.mem.total_gb}G` : ''}>{sys?.mem ? `${sys.mem.used_gb}/${sys.mem.total_gb}G` : '—'}</b>
              </div>
              <div className="tp-u-mem">{sys?.cpu?.cores ? `${sys.cpu.cores} 核` : ''}{diskTotalGb ? ` · 硬盘共 ${diskTotalGb}G` : ''}</div>
            </div>
          </div>
        )}

        <main className="main">
          {view === 'home' && <Home {...ctx} />}
          {view === 'chat' && <Chat {...ctx} />}
          {view === 'images' && <Images {...ctx} />}
          {view === 'video' && <Video {...ctx} />}
          {view === 'scripts' && <Scripts {...ctx} />}
          {view === 'storyboard' && <Storyboard {...ctx} />}
          {view === 'canvas' && <Canvas {...ctx} />}
          {view === 'assets' && <Assets {...ctx} />}
          {view === 'knowledge' && <Knowledge {...ctx} />}
          {view === 'skillpack' && <Skills />}
          {view === 'tasks' && <Tasks {...ctx} sys={sys} />}
          {view === 'dispatch' && <Dispatch {...ctx} sys={sys} />}
          {view === 'project' && <ProjectSystem {...ctx} />}
          {view === 'settings' && <ApiConfig {...ctx} />}
          {view === 'workflows' && <Workflows {...ctx} />}
          {view === 'tools' && <Tools {...ctx} />}
        </main>

        <footer className="footer" ref={footerRef}>
          <div className="footer-row">
            <div className="sb-left">
            <button className={'sb-ver-btn' + (upd?.has_update ? ' has-upd' : '')} onClick={() => setShowUpdate(true)} title="版本管理 / 检查更新">
              v{settings?.app?.version || '0.1.0'}
              {upd?.has_update && <span className="tb-upd-badge">有更新</span>}
            </button>
            <span ref={engineRef} className={'engine-chip has-pop' + (hoverCard === 'engine' ? ' open' : '')} role="button" tabIndex={0} aria-expanded={hoverCard === 'engine'} title="点击查看智能调度详情"
              onClick={() => setHoverCard(h => h === 'engine' ? null : 'engine')}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setHoverCard(h => h === 'engine' ? null : 'engine') } }}>
              <b><i className="ec-led" /><span className="ec-gear">⚙</span>智能调度</b>
              <span className="ec-dot">{!sys ? '检测中' : !sys?.comfy?.online ? '引擎离线' : (sys?.queue?.running ? '运行中' : '在线 · 单卡空闲')}</span>
              {hoverCard === 'engine' && sys && (
                <div className="telemetry" style={teleStyle()} onClick={e => e.stopPropagation()}>
                  <div className="tm-head">
                    <span className="tm-title"><i className={sys.comfy.online ? '' : 'off'} /> 引擎运行 · RUNTIME</span>
                    <span className="tm-sub">ComfyUI + App Service</span>
                  </div>
                  <div className="tm-row">
                    {tmItem('COMFY', 'ComfyUI 进程', sys.comfy.online ? '运行中' : '未运行', sys.comfy.online ? `PID ${sys.comfy.pid || '—'}` : '未启动', sys.comfy.online ? 'ok' : 'err')}
                    {tmItem('APP', '应用服务', '运行中', `PID ${sys.app?.pid || '—'}`, 'ok')}
                    {tmItem('QUEUE', '实时队列', `${sys.queue.running} · ${sys.queue.pending}`, sys.queue.source === 'comfy' ? '运行中 · 排队（ComfyUI 实时队列）' : '运行中 · 排队（本应用任务）', sys.queue.running ? 'warn' : 'info')}
                    {tmItem('NET', '学术加速', !sys.academic_available ? '不可用' : (sys.academic ? (sys.academic_ok ? '已开启' : '未就绪') : '未开启'), sys.academic_scope || `HF: ${(sys.hf_endpoint || 'https://hf-mirror.com').replace(/^https?:\/\//, '')}`, !sys.academic_available ? 'warn' : (sys.academic ? (sys.academic_ok ? 'ok' : 'warn') : 'info'))}
                    {tmItem('TASKS', '任务概况', `${sys.tasks?.running ?? 0} 运行 · ${sys.tasks?.pending ?? 0} 排队`, `已完成 ${sys.tasks?.done ?? 0} · 失败 ${sys.tasks?.failed ?? 0}`, sys.tasks?.running ? 'warn' : 'info')}
                    {tmItem('MODELS', '模型接口', `${sys.models?.providers ?? 0} 个供应商`, `必备配置 ${sys.models?.ready ?? 0}/${sys.models?.total ?? 3} 就绪`, 'info')}
                  </div>
                  <div className="tm-sec-title">硬件遥测 · GPU &amp; HOST</div>
                  <div className="tm-row">
                    {tmItem('DRIVER', '显卡驱动', sys.gpu.driver || '—', `CUDA ${sys.gpu.cuda || '—'} · 算力 ${sys.gpu.compute || '—'}`, 'info')}
                    {tmItem('VSR', 'RTX 超分', sys.gpu.rtx_vsr ? '支持' : '不支持', sys.gpu.rtx_vsr ? 'Video Super Resolution' : (sys.gpu.rtx_vsr_note || 'Video Super Resolution'), sys.gpu.rtx_vsr ? 'ok' : 'warn')}
                    {tmItem('UPSCALE', '超分能力', sys.upscale ? sys.upscale.summary : '检测中', sys.upscale ? ((sys.upscale.missing || []).length ? ('缺：' + sys.upscale.missing.join('、')) : '模型与节点齐全') : '正在读取超分模型/节点', sys.upscale ? (sys.upscale.ok ? 'ok' : (sys.upscale.ready ? 'warn' : 'err')) : 'info')}
                    {tmItem('VRAM', '显存占用', `${sys.gpu.used_gb} / ${sys.gpu.total_gb} GB`, sys.gpu.total_gb ? `已用 ${Math.round(sys.gpu.used_gb / sys.gpu.total_gb * 100)}%` : '—', 'info', sys.gpu.total_gb ? sys.gpu.used_gb / sys.gpu.total_gb * 100 : 0)}
                    {tmItem('RAM', '内存大小', `${sys.mem?.total_gb ?? '—'} GB`, `可用 ${sys.mem?.available_gb ?? '—'} GB · 已用 ${sys.mem?.used_gb ?? '—'} GB`, 'info', sys.mem?.total_gb ? sys.mem.used_gb / sys.mem.total_gb * 100 : 0)}
                    {tmItem('DISK', '存储空间', `${sys.disk?.used_pct ?? '—'}% 已用`, `${sys.disk?.free_gb ?? '—'} GB 可用 · 共 ${sys.disk?.total_gb ?? '—'} GB`, (sys.disk?.used_pct ?? 0) >= 85 ? 'warn' : 'info', sys.disk?.used_pct ?? 0)}
                  </div>
                </div>
              )}
            </span>
<span className={'sp-item ' + (!sys?.upscale ? '' : (sys.upscale.ok ? 'st-on' : 'st-gray'))} title={sys?.upscale ? (`超分能力：${sys.upscale.summary}` + ((sys.upscale.missing || []).length ? '；缺：' + sys.upscale.missing.join('、') : '；模型 / 节点 / 显卡齐全') + `（RTX VSR：${sys.gpu?.rtx_vsr ? '支持' : '不支持'}）`) : '超分检测中'}>✦ <b>{!sys?.upscale ? '检测中' : '超分'}</b> <em>{!sys?.upscale ? '' : (sys.upscale.ok ? '开启' : '关闭')}</em></span>
<span className={'sp-item ' + (sys?.comfy?.online ? 'st-on' : 'st-off')} title={sys?.comfy?.online ? 'ComfyUI 在线' : 'ComfyUI 离线'}>⚡ <b>{sys?.comfy?.online ? '在线' : '离线'}</b> <em>Comfy</em></span>
            <span className={'sp-item ' + (sys?.comfy?.online ? 'st-on' : 'st-off')} title={sys?.queue?.source === 'comfy' ? 'ComfyUI 实时队列（运行中 · 排队）' : '本应用任务队列（运行中 · 排队）'}>☰ <b>{sys?.queue?.running ?? 0} · {sys?.queue?.pending ?? 0}</b> <em>队列</em></span>
<span className={'sp-item ' + (sys?.models && sys.models.total > 0 && sys.models.ready >= sys.models.total ? 'st-on' : 'st-gray')} title={`模型接口：${sys?.models?.ready ?? 0}/${sys?.models?.total ?? 3} 就绪`}>⇄ <b>{sys?.models?.ready ?? 0}/{sys?.models?.total ?? 3}</b> <em>接口</em></span>
            <span className={'sp-item clickable' + (sys?.academic && sys?.academic_available !== false ? (sys?.academic_ok ? ' ac-on' : ' ac-err') : '')} title={sys?.academic_scope || '学术加速（点击设置，会弹窗确认）'} onClick={() => setAcOpen(true)}>⚡ <b>{sys?.academic_available === false ? '不可用' : sys?.academic ? (sys?.academic_ok ? '已开启' : '未就绪') : '未开启'}</b> <em>加速</em></span>
            <button className="sb-btn" disabled={restarting} onClick={async () => {
              if (!(await uiConfirm('重启引擎？将重启应用与 ComfyUI，正在进行的任务会中断。'))) return
              setRestarting(true)
              try { await post('/api/system/restart', {}) } catch (e) {}
              await new Promise(r => setTimeout(r, 2000))
              for (let i = 0; i < 60; i++) {
                await new Promise(r => setTimeout(r, 700))
                try { const r = await fetch('/api/health', { cache: 'no-store' }); if (r.ok) break } catch (e) {}
              }
              setRestarting(false)
              location.reload()
            }}>{restarting ? '重启中…' : '重启引擎'}</button>
            </div>
            <div className="sb-right">
            <span className="sb-tasks">
              <b>任务</b>
              <span className="st running clickable" title="点击查看进行中的任务" onClick={() => { setTaskDrawer(v => v === 'running' ? null : 'running'); loadTasks() }}>进行中 {counts.running}</span>
              <span className="st pending clickable" title="点击查看排队中的任务" onClick={() => { setTaskDrawer(v => v === 'pending' ? null : 'pending'); loadTasks() }}>排队 {counts.pending}</span>
              <span className="st done clickable" title="点击查看已完成的任务" onClick={() => { setTaskDrawer(v => v === 'done' ? null : 'done'); loadTasks() }}>已完成 {counts.done}</span>
              <span className="st failed clickable" title="点击查看失败的任务" onClick={() => { setTaskDrawer(v => v === 'failed' ? null : 'failed'); loadTasks() }}>失败 {counts.failed}</span>
            </span>
            <span className="sb-recent on" onClick={() => { setTaskDrawer(v => v === 'all' ? null : 'all'); loadTasks() }} title={tasks[0] ? `${tasks[0].type} · ${tasks[0].status}${tasks[0].error ? ' · ' + tasks[0].error : ''}` : ''}>
              最近任务 {tasks[0] ? '↑' : ''}
            </span>
            </div>
          </div>
        </footer>
        <UpdateModal open={showUpdate} onClose={() => setShowUpdate(false)} upd={upd} setUpd={setUpd} settings={settings} reloadSettings={loadSettings} />
        <AcademicDialog open={acOpen} sys={sys} onClose={() => setAcOpen(false)} onDone={loadSys} />
        <TaskDrawer filter={taskDrawer} tasks={tasks} projects={projects} onClose={() => setTaskDrawer(null)} onRefresh={loadTasks} />
        <NewProjectWizard open={wizardOpen} onClose={() => setWizardOpen(false)} onCreated={wizardCreated} />
        {delProj && (
          <div className="delproj-mask" onClick={() => setDelProj(null)}>
            <div className="delproj-modal" onClick={e => e.stopPropagation()}>
              <div className="delproj-title">删除项目</div>
              <div className="delproj-desc">
                即将彻底删除项目「<b>{delProj.name}</b>」，并联动清除：关联知识库（文档 / 文件夹 / 历史版本）、该项目及关联知识库的全部会话记录与消息、剧本 / 分镜 / 素材文件 / 画布 / 任务。删除后不可恢复。<br />请输入完整项目名称以确认：
              </div>
              <input className="delproj-input" autoFocus value={delName} onChange={e => setDelName(e.target.value)} placeholder={delProj.name}
                onKeyDown={e => { if (e.key === 'Enter' && delName.trim() === delProj.name) confirmDelProj() }} />
              <div className="delproj-actions">
                <button className="btn small" onClick={() => setDelProj(null)}>取消</button>
                <button className="delproj-danger" disabled={delName.trim() !== delProj.name} onClick={confirmDelProj}>确认删除</button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
