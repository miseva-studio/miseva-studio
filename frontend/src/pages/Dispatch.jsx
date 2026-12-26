import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { get, post } from '../api.js'
import { toast, uiConfirm } from '../ui.js'
import '../dispatch.css'

/* 智能调度中心：GPU 排队闸门（暂停派发 / 并发槽位 / 优先级）+ 自动走查规则与报告 */
const KIND_LABEL = { video: '视频', image: '图片', audio: '音频/音乐', workflow: '其他工作流' }
const SKILL_KIND_LABEL = { base: '格式底座', resident: '常驻增强', author: 'AI 编剧', auto: '按需自动', scene: '场景写法', mv: 'MV SKILL' }
const LV_LABEL = { error: '错误', warn: '提醒', info: '提示' }
const fmtTime = (ms) => {
  if (!ms) return ''
  const d = new Date(ms < 1e12 ? ms * 1000 : ms)
  const p = (x) => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
const fmtAgo = (ms) => {
  if (!ms) return ''
  const t = ms < 1e12 ? ms * 1000 : ms
  const s = Math.max(0, Math.floor((Date.now() - t) / 1000))
  if (s < 60) return s + ' 秒前'
  if (s < 3600) return Math.floor(s / 60) + ' 分钟前'
  if (s < 86400) return Math.floor(s / 3600) + ' 小时前'
  return Math.floor(s / 86400) + ' 天前'
}

const EMPTY_STATE = { paused: false, pausedAt: 0, pauseNote: '', maxGpuJobs: 1, priority: [], active: [], waiting: [], tasks: [], counts: {}, comfy: {}, at: 0 }

export default function Dispatch({ pid, projects = [], project, setProject, sys }) {
  const [state, setState] = useState(EMPTY_STATE)
  const [meta, setMeta] = useState(null)        // { rules, kinds, catalog, groups }
  const [report, setReport] = useState(null)    // 最近走查报告
  const [sug, setSug] = useState(null)          // 自动走查 → 写法 SKILL 联动建议
  const [sugBusy, setSugBusy] = useState('')
  const [history, setHistory] = useState([])
  const [autoAt, setAutoAt] = useState(0)
  const [scope, setScope] = useState(() => pid || '')
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [fix, setFix] = useState(null)   // 一键修复弹窗 { pid, pname, loading, actions, selected, busy, result }
  // 可编辑规则
  const [maxJobs, setMaxJobs] = useState(1)
  const [priority, setPriority] = useState([])
  const [acEnabled, setAcEnabled] = useState(true)
  const [intervalMin, setIntervalMin] = useState(0)
  const [disabled, setDisabled] = useState([])
  const [th, setTh] = useState({ segment_max_chars: 140, segment_max_sec: 15, prompt_max_chars: 6000, thread_stale: 3, min_script_chars: 100 })

  // 从侧栏「调度规则」直达：滚动到规则卡并短暂高亮
  useEffect(() => {
    const jump = () => {
      if (!String(location.hash || '').includes('focus=rules')) return
      setTimeout(() => {
        try {
          const el = document.getElementById('dp-rules')
          if (!el) return
          el.scrollIntoView({ behavior: 'smooth', block: 'center' })
          el.classList.add('dp-focus')
          setTimeout(() => el.classList.remove('dp-focus'), 2200)
        } catch (e) {}
      }, 260)
    }
    jump()
    window.addEventListener('hashchange', jump)
    return () => window.removeEventListener('hashchange', jump)
  }, [])

  const applyRules = (r) => {
    if (!r) return
    setMaxJobs(Number(r.max_gpu_jobs) || 1)
    setPriority(Array.isArray(r.priority) ? r.priority : [])
    const ac = r.autocheck || {}
    setAcEnabled(ac.enabled !== false)
    setIntervalMin(Number(ac.interval_min) || 0)
    setDisabled(Array.isArray(ac.disabled_rules) ? ac.disabled_rules : [])
    const t = ac.thresholds || {}
    setTh({
      segment_max_chars: Number(t.segment_max_chars) || 140, segment_max_sec: Number(t.segment_max_sec) || 15,
      prompt_max_chars: Number(t.prompt_max_chars) || 6000, thread_stale: Number(t.thread_stale) || 3,
      min_script_chars: Number(t.min_script_chars) || 100,
    })
  }

  const loadState = useCallback(async () => {
    try {
      // 带时间戳绕开中间缓存：实例关机后立刻读到失败→离线
      const s = await get('/api/dispatch/state?t=' + Date.now())
      setState({ ...EMPTY_STATE, ...s })
    } catch (e) {
      // 实例 / 后端不可达：立即标记 ComfyUI 离线，不保留上一次在线状态
      setState(prev => ({ ...(prev || EMPTY_STATE), comfy: { ...((prev && prev.comfy) || {}), online: false }, unreachable: true }))
    }
  }, [])
  const loadMeta = useCallback(async () => {
    try {
      const m = await get('/api/dispatch/rules')
      setMeta(m); applyRules(m.rules || {})
    } catch (e) { setErr('读取调度规则失败：' + (e.message || e)) }
  }, [])
  const loadLast = useCallback(async () => {
    try {
      const r = await get('/api/dispatch/autocheck/last')
      setReport(r.report || null); setHistory(r.history || []); setAutoAt(r.autoAt || 0)
    } catch (e) { /* ignore */ }
  }, [])
  const loadSuggestions = useCallback(async () => {
    try { setSug(await get('/api/dispatch/skill-suggestions')) } catch (e) { setSug(null) }
  }, [])
  const applySkills = async (projectId, skillIds) => {
    if (!projectId || !skillIds || !skillIds.length || sugBusy) return
    setSugBusy(projectId)
    try {
      const modes = {}
      skillIds.forEach(id => { modes[id] = 'on' })
      await post('/api/write-skills/override', { project_id: projectId, scope: 'project', modes })
      toast(`已为本项目开启 ${skillIds.length} 条写法 SKILL（项目层，下次生成提示词生效）`)
      await loadSuggestions()
    } catch (e) { toast('开启失败：' + (e.message || e)) }
    finally { setSugBusy('') }
  }
  /* 组合动作：先开写法 SKILL（项目层），再执行全部一键修复项（与「一键修复」弹窗同一执行器），最后重新走查并刷新建议 */
  const comboRun = async (it) => {
    if (!it || !it.project_id || sugBusy) return
    const cpid = it.project_id
    const skillIds = (it.skills || []).map(s => s.id).filter(Boolean)
    const actIds = (((it.fix || {}).actions) || []).map(a => a.id).filter(Boolean)
    if (!skillIds.length && !actIds.length) return
    setSugBusy(cpid)
    let opened = 0; let results = []; let skillErr = ''
    try {
      if (skillIds.length) {
        try {
          const modes = {}
          skillIds.forEach(id => { modes[id] = 'on' })
          await post('/api/write-skills/override', { project_id: cpid, scope: 'project', modes })
          opened = skillIds.length
        } catch (e) { skillErr = (e.message || String(e)) }
      }
      if (actIds.length) {
        const r = await post('/api/dispatch/fix', { project_id: cpid, actions: actIds })
        results = r.results || []
      }
      const okN = results.filter(x => x.ok).length
      const parts = []
      if (opened) parts.push(`开启 SKILL ${opened} 条`)
      if (skillErr) parts.push(`SKILL 开启失败：${skillErr}`)
      if (results.length) parts.push(`修复 ${okN}/${results.length} 项` + (results.some(x => !x.ok) ? '（部分未成功：' + results.filter(x => !x.ok).map(x => x.message || x.id).slice(0, 3).join('；') + '）' : ''))
      toast('组合处置：' + (parts.join('；') || '无变更'))
      try {
        const rep = await post('/api/dispatch/autocheck', scope ? { project_id: scope } : {})
        setReport(rep); loadLast()
      } catch (e) {}
      await loadSuggestions()
      loadState()
    } catch (e) { toast('组合处置失败：' + (e.message || e)) }
    finally { setSugBusy('') }
  }

  useEffect(() => { loadState(); loadMeta(); loadLast() }, [loadState, loadMeta, loadLast])
  useEffect(() => { if (report) loadSuggestions(); else setSug(null) }, [report, loadSuggestions])
  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden) loadState() }, 3000)
    const onVis = () => { if (!document.hidden) loadState() }
    window.addEventListener('focus', onVis)
    return () => { clearInterval(t); window.removeEventListener('focus', onVis) }
  }, [loadState])
  useEffect(() => { setScope(pid || '') }, [pid])

  const togglePause = async () => {
    if (busy) return
    const next = !state.paused
    if (next) {
      const ok = await uiConfirm('暂停派发？\n排队中的 GPU 任务（图片 / 视频 / 音频 / 工作流）会留在队列里，不会提交给 ComfyUI；正在执行的任务不受影响。', '暂停派发')
      if (!ok) return
    }
    setBusy('pause'); setErr('')
    try {
      const r = await post('/api/dispatch/pause', { paused: next, note: next ? '调度中心手动暂停' : '' })
      setState({ ...EMPTY_STATE, ...r })
      toast(next ? '已暂停派发：等待中的任务不会提交' : '已恢复派发：等待中的任务会按优先级继续')
    } catch (e) { setErr('操作失败：' + (e.message || e)) }
    setBusy('')
  }

  const movePrio = (i, dir) => {
    const arr = [...priority]
    const j = i + dir
    if (j < 0 || j >= arr.length) return
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
    setPriority(arr)
  }
  const saveScheduleRules = async () => {
    if (busy) return
    setBusy('sched'); setErr('')
    try {
      const r = await post('/api/dispatch/rules', { max_gpu_jobs: Number(maxJobs) || 1, priority })
      if (r.rules) applyRules(r.rules)
      toast('调度规则已保存')
      loadState()
    } catch (e) { setErr('保存失败：' + (e.message || e)) }
    setBusy('')
  }
  const saveCheckRules = async () => {
    if (busy) return
    setBusy('crule'); setErr('')
    try {
      const r = await post('/api/dispatch/rules', {
        autocheck: {
          enabled: acEnabled, interval_min: Number(intervalMin) || 0, disabled_rules: disabled,
          thresholds: Object.fromEntries(Object.entries(th).map(([k, v]) => [k, Number(v) || 0])),
        },
      })
      if (r.rules) applyRules(r.rules)
      toast('走查规则已保存')
    } catch (e) { setErr('保存失败：' + (e.message || e)) }
    setBusy('')
  }
  const toggleRule = (id) => {
    setDisabled(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])
  }

  const runCheck = async () => {
    if (busy) return
    setBusy('check'); setErr('')
    try {
      const r = await post('/api/dispatch/autocheck', scope ? { project_id: scope } : {})
      setReport(r); loadLast()
      toast(`自动走查完成：${r.scope === 'all' ? '全部项目' : '当前项目'} · 错误 ${r.summary?.error || 0} · 提醒 ${r.summary?.warn || 0} · 提示 ${r.summary?.info || 0}`)
    } catch (e) { setErr('走查失败：' + (e.message || e)) }
    setBusy('')
  }

  const cancelOne = async (tid) => {
    if (!tid || busy) return
    setBusy('cancel:' + tid); setErr('')
    try {
      await post('/api/dispatch/queue/cancel', { task_id: tid })
      toast('已取消任务')
      loadState()
    } catch (e) { setErr('取消失败：' + (e.message || e)) }
    setBusy('')
  }
  const cancelPending = async () => {
    if (busy) return
    const ok = await uiConfirm('取消所有排队中的任务？\n（只取消本应用任务表里排队中的任务；已在执行的任务需要到任务中心单独停止）', '取消全部排队')
    if (!ok) return
    setBusy('cancelall'); setErr('')
    try {
      const r = await post('/api/dispatch/queue/cancel', { pending: true })
      toast(`已取消 ${r.cancelled || 0} 个排队任务`)
      loadState()
    } catch (e) { setErr('取消失败：' + (e.message || e)) }
    setBusy('')
  }

  const goIssue = (it) => {
    if (!it) return
    try {
      if (it.project_id) {
        localStorage.setItem('aistudio_pid', it.project_id)
        if (setProject) setProject(it.project_id)
      }
      if (it.segment_id) { try { localStorage.setItem('aistudio_dd_seg', it.segment_id) } catch (e) {} }
      location.hash = '#/scripts?tab=' + encodeURIComponent(it.tab || 'script')
    } catch (e) {}
  }

  /* ---------- 一键修复（先规划，勾选后执行；即时类直接写入，后台类走任务） ---------- */
  const openFix = async (pr) => {
    if (!pr || !pr.id) return
    const pname = pr.name || pr.pname || '项目'
    setFix({ pid: pr.id, pname, loading: true, actions: [], selected: {}, busy: false, result: null })
    try {
      const r = await get(`/api/dispatch/fix/plan?project_id=${encodeURIComponent(pr.id)}`)
      const actions = (r && r.actions) || []
      const selected = {}
      actions.forEach(a => { selected[a.id] = true })
      setFix(f => (f && f.pid === pr.id) ? { ...f, loading: false, actions, selected } : f)
    } catch (e) {
      setFix(f => f ? { ...f, loading: false } : f)
      toast('读取可修复项失败：' + (e.message || e))
    }
  }
  const toggleFix = (id) => setFix(f => f ? { ...f, selected: { ...f.selected, [id]: !f.selected[id] } } : f)
  const runFix = async () => {
    if (!fix || fix.busy) return
    const ids = Object.keys(fix.selected || {}).filter(k => fix.selected[k])
    if (!ids.length) { toast('请至少选择一个修复项'); return }
    const fpid = fix.pid
    setFix(f => f ? { ...f, busy: true, result: null } : f)
    try {
      const r = await post('/api/dispatch/fix', { project_id: fpid, actions: ids })
      const results = r.results || []
      toast('一键修复：' + results.map(x => (x.ok ? '✓ ' : '✕ ') + (x.message || x.id)).join('；'))
      setFix(f => f ? { ...f, busy: false, result: results } : f)
      try {
        const rep = await post('/api/dispatch/autocheck', scope ? { project_id: scope } : {})
        setReport(rep); loadLast()
      } catch (e) {}
      try {
        const np = await get(`/api/dispatch/fix/plan?project_id=${encodeURIComponent(fpid)}`)
        const actions = (np && np.actions) || []
        const selected = {}
        actions.forEach(a => { selected[a.id] = true })
        setFix(f => f ? { ...f, actions, selected } : f)
      } catch (e) {}
      loadState()
    } catch (e) {
      toast('修复失败：' + (e.message || e))
      setFix(f => f ? { ...f, busy: false } : f)
    }
  }

  const waiting = state.waiting || []
  const active = state.active || []
  const dbTasks = state.tasks || []
  const paused = !!state.paused
  const catalog = (meta && meta.catalog) || []
  const groups = (meta && meta.groups) || []
  const rulesByGroup = useMemo(() => {
    const m = {}
    for (const r of catalog) (m[r.group] = m[r.group] || []).push(r)
    return m
  }, [catalog])
  const ruleCounts = (report && report.ruleCounts) || {}
  const activeCount = active.length
  const gpuLabel = (sys && sys.gpu && sys.gpu.total_gb) ? `${sys.gpu.used_gb}/${sys.gpu.total_gb}G` : '—'

  return (
    <div className="page dp-page">
      <div className="dp-head">
        <div className="dp-head-l">
          <b>智能调度中心</b>
          <span>GPU 任务排队闸门（暂停派发 · 并发槽位 · 优先级）· 自动走查规则与巡检报告</span>
        </div>
        <div className="dp-head-actions">
          <button className="dp-btn" onClick={() => { loadState(); loadLast(); loadMeta() }} disabled={!!busy} title="刷新调度状态与最近报告">刷新</button>
          <button className={'dp-btn ' + (paused ? 'primary' : 'warn')} onClick={togglePause} disabled={!!busy}>{paused ? '恢复派发' : '暂停派发'}</button>
        </div>
      </div>

      {err && <div className="dp-err">{err}</div>}
      {state.unreachable && (
        <div className="dp-banner warn" style={{ borderColor: 'rgba(248,113,113,.45)', background: 'rgba(248,113,113,.1)', color: '#ffb4b4' }}>
          <b>实例离线</b>：连不上觅映服务（实例可能已关机 / 正在重启）。以下状态已冻结为离线，恢复连接后自动刷新。
        </div>
      )}
      {paused && (
        <div className="dp-banner warn">
          <b>已暂停派发</b>：排队中的 GPU 任务不会提交给 ComfyUI，直到恢复（正在执行的任务不受影响）。
          {state.pauseNote ? ` 说明：${state.pauseNote}` : ''}{state.pausedAt ? ` · 从 ${fmtTime(state.pausedAt)} 开始` : ''}
        </div>
      )}

      <div className="dp-stats">
        <div className={'dp-stat' + (state.unreachable ? ' bad' : (paused ? ' warn' : ' ok'))}>
          <span className="dp-stat-lb">调度状态</span>
          <b>{state.unreachable ? '实例离线' : (paused ? '已暂停派发' : '运行中')}</b>
          <i>{state.unreachable ? '服务不可达 · 等待恢复连接' : (paused ? '等待中的任务不会提交' : '等待中的任务自动按优先级出队')}</i>
        </div>
        <div className="dp-stat">
          <span className="dp-stat-lb">GPU 槽位</span>
          <b>{state.unreachable ? '—' : `${activeCount} / ${state.maxGpuJobs || 1}`}</b>
          <i>{state.unreachable ? '实例离线' : (active.map(j => KIND_LABEL[j.kind] || j.kind).join('、') || '空闲')}{!state.unreachable && gpuLabel !== '—' ? ` · 显存 ${gpuLabel}` : ''}</i>
        </div>
        <div className={'dp-stat' + (waiting.length ? ' run' : '')}>
          <span className="dp-stat-lb">排队中</span>
          <b>{waiting.length}</b>
          <i>{waiting.length ? '按优先级顺序等待槽位' : '没有等待中的 GPU 任务'}</i>
        </div>
        <div className={'dp-stat' + (state.comfy && state.comfy.online ? ' ok' : ' bad')}>
          <span className="dp-stat-lb">ComfyUI</span>
          <b>{state.comfy && state.comfy.online ? '在线' : '离线'}</b>
          <i>本应用任务：运行 {state.counts?.running || 0} · 排队 {state.counts?.pending || 0}{state.comfy && state.comfy.online ? ` · 外部队列 ${state.comfy.running || 0} 运行 / ${state.comfy.pending || 0} 排队` : ''}</i>
        </div>
      </div>

      <div className="dp-grid">
        <section className="dp-card">
          <div className="dp-card-head"><b>GPU 调度队列</b><span>本应用提交到 ComfyUI 之前的排队顺序；暂停期间全部等待</span></div>
          <div className="dp-q-cols">
            <div className="dp-q-col">
              <div className="dp-q-title">执行中 <em>{active.length}</em></div>
              {!active.length && <div className="dp-empty sm">GPU 槽位空闲</div>}
              {active.map((j, i) => (
                <div className="dp-q-item run" key={'a' + i}>
                  <span className="dp-kind">{KIND_LABEL[j.kind] || j.kind}</span>
                  <span className="dp-q-name">{j.taskId ? ('任务 ' + String(j.taskId).slice(0, 10)) : '直接调用'}</span>
                  <span className="dp-q-meta">{j.waitedSec ? `排队 ${j.waitedSec}s` : ''}{j.startedAt ? ' · ' + fmtTime(j.startedAt * 1000).slice(11) + ' 开始' : ''}</span>
                </div>
              ))}
              {!!dbTasks.filter(t => t.status === 'running' && !active.some(a => a.taskId === t.id)).length && (
                <>
                  <div className="dp-q-title" style={{ marginTop: 8 }}>运行中任务（非 GPU 或已提交）</div>
                  {dbTasks.filter(t => t.status === 'running' && !active.some(a => a.taskId === t.id)).map(t => (
                    <div className="dp-q-item" key={t.id}>
                      <span className="dp-kind">{(KIND_LABEL[t.kind] || t.type || '任务')}</span>
                      <span className="dp-q-name" title={t.name}>{t.name || t.type}</span>
                      <span className="dp-q-meta">{t.progress || 0}%</span>
                      <button className="dp-mini" disabled={!!busy} onClick={() => cancelOne(t.id)} title="停止该任务">停止</button>
                    </div>
                  ))}
                </>
              )}
            </div>
            <div className="dp-q-col">
              <div className="dp-q-title">等待中 <em>{waiting.length}</em></div>
              {!waiting.length && <div className="dp-empty sm">{paused ? '已暂停派发，暂无等待任务' : '没有等待中的 GPU 任务'}</div>}
              {waiting.map((w, i) => (
                <div className="dp-q-item wait" key={'w' + i}>
                  <span className="dp-q-pos">{w.pos || i + 1}</span>
                  <span className="dp-kind">{KIND_LABEL[w.kind] || w.kind}</span>
                  <span className="dp-q-name">{w.taskId ? ('任务 ' + String(w.taskId).slice(0, 10)) : '直接调用'}</span>
                  <span className="dp-q-meta">已等 {Math.round(w.waitedSec || 0)}s</span>
                  {w.taskId && (dbTasks.some(t => t.id === w.taskId)) && <button className="dp-mini" disabled={!!busy} onClick={() => cancelOne(w.taskId)} title="取消排队">取消</button>}
                </div>
              ))}
              {!!dbTasks.filter(t => t.status === 'pending' && !waiting.some(w => w.taskId === t.id)).length && (
                <>
                  <div className="dp-q-title" style={{ marginTop: 8 }}>其他排队任务（文本/接口类，不受 GPU 暂停影响）</div>
                  {dbTasks.filter(t => t.status === 'pending' && !waiting.some(w => w.taskId === t.id)).map(t => (
                    <div className="dp-q-item" key={t.id}>
                      <span className="dp-kind">{t.kind || t.type || '任务'}</span>
                      <span className="dp-q-name" title={t.name}>{t.name || t.type}</span>
                      <span className="dp-q-meta">{fmtAgo(t.created_at * 1000)}</span>
                      <button className="dp-mini" disabled={!!busy} onClick={() => cancelOne(t.id)} title="取消排队">取消</button>
                    </div>
                  ))}
                </>
              )}
              <div className="dp-q-foot">
                <button className="dp-btn sm" onClick={cancelPending} disabled={!!busy || !(state.counts?.pending > 0)}>{busy === 'cancelall' ? '取消中…' : '取消全部排队任务'}</button>
              </div>
            </div>
          </div>
        </section>

        <section className="dp-card" id="dp-rules">
          <div className="dp-card-head"><b>调度规则</b><span>生效于之后提交的 GPU 任务（图片 / 视频 / 音频 / 工作流）</span></div>
          <div className="dp-field">
            <label>GPU 并发槽位</label>
            <select value={maxJobs} onChange={e => setMaxJobs(Number(e.target.value))}>
              {[1, 2, 3, 4].map(n => <option key={n} value={n}>{n} 个{n === 1 ? '（单卡推荐，逐个提交）' : ''}</option>)}
            </select>
            <span className="dp-hint">同时提交给 ComfyUI 的任务上限。单卡 32G 建议保持 1，避免显存互抢；ComfyUI 内部仍会顺序执行。</span>
          </div>
          <div className="dp-field">
            <label>排队优先级（靠前先跑）</label>
            <div className="dp-prio">
              {priority.map((k, i) => (
                <div className="dp-prio-row" key={k}>
                  <span className="dp-q-pos">{i + 1}</span>
                  <span className="dp-prio-name">{KIND_LABEL[k] || k}</span>
                  <button className="dp-mini" onClick={() => movePrio(i, -1)} disabled={i === 0} title="上移">↑</button>
                  <button className="dp-mini" onClick={() => movePrio(i, 1)} disabled={i === priority.length - 1} title="下移">↓</button>
                </div>
              ))}
            </div>
            <span className="dp-hint">同时有多个任务等待且槽位已满时，高优先级先出队；同优先级按提交先后。不会中断正在执行的任务。</span>
          </div>
          <div className="dp-field-row">
            <button className="dp-btn primary" onClick={saveScheduleRules} disabled={!!busy}>{busy === 'sched' ? '保存中…' : '保存调度规则'}</button>
            <button className="dp-btn" onClick={() => { const r = meta && meta.rules; if (r) applyRules(r) }} disabled={!!busy}>还原</button>
          </div>
        </section>

        <section className="dp-card wide">
          <div className="dp-card-head">
            <b>自动走查</b><span>只读巡检当前项目或全部项目（方案 / 剧本 / 分段 / 分镜 / 提示词 / 素材 / 出片审核 / 故事档案连续性），不改任何数据</span>
          </div>
          <div className="dp-ops">
            <select value={scope} onChange={e => setScope(e.target.value)} title="走查范围">
              <option value="">全部项目（{projects.length}）</option>
              {projects.map(p => <option key={p.id} value={p.id}>{p.name || '未命名项目'}</option>)}
            </select>
            <button className="dp-btn primary" onClick={runCheck} disabled={!!busy}>{busy === 'check' ? '走查中…' : '立即走查'}</button>
            <span className="dp-hint">
              {report ? `最近走查：${fmtTime(report.at)}${report.auto ? '（定时自动）' : ''} · ${report.scope === 'all' ? '全部项目' : '单个项目'} · ${fmtAgo(report.at)}` : '还没有走查记录'}
              {histAndAuto(history, autoAt)}
            </span>
          </div>

          {!report && <div className="dp-empty">点「立即走查」生成巡检报告；也可以在下方「走查规则」里开启定时自动走查。</div>}
          {report && (
            <>
              <div className="dp-check-sum">
                <span className="dp-sum-chip">问题 <b>{report.summary?.total || 0}</b></span>
                <span className="dp-sum-chip err">错误 <b>{report.summary?.error || 0}</b></span>
                <span className="dp-sum-chip warn">提醒 <b>{report.summary?.warn || 0}</b></span>
                <span className="dp-sum-chip info">提示 <b>{report.summary?.info || 0}</b></span>
                {report.truncated && <span className="dp-sum-chip">问题过多，仅保留前 400 条</span>}
                <span className="dp-flex" />
                <span className="dp-hint">下方「联动处置」区统一处理：一键修复（方案 / 素材 / 段落 / 档案 / 锁稿 / 重试）+ 写法 SKILL 建议开启（只改项目层开关）；审核与剧情问题需人工</span>
                <span className="dp-hint">按规则命中：{Object.entries(ruleCounts).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => {
                  const rr = catalog.find(x => x.id === k);
                  return `${rr ? rr.name : k} ${v}`
                }).join(' · ')}</span>
              </div>
              {sug && (sug.items || []).length ? (
                <div className="dp-sug">
                  <div className="dp-sug-h">
                    <b>联动处置（一键修复 + 写法 SKILL 建议）</b>
                    <span className="dp-hint">同一操作区：先看修复计划（只改数据，可先预览再确认），再开启对应写法 SKILL（只改项目层开关，不改剧本/提示词/素材）</span>
                    <span className="dp-flex" />
                    <span className="dp-hint">可开启 SKILL {sug.total || 0} 项</span>
                  </div>
                  {(sug.items || []).map(it => {
                    const fx = it.fix || { actions: [], total: 0 }
                    return (
                      <div className="dp-sug-proj" key={it.project_id}>
                        <div className="dp-sug-proj-h">
                          <b>{it.project_name}</b>
                          <span className="dp-hint">{it.rules && it.rules.length ? '命中：' + it.rules.map(r => r.ruleName + '×' + r.count).join('、') : '无 SKILL 映射规则'}{it.format ? ' · 格式 ' + String(it.format).toUpperCase() : ''}</span>
                          <span className="dp-flex" />
                          {fx.actions.length ? (
                            <button className="dp-btn sm" onClick={() => openFix({ id: it.project_id, name: it.project_name })}
                              title="打开修复计划：逐项勾选并确认执行（先看计划再修）">一键修复（{fx.actions.length} 项 / 共 {fx.total} 处）→</button>
                          ) : null}
                          {(it.skills || []).length && fx.actions.length ? (
                            <button className="dp-btn sm primary" disabled={!!sugBusy} onClick={() => comboRun(it)}
                              title={`依次执行：① 开启 ${it.skills.length} 条写法 SKILL（项目层）② 执行全部 ${fx.actions.length} 项修复（共 ${fx.total} 处，等同「一键修复」全选执行）`}>
                              {sugBusy === it.project_id ? '处理中…' : `先开 SKILL 再修复（${it.skills.length}+${fx.actions.length}）`}
                            </button>
                          ) : null}
                          {(it.skills || []).length ? (
                            <button className="dp-btn sm primary" disabled={!!sugBusy} onClick={() => applySkills(it.project_id, it.skills.map(s => s.id))}>
                              {sugBusy === it.project_id ? '开启中…' : `全部开启（${it.skills.length}）`}
                            </button>
                          ) : ((it.already_on || []).length ? <span className="dp-sum-chip">SKILL 都已开启</span> : null)}
                        </div>
                        {fx.actions.length ? (
                          <div className="dp-sug-skills dp-fix-list">
                            {fx.actions.map(a => (
                              <span className="dp-sug-skill dp-fix-chip" key={a.id} title={(a.targets || []).join('、')}>
                                <b>{a.title}</b>
                                <i>×{a.count} · {a.needs === 'llm' ? '需写作模型' : a.needs === 'gpu' ? '需 GPU' : '本地'} · {a.async ? '后台任务' : '即时'}</i>
                              </span>
                            ))}
                          </div>
                        ) : null}
                        {(it.skills || []).length || (it.already_on || []).length ? (
                          <div className="dp-sug-skills">
                            {(it.skills || []).map(sk => (
                              <span className="dp-sug-skill" key={sk.id} title={sk.summary || ''}>
                                <b>{sk.name}</b>
                                <i>{SKILL_KIND_LABEL[sk.kind] || sk.kind} · 当前{sk.current === 'auto' ? '按需自动' : sk.current === 'off' ? '关闭' : sk.current} · 因：{(sk.from_rules || []).join('、')}</i>
                                <button className="dp-btn sm" disabled={!!sugBusy} onClick={() => applySkills(it.project_id, [sk.id])}>开启</button>
                              </span>
                            ))}
                            {(it.already_on || []).map(sk => (
                              <span className="dp-sug-skill on" key={'on-' + sk.id} title={sk.summary || ''}>
                                <b>{sk.name}</b><i>已开启 · 因：{(sk.from_rules || []).join('、')}</i>
                              </span>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              ) : null}
              {!(report.projects || []).length && <div className="dp-empty ok">没有可走查的项目</div>}
              {(report.projects || []).map(pr => (
                <div className="dp-rep-proj" key={pr.id}>
                  <div className="dp-rep-proj-head">
                    <b>{pr.name}</b>
                    <span className="dp-sum-chip err">错误 {pr.summary?.error || 0}</span>
                    <span className="dp-sum-chip warn">提醒 {pr.summary?.warn || 0}</span>
                    <span className="dp-sum-chip info">提示 {pr.summary?.info || 0}</span>
                    <span className="dp-flex" />
                    <button className="dp-btn sm" onClick={() => goIssue({ project_id: pr.id, tab: 'overview' })} title="打开该项目的短剧工作室">打开项目 →</button>
                  </div>
                  {!(pr.issues || []).length && <div className="dp-empty sm ok">该项目通过走查，没有问题</div>}
                  <div className="dp-issues">
                    {(pr.issues || []).map((it, i) => (
                      <div key={i} className={'dp-issue lv-' + (it.level || 'info')}>
                        <span className="dp-issue-lv">{LV_LABEL[it.level] || '提示'}</span>
                        <span className="dp-issue-rule">{it.ruleName || it.rule}</span>
                        <span className="dp-issue-msg" title={it.message}>{it.message}{it.hint ? <i> · {it.hint}</i> : null}</span>
                        <button className="dp-btn sm" onClick={() => goIssue(it)} title="跳到对应项目的对应页签">
                          {it.tab === 'bible' ? '去故事档案' : it.tab === 'deliver' ? '去交付' : it.tab === 'director' ? '去导演台' : it.tab === 'plan' ? '去创作方案' : it.tab === 'assets' ? '去素材' : it.tab === 'overview' ? '去概览' : '去剧本'} →
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </>
          )}
        </section>

        <section className="dp-card wide">
          <div className="dp-card-head">
            <b>走查规则与定时</b><span>启停单条规则、调整阈值；0 分钟表示关闭定时自动走查</span>
            <span className="dp-flex" />
            <span className="dp-hint">{autoAt ? `上次自动走查：${fmtTime(autoAt)}（${fmtAgo(autoAt)}）` : '尚未自动走查'}</span>
          </div>
          <div className="dp-rule-top">
            <label className="dp-check"><input type="checkbox" checked={acEnabled} onChange={e => setAcEnabled(e.target.checked)} />启用自动走查</label>
            <label className="dp-inline">定时自动走查
              <select value={intervalMin} onChange={e => setIntervalMin(Number(e.target.value))}>
                <option value={0}>关闭定时</option>
                <option value={15}>每 15 分钟</option>
                <option value={30}>每 30 分钟</option>
                <option value={60}>每 1 小时</option>
                <option value={120}>每 2 小时</option>
              </select>
            </label>
            <label className="dp-inline">段落最长字数 <input type="number" value={th.segment_max_chars} min={20} max={2000} onChange={e => setTh(t => ({ ...t, segment_max_chars: e.target.value }))} /></label>
            <label className="dp-inline">段落最长秒数 <input type="number" value={th.segment_max_sec} min={2} max={120} onChange={e => setTh(t => ({ ...t, segment_max_sec: e.target.value }))} /></label>
            <label className="dp-inline">提示词最长字符 <input type="number" value={th.prompt_max_chars} min={500} max={20000} step={100} onChange={e => setTh(t => ({ ...t, prompt_max_chars: e.target.value }))} /></label>
            <label className="dp-inline">伏笔超期集数 <input type="number" value={th.thread_stale} min={1} max={50} onChange={e => setTh(t => ({ ...t, thread_stale: e.target.value }))} /></label>
            <label className="dp-inline">单集最少字数 <input type="number" value={th.min_script_chars} min={10} max={5000} step={10} onChange={e => setTh(t => ({ ...t, min_script_chars: e.target.value }))} /></label>
          </div>
          <div className="dp-rule-groups">
            {groups.map(g => (
              <div className="dp-rule-group" key={g.id}>
                <div className="dp-rule-group-t">{g.name}</div>
                <div className="dp-rule-list">
                  {(rulesByGroup[g.id] || []).map(r => {
                    const on = !disabled.includes(r.id)
                    return (
                      <label key={r.id} className={'dp-rule' + (on ? ' on' : '')} title={r.desc}>
                        <input type="checkbox" checked={on} onChange={() => toggleRule(r.id)} />
                        <span className={'dp-rule-lv lv-' + (r.level || 'info')}>{LV_LABEL[r.level] || '提示'}</span>
                        <span className="dp-rule-name">{r.name}</span>
                        <span className="dp-rule-desc">{r.desc}</span>
                      </label>
                    )
                  })}
                </div>
              </div>
            ))}
          </div>
          <div className="dp-field-row">
            <button className="dp-btn primary" onClick={saveCheckRules} disabled={!!busy}>{busy === 'crule' ? '保存中…' : '保存走查规则'}</button>
            <button className="dp-btn" onClick={() => { const r = meta && meta.rules; if (r) applyRules(r) }} disabled={!!busy}>还原</button>
            <span className="dp-hint">停用的规则不再出现在走查报告里；定时自动走查会在后台按间隔对全部项目运行并更新「最近走查」。</span>
          </div>
        </section>
      </div>

      {fix && (
        <div className="dp-mask" onClick={() => { if (!fix.busy) setFix(null) }}>
          <div className="dp-modal" onClick={e => e.stopPropagation()}>
            <div className="dp-modal-head">
              <b>一键修复 · {fix.pname}</b>
              <button className="dp-x" title="关闭" onClick={() => { if (!fix.busy) setFix(null) }}>×</button>
            </div>
            <div className="dp-modal-body">
              <div className="dp-hint">只处理可以安全自动化的项：生成缺失 / 待更新提示词、生成缺失素材图、解析缺失段落与分镜、快速扫描补故事档案、更新锁稿快照、重试失败任务。审核通过 / 退回、剧情改写、连续性冲突等仍需人工判断。</div>
              {fix.loading && <div className="dp-empty sm">正在检查可修复项…</div>}
              {!fix.loading && !(fix.actions || []).length && <div className="dp-empty ok">这个项目当前没有可以一键修复的项</div>}
              {!fix.loading && (fix.actions || []).map(a => (
                <label key={a.id} className={'dp-fix-item' + (fix.selected && fix.selected[a.id] ? ' on' : '')}>
                  <input type="checkbox" checked={!!(fix.selected && fix.selected[a.id])} onChange={() => toggleFix(a.id)} disabled={fix.busy} />
                  <div className="dp-fix-main">
                    <div className="dp-fix-t">
                      <b>{a.title}</b>
                      <span className="dp-fix-count">{a.count}</span>
                      <span className={'dp-fix-need ' + (a.needs || 'none')}>{a.needs === 'llm' ? '调用写作模型' : a.needs === 'gpu' ? '调用出图 / 队列' : '即时完成'}</span>
                      {a.async ? <span className="dp-fix-need async">后台任务</span> : null}
                    </div>
                    <div className="dp-fix-desc">{a.desc}</div>
                    {(a.targets || []).length ? <div className="dp-fix-targets">目标：{a.targets.join('、')}{a.count > (a.targets || []).length ? ` …等 ${a.count} 项` : ''}</div> : null}
                  </div>
                </label>
              ))}
              {fix.result && (
                <div className="dp-fix-result">
                  <b>执行结果</b>
                  {fix.result.map((r, i) => <div key={i} className={r.ok ? 'ok' : 'bad'}>{r.ok ? '✓' : '✕'} {r.message || r.id}{r.task_ids && r.task_ids.length ? `（后台任务 ${r.task_ids.length} 个）` : ''}</div>)}
                  <div className="dp-hint">即时修复已写入；后台任务（提示词 / 素材 / 重试）完成后，再点一次「立即走查」可核对结果。</div>
                </div>
              )}
            </div>
            <div className="dp-modal-foot">
              <button className="dp-btn" onClick={() => setFix(null)} disabled={fix.busy}>关闭</button>
              <button className="dp-btn" onClick={() => openFix({ id: fix.pid, pname: fix.pname })} disabled={fix.busy || fix.loading}>重新规划</button>
              <button className="dp-btn primary" onClick={runFix} disabled={fix.busy || fix.loading || !Object.values(fix.selected || {}).some(Boolean)}>{fix.busy ? '正在修复…' : '执行所选修复'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function histAndAuto(history, autoAt) {
  const h = Array.isArray(history) ? history : []
  if (!h.length && !autoAt) return ''
  const lastAuto = h.find(x => x.auto)
  return lastAuto ? ` · 最近自动：${fmtTime(lastAuto.at)}` : ''
}
