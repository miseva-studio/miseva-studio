import React, { useEffect, useMemo, useState } from 'react'

/* 接口配置 · 07 内置写作与优化规则（仿影核 cc-rule-library：3 列可展开卡片，展开后占满整行） */
const RLIB_SCOPE = {
  '规则适用范围': '规则冲突处理方式；所有写作任务生效',
  '作品类型与赛道': '按作品类型切换写作口径（国内剧 / 海外剧 / 解说 / 其他）',
  '剧本与对白': '剧本、分集、对白、改稿类写作任务',
  '视频提示词写法': '导演台生成 / 修正视频提示词',
  '提示词优化': '智能优化与定向修正时保留原稿',
  '图片与素材': '资产卡描述优化、提取与生成参考图',
}

export default function RulesPanel(P) {
  const { msg, setMsg, rulesSel, setRulesSel, saveRules, settings, setSub } = P
  const [q, setQ] = useState('')
  const [view, setView] = useState('guidance')
  const [cat, setCat] = useState('')
  const [openMap, setOpenMap] = useState({})
  const [editId, setEditId] = useState('')
  const [editVal, setEditVal] = useState('')

  const catalog = settings?.rule_catalog || {}
  const rules = settings?.rules || rulesSel || {}
  const texts = rulesSel?.writing_texts || rules.writing_texts || {}
  const choices = rulesSel?.writing_choices || rules.writing_choices || {}

  const entries = useMemo(() => {
    const out = []
    for (const g of (catalog.writing || [])) {
      for (const it of (g.items || [])) {
        const custom = texts[it.id] !== undefined && String(texts[it.id]).trim() !== ''
        const opts = (it.opts || []).length ? it.opts : ['']
        const chosen = choices[it.id] || it.default || opts[0]
        const content = custom ? String(texts[it.id]) : String(it.text || '')
        /* 「规则适用范围」的选项是互斥处理方式，不拆成多张卡；其余“篇幅/强度”类选项按影核拆成多张卡 */
        const single = g.cat === '规则适用范围'
        const variants = single ? [chosen] : opts
        for (const v of variants) {
          out.push({
            id: 'writing:' + it.id + ':' + v, kind: 'writing', group: g.cat, label: it.title || it.id,
            variant: v || '', scope: '适用范围：' + (RLIB_SCOPE[g.cat] || g.cat),
            source: '内置写作规则 · app/rules.py' + (custom ? '（已自定义）' : ''),
            content, readable: true, implementation: false, edit: 'rules', raw: it, opt: v, chosen, single,
          })
        }
      }
    }
    for (const p of (catalog.presets || [])) {
      out.push({
        id: 'preset:' + p.id, kind: 'preset', group: '预设 · ' + (p.cat || '预设'), label: p.name || p.id,
        variant: '', scope: p.desc || '', source: '内置预设 · app/preset_pack.py',
        content: String(p.prompt || p.desc || ''), readable: false, implementation: false, edit: 'presets', raw: p, opt: '',
      })
    }
    for (const c of (catalog.checks || [])) {
      out.push({
        id: 'check:' + c.id, kind: 'check', group: '检查规则',
        label: (c.code || '') + ' · ' + (c.title || ''), variant: c.cat || '',
        scope: c.desc || '', source: '内置检查 · app/preset_engine.py · 等级 ' + (c.level || 'WARN'),
        content: [c.code, c.title, c.desc].filter(Boolean).join('\n'),
        readable: false, implementation: true, edit: 'checks', raw: c, opt: '',
      })
    }
    return out
  }, [catalog, texts, choices])

  const selected = useMemo(() => {
    if (view === 'guidance') return entries.filter(e => e.kind === 'writing')
    if (view === 'implementation') return entries.filter(e => e.implementation)
    return entries
  }, [entries, view])

  const cats = useMemo(() => [...new Set(selected.map(e => e.group))], [selected])
  useEffect(() => { if (cat && !cats.includes(cat)) setCat('') }, [cats, cat])

  const term = q.trim().toLowerCase()
  const groups = useMemo(() => {
    const map = new Map()
    let visible = 0
    for (const e of selected) {
      if (cat && e.group !== cat) continue
      if (term && !`${e.label} ${e.variant} ${e.group} ${e.source} ${e.scope} ${e.content}`.toLowerCase().includes(term)) continue
      if (!map.has(e.group)) map.set(e.group, [])
      map.get(e.group).push(e)
      visible++
    }
    return { list: [...map.entries()], visible }
  }, [selected, cat, term])

  const visibleIds = groups.list.flatMap(([, arr]) => arr.map(e => e.id))
  const expandAll = () => { const m = {}; visibleIds.forEach(id => { m[id] = true }); setOpenMap(m) }
  const collapseAll = () => { setOpenMap({}); setEditId('') }
  const setOpen = (id, o) => setOpenMap(m => (!!m[id] === o ? m : { ...m, [id]: o }))
  const copyText = async (txt) => {
    try { await navigator.clipboard.writeText(txt || ''); if (setMsg) setMsg('已复制完整内容') }
    catch (e) { if (setMsg) setMsg('可选中上面的全文复制') }
  }
  const startEdit = (e) => {
    if (editId === e.id) { setEditId(''); return }
    setEditId(e.id)
    setEditVal(String(texts[e.raw.id] !== undefined ? texts[e.raw.id] : (e.raw.text || '')))
  }
  const jumpEdit = (e) => {
    if (e.kind === 'checks') { if (setSub) setSub('checks'); return }
    if (e.kind === 'presets') { if (setSub) setSub('presets'); return }
    startEdit(e)
  }
  const saveRule = (e) => {
    const it = e.raw || {}
    // 保存时把当前卡片的篇幅设为该规则的启用篇幅
    saveRules({ writing_texts: { ...texts, [it.id]: editVal }, writing_choices: { ...choices, [it.id]: e.opt || it.default || ((it.opts || [])[0] || '') } }, '规则已保存')
  }
  const resetRule = (e) => {
    const it = e.raw || {}
    const nt = { ...texts }; delete nt[it.id]
    const nc = { ...choices }; delete nc[it.id]
    setEditVal(String(it.text || ''))
    saveRules({ writing_texts: nt, writing_choices: nc }, '已恢复该规则默认')
  }
  const chooseVariant = (e) => {
    const it = e.raw || {}
    if (!e.opt || e.single || choices[it.id] === e.opt) return
    saveRules({ writing_choices: { ...choices, [it.id]: e.opt } }, '已选择「' + e.opt + '」作为该规则的启用篇幅')
  }

  return (
    <section className="rlib" aria-label="内置规则全文">
      <div className="rlib-filters">
        <input className="rlib-input" type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="搜索规则名称或正文" aria-label="搜索内置规则全文" />
        <select className="rlib-input" value={view} onChange={e => { setView(e.target.value); setCat(''); setOpenMap({}); setEditId('') }} aria-label="规则展示范围">
          <option value="guidance">写作与优化规则</option>
          <option value="all">全部规则与预设</option>
          <option value="implementation">执行代码全文</option>
        </select>
        <select className="rlib-input" value={cat} onChange={e => setCat(e.target.value)} aria-label="规则分类">
          <option value="">全部分类</option>
          {cats.map(c => <option key={c} value={c}>{c}</option>)}
        </select>
      </div>
      <div className="rlib-bar">
        <span className="rlib-count" role="status">显示 {groups.visible} 项 / 共 {entries.length} 项{msg ? ' · ' + msg : ''}</span>
        <div className="rlib-actions">
          <button className="btn small" disabled={!groups.visible} onClick={expandAll}>展开结果</button>
          <button className="btn small" disabled={!groups.visible} onClick={collapseAll}>收起结果</button>
        </div>
      </div>
      <div className="rlib-results" role="region" aria-label="规则目录">
        {!groups.visible && <p className="rlib-empty">没有找到规则。可以换个关键词，或选择其他范围。</p>}
        {groups.list.map(([name, arr]) => (
          <section className="rlib-group" key={name}>
            <h3 className="rlib-group-t">{name}<span className="rlib-count">{arr.length} 项</span></h3>
            <div className="rlib-grid">
              {arr.map(e => {
                const open = !!openMap[e.id]
                const editing = editId === e.id && e.kind === 'writing'
                const it = e.raw || {}
                return (
                  <details className="rlib-entry" key={e.id} open={open}
                    onToggle={ev => { const o = ev.currentTarget.open; setOpen(e.id, o); if (!o && editId === e.id) setEditId('') }}>
                    <summary>
                      <span className="rlib-entry-title">{e.label}</span>
                      {e.variant && <span className="rlib-entry-variant">{e.variant}</span>}
                    </summary>
                    <div className="rlib-entry-body">
                      {e.scope && <p className="rlib-entry-scope">{e.scope}</p>}
                      <p className="rlib-entry-source">来源 · {e.source}</p>
                      {e.implementation
                        ? <details className="rlib-entry-code"><summary className="rlib-code-sum">查看执行代码</summary><pre className="rlib-entry-text">{e.content}</pre></details>
                        : <pre className="rlib-entry-text">{e.content}</pre>}
                      {editing && (
                        <div className="rlib-edit">
                          <div className="rlib-edit-row">
                            {e.single
                              ? <>
                                <span>当前选项</span>
                                <select value={choices[it.id] || e.chosen} onChange={ev => saveRules({ writing_choices: { ...choices, [it.id]: ev.target.value } }, '已切换规则选项')}>
                                  {(it.opts || []).map(o => <option key={o}>{o}</option>)}
                                </select>
                              </>
                              : <>
                                <span>启用篇幅</span>
                                <b>{e.opt || '默认'}</b>
                                {choices[it.id] !== e.opt && <button className="btn small" onClick={() => chooseVariant(e)}>用这一篇幅</button>}
                                {choices[it.id] === e.opt && <em className="rlib-edit-on">当前启用</em>}
                              </>}
                          </div>
                          <textarea className="rlib-edit-ta" rows={4} value={editVal} onChange={ev => setEditVal(ev.target.value)} aria-label="规则正文" />
                          <div className="rlib-edit-btns">
                            <button className="btn small primary" onClick={() => saveRule(e)}>保存本规则</button>
                            <button className="btn small" onClick={() => resetRule(e)}>恢复默认</button>
                            <button className="btn small" onClick={() => setEditId('')}>收起编辑</button>
                          </div>
                        </div>
                      )}
                      <div className="rlib-entry-actions">
                        <button className="btn small" onClick={() => copyText(e.content)}>复制完整内容</button>
                        {e.kind === 'writing' && <button className="btn small" onClick={() => startEdit(e)}>{editing ? '收起编辑' : '编辑本规则'}</button>}
                        {e.edit && e.kind !== 'writing' && <button className="btn small" onClick={() => jumpEdit(e)}>打开对应编辑入口</button>}
                      </div>
                    </div>
                  </details>
                )
              })}
            </div>
          </section>
        ))}
      </div>
    </section>
  )
}
