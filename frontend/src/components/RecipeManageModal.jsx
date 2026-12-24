import React, { useEffect, useMemo, useRef, useState } from 'react'
import { get, post } from '../api.js'
import '../recipeManage.css'

const KIND_LABEL = { camera: '运镜', acting: '表演', relation: '双人关系', lighting: '光线', composition: '构图' }
const SRC_LABEL = { builtin: '内置', override: '已覆盖', user: '自建', imported: '导入' }
const splitList = (s) => String(s || '').split(/[,，、\n]+/).map(x => x.trim()).filter(Boolean)
const emptyRaw = (kind) => {
  const base = { id: '', name: '', cues: '', avoid: '' }
  if (kind === 'camera') return { ...base, family: '用户自定义', scale: '常规', zh: '', en: '', lens: '', risk: '' }
  if (kind === 'acting') return { ...base, restrained: '', medium: '', expressive: '', tone4: { restrained: '', medium: '', expressive: '' } }
  if (kind === 'relation') return { ...base, family: '用户自定义', zh: '', en: '' }
  return { ...base, cat: '用户自定义', zh: '', en: '', risk: '' }
}
const rawToForm = (kind, raw) => {
  const base = emptyRaw(kind)
  const out = { ...base, ...(raw || {}) }
  out.cues = Array.isArray(raw && raw.cues) ? raw.cues.join('、') : String((raw && raw.cues) || '')
  out.avoid = Array.isArray(raw && raw.avoid) ? raw.avoid.join('、') : String((raw && raw.avoid) || '')
  if (kind === 'acting') {
    const t = (raw && raw.tone4) || {}
    out.tone4 = { restrained: t.restrained || '', medium: t.medium || '', expressive: t.expressive || '' }
  }
  return out
}
const formToRaw = (kind, f) => {
  const out = { id: String(f.id || '').trim().toLowerCase(), name: String(f.name || '').trim(), cues: splitList(f.cues), avoid: splitList(f.avoid) }
  if (kind === 'camera') Object.assign(out, { family: f.family, scale: f.scale, zh: f.zh, en: f.en, lens: f.lens, risk: f.risk })
  else if (kind === 'acting') Object.assign(out, { restrained: f.restrained, medium: f.medium, expressive: f.expressive, tone4: f.tone4 || {} })
  else if (kind === 'relation') Object.assign(out, { family: f.family, zh: f.zh, en: f.en })
  else Object.assign(out, { cat: f.cat, zh: f.zh, en: f.en, risk: f.risk })
  return out
}

export default function RecipeManageModal({ open, onClose, onChanged }) {
  const [tab, setTab] = useState('lib')
  const [data, setData] = useState(null)
  const [compat, setCompat] = useState(null)
  const [compatDraft, setCompatDraft] = useState(null)
  const [kind, setKind] = useState('all')
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const [editing, setEditing] = useState(null)
  const [policy, setPolicy] = useState('rename')
  const [impResult, setImpResult] = useState(null)
  const [testText, setTestText] = useState('')
  const fileRef = useRef(null)

  const load = async () => {
    try {
      const [m, c] = await Promise.all([get('/api/recipes/manage'), get('/api/recipes/compat')])
      setData(m)
      setCompat(c)
      setCompatDraft({ rules: (c.rules || []).map(r => ({ ...r, keywordsText: (r.keywords || []).join('、') })) })
    } catch (e) { setErr(String(e.message || e)) }
  }
  useEffect(() => { if (open) { setMsg(''); setErr(''); setImpResult(null); setEditing(null); load() } }, [open])
  useEffect(() => {
    if (!open) return
    const onKey = (e) => { if (e.key === 'Escape') { if (editing) setEditing(null); else onClose && onClose() } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, editing, onClose])

  const rows = useMemo(() => {
    if (!data) return []
    const kinds = kind === 'all' ? Object.keys(data.byKind || {}) : [kind]
    let out = []
    kinds.forEach(k => { (data.byKind[k] || []).forEach(r => out.push(r)) })
    const kw = q.trim().toLowerCase()
    if (kw) out = out.filter(r => [r.id, r.name, r.group, r.zh, ...(r.cues || [])].some(x => String(x || '').toLowerCase().includes(kw)))
    return out
  }, [data, kind, q])

  const after = async (text) => {
    setMsg(text || ''); setErr('')
    await load()
    try { onChanged && onChanged() } catch (e) {}
  }
  const act = async (name, path, body, okText) => {
    setBusy(name); setErr(''); setMsg('')
    try { await post(path, body); await after(okText || '已更新') } catch (e) { setErr(String(e.message || e)) } finally { setBusy('') }
  }
  const toggle = (r) => act('t-' + r.kind + r.id, '/api/recipes/manage/enabled', { kind: r.kind, id: r.id, enabled: !!r.disabled, expected_revision: data.revision }, r.disabled ? '已启用「' + r.name + '」' : '已停用「' + r.name + '」')
  const restore = (r) => act('r-' + r.kind + r.id, '/api/recipes/manage/restore', { kind: r.kind, id: r.id, expected_revision: data.revision }, '已恢复内置「' + r.name + '」')
  const remove = (r) => {
    if (!window.confirm('删除自建配方「' + r.name + '」？删除后不可恢复（可重新导入）。')) return
    act('d-' + r.kind + r.id, '/api/recipes/manage/delete', { kind: r.kind, id: r.id, expected_revision: data.revision }, '已删除「' + r.name + '」')
  }
  const openNew = (k) => { setErr(''); setMsg(''); setEditing({ kind: k, isNew: true, form: emptyRaw(k) }) }
  const openEdit = async (r) => {
    setErr(''); setMsg('')
    try {
      const j = await get('/api/recipes/manage/raw?kind=' + encodeURIComponent(r.kind) + '&id=' + encodeURIComponent(r.id))
      setEditing({ kind: r.kind, isNew: false, origId: r.id, builtin: r.builtin, form: rawToForm(r.kind, j.recipe) })
    } catch (e) { setErr(String(e.message || e)) }
  }
  const setF = (k, v) => setEditing(ed => ({ ...ed, form: { ...ed.form, [k]: v } }))
  const setTone = (lv, v) => setEditing(ed => ({ ...ed, form: { ...ed.form, tone4: { ...(ed.form.tone4 || {}), [lv]: v } } }))
  const saveEditing = async () => {
    if (!editing) return
    const raw = formToRaw(editing.kind, editing.form)
    setBusy('save'); setErr('')
    try {
      await post('/api/recipes/manage/save', { kind: editing.kind, recipe: raw, create_only: !!editing.isNew, expected_revision: data.revision })
      const name = raw.name || raw.id
      setEditing(null)
      await after((editing.isNew ? '已新建配方「' : '已保存配方「') + name + '」')
    } catch (e) { setErr(String(e.message || e)) } finally { setBusy('') }
  }
  const doExport = async () => {
    setErr('')
    try {
      const j = await get('/api/recipes/manage/export' + (kind !== 'all' ? '?kind=' + encodeURIComponent(kind) : ''))
      const blob = new Blob([JSON.stringify(j, null, 2)], { type: 'application/json' })
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = 'miseva-recipes-' + (kind === 'all' ? 'all' : kind) + '-' + new Date().toISOString().slice(0, 10) + '.json'
      document.body.appendChild(a); a.click(); a.remove()
      setTimeout(() => URL.revokeObjectURL(a.href), 2000)
      setMsg('已导出 ' + (j.items || []).length + ' 条（仅自建 / 覆盖 / 停用的配方；纯内置无需导出）')
    } catch (e) { setErr(String(e.message || e)) }
  }
  const doImport = async (file) => {
    setErr(''); setMsg(''); setImpResult(null)
    try {
      const text = await file.text()
      let payload
      try { payload = JSON.parse(text) } catch (e) { throw new Error('JSON 解析失败：' + e.message) }
      setBusy('import')
      const j = await post('/api/recipes/manage/import', { payload, conflictPolicy: policy, expected_revision: data.revision })
      setImpResult(j)
      await after('已导入 ' + (j.imported || []).length + ' 条配方' + ((j.errors || []).length ? '，' + j.errors.length + ' 条被跳过' : ''))
    } catch (e) { setErr(String(e.message || e)) } finally { setBusy(''); if (fileRef.current) fileRef.current.value = '' }
  }
  const saveCompat = async () => {
    if (!compatDraft) return
    setBusy('compat'); setErr('')
    try {
      const rules = compatDraft.rules.map(r => ({ id: r.id, label: r.label, enabled: !!r.enabled, keywords: splitList(r.keywordsText), skipTags: r.skipTags || [] }))
      const j = await post('/api/recipes/compat', { rules })
      setCompat(j)
      setCompatDraft({ rules: (j.rules || []).map(r => ({ ...r, keywordsText: (r.keywords || []).join('、') })) })
      setMsg('画风兼容表已保存（下次写提示词 / 路由预览生效）')
      try { onChanged && onChanged() } catch (e) {}
    } catch (e) { setErr(String(e.message || e)) } finally { setBusy('') }
  }
  const resetCompat = async () => {
    setBusy('compat-r'); setErr('')
    try {
      const j = await post('/api/recipes/compat', { reset: true })
      setCompat(j)
      setCompatDraft({ rules: (j.rules || []).map(r => ({ ...r, keywordsText: (r.keywords || []).join('、') })) })
      setMsg('画风兼容表已恢复默认')
      try { onChanged && onChanged() } catch (e) {}
    } catch (e) { setErr(String(e.message || e)) } finally { setBusy('') }
  }
  const compatTest = useMemo(() => {
    const t = testText.trim().toLowerCase()
    const rules = ((compatDraft && compatDraft.rules) || []).filter(r => r.enabled)
    if (!t || !compat || !rules.length) return null
    const hits = [], tags = new Set()
    rules.forEach(r => {
      const kw = splitList(r.keywordsText).filter(k => t.includes(k.toLowerCase()))
      if (kw.length) { hits.push({ label: r.label, kw }); (r.skipTags || []).forEach(x => tags.add(x)) }
    })
    const ids = new Set()
    ;(compat.tags || []).forEach(tg => { if (tags.has(tg.id)) (tg.recipeIds || []).forEach(i => ids.add(i)) })
    return { hits, count: ids.size, ids: Array.from(ids) }
  }, [testText, compat, compatDraft])
  const setCrc = (idx, patch) => setCompatDraft(d => ({ ...d, rules: d.rules.map((r, i) => i === idx ? { ...r, ...patch } : r) }))

  if (!open) return null
  const counts = (data && data.counts) || {}
  const totalActive = Object.values(counts).reduce((a, c) => a + (c.active || 0), 0)
  const totalAll = Object.values(counts).reduce((a, c) => a + (c.total || 0), 0)
  const totalUser = Object.values(counts).reduce((a, c) => a + (c.user || 0), 0)
  const totalOff = Object.values(counts).reduce((a, c) => a + (c.disabled || 0), 0)

  return (
    <div className="rm-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose && onClose() }}>
      <div className="rm-modal" role="dialog" aria-label="写法配方库管理">
        <div className="rm-head">
          <b>写法配方库管理</b>
          <span className="rm-sub">共 {totalAll} 条 · 生效 {totalActive} · 自建/导入 {totalUser} · 停用 {totalOff} · 版本 {data ? data.revision : '…'}</span>
          <span className="rm-grow" />
          <button className={'rm-tab' + (tab === 'lib' ? ' on' : '')} onClick={() => setTab('lib')}>配方库</button>
          <button className={'rm-tab' + (tab === 'compat' ? ' on' : '')} onClick={() => setTab('compat')}>画风兼容</button>
          <button className="rm-x" onClick={() => onClose && onClose()} title="关闭（Esc）">×</button>
        </div>

        {err ? <div className="rm-err">{err}</div> : null}
        {msg ? <div className="rm-msg">{msg}</div> : null}

        {tab === 'lib' && (
          <>
            <div className="rm-bar">
              <button className={'rm-k' + (kind === 'all' ? ' on' : '')} onClick={() => setKind('all')}>全部 {totalActive}</button>
              {Object.keys(KIND_LABEL).map(k => (
                <button key={k} className={'rm-k' + (kind === k ? ' on' : '')} onClick={() => setKind(k)}>
                  {KIND_LABEL[k]} {counts[k] ? counts[k].active : 0}{counts[k] && counts[k].disabled ? <i>（停 {counts[k].disabled}）</i> : null}
                </button>
              ))}
              <input className="rm-q" placeholder="搜索名称 / 编号 / 触发词…" value={q} onChange={e => setQ(e.target.value)} />
              <span className="rm-grow" />
              <select className="rm-sel" value={kind === 'all' ? 'camera' : kind} onChange={e => setKind(e.target.value)} title="新建哪一维配方">
                {Object.keys(KIND_LABEL).map(k => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
              </select>
              <button className="rm-btn pri" onClick={() => openNew(kind === 'all' ? 'camera' : kind)}>＋ 新建配方</button>
              <button className="rm-btn" onClick={doExport} title="导出自建 / 覆盖 / 停用的配方为 JSON">导出</button>
              <input ref={fileRef} type="file" accept=".json,application/json" style={{ display: 'none' }} onChange={e => { const f = e.target.files && e.target.files[0]; if (f) doImport(f) }} />
              <select className="rm-sel" value={policy} onChange={e => setPolicy(e.target.value)} title="导入时 id 冲突的处理方式">
                <option value="rename">冲突时另存副本</option>
                <option value="skip">冲突时跳过</option>
                <option value="overwrite">冲突时覆盖（内置则覆盖）</option>
              </select>
              <button className="rm-btn" disabled={busy === 'import'} onClick={() => fileRef.current && fileRef.current.click()}>{busy === 'import' ? '导入中…' : '导入 JSON'}</button>
            </div>
            {impResult ? (
              <div className="rm-imp">
                <b>导入结果：</b>成功 {impResult.valid != null ? impResult.valid : (impResult.imported || []).length} 条
                {(impResult.imported || []).length ? '（' + impResult.imported.map(x => x.name + '·' + x.reason).join('；') + '）' : ''}
                {(impResult.errors || []).length ? <div className="rm-imp-err">跳过/失败：{impResult.errors.join('；')}</div> : null}
              </div>
            ) : null}
            <div className="rm-list">
              {!data ? <div className="rm-empty">正在读取配方库…</div> : !rows.length ? <div className="rm-empty">没有匹配的配方</div> : rows.map(r => (
                <div className={'rm-row' + (r.disabled ? ' off' : '')} key={r.kind + ':' + r.id}>
                  <div className="rm-row-main">
                    <div className="rm-row-t">
                      <b>{r.name}</b>
                      <code>{KIND_LABEL[r.kind] || r.kind} · {r.id}</code>
                      {r.builtin ? <span className={'rm-badge' + (r.overridden ? ' ov' : '')}>{r.overridden ? '内置·已覆盖' : '内置'}</span> : <span className="rm-badge user">{SRC_LABEL[r.source] || '自建'}</span>}
                      {r.disabled ? <span className="rm-badge offb">已停用</span> : null}
                    </div>
                    <div className="rm-row-d">{r.zh || r.en || '（无描述）'}</div>
                    {(r.cues || []).length ? <div className="rm-row-c">触发词：{(r.cues || []).slice(0, 12).join('、')}{(r.cues || []).length > 12 ? ' …' : ''}</div> : null}
                  </div>
                  <div className="rm-row-act">
                    <button className="rm-btn sm" onClick={() => openEdit(r)}>编辑</button>
                    <button className="rm-btn sm" disabled={busy.startsWith('t-')} onClick={() => toggle(r)}>{r.disabled ? '启用' : '停用'}</button>
                    {r.builtin && (r.overridden || r.disabled) ? <button className="rm-btn sm" onClick={() => restore(r)} title="丢弃覆盖与停用状态，恢复随包内置">恢复出厂</button> : null}
                    {!r.builtin ? <button className="rm-btn sm danger" onClick={() => remove(r)}>删除</button> : null}
                  </div>
                </div>
              ))}
            </div>
            <div className="rm-foot">停用 / 删除只影响后面的提示词生成与路由预览，不改已保存的段落参数；如果创作方案里「指定」了已停用的配方，会给出提示并跳过该维。</div>
          </>
        )}

        {tab === 'compat' && (
          <>
            <div className="rm-foot" style={{ marginTop: 4 }}>{(compat && compat.note) || ''} 规则按「创作方案 → 视听美学 + 统一画面要求」的文字匹配；命中的配方不会自动挑选，人工指定命中时也会提示冲突。</div>
            {compat && (compat.tags || []).length ? (
              <div className="rm-tags">
                {(compat.tags || []).map(t => <span key={t.id} className="rm-tag" title={(t.recipeIds || []).join(', ')}>{t.id}：{t.label}（{t.recipeIds ? t.recipeIds.length : 0} 条配方）</span>)}
              </div>
            ) : null}
            <div className="rm-rules">
              {!compatDraft ? <div className="rm-empty">正在读取画风兼容表…</div> : compatDraft.rules.map((r, i) => (
                <div className={'rm-rule' + (r.enabled ? '' : ' off')} key={r.id}>
                  <div className="rm-rule-h">
                    <label className="rm-chk"><input type="checkbox" checked={!!r.enabled} onChange={e => setCrc(i, { enabled: e.target.checked })} /> <b>{r.label || r.id}</b></label>
                    <code>{r.id}</code>
                    {r.builtin ? null : <span className="rm-badge user">自定义</span>}
                    {r.overridden ? <span className="rm-badge ov">已修改</span> : null}
                    <span className="rm-grow" />
                    <span className="rm-rule-tag">跳过：{(r.skipTags || []).join('、') || '—'}（{(r.skipTags || []).length} 组）</span>
                  </div>
                  <div className="rm-rule-kw">
                    <span className="rm-lab">关键词（顿号或逗号分隔）</span>
                    <textarea rows={2} value={r.keywordsText} onChange={e => setCrc(i, { keywordsText: e.target.value })} placeholder="例如：日漫、国漫、水彩、像素" />
                  </div>
                </div>
              ))}
            </div>
            <div className="rm-test">
              <span className="rm-lab">测试匹配</span>
              <input className="rm-q" style={{ flex: 1 }} placeholder="输入画风名或画面要求，例如：日漫水彩、冷色调低饱和" value={testText} onChange={e => setTestText(e.target.value)} />
              {compatTest ? (
                compatTest.hits.length ? <span className="rm-test-res bad">命中规则：{compatTest.hits.map(h => h.label + '（' + h.kw.join('、') + '）').join('；')} → 跳过 {compatTest.count} 条配方</span>
                  : <span className="rm-test-res">未命中任何兼容规则（不跳过配方）</span>
              ) : null}
            </div>
            <div className="rm-bar">
              <span className="rm-grow" />
              <button className="rm-btn" disabled={busy === 'compat-r'} onClick={resetCompat}>恢复默认</button>
              <button className="rm-btn pri" disabled={busy === 'compat'} onClick={saveCompat}>{busy === 'compat' ? '保存中…' : '保存兼容表'}</button>
            </div>
          </>
        )}

        {editing ? (
          <div className="rm-ed-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) setEditing(null) }}>
            <div className="rm-ed">
              <div className="rm-head">
                <b>{editing.isNew ? '新建' : '编辑'}{KIND_LABEL[editing.kind]}配方</b>
                <span className="rm-sub">id 只允许小写字母、数字、连字符或下划线（2–64 位）；保存后立即进入配方库</span>
                <span className="rm-grow" />
                <button className="rm-x" onClick={() => setEditing(null)}>×</button>
              </div>
              <div className="rm-ed-body">
                <div className="rm-ed-grid">
                  <label><span>编号 id *</span><input value={editing.form.id || ''} disabled={!editing.isNew} placeholder="如 usr-tea-house-pan" onChange={e => setF('id', e.target.value)} /></label>
                  <label><span>名称 *</span><input value={editing.form.name || ''} maxLength={60} placeholder="如 茶馆慢摇" onChange={e => setF('name', e.target.value)} /></label>
                </div>
                <label><span>触发词 cues *（顿号 / 逗号分隔，剧本出现这些词时倾向选中）</span><textarea rows={2} value={editing.form.cues || ''} onChange={e => setF('cues', e.target.value)} /></label>
                <label><span>避开词 avoid（可选，出现这些词时不选）</span><textarea rows={2} value={editing.form.avoid || ''} onChange={e => setF('avoid', e.target.value)} /></label>
                {editing.kind === 'camera' && (
                  <>
                    <div className="rm-ed-grid">
                      <label><span>分组 family</span><input value={editing.form.family || ''} placeholder="固定 / 推拉 / 跟随 / 摇 / 升降 / 环绕 / 手持…" onChange={e => setF('family', e.target.value)} /></label>
                      <label><span>景别 scale</span><input value={editing.form.scale || ''} placeholder="全景 / 中景 / 近景 / 特写" onChange={e => setF('scale', e.target.value)} /></label>
                    </div>
                    <label><span>中文说明 zh</span><textarea rows={2} value={editing.form.zh || ''} onChange={e => setF('zh', e.target.value)} /></label>
                    <label><span>英文写法 en *（直接放进提示词的画面描述句，≤600 字符）</span><textarea rows={4} value={editing.form.en || ''} onChange={e => setF('en', e.target.value)} /></label>
                    <div className="rm-ed-grid">
                      <label><span>镜头 / 器材 lens</span><input value={editing.form.lens || ''} onChange={e => setF('lens', e.target.value)} /></label>
                      <label><span>风险提示 risk</span><input value={editing.form.risk || ''} onChange={e => setF('risk', e.target.value)} /></label>
                    </div>
                  </>
                )}
                {editing.kind === 'acting' && (
                  <>
                    <label><span>克制 restrained *（≤400 字符）</span><textarea rows={3} value={editing.form.restrained || ''} onChange={e => setF('restrained', e.target.value)} /></label>
                    <label><span>中等 medium *（≤400 字符）</span><textarea rows={3} value={editing.form.medium || ''} onChange={e => setF('medium', e.target.value)} /></label>
                    <label><span>外放 expressive *（≤400 字符）</span><textarea rows={3} value={editing.form.expressive || ''} onChange={e => setF('expressive', e.target.value)} /></label>
                    <div className="rm-ed-sub">对白语气绑定 tone4（可选，给「语气」用词参考）</div>
                    <div className="rm-ed-grid3">
                      <label><span>克制</span><input value={(editing.form.tone4 || {}).restrained || ''} onChange={e => setTone('restrained', e.target.value)} /></label>
                      <label><span>中等</span><input value={(editing.form.tone4 || {}).medium || ''} onChange={e => setTone('medium', e.target.value)} /></label>
                      <label><span>外放</span><input value={(editing.form.tone4 || {}).expressive || ''} onChange={e => setTone('expressive', e.target.value)} /></label>
                    </div>
                  </>
                )}
                {editing.kind === 'relation' && (
                  <>
                    <div className="rm-ed-grid">
                      <label><span>分组 family</span><input value={editing.form.family || ''} onChange={e => setF('family', e.target.value)} /></label>
                      <label><span>中文说明 zh</span><input value={editing.form.zh || ''} onChange={e => setF('zh', e.target.value)} /></label>
                    </div>
                    <label><span>英文写法 en *（≤600 字符）</span><textarea rows={4} value={editing.form.en || ''} onChange={e => setF('en', e.target.value)} /></label>
                  </>
                )}
                {(editing.kind === 'lighting' || editing.kind === 'composition') && (
                  <>
                    <label><span>分类 cat</span><input value={editing.form.cat || ''} onChange={e => setF('cat', e.target.value)} /></label>
                    <label><span>中文说明 zh *</span><textarea rows={2} value={editing.form.zh || ''} onChange={e => setF('zh', e.target.value)} /></label>
                    <label><span>英文写法 en *（≤600 字符）</span><textarea rows={4} value={editing.form.en || ''} onChange={e => setF('en', e.target.value)} /></label>
                    <label><span>风险提示 risk</span><input value={editing.form.risk || ''} onChange={e => setF('risk', e.target.value)} /></label>
                  </>
                )}
                {editing.builtin && !editing.isNew ? <div className="rm-foot">当前编辑的是内置配方：保存会记录为「本地覆盖」，原内置数据仍保留，可随时在列表里「恢复出厂」。内置配方编号不可改。</div> : null}
              </div>
              <div className="rm-ed-foot">
                <button className="rm-btn" onClick={() => setEditing(null)}>取消</button>
                <button className="rm-btn pri" disabled={busy === 'save'} onClick={saveEditing}>{busy === 'save' ? '保存中…' : (editing.isNew ? '创建配方' : '保存修改')}</button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}
