import React, { useEffect, useMemo, useState } from 'react'
import { get, post, del } from '../api.js'
import { toast, uiConfirm } from '../ui.js'
import '../writeSkills.css'

/* 写法 SKILL 面板：目录 + 分层开关（项目/本集/本段）+ 注入预览 + 用户写法 CRUD。
   与「专家 Skill」不同：写法 SKILL 直接注入提示词写稿的系统提示。 */

const KIND_ORDER = ['base', 'resident', 'author', 'auto', 'scene', 'mv']
const KIND_LABEL = { base: '格式底座', resident: '常驻增强', author: 'AI 编剧', auto: '按需自动', scene: '场景写法', mv: 'MV SKILL' }
const KIND_DESC = {
  base: '按创作方案的生成格式（T2VA / I2VA / FL2VA / REF2VA）自动挂载的写法底座',
  resident: '启用后每段都注入（可关）',
  author: 'AI 编剧 / 大纲 / 写剧本 / 剧本医生时按阶段自动注入',
  auto: '按本段文字 / 格式命中触发条件才注入',
  scene: '按场景类型（对话 / 空镜 / 旁白 / 动作 / 产品…）自动匹配',
  mv: '整曲 MV 项目专用写法：按歌词与场景自动选一套（默认叙事 MV）',
}
const MODE_BTN = [['on', '开'], ['auto', '自动'], ['off', '关']]
const FORMAT_OPTS = [['t2va', 'T2VA'], ['i2va', 'I2VA'], ['fl2va', 'FL2VA'], ['ref2va', 'REF2VA']]
const EMPTY_EDIT = { id: '', name: '', kind: 'auto', summary: '', body: '', anyText: '', hasDialogue: '', formats: [], stagesText: '', mode: 'auto', inject_at: 'system_addon', origTriggers: {} }

export function triggerText(t) {
  if (!t || typeof t !== 'object' || !Object.keys(t).length) return '无触发条件（启用即生效）'
  const parts = []
  if (t.anyKeywords && t.anyKeywords.length) parts.push('任一关键词：' + t.anyKeywords.join('、'))
  if (t.allKeywords && t.allKeywords.length) parts.push('全部关键词：' + t.allKeywords.join('、'))
  if (t.excludeKeywords && t.excludeKeywords.length) parts.push('排除：' + t.excludeKeywords.join('、'))
  if (t.hasDialogue === true) parts.push('有对白')
  if (t.hasDialogue === false) parts.push('无对白')
  if (t.minSpeakers) parts.push('说话人≥' + t.minSpeakers)
  if (t.formats && t.formats.length) parts.push('格式：' + t.formats.join('/'))
  if (t.stages && t.stages.length) parts.push('编剧阶段：' + t.stages.join('/'))
  if (t.minDuration) parts.push('时长≥' + t.minDuration + 's')
  if (t.maxDuration) parts.push('时长≤' + t.maxDuration + 's')
  return parts.join('；') || '无触发条件（启用即生效）'
}

const enc = encodeURIComponent

export default function SkillPanel({ pid = '', scriptId = '', shotId = '', scope = 'project', text = '', showScopeSwitch = true, onSaved }) {
  const [cat, setCat] = useState(null)
  const [eff, setEff] = useState(null)
  const [scopeNow, setScopeNow] = useState(scope)
  const [busyId, setBusyId] = useState('')
  const [openId, setOpenId] = useState('')
  const [pv, setPv] = useState(null)
  const [pvBusy, setPvBusy] = useState(false)
  const [pvTask, setPvTask] = useState('prompt')
  const [edit, setEdit] = useState(null)
  const [editBusy, setEditBusy] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [importText, setImportText] = useState('')
  const [importBusy, setImportBusy] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => { setScopeNow(scope) }, [scope])

  const qs = `project_id=${enc(pid)}&script_id=${enc(scriptId)}&shot_id=${enc(shotId)}`

  const load = async () => {
    try {
      const [c, e] = await Promise.all([
        get('/api/write-skills'),
        get('/api/write-skills/effective?' + qs),
      ])
      setCat(c || null)
      setEff(e || null)
      setErr('')
    } catch (e) { setErr('加载失败：' + (e.message || e)) }
  }

  useEffect(() => { load() }, [pid, scriptId, shotId])

  const skills = (cat && cat.skills) || []
  const groups = useMemo(() => {
    const m = {}
    for (const k of KIND_ORDER) m[k] = []
    for (const s of skills) (m[s.kind] || (m[s.kind] = [])).push(s)
    return m
  }, [skills])

  const effectiveMode = (id) => (eff && eff.modes && eff.modes[id]) || 'auto'
  const layerVal = (id) => {
    const l = (eff && eff.layers) || {}
    return (l[scopeNow] || {})[id] || ''
  }
  const upperVal = (id) => {
    const l = (eff && eff.layers) || {}
    const order = ['segment', 'episode', 'project']
    const start = order.indexOf(scopeNow) + 1
    for (let i = start; i < order.length; i++) {
      const v = (l[order[i]] || {})[id]
      if (v) return { scope: order[i], mode: v }
    }
    const sk = skills.find(x => x.id === id)
    return { scope: 'default', mode: (sk && sk.mode) || 'auto' }
  }

  const saveMode = async (sid, mode) => {
    if (scopeNow === 'segment' && !shotId) { toast('当前段还没有对应镜头'); return }
    if (scopeNow === 'episode' && !scriptId) { toast('请先选择一集'); return }
    if (scopeNow === 'project' && !pid) { toast('缺少项目'); return }
    setBusyId(sid)
    try {
      const r = await post('/api/write-skills/override', { project_id: pid, scope: scopeNow, script_id: scriptId, shot_id: shotId, modes: { [sid]: mode } })
      setEff(prev => ({ ...(prev || {}), layers: (r && r.layers) || (prev && prev.layers), modes: { ...((prev && prev.modes) || {}), [sid]: mode === 'inherit' ? effectiveMode(sid) : mode } }))
      await load()
      if (pv) await refreshPreview(true)
      if (onSaved) onSaved(r)
      toast(mode === 'inherit' ? '已恢复跟随上层' : '已保存本层设置')
    } catch (e) { toast('保存失败：' + (e.message || e)) } finally { setBusyId('') }
  }

  const refreshPreview = async (silent = false, taskOverride) => {
    if (!pid && !shotId) { if (!silent) toast('缺少项目'); return }
    if (!silent) setPvBusy(true)
    try {
      const task = taskOverride || pvTask || 'prompt'
      const r = await post('/api/write-skills/preview', { project_id: pid, script_id: scriptId, shot_id: shotId, text: text || '', task })
      setPv(r || null)
    } catch (e) { if (!silent) toast('预览失败：' + (e.message || e)) } finally { if (!silent) setPvBusy(false) }
  }

  const hitMap = useMemo(() => {
    const m = {}
    if (pv) {
      for (const x of (pv.sent || [])) m[x.id] = { ok: true, reason: x.reason || '已发送' }
      for (const x of (pv.skipped || [])) m[x.id] = { ok: false, reason: x.reason || '未发送' }
    }
    return m
  }, [pv])

  const openNew = () => { setEdit({ ...EMPTY_EDIT }) }
  const openEdit = (s) => {
    const t = s.triggers || {}
    setEdit({ id: s.id, name: s.name, kind: s.kind, summary: s.summary || '', body: s.body || '', anyText: (t.anyKeywords || []).join('，'), hasDialogue: t.hasDialogue === true ? 'true' : (t.hasDialogue === false ? 'false' : ''), formats: t.formats || [], stagesText: (t.stages || []).join('，'), mode: s.mode || 'auto', inject_at: s.inject_at || 'system_addon', origTriggers: t })
  }
  const saveEdit = async () => {
    if (!edit || editBusy) return
    if (!edit.name.trim()) { toast('请填写名称'); return }
    if (!edit.body.trim()) { toast('请填写写法正文'); return }
    setEditBusy(true)
    try {
      const trig = { ...(edit.origTriggers || {}) }
      delete trig.anyKeywords; delete trig.hasDialogue; delete trig.formats; delete trig.stages
      const kws = String(edit.anyText || '').split(/[,，、\n]/).map(x => x.trim()).filter(Boolean)
      if (kws.length) trig.anyKeywords = kws
      if (edit.hasDialogue === 'true') trig.hasDialogue = true
      if (edit.hasDialogue === 'false') trig.hasDialogue = false
      if (edit.formats && edit.formats.length) trig.formats = edit.formats
      const stgs = String(edit.stagesText || '').split(/[,，、\n]/).map(x => x.trim()).filter(Boolean)
      if (stgs.length) trig.stages = stgs
      const body = { id: edit.id || undefined, name: edit.name, kind: edit.kind, summary: edit.summary, body: edit.body, triggers: trig, mode: edit.mode, inject_at: edit.inject_at }
      const r = await post('/api/write-skills', body)
      toast(r && r.skill && r.skill.id && edit.id ? '已保存写法 SKILL' : '已新建写法 SKILL')
      setEdit(null)
      await load()
      if (pv) await refreshPreview(true)
    } catch (e) { toast('保存失败：' + (e.message || e)) } finally { setEditBusy(false) }
  }
  const removeSkill = async (s) => {
    if (s.builtin) { toast('内置写法 SKILL 不可删除，可改为「关」'); return }
    const ok = await uiConfirm(`删除写法 SKILL「${s.name}」？`, '删除')
    if (!ok) return
    try { await del('/api/write-skills/' + enc(s.id)); toast('已删除'); await load(); if (pv) await refreshPreview(true) }
    catch (e) { toast('删除失败：' + (e.message || e)) }
  }
  const doImport = async () => {
    if (!importText.trim() || importBusy) return
    setImportBusy(true)
    try {
      const r = await post('/api/write-skills/import', { markdown: importText })
      toast('已导入：' + ((r.skill && r.skill.name) || '写法 SKILL'))
      setImportOpen(false); setImportText('')
      await load()
    } catch (e) { toast('导入失败：' + (e.message || e)) } finally { setImportBusy(false) }
  }

  const scopeBtn = (k, label, disabled) => (
    <button key={k} className={scopeNow === k ? 'on' : ''} disabled={disabled} onClick={() => { setScopeNow(k); setPv(null) }} title={disabled ? '当前没有对应对象' : ''}>{label}</button>
  )

  return (
    <div className="ws-wrap">
      <div className="ws-bar">
        {showScopeSwitch && (
          <div className="ws-seg" role="group" aria-label="设置作用域">
            {scopeBtn('project', '项目默认', !pid)}
            {scopeBtn('episode', '本集', !scriptId)}
            {scopeBtn('segment', '本段', !shotId)}
          </div>
        )}
        <span className="ws-tip">
          {scopeNow === 'project' && '项目默认：本项目所有集/段生效；本集与本段可单独覆盖。'}
          {scopeNow === 'episode' && '本集设置：只覆盖当前这一集，其余集仍跟随项目默认。'}
          {scopeNow === 'segment' && '本段设置：只覆盖当前这一段（存 shots.params.skillOverride）。'}
        </span>
        <span className="ws-grow" />
        <button className="ws-btn" onClick={() => refreshPreview(false)} disabled={pvBusy || (!pid && !shotId)}>{pvBusy ? '预览中…' : '注入预览'}</button>
        <button className="ws-btn" onClick={() => setImportOpen(v => !v)} title="粘贴 SKILL.md（含 frontmatter）导入为用户写法">导入 SKILL.md</button>
        <button className="ws-btn primary" onClick={openNew}>＋ 新建写法</button>
      </div>

      {err ? <div className="ws-empty">{err}</div> : null}

      {edit && (
        <div className="ws-form">
          <div className="ws-form-row">
            <b style={{ fontSize: 12.5 }}>{edit.id ? '编辑写法 SKILL' : '新建写法 SKILL'}</b>
            <span style={{ flex: 1 }} />
            <button className="ws-btn" onClick={() => setEdit(null)}>取消</button>
            <button className="ws-btn primary" disabled={editBusy} onClick={saveEdit}>{editBusy ? '保存中…' : '保存'}</button>
          </div>
          <div className="ws-form-row">
            <input type="text" style={{ flex: '1 1 160px' }} placeholder="名称（≤40 字）" value={edit.name} onChange={e => setEdit({ ...edit, name: e.target.value })} />
            <select value={edit.kind} onChange={e => setEdit({ ...edit, kind: e.target.value })}>
              {KIND_ORDER.map(k => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
            </select>
            <select value={edit.mode} onChange={e => setEdit({ ...edit, mode: e.target.value })}>
              <option value="auto">默认：按需自动</option>
              <option value="on">默认：始终开启</option>
              <option value="off">默认：关闭</option>
            </select>
            <select value={edit.inject_at} onChange={e => setEdit({ ...edit, inject_at: e.target.value })}>
              <option value="system_addon">注入：系统附加</option>
              <option value="user_guidance">注入：用户指令附加</option>
              <option value="checklist">注入：检查清单</option>
            </select>
          </div>
          <div className="ws-form-row">
            <input type="text" style={{ flex: '1 1 220px' }} placeholder="一句话说明（≤160 字）" value={edit.summary} onChange={e => setEdit({ ...edit, summary: e.target.value })} />
          </div>
          <div className="ws-form-row">
            <input type="text" style={{ flex: '1 1 260px' }} placeholder="触发关键词（任一命中；用逗号分隔）" value={edit.anyText} onChange={e => setEdit({ ...edit, anyText: e.target.value })} />
            <select value={edit.hasDialogue} onChange={e => setEdit({ ...edit, hasDialogue: e.target.value })}>
              <option value="">对白：不限</option>
              <option value="true">要求本段有对白</option>
              <option value="false">要求本段无对白</option>
            </select>
          </div>
          <div className="ws-form-row">
            {FORMAT_OPTS.map(([k, lb]) => {
              const on = (edit.formats || []).includes(k)
              return (
                <button key={k} className={'pst-chipbtn' + (on ? ' on' : '')} style={{ height: 26, padding: '0 8px', fontSize: 11.5 }}
                  onClick={() => setEdit({ ...edit, formats: on ? edit.formats.filter(x => x !== k) : [...(edit.formats || []), k] })}>{lb}</button>
              )
            })}
            <span className="ws-tip">生成格式限制（可不选）</span>
          </div>
          {edit.kind === 'author' ? (
            <div className="ws-form-row">
              <input type="text" style={{ flex: '1 1 260px' }} placeholder="编剧阶段（premise / outline / script / revision / prose，用逗号分隔）" value={edit.stagesText} onChange={e => setEdit({ ...edit, stagesText: e.target.value })} />
              <span className="ws-tip">只有对应阶段（AI 编剧大纲 / 写剧本 / 剧本医生）才注入</span>
            </div>
          ) : null}
          <textarea placeholder="写法正文（注入提示词写作纪律的正文，建议 60~160 字）" value={edit.body} onChange={e => setEdit({ ...edit, body: e.target.value })} />
        </div>
      )}

      {importOpen && (
        <div className="ws-form">
          <div className="ws-form-row">
            <b style={{ fontSize: 12.5 }}>导入 SKILL.md</b>
            <span className="ws-tip">支持 frontmatter（name / description / kind / mode / trigger），没有则取第一行 # 标题。</span>
            <span style={{ flex: 1 }} />
            <button className="ws-btn" onClick={() => { setImportOpen(false); setImportText('') }}>取消</button>
            <button className="ws-btn primary" disabled={importBusy || !importText.trim()} onClick={doImport}>{importBusy ? '导入中…' : '导入'}</button>
          </div>
          <textarea placeholder={'---\nname: 我的写法\ndescription: 一句话说明\nkind: auto\ntrigger: {"anyKeywords": ["雨夜"]}\n---\n\n写法正文…'} value={importText} onChange={e => setImportText(e.target.value)} />
        </div>
      )}

      {!cat && !err && <div className="ws-empty">正在读取写法 SKILL…</div>}

      {cat && KIND_ORDER.map(k => (groups[k] && groups[k].length ? (
        <div className="ws-group" key={k}>
          <div className="ws-group-h">
            <b>{KIND_LABEL[k]} · {groups[k].length}</b>
            <span>{KIND_DESC[k]}</span>
          </div>
          {groups[k].map(s => {
            const cur = effectiveMode(s.id)
            const ov = layerVal(s.id)
            const up = upperVal(s.id)
            const hit = hitMap[s.id]
            const opened = openId === s.id
            return (
              <div className="ws-item" key={s.id}>
                <div className="ws-item-h">
                  <button className="ws-name" onClick={() => setOpenId(opened ? '' : s.id)} title="展开写法正文与触发条件">
                    <span className="ws-caret">{opened ? '▾' : '▸'}</span>
                    <span>{s.name}</span>
                    {!s.builtin && <span className="ws-kind" style={{ background: '#2a2d3a', color: '#c9d3e6' }}>自建</span>}
                  </button>
                  {pv && <span className={'ws-hit ' + (hit && hit.ok ? 'ok' : 'no')} title={hit ? hit.reason : ''}>{hit ? (hit.ok ? '已发送 · ' + hit.reason : hit.reason) : ''}</span>}
                  <span className="ws-grow" />
                  <div className="ws-modes" role="group" aria-label="生效方式">
                    {MODE_BTN.map(([m, lb]) => (
                      <button key={m} className={cur === m ? 'on' : ''} disabled={busyId === s.id || (scopeNow === 'segment' && !shotId) || (scopeNow === 'episode' && !scriptId)} onClick={() => saveMode(s.id, m)} title={'本层设为：' + lb}>{lb}</button>
                    ))}
                  </div>
                  {ov ? <button className="ws-inherit" disabled={busyId === s.id} onClick={() => saveMode(s.id, 'inherit')} title={'恢复跟随上层（' + (up.scope === 'default' ? '默认' : up.scope === 'project' ? '项目' : up.scope === 'episode' ? '本集' : '上层') + '：' + up.mode + '）'}>↺</button> : null}
                  {!s.builtin && <button className="ws-del" onClick={() => removeSkill(s)} title="删除这条用户写法">删</button>}
                  {s.builtin && <button className="ws-del" style={{ display: 'none' }} />}
                </div>
                <div className="ws-sum">
                  {s.summary || KIND_DESC[s.kind]}
                  {ov ? <span className="ws-ov">本层覆盖：{ov === 'on' ? '开' : ov === 'off' ? '关' : '自动'}（上层：{up.mode === 'on' ? '开' : up.mode === 'off' ? '关' : '自动'}）</span> : null}
                </div>
                {opened && (
                  <div className="ws-body">
                    <div className="ws-trig">触发条件：{triggerText(s.triggers)}</div>
                    <pre>{s.body}</pre>
                    {cur === 'auto' && !s.builtin ? null : null}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      ) : null))}

      {pv && (
        <div className="ws-pv">
          <div className="ws-pv-h">
            <b>注入预览</b>
            <button className={'pst-chipbtn' + (pvTask === 'prompt' ? ' on' : '')} style={{ height: 24, padding: '0 8px', fontSize: 11.5 }} onClick={() => { setPvTask('prompt'); refreshPreview(false, 'prompt') }}>按写提示词</button>
            <button className={'pst-chipbtn' + (pvTask === 'author' ? ' on' : '')} style={{ height: 24, padding: '0 8px', fontSize: 11.5 }} onClick={() => { setPvTask('author'); refreshPreview(false, 'author') }} title="AI 编剧阶段（大纲 / 写剧本 / 剧本医生）会挂哪些 SKILL">按 AI 编剧</button>
            <span className="pst-chip ok">已发送 {String((pv.sent || []).length)} 条</span>
            <span className="pst-chip">未发送 {String((pv.skipped || []).length)} 条</span>
            <span className="pst-chip">约 {String(pv.chars || 0)} 字符</span>
            <span className="ws-tip">{pv.task === 'author' ? '编剧阶段预览' : '本段判定：' + (pv.facts && pv.facts.hasDialogue ? '有对白' : '无对白') + ' · 说话人 ' + String((pv.facts && pv.facts.speakers) || 0) + ' · 格式 ' + ((pv.facts && pv.facts.format) || '未设') + ' · 时长 ' + String((pv.facts && pv.facts.duration) || 0) + 's'}{pv.facts && pv.facts.isMv ? ' · MV 项目' : ''}</span>
          </div>
          <div className="ws-pv-list">
            {(pv.sent || []).map(x => <div key={x.id}>✓ <b>{x.name}</b> · {x.mode === 'on' ? '手动开启' : x.reason}</div>)}
            {(pv.skipped || []).filter(x => x.reason !== '已关闭').slice(0, 8).map(x => <div key={x.id}>· {x.name} — {x.reason}</div>)}
          </div>
          <pre>{pv.text || '（本次没有命中任何写法 SKILL：常驻项可能已关闭，或按需项未命中触发条件）'}</pre>
        </div>
      )}
    </div>
  )
}
