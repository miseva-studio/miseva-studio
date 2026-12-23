import React, { useMemo, useState } from 'react'
import { uiConfirm } from '../ui.js'

/* 接口配置 · 09 检查规则（仿影核：规则管理列表 + 编辑规则弹窗） */
const CK_SCOPES = [
  ['prompt', '提示词检查（生成 / 修正 / 出片前）'],
  ['script', '剧本检查（分段 / 分集 / 上传）'],
  ['any', '两者都检查'],
]
const sevToLevel = (sev, fallback) => sev === 'error' ? 'FAIL' : sev === 'info' ? 'INFO' : (sev === 'warn' || sev === 'review') ? 'WARN' : fallback
const levelToSev = (lv) => { const s = String(lv || '').toUpperCase(); return s === 'FAIL' || s === 'ERROR' ? 'error' : s === 'INFO' ? 'info' : 'warn' }
const badgeText = (r) => r.deleted ? '已删除' : !r.enabled ? '已关闭' : (r.sev === 'original' || !r.sev) ? '内置等级' : r.sev === 'review' ? '需人工复核' : r.sev === 'error' ? '格式问题' : r.sev === 'info' ? '提示' : '建议'

export default function ChecksPanel(P) {
  const { settings, rulesSel, saveRules, msg, checkQ, setCheckQ, checkCat, setCheckCat } = P
  const q = checkQ || ''
  const cat = checkCat || ''
  const [modal, setModal] = useState(null)
  const [fm, setFm] = useState(null)
  const [err, setErr] = useState('')
  const [thr, setThr] = useState(null)
  const ov = rulesSel.check_overrides || {}
  const customArr = rulesSel.custom_checks || []

  const rows = useMemo(() => {
    const builtin = (settings?.rule_catalog?.checks || []).map(c => {
      const o = ov[c.id] || {}
      return {
        builtin: true, id: c.id, code: c.code || c.id, cat: c.cat || '视频提示词', orig: c,
        title: o.title !== undefined ? o.title : (c.title || ''),
        detail: o.desc !== undefined ? o.desc : (c.desc || ''),
        scope: o.scope || (c.cat === '剧本与内容' ? 'script' : 'prompt'),
        condition: o.condition || 'builtin',
        terms: Array.isArray(o.terms) ? o.terms : [],
        sev: o.severity || (o.level ? levelToSev(o.level) : 'original'),
        enabled: o.enabled !== undefined ? o.enabled !== false : true,
        deleted: !!o.deleted,
        source: 'scripts/validate_prompt.py',
      }
    })
    const custom = customArr.map(x => ({
      ...x, builtin: false, id: x.id, code: x.code || 'U', cat: x.cat || (x.scope === 'script' ? '剧本与内容' : '自定义'),
      title: x.title || '', detail: x.desc || '', scope: x.scope || 'prompt', condition: x.condition || 'contains',
      terms: Array.isArray(x.terms) ? x.terms : [], sev: x.severity || levelToSev(x.level || 'WARN'),
      enabled: x.enabled !== false, deleted: false, source: '自定义规则',
    }))
    return [...builtin, ...custom]
  }, [settings, ov, customArr])

  const cats = useMemo(() => [...new Set(rows.map(r => r.cat).filter(Boolean))], [rows])
  const term = q.trim().toLowerCase()
  const shown = rows.filter(r => (!cat || r.cat === cat) && (!term || `${r.id} ${r.code} ${r.title} ${r.detail} ${r.source} ${(r.terms || []).join(' ')}`.toLowerCase().includes(term)))
  const enabledN = rows.filter(r => r.enabled && !r.deleted).length

  const setOvPatch = (id, patch) => saveRules({ check_overrides: { ...ov, [id]: { ...(ov[id] || {}), ...patch } } }, '检查规则已更新，下次检查生效')
  const restoreRule = (id) => { const n = { ...ov }; delete n[id]; saveRules({ check_overrides: n }, '已还原为内置检查设置') }
  const toggleEnable = (r, val) => {
    if (r.builtin) setOvPatch(r.id, { enabled: val, deleted: false })
    else saveRules({ custom_checks: customArr.map(x => x.id === r.id ? { ...x, enabled: val } : x) }, '检查规则已更新')
  }
  const delRule = async (r) => {
    const ok = await uiConfirm(`删除规则「${r.title || r.id}」？${r.builtin ? '内置规则可随时点「还原」恢复。' : ''}`, '确认删除')
    if (!ok) return
    if (r.builtin) setOvPatch(r.id, { deleted: true, enabled: false })
    else saveRules({ custom_checks: customArr.filter(x => x.id !== r.id) }, '规则已删除')
  }
  const restoreDeleted = async (r) => {
    const ok = await uiConfirm(`恢复 ${r.code || r.id} 的内置检查设置？`, '确认还原')
    if (ok) restoreRule(r.id)
  }

  const openEdit = (r) => {
    setErr('')
    if (r) {
      setModal({ id: r.id, code: r.code, builtin: r.builtin, orig: r.orig || null, source: r.source, cat: r.cat })
      setFm({
        title: r.title || '', scope: r.scope || 'prompt', condition: r.builtin ? (r.condition || 'builtin') : (r.condition || 'contains'),
        terms: (r.terms || []).join('\n'), severity: r.builtin ? (r.sev || 'original') : (r.sev === 'original' ? 'warn' : r.sev),
        detail: r.detail || '', enabled: r.enabled !== false && !r.deleted,
      })
    } else {
      setModal({ id: '', code: 'U' + (customArr.length + 1), builtin: false, orig: null, source: '自定义规则', cat: '自定义' })
      setFm({ title: '', scope: 'prompt', condition: 'contains', terms: '', severity: 'warn', detail: '', enabled: true })
    }
  }
  const saveForm = async () => {
    if (!modal || !fm) return
    const title = fm.title.trim()
    if (!title) { setErr('请填写规则名称'); return }
    const terms = String(fm.terms || '').split(/\n+/).map(s => s.trim()).filter(Boolean)
    if (!modal.builtin && fm.condition !== 'builtin' && !terms.length && fm.severity !== 'review') {
      // 自定义规则允许没有检测词（只作为写作要求注入）
    }
    if (modal.builtin) {
      const base = modal.orig || {}
      const o = { ...(ov[modal.id] || {}), title, desc: fm.detail.trim(), scope: fm.scope, enabled: !!fm.enabled, deleted: false }
      if (fm.condition !== 'builtin') { o.condition = fm.condition; o.terms = terms } else { delete o.condition; delete o.terms }
      if (fm.severity !== 'original') { o.severity = fm.severity; o.level = sevToLevel(fm.severity, base.level || 'WARN') } else { delete o.severity; delete o.level }
      await saveRules({ check_overrides: { ...ov, [modal.id]: o } }, '检查规则已保存，下次检查生效')
    } else {
      const level = sevToLevel(fm.severity === 'original' ? 'warn' : fm.severity, 'WARN')
      const item = {
        id: modal.id || ('u' + Date.now()), code: modal.code || ('U' + (customArr.length + 1)),
        cat: modal.cat || (fm.scope === 'script' ? '剧本与内容' : '自定义'), title, desc: fm.detail.trim(),
        scope: fm.scope, condition: fm.condition === 'builtin' ? 'contains' : fm.condition, terms, level,
        enabled: !!fm.enabled, severity: fm.severity,
      }
      const arr = [...customArr]
      const i = arr.findIndex(x => x.id === item.id)
      if (i >= 0) arr[i] = { ...arr[i], ...item }; else arr.push(item)
      await saveRules({ custom_checks: arr }, '检查规则已保存，下次检查生效')
    }
    setModal(null)
  }

  const thrVal = thr !== null ? thr : (rulesSel.duplicate_threshold ?? 0.72)
  const minLen = rulesSel.repeated_min_len ?? 20

  return (
    <div className="ckr">
      <details className="ckr-card" open>
        <summary className="ckr-head">
          <b>检查规则管理</b>
          <span className="ckr-head-sub">查看 / 修改 / 新增 / 删除 · 改完下次检查生效</span>
        </summary>
        <div className="ckr-body">
        <div className="ckr-tools">
          <input className="rlib-search" type="search" value={q} onChange={e => setCheckQ && setCheckQ(e.target.value)} placeholder="搜索规则：编号、名称、说明、检测词" aria-label="搜索检查规则" />
          <select className="rlib-sel" value={cat} onChange={e => setCheckCat && setCheckCat(e.target.value)} aria-label="规则分类">
            <option value="">全部检查</option>
            {cats.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
          <button className="btn primary" onClick={() => openEdit(null)}>＋ 新增规则</button>
        </div>
        <div className="ckr-tally" role="status">
          {shown.length === rows.length ? `共 ${rows.length} 条规则` : `找到 ${shown.length} 条（共 ${rows.length} 条）`} · 已启用 {enabledN} 条{msg ? ' · ' + msg : ''}
        </div>
        <div className="ckr-list">
          {!shown.length && <div className="ckr-empty">没有符合的规则，换个词或切换分类试试。</div>}
          {shown.map(r => (
            <div key={r.id} className={'ckr-row' + (r.deleted ? ' deleted' : '') + (r.enabled && !r.deleted ? '' : ' off')}>
              <input type="checkbox" className="ckr-switch" checked={r.enabled && !r.deleted} disabled={r.deleted}
                onChange={e => { e.stopPropagation(); toggleEnable(r, e.target.checked) }} aria-label={'启用 ' + (r.code || r.id)} />
              <div className="ckr-main" role="button" tabIndex={0} onClick={() => openEdit(r)}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openEdit(r) } }} title={r.detail || ''}>
                <button className="ckr-name"><b>{r.code || r.id}</b> · {r.title || '未命名规则'}</button>
                {r.detail && <p className="ckr-desc">{r.detail}</p>}
                <div className="ckr-meta">
                  <span className="ckr-tag">{r.builtin ? '内置' : '自定义'}</span>
                  <span className="ckr-tag">{r.cat}</span>
                  {(r.terms || []).length > 0 && <span className="ckr-tag">{r.condition === 'missing' ? '必须出现' : '不得出现'}：{(r.terms || []).slice(0, 4).join('、')}{(r.terms || []).length > 4 ? '…' : ''}</span>}
                </div>
              </div>
              <span className={'ckr-badge' + (r.sev === 'error' ? ' bad' : r.sev === 'review' ? ' wa' : r.sev === 'original' ? ' orig' : '')}>{badgeText(r)}</span>
              <div className="ckr-ops" onClick={e => e.stopPropagation()}>
                {!r.deleted && <button className="btn small" onClick={e => { e.stopPropagation(); delRule(r) }}>删除</button>}
                {r.builtin && <button className="btn small" onClick={e => { e.stopPropagation(); (r.deleted || !r.enabled ? restoreDeleted(r) : restoreRule(r.id)) }}>{r.deleted ? '恢复' : '还原'}</button>}
              </div>
            </div>
          ))}
        </div>
        </div>
      </details>

      <div className="ac-section" style={{ marginTop: 12 }}>
        <h3 style={{ fontSize: 14 }}>剧本查重与上传检查</h3>
        <div className="ac-form-grid">
          <div className="ac-fld" style={{ gridColumn: '1 / -1' }}>
            <label>重复分集判定阈值：{Math.round(thrVal * 100)}%</label>
            <input type="range" min="0.4" max="0.95" step="0.01" value={thrVal}
              onChange={e => setThr(Number(e.target.value))}
              onMouseUp={e => { saveRules({ duplicate_threshold: Number(e.target.value) }, '重复阈值已更新'); setThr(null) }}
              onTouchEnd={() => { saveRules({ duplicate_threshold: Number(thrVal) }, '重复阈值已更新'); setThr(null) }} />
          </div>
          <div className="ac-fld">
            <label>重复段落最小长度（字符）</label>
            <input type="number" min="6" max="200" defaultValue={minLen} key={'ml' + minLen}
              onBlur={e => saveRules({ repeated_min_len: Math.max(6, Number(e.target.value) || 20) }, '重复段落阈值已更新')} />
          </div>
          <div className="ac-fld">
            <label>开关</label>
            <label className="ac-checkrow"><input type="checkbox" checked={rulesSel.check_repeated !== false} onChange={e => saveRules({ check_repeated: e.target.checked }, '检查规则已更新')} /><span>上传剧本时检查重复段落</span></label>
            <label className="ac-checkrow"><input type="checkbox" checked={rulesSel.auto_check_upload !== false} onChange={e => saveRules({ auto_check_upload: e.target.checked }, '检查规则已更新')} /><span>上传后自动做一次剧本预检</span></label>
          </div>
        </div>
      </div>

      {modal && fm && (
        <div className="ckr-mask" onClick={() => setModal(null)}>
          <div className="ckr-dialog" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={modal.builtin ? '编辑规则' : '检查规则'}>
            <div className="ckr-dlg-head">
              <h3>{modal.builtin ? '编辑规则 · ' + modal.code : (modal.id ? '编辑规则 · ' + modal.code : '新增检查规则')}</h3>
              <button className="btn small" onClick={() => setModal(null)}>关闭</button>
            </div>
            <label className="ckr-fld">
              <span>规则名称</span>
              <input value={fm.title} maxLength={150} onChange={e => setFm({ ...fm, title: e.target.value })} />
              <em>{fm.title.length} / 150 字符</em>
            </label>
            <label className="ckr-fld">
              <span>检查范围</span>
              <select value={fm.scope} disabled={!!modal.builtin} onChange={e => setFm({ ...fm, scope: e.target.value })}>
                {CK_SCOPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </label>
            <label className="ckr-fld">
              <span>检查方法</span>
              <select value={fm.condition} onChange={e => setFm({ ...fm, condition: e.target.value })}>
                {modal.builtin && <option value="builtin">使用内置检测算法</option>}
                <option value="contains">包含这些词时提醒</option>
                <option value="missing">缺少这些词时提醒</option>
              </select>
            </label>
            {fm.condition !== 'builtin' && (
              <label className="ckr-fld">
                <span>检测词 · 每行一个</span>
                <textarea rows={3} value={fm.terms} onChange={e => setFm({ ...fm, terms: e.target.value })} />
                <em>{String(fm.terms || '').split(/\n+/).filter(s => s.trim()).length} 个检测词</em>
              </label>
            )}
            <label className="ckr-fld">
              <span>处理等级</span>
              <select value={fm.severity} onChange={e => setFm({ ...fm, severity: e.target.value })}>
                {modal.builtin && <option value="original">保持内置等级</option>}
                <option value="warn">建议提醒</option>
                <option value="review">需人工复核（不改稿，一键出片前需确认）</option>
                <option value="error">列为格式问题（可检查并修正）</option>
                <option value="info">提示（仅记录）</option>
              </select>
            </label>
            <label className="ckr-fld">
              <span>规则说明 / 修正要求</span>
              <textarea rows={5} maxLength={3000} value={fm.detail} onChange={e => setFm({ ...fm, detail: e.target.value })} />
              <em>{String(fm.detail || '').length} / 3000 字符</em>
            </label>
            <label className="ckr-check">
              <input type="checkbox" checked={!!fm.enabled} onChange={e => setFm({ ...fm, enabled: e.target.checked })} />
              <span>启用规则</span>
            </label>
            <p className="ckr-note">{fm.condition === 'builtin'
              ? '只改说明不会改变检查方式。可调整提醒等级，或改成按指定词检查；要恢复原来的检查方式，点“还原”。'
              : '逐字查找这些词，不区分英文字母大小写。这些要求也会交给对应的写作任务。'}</p>
            {modal.source && <p className="ckr-src">规则来源：{modal.source}</p>}
            {err && <p className="ckr-err">{err}</p>}
            <div className="ckr-dlg-btns">
              <button className="btn primary" onClick={saveForm}>保存规则</button>
              {modal.builtin && <button className="btn" onClick={() => { restoreRule(modal.id); setModal(null) }}>还原</button>}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
