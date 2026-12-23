import React, { useMemo, useState } from 'react'
import { toast, uiConfirm } from '../ui.js'

/* 接口配置 · 08 预设库（仿影核：首页导航 + 预设库对话框「192px 分类侧栏 + 可展开条目」） */
const REF_CATS = ['内容模式', '美学风格', '资产卡模板', '资产图片参数', '资产细节优化', '镜头与连续性', '动作强度', '武学流派', '镜头衔接', '默认写作纪律', '局部色调']
const CAT_ALIAS = { '段缝衔接': '镜头衔接' }
/** 预设库对话框左侧分类的分组（同影核 navDraw） */
const NAV_SECTIONS = [
  ['创作与画风', ['内容模式', '美学风格', '提示词预设', '镜头衔接', '段缝衔接']],
  ['素材制作', ['资产卡模板', '资产图片参数', '资产细节优化', '资产卡负面词', '局部色调']],
  ['动作与写作', ['动作强度', '武学流派', '默认写作纪律', '镜头编排', '镜头与连续性', 'H3 官方指南优化']],
]
const EMPTY_FORM = { id: '', name: '', desc: '', prompt: '', cat: '自定义', tags: '', per_sec: '', model: 'all', negative: '' }

export default function PresetsPanel(P) {
  const { settings, rulesSel, saveRules, setMsg, project, setSub } = P
  const [presetQ, setPresetQ] = useState('')
  const [lib, setLib] = useState({ open: false, cat: '', q: '' })
  const [customOpen, setCustomOpen] = useState(false)
  const [formOpen, setFormOpen] = useState(false)
  const [form, setForm] = useState(EMPTY_FORM)
  const [tip, setTip] = useState('')

  const builtin = settings?.rule_catalog?.presets || []
  const custom = rulesSel?.presets || []
  const modelList = settings?.rule_catalog?.models || []
  const modelNameOf = (id) => (!id || id === 'all') ? '全部模型' : ((modelList.find(m => m.id === id) || {}).name || id)
  const all = useMemo(() => [...builtin.map(p => ({ ...p, builtin: true })), ...custom], [builtin, custom])
  const usage = rulesSel?.preset_usage || {}
  const pstats = rulesSel?.preset_stats || {}
  const enabledIds = Array.isArray(rulesSel?.enabled_presets) ? rulesSel.enabled_presets : []
  const defaultId = rulesSel?.default_preset || ''

  const countOf = (c) => all.filter(p => (p.cat || '自定义') === c).length
  const cats = useMemo(() => {
    const present = [...new Set(all.map(p => p.cat || '自定义').filter(c => c !== '自定义'))]
    const ordered = [...REF_CATS.filter(c => present.includes(c)), ...present.filter(c => !REF_CATS.includes(c))]
    return ordered
  }, [all])
  const homeCats = REF_CATS.filter(c => cats.includes(c))
  const recipeCount = countOf('写法配方')
  const q = presetQ.trim().toLowerCase()

  const recipeHits = q ? all.filter(p => (p.cat || '') === '写法配方' && `${p.name} ${p.desc || ''} ${p.prompt || ''} ${(p.tags || []).join(' ')}`.toLowerCase().includes(q)).length : 0
  const homeHits = q ? all.filter(p => (p.cat || '') !== '写法配方' && `${p.name} ${p.desc || ''} ${p.prompt || ''} ${(p.tags || []).join(' ')} ${p.cat || ''}`.toLowerCase().includes(q)) : []
  const hitsByCat = (() => { const m = new Map(); for (const p of homeHits) { const c = p.cat || '自定义'; if (!m.has(c)) m.set(c, []); m.get(c).push(p) } return [...m.entries()] })()

  const openLib = (cat = '', search = '') => { setPresetQ(''); setFormOpen(false); setLib({ open: true, cat: CAT_ALIAS[cat] || cat, q: search }) }
  const closeLib = () => { setLib(l => ({ ...l, open: false })); setFormOpen(false) }
  const openLibFor = (k) => openLib(CAT_ALIAS[k] || k, '')

  const toggleEnable = (p) => {
    const on = enabledIds.includes(p.id)
    const next = on ? enabledIds.filter(x => x !== p.id) : [...enabledIds, p.id]
    saveRules({ enabled_presets: next }, on ? '已停用预设：' + p.name : '已启用预设：' + p.name + '（生成时会注入）')
    toast(on ? '已停用预设：' + p.name : '已启用预设：' + p.name)
  }
  const setDefault = (id) => {
    const isDef = defaultId === id
    const u = { ...usage }
    if (!isDef) u[id] = (u[id] || 0) + 1
    saveRules({ default_preset: isDef ? '' : id, preset_usage: u }, isDef ? '已取消默认预设' : '已设为默认预设')
    toast(isDef ? '已取消默认预设' : '已设为默认预设')
  }
  const startNew = (cat) => { setForm({ ...EMPTY_FORM, cat: cat && cat !== '写法配方' ? (cats.includes(cat) ? cat : '自定义') : '自定义' }); setFormOpen(true) }
  const startEdit = (p) => {
    setForm({ id: p.id, name: p.name || '', desc: p.desc || '', prompt: p.prompt || '', cat: p.cat || '自定义', tags: (p.tags || []).join(', '), per_sec: p.per_sec || '', model: p.model || 'all', negative: p.negative || '' })
    setFormOpen(true)
  }
  const copyToCustom = (p) => {
    setLib(l => ({ ...l, open: true }))
    setForm({ id: '', name: p.name + '（自定义）', desc: p.desc || '', prompt: p.prompt || '', cat: p.cat || '自定义', tags: (p.tags || []).join(', '), per_sec: p.per_sec || '', model: p.model || 'all', negative: p.negative || '' })
    setFormOpen(true)
    toast('已复制到新建预设，可修改后保存')
  }
  const copyContent = async (p) => {
    try { await navigator.clipboard.writeText(p.prompt || ''); toast('已复制预设内容') } catch (e) { toast('可展开后选中全文复制') }
  }
  const delPreset = async (p) => {
    const ok = await uiConfirm(`删除自定义预设「${p.name}」？删除后不可恢复。`, '确认删除')
    if (!ok) return
    saveRules({ presets: custom.filter(x => x.id !== p.id), default_preset: defaultId === p.id ? '' : defaultId, enabled_presets: enabledIds.filter(x => x !== p.id) }, '预设已删除')
    toast('预设已删除')
  }
  const savePresetForm = () => {
    const name = form.name.trim()
    if (!name) { toast('请填写预设名称'); return }
    const tags = String(form.tags || '').split(/[,，、\s]+/).map(x => x.trim()).filter(Boolean).slice(0, 20)
    const ps = Number(form.per_sec)
    const item = {
      id: form.id || ('p' + Date.now()), name, desc: (form.desc || '').trim(), prompt: (form.prompt || '').trim(),
      cat: form.cat || '自定义', tags, model: form.model || 'all',
      ...(ps > 0 ? { per_sec: Math.max(4, Math.min(60, ps)) } : {}),
      ...(String(form.negative || '').trim() ? { negative: String(form.negative).trim() } : {}),
    }
    const arr = [...custom]
    if (form.id) { const i = arr.findIndex(x => x.id === form.id); if (i >= 0) arr[i] = item } else arr.push(item)
    saveRules({ presets: arr }, '预设已保存')
    toast('预设已保存')
    setForm(EMPTY_FORM); setFormOpen(false)
  }
  const exportPack = (customOnly) => {
    const src = customOnly ? custom : all
    const pack = { app: 'aistudio', exported_at: new Date().toISOString(), presets: src.map(p => ({ cat: p.cat || '自定义', name: p.name || '', desc: p.desc || '', prompt: p.prompt || '', ...((p.tags || []).length ? { tags: p.tags } : {}), ...(p.per_sec ? { per_sec: p.per_sec } : {}), ...(p.model && p.model !== 'all' ? { model: p.model } : {}), ...(p.negative ? { negative: p.negative } : {}) })) }
    try {
      const blob = new Blob([JSON.stringify(pack, null, 2)], { type: 'application/json' })
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob)
      a.download = 'aistudio-preset-pack-' + new Date().toISOString().slice(0, 10) + (customOnly ? '-custom' : '') + '.json'
      document.body.appendChild(a); a.click(); a.remove()
      setTimeout(() => { try { URL.revokeObjectURL(a.href) } catch (e) {} }, 2000)
      setMsg(`已导出 ${pack.presets.length} 条预设`)
    } catch (e) { setMsg('导出失败：' + (e.message || e)) }
  }
  const onImportPresets = (ev) => {
    const f = ev.target.files && ev.target.files[0]; ev.target.value = ''
    if (!f) return
    const fr = new FileReader()
    fr.onload = () => {
      try {
        const j = JSON.parse(String(fr.result || '[]'))
        const arr = Array.isArray(j) ? j : (Array.isArray(j.presets) ? j.presets : null)
        if (!Array.isArray(arr)) throw new Error('JSON 需要是预设数组或预设包（包含 presets 数组）')
        const norm = arr.map((x, i) => ({ id: 'p' + Date.now() + '_' + i, cat: String(x.cat || '自定义').slice(0, 30), name: String(x.name || '导入预设').slice(0, 60), desc: String(x.desc || '').slice(0, 300), prompt: String(x.prompt || '').slice(0, 4000), tags: Array.isArray(x.tags) ? x.tags.map(String).slice(0, 30) : String(x.tags || '').split(/[,，、\s]+/).map(s => s.trim()).filter(Boolean), ...(Number(x.per_sec) > 0 ? { per_sec: Math.max(4, Math.min(60, Number(x.per_sec))) } : {}), ...(x.model ? { model: String(x.model).slice(0, 30) } : {}), ...(x.negative ? { negative: String(x.negative).slice(0, 1000) } : {}) }))
        if (!norm.length) throw new Error('文件里没有预设')
        const merged = [...custom]; let added = 0, updated = 0
        for (const n of norm) {
          const idx = merged.findIndex(x => (x.cat || '自定义') === n.cat && (x.name || '') === n.name)
          if (idx >= 0) { merged[idx] = { ...merged[idx], ...n, id: merged[idx].id }; updated += 1 } else { merged.push(n); added += 1 }
        }
        saveRules({ presets: merged }, `已导入 ${norm.length} 条预设（新增 ${added}，更新 ${updated}）`)
        setCustomOpen(true)
      } catch (err) { setMsg('导入失败：' + (err.message || err)) }
    }
    fr.readAsText(f)
  }
  const smallTest = () => {
    const bad = all.filter(p => !p.prompt || p.prompt.trim().length < 4)
    const long = all.filter(p => (p.prompt || '').length > 2000)
    const t = `提示词小样自检：共 ${all.length} 条，缺提示词 ${bad.length} 条，超长(>2000字) ${long.length} 条${bad.length ? '，例如：' + bad.slice(0, 3).map(x => x.name).join('、') : ''}`
    setTip(t); toast(t)
  }

  const libTerm = lib.q.trim().toLowerCase()
  const libList = all.filter(p => {
    if (lib.cat && (p.cat || '自定义') !== lib.cat) return false
    if (!libTerm) return true
    return `${p.name} ${p.desc || ''} ${p.prompt || ''} ${(p.tags || []).join(' ')} ${p.cat || ''}`.toLowerCase().includes(libTerm)
  })
  const defaultName = (all.find(p => p.id === defaultId) || {}).name

  const renderForm = () => (
    <div className="psd-form">
      <div className="psd-form-h"><b>{form.id ? '编辑预设' : '新建预设'}</b><button className="btn small" onClick={() => { setFormOpen(false); setForm(EMPTY_FORM) }}>收起</button></div>
      <div className="psd-form-grid">
        <label className="psd-fld"><span>预设名称</span><input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="如：短剧强钩子节奏" /></label>
        <label className="psd-fld"><span>分类</span>
          <select value={form.cat || '自定义'} onChange={e => setForm({ ...form, cat: e.target.value })}>
            {[...cats, '自定义'].map(c => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <label className="psd-fld"><span>简短说明</span><input value={form.desc} onChange={e => setForm({ ...form, desc: e.target.value })} placeholder="如：每集结尾留悬念，冲突前置" /></label>
        <label className="psd-fld"><span>适用关键词（逗号分隔；写法配方按它自动匹配镜头）</span><input value={form.tags || ''} onChange={e => setForm({ ...form, tags: e.target.value })} placeholder="如：雨、夜、打斗、对白" /></label>
        <label className="psd-fld"><span>适用模型</span>
          <select value={form.model || 'all'} onChange={e => setForm({ ...form, model: e.target.value })}>
            <option value="all">全部模型</option>
            {modelList.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </label>
        <label className="psd-fld"><span>负面词（可选）</span><input value={form.negative || ''} onChange={e => setForm({ ...form, negative: e.target.value })} placeholder="lowres, bad anatomy, watermark…" /></label>
        <label className="psd-fld psd-fld-full"><span>预设提示词（附加给模型）</span><textarea rows={4} value={form.prompt} onChange={e => setForm({ ...form, prompt: e.target.value })} placeholder="每集结尾保留强悬念；对白简短有力；冲突前置…" /></label>
      </div>
      <div className="psd-form-btns">
        <button className="btn primary" onClick={savePresetForm}>保存预设</button>
        <button className="btn" onClick={() => { setFormOpen(false); setForm(EMPTY_FORM) }}>取消</button>
      </div>
    </div>
  )

  return (
    <>
      {/* ---------- 首页：预设库导航（同影核 homeResourceShelf presetsOnly） ---------- */}
      <div className="psl-head">
        <span className="psl-title">预设库</span>
        <div className="psl-head-r">
          <input className="rul-search" type="search" value={presetQ} onChange={e => setPresetQ(e.target.value)} placeholder="搜索预设和写法配方：名称、内容、适用词" aria-label="搜索预设和写法配方" />
          <button className="btn" onClick={() => openLib('')} title="查看、修改预设或恢复默认设置">查看全部</button>
          <button className="btn" onClick={smallTest}>提示词小样自检</button>
        </div>
      </div>
      {tip && <div className="ac-msg" style={{ marginBottom: 8 }}>{tip}</div>}
      {q && (
        <div className="psl-search-res">
          {!homeHits.length && !recipeHits ? <p className="hint">没有找到「{presetQ.trim()}」。换个词试试，比如画风名、运镜名、情绪或场景。</p> : (
            <>
              {homeHits.length > 0 && (
                <div className="psl-res-sec">
                  <div className="psl-res-lab">预设（{homeHits.length}）</div>
                  <div className="psl-res-chips">
                    {hitsByCat.map(([c, arr]) => (
                      <button key={c} className="btn small" onClick={() => openLib(c, presetQ.trim())}>{c} <small>{arr.length}</small></button>
                    ))}
                  </div>
                </div>
              )}
              {recipeHits > 0 && (
                <div className="psl-res-sec">
                  <div className="psl-res-lab">写法配方（{recipeHits}）</div>
                  <div className="psl-res-chips">
                    <button className="btn small" onClick={() => openLib('写法配方', presetQ.trim())}>写法配方 <small>{recipeHits}</small></button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
      <div className="psl-card">
        <div>
          <b>写法配方库</b>
          <p>{recipeCount} 条写法配方：镜头运镜、光线、构图、表演情绪、双人关系、人物、场景、道具。自动写稿时，按每一镜剧情挑最贴的几条当参考；也可以自己浏览、复制。{defaultName ? ` 当前默认：${defaultName}` : ''}</p>
        </div>
        <button className="psl-browse-btn" onClick={() => openLib('写法配方')}>浏览配方库</button>
      </div>
      <div className="psl-sub">按用途找预设</div>
      <div className="psl-cats">
        {homeCats.map(c => (
          <button key={c} className="psl-cat-btn" onClick={() => openLibFor(c)}><span>{c}</span></button>
        ))}
      </div>
      <div className="psl-collapse">
        <div className="psl-collapse-head" role="button" tabIndex={0} onClick={() => setCustomOpen(v => !v)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setCustomOpen(v => !v) } }}>
          <b>自定义预设与导入</b>
          <span>浏览样张、创建、导入与分类</span>
          <em>{customOpen ? '收起' : '展开'}</em>
        </div>
        {customOpen && (
          <div className="psl-custom-body">
            <div className="psl-custom-actions">
              <button className="btn primary" onClick={() => { openLib(''); setForm({ ...EMPTY_FORM, cat: '自定义' }); setFormOpen(true) }}>＋ 新建预设</button>
              <label className="btn">导入预设包 JSON<input type="file" accept=".json" style={{ display: 'none' }} onChange={onImportPresets} /></label>
              <button className="btn" onClick={() => exportPack(false)}>导出全部预设</button>
              <button className="btn" onClick={() => exportPack(true)}>导出自定义</button>
              <span className="hint">自定义预设 {custom.length} 条</span>
            </div>
            {!custom.length && <div className="hint">还没有自定义预设，可新建或从内置预设复制。</div>}
            {custom.map(p => (
              <div className="psb-row" key={p.id}>
                <div className="psb-row-main">
                  <b>{p.name} {defaultId === p.id && <span className="ac-badge">默认</span>}</b>
                  <span>自定义预设 · {p.cat || '自定义'} · 适用 {modelNameOf(p.model)} · 使用次数 {usage[p.id] || 0}</span>
                  {p.prompt && <em>{p.prompt}</em>}
                </div>
                <div className="psb-row-btns">
                  <button className={'btn small' + (enabledIds.includes(p.id) ? ' primary' : '')} onClick={() => toggleEnable(p)}>{enabledIds.includes(p.id) ? '已启用' : '启用'}</button>
                  <button className="btn small" onClick={() => setDefault(p.id)}>{defaultId === p.id ? '取消默认' : '设为默认'}</button>
                  <button className="btn small" onClick={() => { openLib(p.cat || '自定义'); startEdit(p) }}>编辑</button>
                  <button className="btn small danger" onClick={() => delPreset(p)}>删除</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ---------- 预设库对话框：左 192px 分类栏 + 右可展开条目（同影核 openWorkbenchPresetLibrary） ---------- */}
      {lib.open && (
        <div className="psd-mask" onClick={closeLib}>
          <div className="psd-dialog" role="dialog" aria-modal="true" aria-label="预设库" onClick={e => e.stopPropagation()}>
            <div className="psd-head">
              <div>
                <h2>预设库</h2>
                <p className="psd-proj">当前项目：<strong>{project?.name || '全局预设'}</strong></p>
              </div>
              <button className="btn" onClick={closeLib}>关闭</button>
            </div>
            <div className="psd-body">
              <nav className="psd-nav" aria-label="预设功能分类">
                <button type="button" className={'psd-cat' + (lib.cat === '' ? ' on' : '')} aria-pressed={lib.cat === ''} onClick={() => setLib(l => ({ ...l, cat: '' }))}><span>全部预设</span><small>{all.length}</small></button>
                {NAV_SECTIONS.map(([label, names]) => {
                  const gs = names.filter(c => cats.includes(c))
                  if (!gs.length) return null
                  return (
                    <React.Fragment key={label}>
                      <b className="psd-nav-head">{label}</b>
                      {gs.map(c => (
                        <button key={c} type="button" className={'psd-cat' + (lib.cat === c ? ' on' : '')} aria-pressed={lib.cat === c} onClick={() => setLib(l => ({ ...l, cat: c }))}><span>{c}</span><small>{countOf(c)}</small></button>
                      ))}
                    </React.Fragment>
                  )
                })}
                {(() => {
                  const used = new Set(NAV_SECTIONS.flatMap(([, ns]) => ns))
                  const rest = cats.filter(c => !used.has(c))
                  if (!rest.length) return null
                  return (
                    <React.Fragment>
                      <b className="psd-nav-head">其他设置</b>
                      {rest.map(c => (
                        <button key={c} type="button" className={'psd-cat' + (lib.cat === c ? ' on' : '')} aria-pressed={lib.cat === c} onClick={() => setLib(l => ({ ...l, cat: c }))}><span>{c}</span><small>{countOf(c)}</small></button>
                      ))}
                    </React.Fragment>
                  )
                })()}
              </nav>
              <section className="psd-main">
                <div className="psd-tools">
                  <h3 className="psd-title">{lib.cat || '全部预设'}</h3>
                  <span className="psd-count">{libList.length} 项</span>
                  <button className="btn primary" onClick={() => startNew(lib.cat)}>新建预设</button>
                </div>
                <div className="psd-filters">
                  <input className="rul-search" type="search" value={lib.q} onChange={e => setLib(l => ({ ...l, q: e.target.value }))} placeholder="搜索名称、编号或内容" aria-label="搜索预设" />
                  <button className="btn" onClick={() => setLib(l => ({ ...l, cat: '', q: '' }))}>查看全部</button>
                </div>
                <p className="psd-note">新建会保存一份独立预设。全局规则旁会显示正在使用哪份方案，可随时切回默认规则。</p>
                {formOpen && renderForm()}
                <div className="psd-entries">
                  {libList.map(p => (
                    <details className="psd-entry" key={p.id}>
                      <summary>
                        <b>{p.name}</b>
                        <span className="psd-meta">{(!lib.cat ? `${p.cat || '自定义'} · ` : '') + (p.builtin ? '默认预设' : '自建方案')} · 适用 {modelNameOf(p.model)} · 使用次数 {usage[p.id] || 0}{(pstats[p.id] && pstats[p.id].avg_score) ? ` · 平均质量 ${pstats[p.id].avg_score}` : ''}</span>
                        {defaultId === p.id && <span className="psd-badge on">默认</span>}
                        {enabledIds.includes(p.id) && <span className="psd-badge">已启用</span>}
                        <span className="psd-badge gray">{p.builtin ? '内置' : '自定义'}</span>
                      </summary>
                      <div className="psd-content">
                        {p.desc && <section><b>说明</b><pre>{p.desc}</pre></section>}
                        <section><b>预设提示词</b><pre>{p.prompt || '未设置'}</pre></section>
                        {(p.tags || []).length > 0 && <section><b>适用关键词</b><pre>{p.tags.join('、')}</pre></section>}
                        {p.negative && <section><b>负面词</b><pre>{p.negative}</pre></section>}
                      </div>
                      <div className="psd-actions">
                        <button className={'btn small' + (enabledIds.includes(p.id) ? ' primary' : '')} onClick={() => toggleEnable(p)}>{enabledIds.includes(p.id) ? '停用' : '启用'}</button>
                        <button className="btn small" onClick={() => setDefault(p.id)}>{defaultId === p.id ? '取消默认' : '设为默认'}</button>
                        {p.builtin ? <button className="btn small" onClick={() => copyToCustom(p)}>复制为自定义</button> : <button className="btn small" onClick={() => startEdit(p)}>编辑</button>}
                        <button className="btn small" onClick={() => copyContent(p)}>复制内容</button>
                        {!p.builtin && <button className="btn small danger" onClick={() => delPreset(p)}>删除</button>}
                      </div>
                    </details>
                  ))}
                  {!libList.length && <p className="psd-note">没有符合条件的预设，可清空搜索或切换到全部预设。</p>}
                </div>
                <details className="psd-related">
                  <summary>导入、规则与服务设置</summary>
                  <div className="psd-related-btns">
                    <button className="btn small" onClick={() => { closeLib(); setCustomOpen(true) }}>自定义预设与导入</button>
                    <button className="btn small" onClick={() => { closeLib(); if (setSub) setSub('rules') }}>内置规则全文</button>
                    <button className="btn small" onClick={() => { closeLib(); if (setSub) setSub('checks') }}>检查规则</button>
                    <button className="btn small" onClick={() => { closeLib(); if (setSub) setSub('selfcheck') }}>提醒与自检</button>
                  </div>
                </details>
              </section>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
