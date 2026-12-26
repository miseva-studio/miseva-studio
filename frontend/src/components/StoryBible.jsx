import React, { useEffect, useMemo, useRef, useState } from 'react'
import { get, post, req } from '../api.js'
import { toast, uiConfirm } from '../ui.js'
import '../storyBible.css'

/* 短剧工作室 · 故事档案 / 连续性台账 / 续卷交接（素材/方案只读，不改其他模块数据） */
const SUBS = [
  ['people', '人物'], ['relations', '关系'], ['rules', '世界规则'], ['places', '地点·道具'],
  ['threads', '伏笔'], ['knows', '所知'], ['events', '事件'], ['check', '连续性体检'], ['impact', '变更影响'], ['handoff', '续卷交接'],
]
const BIBLE_KIND_LABEL = { people: '人物', relations: '关系', worldRules: '世界规则', locations: '地点', props: '道具', threads: '伏笔', knows: '知情', events: '事件' }
const EMPTY = { people: [], relations: [], worldRules: [], locations: [], props: [], threads: [], knows: [], events: [] }
const clone = (o) => JSON.parse(JSON.stringify(o || EMPTY))
const nid = () => 'r_' + Math.random().toString(36).slice(2, 10)
const KIND_LABEL = { people: '人物', scene: '场景/衔接', thread: '伏笔', rule: '规则', knows: '知情' }
const LV_LABEL = { error: '错误', warn: '提醒', info: '提示' }

const fmtDate = (ms) => {
  if (!ms) return ''
  const d = new Date(ms < 1e12 ? ms * 1000 : ms)
  const p = (x) => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export default function StoryBible({ pid, project, cur, list = [], plan, assets = [], pad2, setTab, reload, open }) {
  const [bible, setBible] = useState(clone(EMPTY))
  const [episodes, setEpisodes] = useState([])
  const [sub, setSub] = useState('people')
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [issues, setIssues] = useState(null)
  const [checkStats, setCheckStats] = useState(null)
  const [handoff, setHandoff] = useState(null)
  const [handoffText, setHandoffText] = useState('')
  const [handoffEngine, setHandoffEngine] = useState('')
  const [note, setNote] = useState('')
  const [actualEnding, setActualEnding] = useState('')
  const [impact, setImpact] = useState(null)
  const [hist, setHist] = useState([])
  const [impactBusy, setImpactBusy] = useState('')
  const [skipLocked, setSkipLocked] = useState(true)
  const [diff, setDiff] = useState(null)
  const [diffFrom, setDiffFrom] = useState('prev')
  const [diffBusy, setDiffBusy] = useState(false)
  const [exInfo, setExInfo] = useState(null)
  const [exTask, setExTask] = useState(null)
  const [exPct, setExPct] = useState(0)
  const pollRef = useRef(null)

  const live = useMemo(() => {
    const b = bible || EMPTY
    const th = b.threads || []
    return {
      people: (b.people || []).length, relations: (b.relations || []).length, worldRules: (b.worldRules || []).length,
      locations: (b.locations || []).length, props: (b.props || []).length,
      threads: th.length, openThreads: th.filter(t => t.state !== 'closed').length,
      knows: (b.knows || []).length, events: (b.events || []).length,
    }
  }, [bible])

  const load = async () => {
    if (!pid) return
    setBusy('load'); setErr('')
    try {
      const r = await get(`/api/projects/${encodeURIComponent(pid)}/bible`)
      setBible({ ...clone(EMPTY), ...(r.bible || {}) })
      setEpisodes(r.episodes || [])
      const h = r.handoff || null
      setHandoff(h)
      if (h) {
        setHandoffText(h.text || ''); setHandoffEngine(h.engine || '')
        setNote(h.story?.note || ''); setActualEnding(h.story?.actualEnding || '')
      } else { setHandoffText(''); setHandoffEngine(''); setNote(''); setActualEnding('') }
      setIssues(null); setCheckStats(null); setDirty(false)
      setDiff(null); setDiffFrom('prev')
      try {
        const xi = await get(`/api/projects/${encodeURIComponent(pid)}/bible/extract/info`)
        setExInfo(xi)
        if (xi && xi.task && xi.task.status === 'running') startPolling(xi.task.id)
        else { setExTask((xi && xi.task) || null); setExPct(xi && xi.task ? (Number(xi.task.progress) || 0) : 0) }
      } catch (e) {}
      try {
        const im = await get(`/api/projects/${encodeURIComponent(pid)}/bible/impact`)
        setImpact((im && im.impact) || null)
        setHist((im && im.history) || [])
      } catch (e) {}
    } catch (e) { setErr('读取故事档案失败：' + (e.message || e)) }
    finally { setBusy('') }
  }
  useEffect(() => { stopPoll(); setSub('people'); setIssues(null); setCheckStats(null); load() }, [pid])
  useEffect(() => () => stopPoll(), [])

  const edit = (fn) => {
    setBible(prev => { const next = clone(prev); fn(next); return next })
    setDirty(true); setErr('')
  }
  const setField = (key, i, field, val) => edit(b => { if (b[key] && b[key][i]) b[key][i][field] = val })
  const addRow = (key, row) => edit(b => { b[key] = [...(b[key] || []), row] })
  const delRow = (key, i) => edit(b => { b[key] = (b[key] || []).filter((_, j) => j !== i) })

  const save = async (silent) => {
    setBusy('save'); if (!silent) setErr('')
    try {
      const r = await post(`/api/projects/${encodeURIComponent(pid)}/bible`, bible)
      setBible({ ...clone(EMPTY), ...(r.bible || {}) })
      setDirty(false)
      if (r.impact) setImpact(r.impact)
      if (!silent) {
        const nch = (r.changes || []).length
        toast(r.impact ? `已保存故事档案：改动 ${nch} 项，可能影响 ${r.impact.affected_count || 0} 段提示词（到「变更影响」查看）` : (nch ? '已保存故事档案' : '已保存（内容无变更）'))
      }
      return true
    } catch (e) { setErr('保存失败：' + (e.message || e)); return false }
    finally { setBusy('') }
  }
  const ensureSaved = async () => { if (dirty) await save(true) }

  const scan = async (useLlm) => {
    if (busy) return
    setErr('')
    setBusy(useLlm ? 'llm' : 'scan')
    try {
      await ensureSaved()
      const r = await post(`/api/projects/${encodeURIComponent(pid)}/bible/scan`, { use_llm: !!useLlm })
      setBible({ ...clone(EMPTY), ...(r.bible || {}) })
      setDirty(false)
      if (r.impact) setImpact(r.impact)
      const labels = { people: '人物', relations: '关系', worldRules: '规则', locations: '地点', props: '道具', threads: '伏笔', knows: '所知', events: '事件' }
      const bits = Object.entries(r.added || {}).filter(([, v]) => v).map(([k, v]) => (labels[k] || k) + ' +' + v)
      toast((useLlm ? 'AI 已通读剧本并合并档案' : '快速扫描完成') + (bits.length ? '：' + bits.join('、') : '（没有新增条目）') + (r.impact ? `，可能影响 ${r.impact.affected_count || 0} 段提示词` : ''))
      if (reload) reload()
    } catch (e) { setErr((useLlm ? 'AI 抽取失败：' : '扫描失败：') + (e.message || e)) }
    setBusy('')
  }

  const stopPoll = () => { if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null } }
  const startPolling = (taskId) => {
    if (!taskId) return
    stopPoll()
    setBusy(prev => prev || 'llm')
    setExTask({ id: taskId, status: 'running', progress: 0 })
    pollRef.current = setInterval(async () => {
      if (!pid) return
      try {
        const xi = await get(`/api/projects/${encodeURIComponent(pid)}/bible/extract/info`)
        setExInfo(xi)
        const t = xi && xi.task
        if (!t) return
        setExTask(t); setExPct(Number(t.progress) || 0)
        if (t.status && t.status !== 'running') {
          stopPoll(); setBusy('')
          if (t.status === 'done') {
            let res = {}; try { res = typeof t.result === 'string' ? JSON.parse(t.result || '{}') : (t.result || {}) } catch (e) {}
            const bits = Object.entries(res.added || {}).filter(([, v]) => v).map(([k, v]) => (BIBLE_KIND_LABEL[k] || k) + ' +' + v)
            toast(`AI 抽取完成：新抽 ${res.processed || 0} 集，复用 ${res.reused || 0} 集${(res.failed || []).length ? `，失败 ${res.failed.length} 集（再点一次会只重抽失败/变更的集）` : ''}${bits.length ? '：' + bits.join('、') : ''}`)
            await load()
          } else if (t.status === 'cancelled') {
            toast('已停止抽取（已完成的集已缓存，下次继续）')
            await load()
          } else {
            setErr('AI 抽取失败：' + (t.error || '未知错误'))
            await load()
          }
        }
      } catch (e) {}
    }, 1500)
  }
  const startExtract = async (mode) => {
    if (busy) return
    if (mode === 'full') {
      const ok = await uiConfirm('全量重抽：忽略缓存，把全部集重新抽一遍（耗时较长，但每集独立、可随时停止）。继续？', '全量重抽')
      if (!ok) return
    }
    setErr(''); setBusy('llm')
    try {
      await ensureSaved()
      const r = await post(`/api/projects/${encodeURIComponent(pid)}/bible/extract`, { mode })
      if (r && r.noop) { setBusy(''); toast(r.message || '全部集已是最新（已缓存）'); await load(); return }
      if (r && r.task_id) {
        toast(`已开始 AI 抽取：共 ${r.total || 0} 集（抽取模型：${(r.model && r.model.label) || '—'}）`)
        startPolling(r.task_id)
      } else { setBusy('') }
    } catch (e) { setErr('AI 抽取启动失败：' + (e.message || e)); setBusy('') }
  }
  const stopExtract = async () => {
    try { await post(`/api/projects/${encodeURIComponent(pid)}/bible/extract/stop`, {}) } catch (e) {}
  }

  const runCheck = async () => {
    if (busy) return
    setBusy('check'); setErr('')
    try {
      await ensureSaved()
      const r = await post(`/api/projects/${encodeURIComponent(pid)}/bible/check`, {})
      setIssues(r.issues || []); setCheckStats(r.stats || {}); setSub('check')
      toast(`连续性体检完成：提醒 ${(r.stats || {}).warn || 0} · 提示 ${(r.stats || {}).info || 0}`)
    } catch (e) { setErr('体检失败：' + (e.message || e)) }
    setBusy('')
  }

  const genHandoff = async () => {
    if (busy) return
    setBusy('handoff'); setErr('')
    try {
      await ensureSaved()
      const r = await post(`/api/projects/${encodeURIComponent(pid)}/bible/handoff`, { note, actual_ending: actualEnding, use_llm: true })
      setHandoff(r.handoff || null); setHandoffText(r.text || ''); setHandoffEngine(r.engine || 'local'); setSub('handoff')
      toast(r.engine === 'llm' ? 'AI 已生成续卷交接单' : '已生成续卷交接单（本地模板，未配置模型时自动使用）')
    } catch (e) { setErr('生成交接单失败：' + (e.message || e)) }
    setBusy('')
  }
  const saveHandoffEdit = async () => {
    if (busy) return
    setBusy('hsave'); setErr('')
    try {
      const r = await req(`/api/projects/${encodeURIComponent(pid)}/bible/handoff`, { method: 'PUT', body: JSON.stringify({ text: handoffText, note }) })
      setHandoff(r.handoff || handoff); toast('交接单修改已保存')
    } catch (e) { setErr('保存交接单失败：' + (e.message || e)) }
    setBusy('')
  }
  const download = (name, text, mime) => {
    const blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a'); a.href = url; a.download = name; a.click()
    setTimeout(() => URL.revokeObjectURL(url), 800)
  }
  const exportHandoff = (kind) => {
    if (!handoffText.trim()) return toast('请先生成续卷交接单')
    const base = (project?.name || '项目') + '-续卷交接单'
    if (kind === 'json') {
      const obj = { ...(handoff || {}), text: handoffText, story: { ...((handoff && handoff.story) || {}), note, actualEnding } }
      return download(base + '.json', JSON.stringify(obj, null, 2), 'application/json')
    }
    if (kind === 'txt') return download(base + '.txt', handoffText, 'text/plain;charset=utf-8')
    return download(base + '.md', handoffText, 'text/markdown;charset=utf-8')
  }
  const copyHandoff = async () => {
    try { await navigator.clipboard.writeText(handoffText); toast('已复制交接单正文') } catch (e) { toast('复制失败，请手动选中文本复制') }
  }
  const gotoEpisode = (epNo, scriptId) => {
    const s = (scriptId && (list || []).find(x => x.id === scriptId)) || (list || [])[epNo - 1]
    if (s && open) { open(s); if (setTab) setTab('script'); return }
    if (setTab) setTab('script')
  }

  /* ---------- 变更影响 / 历史差异 ---------- */
  const loadImpact = async () => {
    if (!pid) return
    try {
      const r = await get(`/api/projects/${encodeURIComponent(pid)}/bible/impact`)
      setImpact((r && r.impact) || null)
      setHist((r && r.history) || [])
    } catch (e) { /* 只读失败不打断页面 */ }
  }
  const runDiff = async (from) => {
    if (!pid) return
    setDiffBusy(true); setErr('')
    try {
      const r = await get(`/api/projects/${encodeURIComponent(pid)}/bible/diff?from=${encodeURIComponent(from || 'prev')}`)
      setDiff(r || null)
      if (r && Array.isArray(r.history)) setHist(r.history)
    } catch (e) { setErr('差异对比失败：' + (e.message || e)) }
    finally { setDiffBusy(false) }
  }
  const recomputeImpact = async () => {
    if (busy) return
    setImpactBusy('re'); setErr('')
    try {
      await ensureSaved()
      const r = await post(`/api/projects/${encodeURIComponent(pid)}/bible/impact`, {})
      setImpact((r && r.impact) || null)
      setDiff(null)
      if (r && r.note && !r.impact) toast(r.note)
      await loadImpact()
      if (reload) reload()
    } catch (e) { setErr('重新分析失败：' + (e.message || e)) }
    finally { setImpactBusy('') }
  }
  const applyImpact = async () => {
    if (!impact || impactBusy) return
    setImpactBusy('apply'); setErr('')
    try {
      const r = await post(`/api/projects/${encodeURIComponent(pid)}/bible/impact/apply`, { skip_locked: !!skipLocked })
      setImpact((r && r.impact) || impact)
      const bits = ['已标记 ' + (r.marked || 0) + ' 段提示词待更新']
      if (r.skipped_locked) bits.push('跳过 ' + r.skipped_locked + ' 段已锁稿')
      if (r.skipped_no_prompt) bits.push(r.skipped_no_prompt + ' 段暂无提示词')
      toast(bits.join('，'))
      if (reload) reload()
    } catch (e) { setErr('标记失败：' + (e.message || e)) }
    finally { setImpactBusy('') }
  }
  const dismissImpact = async () => {
    if (!pid || impactBusy) return
    setImpactBusy('dismiss'); setErr('')
    try {
      await post(`/api/projects/${encodeURIComponent(pid)}/bible/impact/dismiss`, {})
      setImpact(null)
      toast('已关闭本次变更提醒（已标记的待更新状态不受影响）')
      if (reload) reload()
    } catch (e) { setErr('关闭提醒失败：' + (e.message || e)) }
    finally { setImpactBusy('') }
  }
  const openImpactShot = (x) => {
    const sc = (list || []).find(s => s.id === x.script_id)
    if (x.segment_id) {
      try { localStorage.setItem('aistudio_dd_seg', x.segment_id) } catch (e) {}
      if (sc && open) open(sc)
      if (setTab) setTab('director')
      return
    }
    if (sc && open) { open(sc); if (setTab) setTab('director'); return }
    gotoEpisode(x.episode || 1, x.script_id)
  }
  const jumpSub = (k) => {
    setSub(k)
    if (k === 'impact') {
      loadImpact()
      if (!diff) runDiff(diffFrom || 'prev')
    }
  }

  return (
    <div className="bbl-wrap">
      <div className="bbl-top">
        <div className="bbl-top-l">
          <b>故事档案 · 连续性台账</b>
          <span>人物状态 / 关系 / 世界规则 / 地点道具 / 伏笔 / 知情边界 / 事件；可扫描、体检，并可生成续卷交接单</span>
        </div>
        <div className="bbl-actions">
          <button className="sbx-btn" disabled={!!busy} onClick={() => scan(false)} title="从剧本台词、场景行与素材里识别并补充空字段（不调用模型）">{busy === 'scan' ? '扫描中…' : '快速扫描'}</button>
          <button className="sbx-btn" disabled={!!busy || (exInfo && !exInfo.changed && !exInfo.running && !exInfo.task)} onClick={() => startExtract('incremental')} title="按集增量抽取：只抽新增/修改过的集（已抽过的集按内容缓存跳过），后台任务、可停止、可续跑，不覆盖人工填写">{busy === 'llm' ? `AI 抽取中 ${exPct || 0}%…` : `AI 抽取增量${exInfo && exInfo.changed ? `（${exInfo.changed} 集待抽）` : ''}`}</button>
          <button className="sbx-btn" disabled={!!busy} onClick={() => startExtract('full')} title="忽略缓存，把全部集重新抽一遍（每集独立，可随时停止）">全量重抽</button>
          {busy === 'llm' && <button className="sbx-btn danger" onClick={stopExtract} title="停止抽取：已完成的集已缓存，下次继续">停止抽取</button>}
          <button className="sbx-btn" disabled={!!busy} onClick={runCheck} title="规则体检：未登记角色、退场后出场、场次时间跳变、地点未登记、伏笔超期">{busy === 'check' ? '体检中…' : '连续性体检'}</button>
          <button className={'sbx-btn' + (dirty ? ' primary' : '')} disabled={!!busy || !dirty} onClick={() => save(false)} title="保存故事档案">{busy === 'save' ? '保存中…' : (dirty ? '保存 *' : '已保存')}</button>
        </div>
      </div>

      <div className="bbl-stats">
        {[['人物', live.people], ['关系', live.relations], ['世界规则', live.worldRules], ['地点', live.locations], ['道具', live.props],
          ['伏笔', live.openThreads + ' 未收 / ' + live.threads], ['知情', live.knows], ['事件', live.events]].map(([k, v]) => (
          <span className="bbl-stat" key={k}>{k} <b>{v}</b></span>
        ))}
        <span className="bbl-stat ghost">剧本 {episodes.length} 集</span>
        {dirty && <span className="bbl-stat warn">有未保存修改</span>}
      </div>
      {exInfo && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 12, color: '#8f9bb0', margin: '4px 0 2px' }}>
          <span>抽取模型：<b style={{ color: '#9fc2ff' }}>{(exInfo.model && exInfo.model.label) || '未配置'}</b></span>
          <span>已抽取缓存：<b style={{ color: '#eaf1ff' }}>{exInfo.cached}</b>/{exInfo.total} 集</span>
          {exInfo.changed > 0 && <span style={{ color: '#ffcc66' }}>待抽 / 已变更 {exInfo.changed} 集</span>}
          {(busy === 'llm' || exInfo.running) && <span>抽取中 {exPct || 0}%{exTask && exTask.result && exTask.result.total ? `（${(exTask.result.processed || 0) + (exTask.result.reused || 0) + (exTask.result.failed || 0)}/${exTask.result.total} 集）` : ''}</span>}
          {(busy === 'llm' || exInfo.running) && <span style={{ flex: '1 1 120px', height: 4, background: '#1a2740', borderRadius: 3, overflow: 'hidden', minWidth: 100, maxWidth: 260 }}><i style={{ display: 'block', height: '100%', width: (exPct || 0) + '%', background: 'linear-gradient(90deg,#4c8dff,#3aa6e0)' }} /></span>}
          <span style={{ opacity: .75 }}>默认本机轻量模型优先（无 API 也能用）；可在「服务与接口 → 写作与分镜 → 按用途单独指定 → 故事档案抽取」改指定模型</span>
        </div>
      )}

      {err && <div className="bbl-err">{err}</div>}

      <div className="bbl-subs">
        {SUBS.map(([k, lb]) => (
          <button key={k} className={'bbl-sub' + (sub === k ? ' on' : '')} onClick={() => jumpSub(k)}>
            {lb}{k === 'check' && checkStats ? <i>{checkStats.warn || 0}</i> : null}
            {k === 'impact' && impact && impact.unmarked > 0 ? <i>{impact.unmarked}</i> : null}
          </button>
        ))}
      </div>

      <div className="bbl-body">
        {busy === 'load' && <div className="bbl-empty">正在读取故事档案…</div>}

        {sub === 'people' && (
          <div className="bbl-sec">
            <div className="bbl-sec-head"><b>人物</b><span>状态写清「截至最新一集」；如果人物在第 N 集死亡/退场，在状态里写「第N集死亡」可让体检发现后续集误出场</span></div>
            <div className="bbl-scroll">
              {!!(bible.people || []).length && (
                <div className="bbl-head people"><span>人物</span><span>定位</span><span>别名/称呼</span><span>身份与性格</span><span>当前状态</span><span>备注</span><span /></div>
              )}
              {(bible.people || []).map((p, i) => (
                <div className="bbl-row people" key={p.id || i}>
                  <input value={p.name || ''} onChange={e => setField('people', i, 'name', e.target.value)} placeholder="角色名" />
                  <input value={p.role || ''} onChange={e => setField('people', i, 'role', e.target.value)} placeholder="主角/反派/配角" />
                  <input value={p.aliases || ''} onChange={e => setField('people', i, 'aliases', e.target.value)} placeholder="用逗号分隔" />
                  <input value={p.identity || ''} onChange={e => setField('people', i, 'identity', e.target.value)} placeholder="身份、性格" />
                  <input value={p.state || ''} onChange={e => setField('people', i, 'state', e.target.value)} placeholder="在世 / 受伤 / 第N集死亡 / 当前目标" />
                  <input value={p.note || ''} onChange={e => setField('people', i, 'note', e.target.value)} placeholder="补充" />
                  <button className="bbl-x" title="删除" onClick={() => delRow('people', i)}>×</button>
                </div>
              ))}
              {!(bible.people || []).length && <div className="bbl-empty">还没有人物：点「快速扫描」自动识别台词角色，或「AI 抽取合并」通读剧本。</div>}
            </div>
            <button className="sbx-btn" onClick={() => addRow('people', { id: nid(), name: '', role: '', aliases: '', identity: '', state: '', note: '' })}>＋ 添加人物</button>
          </div>
        )}

        {sub === 'relations' && (
          <div className="bbl-sec">
            <div className="bbl-sec-head"><b>人物关系</b><span>写清关系类型与变化张力（如：宿敌、父女、同盟、表面合作）</span></div>
            <div className="bbl-scroll">
              {!!(bible.relations || []).length && <div className="bbl-head rel"><span>角色 A</span><span>角色 B</span><span>关系</span><span>变化 / 张力</span><span /></div>}
              {(bible.relations || []).map((r, i) => (
                <div className="bbl-row rel" key={r.id || i}>
                  <input value={r.a || ''} onChange={e => setField('relations', i, 'a', e.target.value)} placeholder="角色 A" />
                  <input value={r.b || ''} onChange={e => setField('relations', i, 'b', e.target.value)} placeholder="角色 B" />
                  <input value={r.type || ''} onChange={e => setField('relations', i, 'type', e.target.value)} placeholder="宿敌 / 父女 / 同盟" />
                  <input value={r.note || ''} onChange={e => setField('relations', i, 'note', e.target.value)} placeholder="变化或张力" />
                  <button className="bbl-x" title="删除" onClick={() => delRow('relations', i)}>×</button>
                </div>
              ))}
              {!(bible.relations || []).length && <div className="bbl-empty">还没有人物关系。</div>}
            </div>
            <button className="sbx-btn" onClick={() => addRow('relations', { id: nid(), a: '', b: '', type: '', note: '' })}>＋ 添加关系</button>
          </div>
        )}

        {sub === 'rules' && (
          <div className="bbl-sec">
            <div className="bbl-sec-head"><b>世界规则 / 铁律</b><span>设定底线：能力来源与代价、社会规则、不能打破的禁忌；续卷交接会一并带上</span></div>
            {(bible.worldRules || []).map((r, i) => (
              <div className="bbl-rule-row" key={r.id || i}>
                <span className="bbl-dot">◆</span>
                <input value={r.text || ''} onChange={e => setField('worldRules', i, 'text', e.target.value)} placeholder="例如：鉴宝能力来自家族血脉，每次使用会消耗寿元" />
                <button className="bbl-x" title="删除" onClick={() => delRow('worldRules', i)}>×</button>
              </div>
            ))}
            {!(bible.worldRules || []).length && <div className="bbl-empty">还没有世界规则。</div>}
            <button className="sbx-btn" onClick={() => addRow('worldRules', { id: nid(), text: '', pinned: true })}>＋ 添加规则</button>
          </div>
        )}

        {sub === 'places' && (
          <div className="bbl-two">
            <div className="bbl-sec">
              <div className="bbl-sec-head"><b>地点</b><span>反复出现的场景与特征</span></div>
              {(bible.locations || []).map((x, i) => (
                <div className="bbl-pair-row" key={x.id || i}>
                  <input value={x.name || ''} onChange={e => setField('locations', i, 'name', e.target.value)} placeholder="地点" />
                  <input value={x.note || ''} onChange={e => setField('locations', i, 'note', e.target.value)} placeholder="特征 / 用途" />
                  <button className="bbl-x" title="删除" onClick={() => delRow('locations', i)}>×</button>
                </div>
              ))}
              {!(bible.locations || []).length && <div className="bbl-empty">还没有地点。</div>}
              <button className="sbx-btn" onClick={() => addRow('locations', { id: nid(), name: '', note: '' })}>＋ 添加地点</button>
            </div>
            <div className="bbl-sec">
              <div className="bbl-sec-head"><b>关键道具</b><span>影响剧情或伏笔的物件</span></div>
              {(bible.props || []).map((x, i) => (
                <div className="bbl-pair-row" key={x.id || i}>
                  <input value={x.name || ''} onChange={e => setField('props', i, 'name', e.target.value)} placeholder="道具" />
                  <input value={x.note || ''} onChange={e => setField('props', i, 'note', e.target.value)} placeholder="作用" />
                  <button className="bbl-x" title="删除" onClick={() => delRow('props', i)}>×</button>
                </div>
              ))}
              {!(bible.props || []).length && <div className="bbl-empty">还没有道具。</div>}
              <button className="sbx-btn" onClick={() => addRow('props', { id: nid(), name: '', note: '' })}>＋ 添加道具</button>
            </div>
          </div>
        )}

        {sub === 'threads' && (
          <div className="bbl-sec">
            <div className="bbl-sec-head"><b>伏笔 / 悬念</b><span>未回收的伏笔超过 3 集会在体检里提醒；已回收的标「已回收」防止重复埋设</span></div>
            <div className="bbl-scroll">
              {!!(bible.threads || []).length && <div className="bbl-head th"><span>伏笔 / 悬念</span><span>状态</span><span>集数</span><span>说明</span><span /></div>}
              {(bible.threads || []).map((t, i) => (
                <div className="bbl-row th" key={t.id || i}>
                  <input value={t.title || ''} onChange={e => setField('threads', i, 'title', e.target.value)} placeholder="未解决的悬念" />
                  <select value={t.state === 'closed' ? 'closed' : 'open'} onChange={e => setField('threads', i, 'state', e.target.value)}>
                    <option value="open">未回收</option>
                    <option value="closed">已回收</option>
                  </select>
                  <input value={t.episode || ''} onChange={e => setField('threads', i, 'episode', e.target.value.replace(/[^\d]/g, '').slice(0, 3))} placeholder="集" />
                  <input value={t.note || ''} onChange={e => setField('threads', i, 'note', e.target.value)} placeholder="说明 / 回收方向" />
                  <button className="bbl-x" title="删除" onClick={() => delRow('threads', i)}>×</button>
                </div>
              ))}
              {!(bible.threads || []).length && <div className="bbl-empty">还没有伏笔：AI 抽取会自动找未解决的悬念。</div>}
            </div>
            <button className="sbx-btn" onClick={() => addRow('threads', { id: nid(), title: '', state: 'open', episode: '', note: '' })}>＋ 添加伏笔</button>
          </div>
        )}

        {sub === 'knows' && (
          <div className="bbl-sec">
            <div className="bbl-sec-head"><b>知情边界（角色所知 / 观众所知）</b><span>谁已经知道了什么、观众知道但角色不知道什么——写反转与误会时必看</span></div>
            <div className="bbl-scroll">
              {!!(bible.knows || []).length && <div className="bbl-head kn"><span>谁</span><span>知道什么</span><span>集数</span><span /></div>}
              {(bible.knows || []).map((k, i) => (
                <div className="bbl-row kn" key={k.id || i}>
                  <select value={k.kind === 'audience' ? 'audience' : 'character'} onChange={e => { const kind = e.target.value; edit(b => { b.knows[i].kind = kind; if (kind === 'audience') b.knows[i].who = '观众' }) }}>
                    <option value="character">角色</option>
                    <option value="audience">观众</option>
                  </select>
                  <input value={k.who || ''} disabled={k.kind === 'audience'} onChange={e => setField('knows', i, 'who', e.target.value)} placeholder="角色名" />
                  <input value={k.topic || ''} onChange={e => setField('knows', i, 'topic', e.target.value)} placeholder="知道了什么事" />
                  <input value={k.episode || ''} onChange={e => setField('knows', i, 'episode', e.target.value.replace(/[^\d]/g, '').slice(0, 3))} placeholder="集" />
                  <button className="bbl-x" title="删除" onClick={() => delRow('knows', i)}>×</button>
                </div>
              ))}
              {!(bible.knows || []).length && <div className="bbl-empty">还没有知情记录。</div>}
            </div>
            <button className="sbx-btn" onClick={() => addRow('knows', { id: nid(), kind: 'character', who: '', topic: '', episode: '' })}>＋ 添加知情条目</button>
          </div>
        )}

        {sub === 'events' && (
          <div className="bbl-sec">
            <div className="bbl-sec-head"><b>关键事件</b><span>已发生的重要剧情节点（含退场、身份揭露、关系反转）</span></div>
            <div className="bbl-scroll">
              {!!(bible.events || []).length && <div className="bbl-head ev"><span>集数</span><span>事件</span><span>关键</span><span /></div>}
              {(bible.events || []).map((e, i) => (
                <div className="bbl-row ev" key={e.id || i}>
                  <input value={e.episode || ''} onChange={ev => setField('events', i, 'episode', ev.target.value.replace(/[^\d]/g, '').slice(0, 3))} placeholder="集" />
                  <input value={e.text || ''} onChange={ev => setField('events', i, 'text', ev.target.value)} placeholder="事件描述" />
                  <label className="bbl-cb"><input type="checkbox" checked={!!e.major} onChange={ev => setField('events', i, 'major', ev.target.checked)} />关键</label>
                  <button className="bbl-x" title="删除" onClick={() => delRow('events', i)}>×</button>
                </div>
              ))}
              {!(bible.events || []).length && <div className="bbl-empty">还没有事件记录。</div>}
            </div>
            <button className="sbx-btn" onClick={() => addRow('events', { id: nid(), episode: '', text: '', major: false })}>＋ 添加事件</button>
          </div>
        )}

        {sub === 'check' && (
          <div className="bbl-sec">
            <div className="bbl-sec-head">
              <b>连续性体检</b><span>只读规则检查（不调用模型、不改数据）：未登记角色、退场后出场、场次时间跳变、地点未登记、伏笔超期</span>
              <span className="bbl-flex" />
              <button className="sbx-btn" disabled={!!busy} onClick={runCheck}>{busy === 'check' ? '体检中…' : '重新体检'}</button>
            </div>
            {!issues && <div className="bbl-empty">点右上角「连续性体检」，按当前已保存的故事档案与各集剧本检查。</div>}
            {issues && (
              <>
                <div className="bbl-check-sum">
                  <span className="bbl-stat">问题 <b>{checkStats?.total ?? issues.length}</b></span>
                  <span className="bbl-stat warn">提醒 <b>{checkStats?.warn ?? 0}</b></span>
                  <span className="bbl-stat">提示 <b>{checkStats?.info ?? 0}</b></span>
                  <span className="bbl-hint">建议先看「提醒」，提示项可按需处理</span>
                </div>
                {!issues.length && <div className="bbl-empty ok">没有发现连续性问题。</div>}
                <div className="bbl-issues">
                  {issues.map((it, i) => (
                    <div key={i} className={'bbl-issue lv-' + (it.level || 'info')}>
                      <span className="bbl-issue-lv">{LV_LABEL[it.level] || '提示'}</span>
                      <span className="bbl-issue-kind">{KIND_LABEL[it.kind] || it.kind || '检查'}</span>
                      <span className="bbl-issue-msg">{it.message}{it.hint ? <i> · {it.hint}</i> : null}</span>
                      {(it.script_id || it.episode > 0) && (
                        <button className="sbx-btn" onClick={() => gotoEpisode(it.episode || 0, it.script_id)}>去第{it.episode || 1}集 →</button>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {sub === 'impact' && (
          <div className="bbl-impact">
            <div className="bbl-sec">
              <div className="bbl-sec-head">
                <b>变更影响（提示词复核提醒）</b>
                <span>故事档案改动后，按人物 / 别名 / 关系 / 地点道具 / 伏笔 / 事件关键词与集数，匹配出可能受影响的段落；可一键标记提示词「待更新」</span>
                <span className="bbl-flex" />
                <button className="sbx-btn" disabled={!!busy || impactBusy === 're'} onClick={recomputeImpact}>{impactBusy === 're' ? '分析中…' : '重新分析'}</button>
              </div>
              {!impact ? (
                <div className="bbl-empty">还没有档案变更影响记录。修改并保存故事档案（或点「重新分析」）后，这里会列出可能受影响的段落。</div>
              ) : (
                <>
                  <div className="bbl-imp-stats">
                    <span className="bbl-stat">变更 <b>{(impact.changes || []).length}</b> 项</span>
                    <span className="bbl-stat">受影响 <b>{impact.affected_count || 0}</b> 段</span>
                    <span className="bbl-stat">有提示词 <b>{impact.with_prompt || 0}</b> 段</span>
                    <span className="bbl-stat">已锁稿 <b>{impact.locked || 0}</b> 段</span>
                    <span className="bbl-stat warn">未标记 <b>{impact.unmarked || 0}</b> 段</span>
                    {impact.global ? <span className="bbl-stat warn">世界规则变更 · 全剧生效</span> : null}
                    <span className="bbl-flex" />
                    {impact.applied_at ? <span className="bbl-hint">上次标记：{fmtDate(impact.applied_at)}（{(impact.applied || []).length} 段）</span> : null}
                  </div>
                  <div className="bbl-imp-ops">
                    <label className="bbl-hint bbl-imp-chk">
                      <input type="checkbox" checked={skipLocked} onChange={e => setSkipLocked(e.target.checked)} /> 跳过已锁稿的段（不自动标记，仍列在这里供人工复核）
                    </label>
                    <button className="sbx-btn primary" disabled={!!impactBusy || !(impact.unmarked > 0)} onClick={applyImpact}>{impactBusy === 'apply' ? '标记中…' : '把未标记的段标为「提示词待更新」'}</button>
                    <button className="sbx-btn" disabled={!!impactBusy} onClick={dismissImpact} title="清除本次变更提醒（不影响已标记的待更新状态）">关闭提醒</button>
                  </div>
                  <div className="bbl-imp-sub"><b>本次变更（{(impact.changes || []).length}）</b><span className="bbl-hint">改动明细；软字幕 / 提示词生成等下游环节会重新读取故事档案</span></div>
                  <div className="bbl-imp-changes">
                    {(impact.changes || []).map((ch, i) => (
                      <div className="bbl-imp-ch" key={i}>
                        <span className={'bbl-op ' + (ch.op || 'changed')}>{ch.op === 'added' ? '＋新增' : ch.op === 'removed' ? '－移除' : '～修改'}</span>
                        <b className="bbl-imp-label">{ch.label}</b>
                        <span className="bbl-imp-text">{ch.text}</span>
                      </div>
                    ))}
                    {!(impact.changes || []).length && <div className="bbl-empty">没有变更明细</div>}
                  </div>
                  <div className="bbl-imp-sub"><b>受影响段落（{impact.affected_count || 0}）</b><span className="bbl-hint">按集 / 段顺序；已带「已标记待更新」的段可以直接去导演台重新生成提示词</span></div>
                  <div className="bbl-scroll bbl-imp-list">
                    {(impact.affected || []).map(x => (
                      <div className="bbl-imp-row" key={x.shot_id}>
                        <span className="bbl-imp-ep">第{x.episode || '?'}集 · 段{x.idx}</span>
                        <b className="bbl-imp-title">{x.title || '未命名'}</b>
                        <div className="bbl-imp-tags">
                          {(x.reasons || []).map((rs, i) => <span key={i} className="bbl-imp-reason">{rs}</span>)}
                          {x.has_prompt ? <span className="bbl-tag ok">有提示词 {x.prompt_chars} 字</span> : <span className="bbl-tag">无提示词</span>}
                          {x.locked ? <span className="bbl-tag warn">已锁稿</span> : null}
                          {x.chosen ? <span className="bbl-tag">已成片</span> : null}
                          {x.stale_by_bible ? <span className="bbl-tag warn">已标记待更新</span> : null}
                          {x.video_stale && x.video_stale.indexOf('故事档案') >= 0 ? <span className="bbl-tag warn">成片需复核</span> : null}
                        </div>
                        {x.prompt_stale && !x.stale_by_bible ? <span className="bbl-hint">现有提醒：{x.prompt_stale}</span> : null}
                        <button className="sbx-btn" onClick={() => openImpactShot(x)}>{x.segment_id ? '打开该段 →' : ('去第' + (x.episode || 1) + '集 →')}</button>
                      </div>
                    ))}
                    {!(impact.affected || []).length && <div className="bbl-empty">没有受影响的段落</div>}
                  </div>
                </>
              )}
            </div>

            <div className="bbl-sec">
              <div className="bbl-sec-head"><b>历史版本差异对比</b><span>每次保存有改动时自动留快照（最多 10 个）；可对比任意两版或与当前档案</span></div>
              <div className="bbl-imp-ops">
                <span className="bbl-hint">从</span>
                <select value={diffFrom} onChange={e => { const v = e.target.value; setDiffFrom(v); runDiff(v) }}>
                  <option value="prev">上一版（默认）</option>
                  {(hist || []).filter(x => x && x.rev !== undefined).map(x => (
                    <option key={x.rev} value={String(x.rev)}>第 {x.rev} 版 · {fmtDate(x.at) || '基线'}{x.by ? ' · ' + x.by : ''}{x.changes_count ? ' · ' + x.changes_count + ' 项' : ''}</option>
                  ))}
                </select>
                <span className="bbl-hint">→ 当前</span>
                <button className="sbx-btn" disabled={diffBusy} onClick={() => runDiff(diffFrom)}>{diffBusy ? '对比中…' : '刷新对比'}</button>
                {diff && diff.note ? <span className="bbl-hint">{diff.note}</span> : null}
                {diff && diff.total !== undefined && !diff.note ? <span className="bbl-hint">共 {diff.total} 项变更（{diff.from?.label || '—'} → {diff.to?.label || '当前'}）</span> : null}
              </div>
              {diff && (diff.changes || []).length ? (
                <div className="bbl-diff-list">
                  {(diff.changes || []).map((ch, i) => (
                    <div className="bbl-diff-item" key={i}>
                      <div className="bbl-diff-h">
                        <span className={'bbl-op ' + (ch.op || 'changed')}>{ch.op === 'added' ? '＋新增' : ch.op === 'removed' ? '－移除' : '～修改'}</span>
                        <b>{ch.label}</b>
                        {ch.kind ? <span className="bbl-tag">{BIBLE_KIND_LABEL[ch.kind] || ch.kind}</span> : null}
                      </div>
                      {ch.op === 'changed' && (ch.fields || []).length ? (
                        <div className="bbl-diff-fields">
                          {(ch.fields || []).map((f, j) => (
                            <div className="bbl-diff-f" key={j}>
                              <span className="bbl-diff-fk">{f.label}</span>
                              <span className="bbl-diff-old">{f.old}</span>
                              <span className="bbl-diff-arrow">→</span>
                              <span className="bbl-diff-new">{f.new}</span>
                            </div>
                          ))}
                        </div>
                      ) : <div className="bbl-diff-text">{ch.text}</div>}
                    </div>
                  ))}
                </div>
              ) : (!diffBusy && diff && !diff.note ? <div className="bbl-empty">两版之间没有差异</div> : null)}
            </div>
          </div>
        )}

        {sub === 'handoff' && (
          <div className="bbl-handoff">
            <div className="bbl-sec">
              <div className="bbl-sec-head"><b>续卷交接单</b><span>给「下一卷 / 下一季」看的交接包：上卷结尾、人物现状、世界规则、未回收伏笔、制作约定与开篇建议</span></div>
              <div className="bbl-grid2">
                <div className="bbl-field">
                  <label>交接人补充说明（可选）</label>
                  <textarea rows={3} value={note} onChange={e => setNote(e.target.value)} placeholder="例如：下一卷换新反派；主角年龄成长两岁；某角色暂不回归…" />
                </div>
                <div className="bbl-field">
                  <label>该集实际结尾（可选，不改剧本原文）</label>
                  <textarea rows={3} value={actualEnding} onChange={e => setActualEnding(e.target.value)} placeholder="留空则自动取最后一集正文结尾" />
                </div>
              </div>
              <div className="bbl-handoff-ops">
                <button className="sbx-btn primary" disabled={!!busy} onClick={genHandoff}>{busy === 'handoff' ? '正在生成交接单…' : '生成续卷交接单'}</button>
                <span className="bbl-hint">会优先用大模型整理润色；未配置模型或调用失败时自动用本地模板生成</span>
                {handoff && (
                  <span className="bbl-hint">
                    上次生成：截至第{handoff.source?.episode || 0}集{handoff.source?.at ? ' · ' + fmtDate(handoff.source.at) : ''}{handoffEngine === 'llm' ? ' · AI 润色' : ' · 本地模板'}{handoff.edited ? ' · 已人工修改' : ''}
                  </span>
                )}
              </div>
              <textarea className="bbl-handoff-text" rows={16} value={handoffText} onChange={e => { setHandoffText(e.target.value); setErr('') }} placeholder="点「生成续卷交接单」后在这里显示，可继续手动修改…" spellCheck={false} />
              <div className="bbl-handoff-ops">
                <button className="sbx-btn" disabled={!!busy || !handoffText.trim()} onClick={saveHandoffEdit}>{busy === 'hsave' ? '保存中…' : '保存修改'}</button>
                <button className="sbx-btn" disabled={!handoffText.trim()} onClick={copyHandoff}>复制</button>
                <button className="sbx-btn" disabled={!handoffText.trim()} onClick={() => exportHandoff('md')}>下载 MD</button>
                <button className="sbx-btn" disabled={!handoffText.trim()} onClick={() => exportHandoff('txt')}>下载 TXT</button>
                <button className="sbx-btn" disabled={!handoffText.trim()} onClick={() => exportHandoff('json')}>下载 JSON</button>
                <span className="bbl-flex" />
                <span className="bbl-hint">{handoffText ? handoffText.length.toLocaleString() + ' 字' : ''}</span>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
