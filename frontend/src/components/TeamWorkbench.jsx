import React, { useEffect, useMemo, useRef, useState } from 'react'
import { get, post } from '../api.js'
import { toast, uiConfirm } from '../ui.js'
import '../team.css'

/* 项目分工（协作 v1）：派单 → 任务包/交回包 → 成员交回或导入 → 验收台（通过写回主项目 / 返修批注）。 */
const enc = encodeURIComponent
const CATS = [['script', '剧本与分段'], ['assets', '美术与素材'], ['prompt', '提示词与镜头'], ['edit_sound', '剪辑与声音'], ['mix', '综合制作']]
const CAT_LABEL = Object.fromEntries(CATS)
const ST_CLS = { dispatched: 'disp', submitted: 'sub', accepted: 'acc', rework: 'rew', cancelled: 'can' }
const ST_TEXT = { dispatched: '已派单', submitted: '待验收', accepted: '已验收', rework: '需返修', cancelled: '已取消' }
const FILE_LABEL = { ref: '参考附件', deliver: '成果附件', rework: '返修附件' }
const fmtTime = (ts) => {
  if (!ts) return '—'
  const d = new Date(ts < 1e12 ? ts * 1000 : ts)
  const p = (x) => String(x).padStart(2, '0')
  return `${d.getMonth() + 1}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
const trunc = (s, n = 90) => { const t = String(s || '').replace(/\s+/g, ' '); return t.length > n ? t.slice(0, n) + '…' : t }

const draftOf = (task) => {
  const pkg = (task && task.package) || {}
  const sub = (task && task.submission) || {}
  const subMap = {}
  for (const it of (sub.items || [])) subMap[it.shot_id] = it
  const out = {}
  for (const it of (pkg.items || [])) {
    const s = subMap[it.shot_id] || {}
    out[it.shot_id] = { prompt: s.prompt !== undefined ? s.prompt : (it.prompt || ''), content: s.content !== undefined ? s.content : (it.content || '') }
  }
  return out
}
const changedItems = (task, draft) => {
  const pkg = (task && task.package) || {}
  const out = []
  for (const it of (pkg.items || [])) {
    const d = draft[it.shot_id] || {}
    const p = d.prompt !== undefined ? d.prompt : (it.prompt || '')
    const c = d.content !== undefined ? d.content : (it.content || '')
    const one = { shot_id: it.shot_id }
    if (String(p) !== String(it.prompt || '')) one.prompt = p
    if (String(c) !== String(it.content || '')) one.content = c
    if (one.prompt !== undefined || one.content !== undefined) out.push(one)
  }
  return out
}

export default function TeamWorkbench({ pid, cur, shots = [], pad2, setTab, reload }) {
  const sid = (cur && cur.id) || ''
  const scriptShots = useMemo(() => (shots || []).filter(s => s && s.script_id === sid).sort((a, b) => (a.idx || 0) - (b.idx || 0)), [shots, sid])
  const [data, setData] = useState(null)
  const [view, setView] = useState('list')
  const [tid, setTid] = useState('')
  const [detail, setDetail] = useState(null)
  const [busy, setBusy] = useState('')
  const [form, setForm] = useState({ title: '', category: 'prompt', scope: 'episode', assignee: '', requirement: '', shot_ids: [] })
  const [draft, setDraft] = useState({})
  const [note, setNote] = useState('')
  const [reviewText, setReviewText] = useState('')
  const refRef = useRef(null); const deliverRef = useRef(null); const importRef = useRef(null)

  const loadList = async () => {
    if (!sid) { setData(null); return }
    try { setData((await get(`/api/projects/${enc(pid)}/team?script_id=${enc(sid)}`)) || null) } catch (e) { toast('读取分工任务失败：' + (e.message || e)) }
  }
  const applyDetail = (t) => { setDetail(t || null); setDraft(draftOf(t)) }
  const openTask = async (id) => {
    setTid(id)
    try {
      const r = await get(`/api/team/${enc(id)}`)
      applyDetail(r && r.task)
      setNote(''); setReviewText(''); setView('detail')
    } catch (e) { toast('读取任务失败：' + (e.message || e)) }
  }
  const refreshDetail = async (id) => {
    const useId = id || tid
    if (!useId) return
    try { const r = await get(`/api/team/${enc(useId)}`); applyDetail(r && r.task) } catch (e) {}
    await loadList()
  }
  useEffect(() => { setView('list'); setTid(''); setDetail(null); loadList() }, [sid, pid])

  const pad = (n) => pad2 ? pad2(n) : String(n || 0).padStart(2, '0')
  const statusTag = (st) => <span className={'tm-tag ' + (ST_CLS[st] || '')}>{ST_TEXT[st] || st}</span>

  const downloadJson = (filename, obj) => {
    const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = filename || 'package.json'; a.click()
    setTimeout(() => URL.revokeObjectURL(url), 800)
  }
  const exportPkg = async (id, type, silent) => {
    try {
      const r = await get(`/api/team/${enc(id)}/export?type=${type || 'dispatch'}`)
      if (r && r.payload) { downloadJson(r.filename, r.payload); if (!silent) toast('已导出：' + r.filename) }
    } catch (e) { toast('导出失败：' + (e.message || e)) }
  }

  const createTask = async () => {
    if (busy) return
    if (form.scope === 'shots' && !form.shot_ids.length) { toast('请勾选要派单的段'); return }
    setBusy('create')
    try {
      const r = await post(`/api/projects/${enc(pid)}/team`, { script_id: sid, ...form, shot_ids: form.scope === 'shots' ? form.shot_ids : [] })
      toast('已派单：' + (r.task && r.task.title))
      setForm({ title: '', category: 'prompt', scope: 'episode', assignee: '', requirement: '', shot_ids: [] })
      await loadList()
      if (r.task && r.task.id) await openTask(r.task.id)
    } catch (e) { toast('创建派单失败：' + (e.message || e)) } finally { setBusy('') }
  }

  const submitTask = async () => {
    if (!detail || busy) return
    const items = changedItems(detail, draft)
    if (!items.length) { toast('还没有修改：请至少改一段的提示词或剧本正文'); return }
    setBusy('submit')
    try {
      const r = await post(`/api/team/${enc(detail.id)}/submit`, { items, note })
      applyDetail(r.task); setNote('')
      toast(`已交回 ${items.length} 段修改，等待验收`)
      await loadList()
    } catch (e) { toast('交回失败：' + (e.message || e)) } finally { setBusy('') }
  }

  const onImportFile = async (e) => {
    const f = e.target.files && e.target.files[0]
    try { e.target.value = '' } catch (err) {}
    if (!f || !detail) return
    const rd = new FileReader()
    rd.onload = async () => {
      let payload = null
      try { payload = JSON.parse(String(rd.result || '')) } catch (err) { toast('交回包不是合法 JSON'); return }
      setBusy('import')
      try {
        const r = await post(`/api/team/${enc(detail.id)}/import`, { payload })
        applyDetail(r.task)
        toast('已导入交回包（' + ((r.task.submission && r.task.submission.items && r.task.submission.items.length) || 0) + ' 段），等待验收')
        await loadList()
      } catch (err2) { toast('导入失败：' + (err2.message || err2)) } finally { setBusy('') }
    }
    rd.onerror = () => toast('读取交回包文件失败')
    rd.readAsText(f, 'utf-8')
  }

  const uploadFile = async (file, kind) => {
    if (!file || !detail) return
    const fd = new FormData()
    fd.append('file', file); fd.append('kind', kind)
    setBusy('file')
    try {
      const r = await fetch(`/api/team/${enc(detail.id)}/files?kind=${enc(kind)}`, { method: 'POST', body: fd })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(j.detail || ('HTTP ' + r.status))
      applyDetail(j.task)
      toast('已上传' + (FILE_LABEL[kind] || '附件') + '：' + file.name)
      await loadList()
    } catch (e) { toast('上传失败：' + (e.message || e)) } finally { setBusy('') }
  }

  const review = async (decision) => {
    if (!detail || busy) return
    const notes = String(reviewText || '').split('\n').map(x => x.trim()).filter(Boolean)
    if (decision === 'rework' && !notes.length) { toast('请填写返修批注（每行一条）'); return }
    if (decision === 'accepted') {
      const ok = await uiConfirm('通过验收？\n交回内容会写回主项目：提示词写入段提示词（旧稿进历史版本），剧本正文写入本段剧本。', '通过并写回主项目')
      if (!ok) return
    }
    setBusy(decision)
    try {
      const r = await post(`/api/team/${enc(detail.id)}/review`, { decision, notes })
      applyDetail(r.task); setReviewText('')
      if (decision === 'accepted') {
        const n = ((r.task.review && r.task.review.applied) || []).length
        toast(`已通过验收${n ? '，写回主项目 ' + n + ' 段' : '（交回内容与主项目一致，无需写回）'}`)
        if (reload) await reload()
      } else toast('已退回返修，等待成员按批注修改后重新交回')
      await loadList()
    } catch (e) { toast('验收操作失败：' + (e.message || e)) } finally { setBusy('') }
  }

  const cancelTask = async (id) => {
    const ok = await uiConfirm('取消这个派单任务？取消后成员不能再交回。', '取消任务')
    if (!ok) return
    setBusy('cancel')
    try {
      const r = await post(`/api/team/${enc(id)}/cancel`, {})
      if (detail && detail.id === id) applyDetail(r.task)
      toast('已取消任务')
      await loadList()
    } catch (e) { toast('取消失败：' + (e.message || e)) } finally { setBusy('') }
  }

  /* ---------- 列表 ---------- */
  const renderList = () => {
    const tasks = (data && data.tasks) || []
    const st = (data && data.stats) || {}
    return (
      <>
        {!tasks.length && <div className="tm-card"><div className="tm-empty">本集还没有分工任务。点右上「＋ 新建派单」，把提示词/剧本/美术/剪辑交给协作者，交回后在这里验收并写回主项目。</div></div>}
        {tasks.map(t => (
          <div key={t.id} className="tm-task" onClick={() => openTask(t.id)}>
            <div className="tm-task-t">
              <b>{t.title || '未命名任务'}</b>
              <span>{t.category_label}{t.assignee ? ' · 负责人：' + t.assignee : ''} · 共 {t.item_count} 段{t.submitted_count ? ` · 已交回 ${t.submitted_count} 段` : ''} · 更新 {fmtTime(t.updated_at)}</span>
            </div>
            {statusTag(t.status)}
            <span className="tm-tag">{t.scope === 'shots' ? '部分段' : '本集全部段'}</span>
            {t.review_decision === 'rework' && (t.review_notes || []).length ? <span className="tm-tag rew">返修批注 {t.review_notes.length} 条</span> : null}
            <button className="tm-btn sm" onClick={e => { e.stopPropagation(); openTask(t.id) }}>查看 / 交回</button>
            <button className="tm-btn sm" onClick={e => { e.stopPropagation(); exportPkg(t.id, 'dispatch') }}>导交回包</button>
            {t.status !== 'accepted' && t.status !== 'cancelled' ? <button className="tm-btn sm danger" onClick={e => { e.stopPropagation(); cancelTask(t.id) }}>取消</button> : null}
          </div>
        ))}
        <div className="tm-card">
          <div className="tm-hint">统计：已派单 {st.dispatched || 0} · 待验收 {st.submitted || 0} · 已验收 {st.accepted || 0} · 需返修 {st.rework || 0} · 已取消 {st.cancelled || 0}。验收通过才会写回主项目的段/提示词；返修只记录批注，主项目不变。</div>
        </div>
      </>
    )
  }

  /* ---------- 新建派单 ---------- */
  const renderNew = () => (
    <div className="tm-card">
      <div className="tm-card-h"><b>新建派单</b><span className="tm-hint">派单会生成本集当前段快照（任务包/交回包），协作者可下载改完再导入，或直接在本页在线改。</span></div>
      <div className="tm-row">
        <span className="tm-label">类别</span>
        <select className="tm-sel" value={form.category} onChange={e => setForm(f => ({ ...f, category: e.target.value }))}>
          {CATS.map(([k, lb]) => <option key={k} value={k}>{lb}</option>)}
        </select>
        <span className="tm-label">指派给</span>
        <input className="tm-inp" style={{ width: 150 }} value={form.assignee} maxLength={40} placeholder="负责人/协作者（可选）" onChange={e => setForm(f => ({ ...f, assignee: e.target.value }))} />
        <span className="tm-label">标题</span>
        <input className="tm-inp" style={{ flex: '1 1 220px' }} value={form.title} maxLength={80} placeholder="留空自动：类别 · 集名" onChange={e => setForm(f => ({ ...f, title: e.target.value }))} />
      </div>
      <div className="tm-row">
        <span className="tm-label">交付范围</span>
        <div className="tm-chips">
          <button className={'tm-chip' + (form.scope === 'episode' ? ' on' : '')} onClick={() => setForm(f => ({ ...f, scope: 'episode' }))}>本集全部段（{scriptShots.length}）</button>
          <button className={'tm-chip' + (form.scope === 'shots' ? ' on' : '')} onClick={() => setForm(f => ({ ...f, scope: 'shots' }))}>只选部分段</button>
        </div>
      </div>
      {form.scope === 'shots' && (
        <div className="tm-row" style={{ gap: 6 }}>
          {scriptShots.map(s => {
            const on = form.shot_ids.includes(s.id)
            return (
              <label key={s.id} className="tm-tag" style={{ cursor: 'pointer', color: on ? '#041018' : undefined, background: on ? '#14dff5' : undefined, borderColor: on ? '#14dff5' : undefined }}>
                <input type="checkbox" checked={on} style={{ display: 'none' }} onChange={() => setForm(f => ({ ...f, shot_ids: on ? f.shot_ids.filter(x => x !== s.id) : [...f.shot_ids, s.id] }))} />
                片段 {pad(s.idx)} · {s.title || '未命名'}
              </label>
            )
          })}
        </div>
      )}
      <div>
        <div className="tm-label" style={{ marginBottom: 4 }}>交付要求</div>
        <textarea className="tm-area" rows={2} value={form.requirement} maxLength={1000} placeholder="例如：只改本集提示词，统一雨夜冷调、前 3 秒抓人；台词与剧情不改；交回时注明改了哪些段" onChange={e => setForm(f => ({ ...f, requirement: e.target.value }))} />
      </div>
      <div className="tm-row">
        <button className="tm-btn primary" disabled={!!busy} onClick={createTask}>{busy === 'create' ? '创建中…' : '创建派单并生成交回包'}</button>
        <button className="tm-btn" onClick={() => setView('list')}>取消</button>
        {!scriptShots.length && <span className="tm-hint">本集还没有分镜/段落：请先在剧本页「一键解析剧本」后再派单。</span>}
      </div>
    </div>
  )

  /* ---------- 详情：任务包 + 交回 + 验收台 ---------- */
  const renderDetail = () => {
    if (!detail) return <div className="tm-empty">正在读取任务…</div>
    const pkg = detail.package || {}
    const sub = detail.submission || {}
    const rev = detail.review || {}
    const items = pkg.items || []
    const status = detail.status
    const canEdit = status === 'dispatched' || status === 'rework'
    const files = detail.files || []
    const changed = changedItems(detail, draft)
    const subChangedKeys = new Set((sub.items || []).map(x => x.shot_id))
    const fileList = (kind) => files.filter(f => f.kind === kind)
    return (
      <>
        <div className="tm-row">
          <button className="tm-btn" onClick={() => { setView('list'); setDetail(null); setTid(''); loadList() }}>← 返回列表</button>
          <b style={{ fontSize: 13.5, color: '#eaf3ff' }}>{detail.title}</b>
          {statusTag(status)}
          <span className="tm-tag">{detail.category_label}</span>
          {detail.assignee ? <span className="tm-tag">负责人：{detail.assignee}</span> : null}
          <span className="tm-hint">创建 {fmtTime(detail.created_at)} · 更新 {fmtTime(detail.updated_at)}</span>
          <span className="tm-grow" />
          <button className="tm-btn" onClick={() => exportPkg(detail.id, 'dispatch')}>导出交回包</button>
          {status === 'rework' || (rev.decision === 'rework' && (rev.notes || []).length) ? <button className="tm-btn" onClick={() => exportPkg(detail.id, 'rework')}>导出返修包</button> : null}
          {status !== 'accepted' && status !== 'cancelled' ? <button className="tm-btn danger" disabled={!!busy} onClick={() => cancelTask(detail.id)}>取消任务</button> : null}
        </div>

        {status === 'submitted' && <div className="tm-banner">成员已交回第 {sub.round || 1} 轮（{detail.submitted_count} 段修改）{sub.note ? ' · 交回说明：' + sub.note : ''}，请在下方「验收台」处理。</div>}
        {status === 'accepted' && <div className="tm-banner acc">已验收 · 写回主项目 {((rev.applied) || []).length} 段{rev.notes && rev.notes.length ? ' · 验收意见：' + rev.notes.join('；') : ''}</div>}
        {status === 'rework' && <div className="tm-banner rew">已退回返修，等待成员按批注修改后重新交回{rev.notes && rev.notes.length ? '：' + rev.notes.join('；') : ''}</div>}
        {status === 'cancelled' && <div className="tm-banner">任务已取消。</div>}

        <div className="tm-card">
          <div className="tm-card-h"><b>任务包（派单基线）</b><span className="tm-hint">{pkg.script_title || ''} · 共 {items.length} 段{detail.requirement ? ' · 交付要求：' + detail.requirement : ''}</span></div>
          {detail.requirement ? <div className="tm-hint">交付要求：{detail.requirement}</div> : null}
          {items.map(it => {
            const d = draft[it.shot_id] || { prompt: it.prompt || '', content: it.content || '' }
            const ch = changed.find(x => x.shot_id === it.shot_id)
            const wasSub = subChangedKeys.has(it.shot_id)
            const upd = (patch) => setDraft(x => ({ ...x, [it.shot_id]: { ...(x[it.shot_id] || d), ...patch } }))
            return (
              <div className="tm-item" key={it.shot_id}>
                <div className="tm-item-h">
                  <b>片段 {pad(it.idx)} · {it.title || '未命名'}</b>
                  <span>{it.duration || '—'}</span>
                  {it.prompt_locked ? <span className="tm-tag">提示词已锁定</span> : null}
                  {subChangedKeys.has(it.shot_id) ? <span className="tm-tag sub">本轮已交回</span> : null}
                  {canEdit && ch ? <span className="tm-tag acc">已修改{ch.prompt !== undefined ? ' · 提示词' : ''}{ch.content !== undefined ? ' · 正文' : ''}</span> : null}
                  {canEdit && ch ? <button className="tm-btn sm" onClick={() => setDraft(x => ({ ...x, [it.shot_id]: { prompt: it.prompt || '', content: it.content || '' } }))}>还原基线</button> : null}
                </div>
                {canEdit ? (
                  <>
                    <label>提示词（改这里 = 交回新提示词）</label>
                    <textarea className="tm-area" rows={3} value={d.prompt || ''} spellCheck={false} placeholder="（本段暂无提示词）" onChange={e => upd({ prompt: e.target.value })} />
                    <label>剧本正文（本段；改这里 = 交回新正文）</label>
                    <textarea className="tm-area" rows={2} value={d.content || ''} placeholder="（本段暂无正文）" onChange={e => upd({ content: e.target.value })} />
                  </>
                ) : (
                  <details>
                    <summary className="tm-hint" style={{ cursor: 'pointer' }}>查看基线内容（提示词 {String(it.prompt || '').length} 字符 · 正文 {String(it.content || '').length} 字符）</summary>
                    <div className="tm-hint" style={{ marginTop: 4 }}>提示词：{trunc(it.prompt, 200) || '（空）'}</div>
                    <div className="tm-hint">正文：{trunc(it.content, 200) || '（空）'}</div>
                  </details>
                )}
              </div>
            )
          })}
          <div className="tm-sep" />
          <div className="tm-row">
            <b style={{ fontSize: 12.5 }}>参考附件</b>
            <span className="tm-hint">派单时可附带参考图/说明/样片（最多 80MB/个）</span>
            <button className="tm-btn sm" disabled={!!busy} onClick={() => refRef.current && refRef.current.click()}>上传参考附件</button>
            <input ref={refRef} type="file" style={{ display: 'none' }} onChange={e => { const f = e.target.files && e.target.files[0]; try { e.target.value = '' } catch (err) {} uploadFile(f, 'ref') }} />
          </div>
          {fileList('ref').length ? (
            <div className="tm-files">{fileList('ref').map(f => <div className="tm-file" key={f.id}>· <a href={f.url} target="_blank" rel="noreferrer">{f.name}</a> <span className="tm-hint">{(f.size / 1024).toFixed(0)} KB</span></div>)}</div>
          ) : <div className="tm-hint">还没有参考附件</div>}
        </div>

        <div className="tm-card">
          <div className="tm-card-h"><b>交回与验收</b>
            {canEdit ? <span className="tm-hint">在线改上面任一段后点「提交验收」；或导出交回包离线改完再「导入交回包」。</span> : null}
            {status === 'submitted' ? <span className="tm-hint">交回第 {sub.round || 1} 轮 · {detail.submitted_count} 段{note ? '' : ''}</span> : null}
          </div>

          {canEdit && (
            <>
              <div className="tm-row">
                <input className="tm-inp" style={{ flex: 1, minWidth: 220 }} value={note} maxLength={500} placeholder="交回说明（可选）：改了哪些段、思路与注意事项" onChange={e => setNote(e.target.value)} />
              </div>
              <div className="tm-row">
                <button className="tm-btn primary" disabled={!!busy || !changed.length} onClick={submitTask}>{busy === 'submit' ? '提交中…' : `提交验收（${changed.length} 段改动）`}</button>
                <button className="tm-btn" disabled={!!busy} onClick={() => importRef.current && importRef.current.click()}>{busy === 'import' ? '导入中…' : '导入交回包 JSON'}</button>
                <input ref={importRef} type="file" accept=".json,application/json" style={{ display: 'none' }} onChange={onImportFile} />
                <button className="tm-btn" onClick={() => exportPkg(detail.id, 'dispatch')}>下载交回包</button>
                <span className="tm-hint">只提交与基线不同的字段；原样未改的段不会写回。</span>
              </div>
              <div className="tm-row">
                <b style={{ fontSize: 12.5 }}>成果附件</b>
                <span className="tm-hint">样片 / 成图 / 录音等可随交回上传（评审参考，不自动写入主项目）</span>
                <button className="tm-btn sm" disabled={!!busy} onClick={() => deliverRef.current && deliverRef.current.click()}>上传成果附件</button>
                <input ref={deliverRef} type="file" style={{ display: 'none' }} onChange={e => { const f = e.target.files && e.target.files[0]; try { e.target.value = '' } catch (err) {} uploadFile(f, 'deliver') }} />
              </div>
            </>
          )}

          {(status === 'submitted' || status === 'accepted' || status === 'rework') && (
            <>
              <div className="tm-sep" />
              <div className="tm-row"><b style={{ fontSize: 12.5 }}>交回内容（第 {sub.round || 1} 轮）</b><span className="tm-hint">{fmtTime(sub.at)}{sub.note ? ' · 说明：' + sub.note : ''}{sub.imported ? ' · 来自交回包导入' : ''}</span></div>
              {(sub.items || []).length ? (sub.items || []).map(x => {
                const it = items.find(y => y.shot_id === x.shot_id) || {}
                return (
                  <div className="tm-item" key={x.shot_id}>
                    <div className="tm-item-h"><b>片段 {pad(it.idx)} · {it.title || '未命名'}</b>
                      {x.prompt !== undefined ? <span className="tm-tag sub">提示词</span> : null}
                      {x.content !== undefined ? <span className="tm-tag sub">正文</span> : null}
                    </div>
                    {x.prompt !== undefined ? <div className="tm-hint">提示词：{trunc(x.prompt, 260) || '（空）'}</div> : null}
                    {x.content !== undefined ? <div className="tm-hint">正文：{trunc(x.content, 260) || '（空）'}</div> : null}
                  </div>
                )
              }) : <div className="tm-hint">交回明细为空</div>}
              {fileList('deliver').length ? (
                <div className="tm-files"><b style={{ fontSize: 12 }}>成果附件</b>{fileList('deliver').map(f => <div className="tm-file" key={f.id}>· <a href={f.url} target="_blank" rel="noreferrer">{f.name}</a> <span className="tm-hint">{(f.size / 1024).toFixed(0)} KB</span></div>)}</div>
              ) : null}
            </>
          )}

          {status === 'submitted' && (
            <>
              <div className="tm-sep" />
              <div className="tm-row"><b style={{ fontSize: 12.5 }}>验收台</b><span className="tm-hint">通过后写回主项目；退回返修必须填写批注（每行一条）。</span></div>
              <textarea className="tm-area" rows={2} value={reviewText} maxLength={1500} placeholder={'验收意见 / 返修批注（每行一条）\n例如：第 1 段第 3 秒人物穿模，重写第二镜\n字幕保持原句，不要新增旁白'} onChange={e => setReviewText(e.target.value)} />
              <div className="tm-row">
                <button className="tm-btn primary" disabled={!!busy} onClick={() => review('accepted')}>{busy === 'accepted' ? '写回中…' : '通过并写回主项目'}</button>
                <button className="tm-btn danger" disabled={!!busy} onClick={() => review('rework')}>{busy === 'rework' ? '提交中…' : '退回返修'}</button>
              </div>
            </>
          )}

          {rev && rev.at && status !== 'submitted' && (
            <>
              <div className="tm-sep" />
              <div className="tm-row">
                <b style={{ fontSize: 12.5 }}>验收记录</b>
                <span className={'tm-tag ' + (rev.decision === 'accepted' ? 'acc' : 'rew')}>{rev.decision === 'accepted' ? '通过' : '退回返修'}</span>
                <span className="tm-hint">{fmtTime(rev.at)}{rev.decision === 'accepted' ? ` · 写回 ${((rev.applied) || []).length} 段` : ''}</span>
              </div>
              {rev.decision === 'accepted' && ((rev.applied) || []).length ? (
                <div className="tm-hint">写回明细：{rev.applied.map(a => { const it = items.find(y => y.shot_id === a.shot_id) || {}; return `片段 ${pad(it.idx)}（${a.fields.map(f => f === 'prompt' ? '提示词' : '正文').join('+')}）` }).join('、')}</div>
              ) : null}
              {(rev.notes || []).length ? <ul className="tm-note-list">{rev.notes.map((n, i) => <li key={i}>{n}</li>)}</ul> : null}
            </>
          )}
        </div>
      </>
    )
  }

  if (!sid) return <div className="tm-empty">请先选择一集</div>
  return (
    <div className="tm-wrap">
      <div className="tm-top">
        <b>项目分工</b>
        <div className="tm-stats">
          <span className="tm-stat">任务 <b>{(data && data.tasks && data.tasks.length) || 0}</b></span>
          <span className="tm-stat">已派单 <b>{(data && data.stats && data.stats.dispatched) || 0}</b></span>
          <span className="tm-stat">待验收 <b>{(data && data.stats && data.stats.submitted) || 0}</b></span>
          <span className="tm-stat">已验收 <b>{(data && data.stats && data.stats.accepted) || 0}</b></span>
          <span className="tm-stat">需返修 <b>{(data && data.stats && data.stats.rework) || 0}</b></span>
        </div>
        <span className="tm-grow" />
        <button className="tm-btn" onClick={loadList}>刷新</button>
        <button className="tm-btn primary" onClick={() => { setForm({ title: '', category: 'prompt', scope: scriptShots.length ? 'episode' : 'episode', assignee: '', requirement: '', shot_ids: [] }); setView('new'); setDetail(null) }}>＋ 新建派单</button>
      </div>
      {view === 'list' && renderList()}
      {view === 'new' && renderNew()}
      {view === 'detail' && renderDetail()}
    </div>
  )
}
