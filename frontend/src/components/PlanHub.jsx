import React, { useEffect, useMemo, useRef, useState } from 'react'
import { get, post, del } from '../api.js'
import { toast, uiConfirm } from '../ui.js'
import PlanWizard from './PlanWizard.jsx'
import RecipeManageModal from './RecipeManageModal.jsx'
import SkillPanel, { triggerText } from './SkillPanel.jsx'
import '../writeSkills.css'
import '../recipeFive.css'

/* 创作方案 · 结构化方案页：七节结构化方案（项目默认 / 本集覆盖）+ 版本历史 + 写法 SKILL + 注入预览。 */
const enc = encodeURIComponent
const TABS = [['wizard', '向导'], ['sections', '结构化方案'], ['skills', '写法 SKILL'], ['versions', '版本历史']]
const STRUCT_KEYS = ['workType', 'aspect', 'aspects', 'language', 'region', 'videoModel', 'promptModel', 'format', 'aesthetic', 'styleNote', 'visualBrief', 'promptBrief', 'episodeGuide', 'action', 'seam', 'promptStyle', 'promptNote', 'output', 'expertMap', 'recipe']
const EP_KEYS = ['workType', 'aspect', 'aspects', 'language', 'region', 'videoModel', 'promptModel', 'format', 'aesthetic', 'styleNote', 'visualBrief', 'promptBrief', 'episodeGuide', 'action', 'seam', 'promptStyle', 'promptNote', 'output', 'expertMap', 'recipe']
const RECIPE_DIMS = [
  ['camera', '运镜', '镜头运动与景别'],
  ['acting', '表演', '表演情绪与强度（可绑定对白语气）'],
  ['relation', '双人关系', '两人互动与站位关系'],
  ['lighting', '光线', '布光与影调'],
  ['composition', '构图', '画面构图与平衡'],
]
const RECIPE_MODE_LABEL = { auto: '自动', fixed: '指定', off: '关闭' }
const RECIPE_KIND_LABEL = { camera: '运镜', acting: '表演', relation: '关系', lighting: '光线', composition: '构图' }
const normRecipe = (r) => {
  const x = (r && typeof r === 'object') ? r : {}
  const dims = {}
  for (const [d] of RECIPE_DIMS) {
    const s = (x.dims && typeof x.dims[d] === 'object') ? x.dims[d] : {}
    dims[d] = { mode: ['auto', 'fixed', 'off'].includes(s.mode) ? s.mode : 'auto', id: s.id || '', level: s.level || '' }
  }
  return { routing: x.routing === 'off' ? 'off' : 'auto', dims }
}
const ASPECTS = [['9:16', '9:16 竖屏'], ['16:9', '16:9 横屏'], ['21:9', '21:9 宽幕'], ['1:1', '1:1 方形'], ['3:4', '3:4 竖'], ['4:3', '4:3 横']]
const WORK_TYPES = [['', '稍后设置'], ['domestic', '国内剧'], ['overseas', '海外剧'], ['narration', '解说故事类'], ['other', '其他']]
const LANG_OPTIONS = [['inherit', '沿用原文或创作要求'], ['zh', '中文普通话'], ['en', '英语'], ['ja', '日语'], ['ko', '韩语'], ['yue', '粤语']]
const FORMATS = [['t2va', 'T 文生视频', 'T2VA'], ['i2va', 'I 图生视频', 'I2VA'], ['fl2va', 'F 首尾帧', 'FL2VA'], ['ref2va', 'R 图片+音频多参', 'REF2VA']]
const AESTHETIC_PRESETS = [
  { name: '冷冽悬疑', note: '冷色调、低饱和、雨夜霓虹、浅景深、手持跟拍' },
  { name: '暖调治愈', note: '暖金色阳光、柔和逆光、浅景深、慢镜头' },
  { name: '史诗玄幻', note: '宏大场景、体积光、高对比、粒子特效、仰拍' },
  { name: '赛博霓虹', note: '青紫霓虹、高饱和、雨夜反光、科技感建筑' },
]
const ACTIONS = [['none', '不加动作指导'], ['auto', '按段自动判断'], ['R1', 'R1 写实克制'], ['R2', 'R2 商业高燃'], ['R3', 'R3 玄幻大招']]
const SEAMS = [['auto', '智能（推荐）'], ['hard', '全部硬切（最快）'], ['custom', '自定义']]
const PROMPT_STYLES = [['auto', '按镜头自动匹配'], ['keyword', '关键句写法描述'], ['custom', '使用自定义写法'], ['import', '导入或建立写法']]
const EXPERT_ROLE_ROWS = [
  ['script', '剧本 / 剧本医生', '拆集、剧本医生、重新分集'],
  ['storyboard', '分镜 / 拆镜', '一键解析剧本、剧本转分镜'],
  ['prompt', '提示词', '镜头提示词生成 / 修正、资产提取与优化'],
  ['video', '视频与声音', '动作、审片等视频相关 Agent'],
]
const RES_OPTIONS = [['', '未设（跟随导演台）'], ['480p', '480p（约 0.4 百万像素）'], ['720p', '720p（约 0.9 百万像素）'], ['1080p', '1080p（约 2 百万像素）']]
const SEED_MODES = [['', '未设'], ['固定', '固定'], ['随机', '随机']]
const EMPTY_DRAFT = { workType: '', aspect: '9:16', aspects: ['9:16'], language: 'inherit', region: '', videoModel: '', promptModel: '', format: 'ref2va', aesthetic: 'free', styleNote: '', visualBrief: '', promptBrief: '', episodeGuide: '', action: 'none', seam: 'auto', promptStyle: 'auto', promptNote: '', output: {}, expertMap: {}, recipe: { routing: 'auto', dims: {} } }

const pick = (obj, keys) => {
  const out = {}
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k]
  return out
}
const fmtTime = (ts) => {
  if (!ts) return '—'
  const d = new Date(ts < 1e12 ? ts * 1000 : ts)
  const p = (x) => String(x).padStart(2, '0')
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
const SC_SUB = { spec: '作品类型 · 画幅 · 生成格式 · 模型', look: '画风 · 统一画面要求 · 本集创作要求', motion: '动作强度 · 段缝衔接', writing: '提示词写法 · 目标模型格式', rules: '专家技能映射 · 规则与检查入口', output: '工作流 · 分辨率 · 时长 · 步数 · 种子', recipe: '运镜 · 表演 · 关系 · 光线 · 构图（自动 / 指定 / 关闭）', check: '注入预览 · 生效检查' }

export default function PlanHub(props) {
  const { pid, project, cur, list, myShots, title, content, plan, save, setTab, reload, now } = props
  const [sub, setSub] = useState('sections')
  const [scope, setScope] = useState('project')
  const [eff, setEff] = useState(null)
  const [draft, setDraft] = useState(EMPTY_DRAFT)
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState('')
  const [savedAt, setSavedAt] = useState(0)
  const [experts, setExperts] = useState([])
  const [workflows, setWorkflows] = useState([])
  const [promptModels, setPromptModels] = useState([])
  const [versions, setVersions] = useState({ current: 0, versions: [] })
  const [verBusy, setVerBusy] = useState('')
  const [note, setNote] = useState('')
  const [pvShot, setPvShot] = useState('')
  const [pv, setPv] = useState(null)
  const [pvBusy, setPvBusy] = useState(false)
  const [rnLib, setRnLib] = useState(null)
  const [mgrOpen, setMgrOpen] = useState(false)
  const [openSecs, setOpenSecs] = useState({ spec: true, look: true, motion: true, writing: false, rules: false, output: true, recipe: false, check: false })
  const timer = useRef(null)
  const draftRef = useRef(draft)
  draftRef.current = draft
  const scopeRef = useRef(scope)
  scopeRef.current = scope

  const refreshRecipeLib = async () => {
    try { setRnLib(await get('/api/recipes')) } catch (e) {}
    setPv(null)
  }

  const curSid = scope === 'episode' ? (cur && cur.id) || '' : ''
  const noEpisode = scope === 'episode' && !curSid

  const loadPlan = async (sc) => {
    const s = sc || scopeRef.current
    if (s === 'episode' && !(cur && cur.id)) { setScope('project'); return }
    try {
      const sid = s === 'episode' ? cur.id : ''
      const r = await get(`/api/projects/${enc(pid)}/plan/effective?script_id=${enc(sid)}`)
      setEff(r || null)
      const p = (r && r.plan) || {}
      setDraft({ ...EMPTY_DRAFT, ...p, aspects: Array.isArray(p.aspects) && p.aspects.length ? p.aspects : [p.aspect || '9:16'], expertMap: (p.expertMap && typeof p.expertMap === 'object') ? p.expertMap : {}, output: (p.output && typeof p.output === 'object') ? p.output : {}, recipe: normRecipe(p.recipe) })
      setLoaded(true)
    } catch (e) { toast('读取创作方案失败：' + (e.message || e)); setLoaded(true) }
  }

  const loadVersions = async () => {
    try { setVersions((await get(`/api/projects/${enc(pid)}/plan/versions`)) || { current: 0, versions: [] }) } catch (e) {}
  }

  useEffect(() => {
    let alive = true
    Promise.all([
      get('/api/experts').catch(() => []),
      get('/api/director/models').catch(() => null),
      get('/api/rules/models').catch(() => null),
      get('/api/recipes').catch(() => null),
    ]).then(([ex, dm, rm, rl]) => {
      if (!alive) return
      setExperts(Array.isArray(ex) ? ex : [])
      setWorkflows(((dm && dm.workflows) || []).filter(Boolean))
      setPromptModels(((rm && rm.models) || []).filter(Boolean))
      setRnLib(rl || null)
    })
    return () => { alive = false }
  }, [pid])

  useEffect(() => { setLoaded(false); setPv(null); loadPlan(scope) }, [pid, scope, curSid])
  useEffect(() => { if (sub === 'versions') loadVersions() }, [sub, pid])
  useEffect(() => () => clearTimeout(timer.current), [])

  const doSave = async (opts = {}) => {
    const sc = scopeRef.current
    if (sc === 'episode' && !(cur && cur.id)) return
    setSaving('1')
    try {
      let r
      if (sc === 'episode') {
        const base = (eff && eff.base) || {}
        const curOv = (eff && eff.epOverride) || {}
        const values = {}
        for (const k of EP_KEYS) {
          const dv = draftRef.current[k]
          const eqBase = String(dv === undefined ? '' : (typeof dv === 'object' ? JSON.stringify(dv) : dv)) === String(base[k] === undefined ? '' : (typeof base[k] === 'object' ? JSON.stringify(base[k]) : base[k]))
          if (eqBase) {
            if (Object.prototype.hasOwnProperty.call(curOv, k)) values[k] = ''
          } else {
            values[k] = dv
          }
        }
        r = await post(`/api/projects/${enc(pid)}/plan/episode`, { script_id: cur.id, values })
      } else {
        const body = { ...pick(draftRef.current, STRUCT_KEYS) }
        if (opts.version) { body.__forceVersion = true; body.__note = opts.note || '' } else { body.__quiet = true }
        r = await post(`/api/projects/${enc(pid)}/plan`, body)
      }
      setSavedAt(Date.now())
      if (r && (r.version || r.plan)) {
        setEff(e => e ? { ...e, version: r.version != null ? r.version : (e.version || 0), epOverride: sc === 'episode' ? (r.epOverride || {}) : e.epOverride } : e)
      }
      if (opts.version) { toast('已保存并记为第 ' + (r && r.version) + ' 版'); setNote(''); await loadVersions() }
    } catch (e) { toast('保存失败：' + (e.message || e)) } finally { setSaving('') }
  }

  const apply = (patch) => {
    setDraft(prev => ({ ...prev, ...patch }))
    clearTimeout(timer.current)
    timer.current = setTimeout(() => { doSave({}) }, 900)
  }
  const applyOut = (patch) => apply({ output: { ...(draftRef.current.output || {}), ...patch } })
  const applyExpert = (role, v) => apply({ expertMap: { ...(draftRef.current.expertMap || {}), [role]: v } })
  const applyRecipe = (patch) => apply({ recipe: normRecipe({ ...normRecipe(draftRef.current.recipe), ...patch }) })
  const applyRecipeDim = (d, patch) => {
    const cur = normRecipe(draftRef.current.recipe)
    cur.dims[d] = { ...cur.dims[d], ...patch }
    apply({ recipe: cur })
  }

  const clearEpisode = async () => {
    if (!curSid) return
    const ok = await uiConfirm('清除本集覆盖？本集将恢复跟随项目默认方案。', '清除本集覆盖')
    if (!ok) return
    try {
      const r = await del(`/api/projects/${enc(pid)}/plan/episode/${enc(curSid)}`)
      if (r && r.plan) {
        setDraft({ ...EMPTY_DRAFT, ...r.plan, aspects: Array.isArray(r.plan.aspects) && r.plan.aspects.length ? r.plan.aspects : [r.plan.aspect || '9:16'], expertMap: (r.plan.expertMap && typeof r.plan.expertMap === 'object') ? r.plan.expertMap : {}, output: (r.plan.output && typeof r.plan.output === 'object') ? r.plan.output : {}, recipe: normRecipe(r.plan.recipe) })
      }
      setEff(e => e ? { ...e, epOverride: {}, base: r.base || e.base } : e)
      toast('已清除本集覆盖')
    } catch (e) { toast('清除失败：' + (e.message || e)) }
  }

  const restoreVersion = async (v) => {
    const ok = await uiConfirm(`恢复创作方案到第 ${v.version} 版？\n恢复后会生成一个新版本，当前方案可在版本历史中找回。`, '恢复版本')
    if (!ok) return
    setVerBusy(String(v.version))
    try {
      const r = await post(`/api/projects/${enc(pid)}/plan/restore`, { version: v.version })
      if (r && r.ok) {
        toast('已恢复为第 ' + v.version + ' 版内容（记为新版本 ' + r.version + '）')
        await loadPlan(scope)
        await loadVersions()
        if (reload) reload()
      }
    } catch (e) { toast('恢复失败：' + (e.message || e)) } finally { setVerBusy('') }
  }

  const runPreview = async () => {
    if (pvBusy) return
    setPvBusy(true)
    try {
      const listShots = myShots || []
      const shotId = pvShot || (listShots[0] && listShots[0].id) || ''
      const [r, s] = await Promise.all([
        get(`/api/rules/preview?task=prompt&shot_id=${enc(shotId)}&pid=${enc(pid || '')}&script_id=${enc((cur && cur.id) || '')}`),
        post('/api/write-skills/preview', { project_id: pid, script_id: (cur && cur.id) || '', shot_id: shotId, text: String((cur && cur.content) || '').slice(0, 4000), task: 'prompt' }),
      ])
      setPv({ rules: r || {}, skills: s || {}, shotId })
    } catch (e) { toast('检查失败：' + (e.message || e)) } finally { setPvBusy(false) }
  }

  useEffect(() => {
    if (sub === 'sections' && openSecs.check && !pv && !pvBusy && loaded) { /* 首次展开不自动请求，用户点按钮 */ }
  }, [sub, openSecs.check])

  const warnings = useMemo(() => {
    const out = []
    if (!draft.workType) out.push(['warn', '作品类型未选：写稿时不会引用任何作品类型规则'])
    if (!draft.aspect) out.push(['warn', '画幅未选：出片参数可能缺失'])
    if (!draft.promptModel) out.push(['info', '未选提示词模型：默认按 H3 英文提示词生成'])
    if (!draft.format) out.push(['warn', '生成格式未选：默认按 ref2va'])
    if (!String(draft.styleNote || '').trim() && (!draft.aesthetic || draft.aesthetic === 'free')) out.push(['info', '画风留空：按剧本与素材自由决定画面风格'])
    if (!(myShots || []).length) out.push(['info', '当前集还没有分镜镜头：注入预览将按本集剧本文本判断触发'])
    return out
  }, [draft, myShots])

  const base = (eff && eff.base) || {}
  const epOverride = (eff && eff.epOverride) || {}
  const epCount = Object.keys(epOverride).length
  const sec = (k, no, title, body) => (
    <div className="pst-sec" key={k}>
      <div className="pst-sec-h" onClick={() => setOpenSecs(s => ({ ...s, [k]: !s[k] }))}>
        <span className="pst-sec-no">{no}</span>
        <b>{title}</b>
        <span className="pst-sec-sub">{SC_SUB[k]}</span>
        <span className="pst-sec-arrow">{openSecs[k] ? '▾' : '▸'}</span>
      </div>
      {openSecs[k] && <div className="pst-sec-b">{body}</div>}
    </div>
  )

  const modelProf = promptModels.find(m => m.id === draft.promptModel) || null
  const rc = normRecipe(draft.recipe)
  const rnTotal = Object.values((rnLib && rnLib.counts) || {}).reduce((a, b) => a + b, 0)
  const ovTag = (k) => (scope === 'episode' && Object.prototype.hasOwnProperty.call(epOverride, k)) ? <em>本集覆盖</em> : null

  const renderSections = () => (
    <div className="pst-wrap">
      <div className="pst-bar">
        <span className="pst-chip">项目方案 · 第 {String((eff && eff.version) || 0)} 版</span>
        {scope === 'episode' ? <span className="pst-chip warn">本集覆盖 {epCount} 项（其余跟随项目默认）</span> : <span className="pst-chip">编辑中：项目默认</span>}
        <span className="pst-grow" />
        <input className="pst-input" style={{ width: 170, height: 30 }} placeholder="版本备注（可选）" value={note} onChange={e => setNote(e.target.value)} maxLength={60} />
        <button className="ws-btn" disabled={!!saving} onClick={() => doSave({ version: true, note })} title="立即保存，并把当前方案记为一个新版本">存为新版本</button>
        {scope === 'episode' && <button className="ws-btn danger" onClick={clearEpisode}>清除本集覆盖</button>}
        <span className="ws-tip">{saving ? '保存中…' : (savedAt ? '已自动保存（不记版）' : '修改自动保存，不自动记版')}</span>
      </div>
      {warnings.length ? (
        <div className="pst-warnlist">
          {warnings.map(([lv, t], i) => <div key={i} className={lv}>{lv === 'warn' ? '⚠ ' : '· '}{t}</div>)}
        </div>
      ) : null}

      {sec('spec', 1, '基础规格', (
        <>
          <div className="pst-row">
            <span className="pst-label">作品类型 {ovTag('workType')}</span>
            <div className="pst-chips">
              {WORK_TYPES.map(([k, lb]) => <button key={k} className={'pst-chipbtn' + (draft.workType === k ? ' on' : '')} onClick={() => apply({ workType: k })}>{lb}</button>)}
            </div>
          </div>
          <div className="pst-grid2">
            <div className="pst-row">
              <span className="pst-label">对白语言 {ovTag('language')}</span>
              <select className="pst-select" value={draft.language || 'inherit'} onChange={e => apply({ language: e.target.value })}>
                {LANG_OPTIONS.map(([k, lb]) => <option key={k} value={k}>{lb}</option>)}
              </select>
            </div>
            <div className="pst-row">
              <span className="pst-label">发行地区 {ovTag('region')} <i>供编剧参考当地用语与文化，留空可继续</i></span>
              <input className="pst-input" maxLength={40} value={draft.region || ''} onChange={e => apply({ region: e.target.value })} placeholder="如：日本、加拿大魁北克" />
            </div>
          </div>
          <div className="pst-row">
            <span className="pst-label">画幅 {ovTag('aspect')} <i>可多选；主画幅 = 最后点击的一项</i></span>
            <div className="pst-chips">
              {ASPECTS.map(([k, lb]) => {
                const on = (draft.aspects || []).includes(k)
                return (
                  <button key={k} className={'pst-chipbtn' + (on ? ' on' : '')} title={on ? '点击取消' : '点击加入并设为主画幅'}
                    onClick={() => {
                      const curA = Array.isArray(draft.aspects) ? [...draft.aspects] : []
                      const i = curA.indexOf(k)
                      if (i >= 0) { if (curA.length > 1) { curA.splice(i, 1); apply({ aspects: curA, aspect: curA.includes(draft.aspect) ? draft.aspect : curA[0] }) } } else apply({ aspects: [...curA, k], aspect: k })
                    }}>{lb}{draft.aspect === k ? ' ★' : ''}</button>
                )
              })}
            </div>
          </div>
          <div className="pst-row">
            <span className="pst-label">生成格式 {ovTag('format')}</span>
            <div className="pst-chips">
              {FORMATS.map(([k, lb, code]) => <button key={k} className={'pst-chipbtn' + (draft.format === k ? ' on' : '')} onClick={() => apply({ format: k })}>{lb} <span style={{ opacity: .65, fontSize: 10.5 }}>{code}</span></button>)}
            </div>
          </div>
          <div className="pst-grid2">
            <div className="pst-row">
              <span className="pst-label">视频模型（默认工作流） {ovTag('videoModel')}</span>
              <select className="pst-select" value={draft.videoModel || ''} onChange={e => apply({ videoModel: e.target.value })}>
                <option value="">未选（跟随导演台默认）</option>
                {workflows.map(w => <option key={w.id} value={w.id}>{w.name || w.id}</option>)}
              </select>
            </div>
            <div className="pst-row">
              <span className="pst-label">提示词模型 {ovTag('promptModel')}</span>
              <select className="pst-select" value={draft.promptModel || ''} onChange={e => apply({ promptModel: e.target.value })}>
                <option value="">未选（默认 H3 英文提示词）</option>
                {promptModels.map(m => <option key={m.id} value={m.id}>{m.name}{m.kind === 'image' ? '（图像）' : '（视频）'}</option>)}
              </select>
              <span className="pst-hint">{modelProf ? ('写法：' + (modelProf.desc || '') + (modelProf.format ? ' · 格式：' + modelProf.format : '')) : '选定后作为项目默认目标模型；新段生成提示词自动按其写法/格式执行。'}</span>
            </div>
          </div>
        </>
      ))}

      {sec('look', 2, '内容与画风', (
        <>
          <div className="pst-row">
            <span className="pst-label">视听美学 {ovTag('aesthetic')}</span>
            <div className="pst-chips">
              <button className={'pst-chipbtn' + (draft.aesthetic === 'free' ? ' on' : '')} onClick={() => apply({ aesthetic: 'free', styleNote: '' })}>自由风格</button>
              {AESTHETIC_PRESETS.map(p => <button key={p.name} className={'pst-chipbtn' + (draft.aesthetic === p.name ? ' on' : '')} title={p.note} onClick={() => apply({ aesthetic: p.name, styleNote: p.note })}>{p.name}</button>)}
              <button className={'pst-chipbtn ghost' + (draft.aesthetic === 'custom' ? ' on' : '')} onClick={() => apply({ aesthetic: 'custom' })}>＋ 自定义画风</button>
            </div>
            <textarea className="pst-area" rows={2} value={draft.styleNote || ''} onChange={e => apply({ styleNote: e.target.value })} placeholder="画风说明：自由风格由剧本和素材决定；要统一画风可写色调、光线、质感等关键词。" />
          </div>
          <div className="pst-row">
            <span className="pst-label">统一画面要求 {ovTag('visualBrief')} <i>项目级画面纪律，每段提示词都会参考</i></span>
            <textarea className="pst-area" rows={2} value={draft.visualBrief || ''} onChange={e => apply({ visualBrief: e.target.value })} placeholder="例如：全片雨夜冷调，湿润地面反光；人物肤色自然，不用塑料感磨皮；镜头以手持跟拍为主。" />
          </div>
          <div className="pst-row">
            <span className="pst-label">{scope === 'episode' ? '本集创作要求（覆盖项目默认）' : '本集创作要求（默认）'} {ovTag('episodeGuide')} <i>对当前这一集的剧情、节奏与画面补充</i></span>
            <textarea className="pst-area" rows={2} value={draft.episodeGuide || ''} onChange={e => apply({ episodeGuide: e.target.value })} placeholder="例如：本集节奏更快，前 3 秒必须出现冲突；结尾停在主角回头的瞬间。" />
          </div>
          <div className="pst-row">
            <span className="pst-label">镜头补充要求 {ovTag('promptBrief')} <i>对单个镜头写法的补充（各段可再单独调整）</i></span>
            <textarea className="pst-area" rows={2} value={draft.promptBrief || ''} onChange={e => apply({ promptBrief: e.target.value })} placeholder="例如：每个镜头先写景别与运镜，再写人物动作与对白；特写镜头保持景深浅。" />
          </div>
        </>
      ))}

      {sec('motion', 3, '动作与衔接', (
        <>
          <div className="pst-row">
            <span className="pst-label">动作强度 {ovTag('action')}</span>
            <div className="pst-chips">
              {ACTIONS.map(([k, lb]) => <button key={k} className={'pst-chipbtn' + (draft.action === k ? ' on' : '')} onClick={() => apply({ action: k })}>{lb}</button>)}
            </div>
            <span className="pst-hint">动作强度按剧本自动判定；写实与商业燃用打斗特效。</span>
          </div>
          <div className="pst-row">
            <span className="pst-label">镜头衔接策略 {ovTag('seam')}</span>
            <div className="pst-chips">
              {SEAMS.map(([k, lb]) => <button key={k} className={'pst-chipbtn' + (draft.seam === k ? ' on' : '')} onClick={() => apply({ seam: k })}>{lb}</button>)}
            </div>
            <span className="pst-hint">方案只定策略：拆段后自动判定，可在「镜头衔接」页逐条改；导演台也可按段覆盖衔接方式。</span>
          </div>
        </>
      ))}

      {sec('writing', 4, '视频保真写法', (
        <>
          <div className="pst-row">
            <span className="pst-label">提示词写法 {ovTag('promptStyle')}</span>
            <div className="pst-chips">
              {PROMPT_STYLES.map(([k, lb]) => <button key={k} className={'pst-chipbtn' + (draft.promptStyle === k ? ' on' : '')} onClick={() => apply({ promptStyle: k })}>{lb}</button>)}
            </div>
          </div>
          {(draft.promptStyle === 'custom' || draft.promptStyle === 'import' || draft.promptNote) && (
            <div className="pst-row">
              <span className="pst-label">写法补充 {ovTag('promptNote')}</span>
              <textarea className="pst-area" rows={2} value={draft.promptNote || ''} onChange={e => apply({ promptNote: e.target.value })} placeholder="写下提示词写法要求（例如：每个镜头先写景别与运镜，再写人物动作与对白）…" />
            </div>
          )}
          <div className="pst-hint">「写法 SKILL」与写法配方、预设一起注入写稿系统提示；可在上方「写法 SKILL」页开关与预览。{modelProf && modelProf.format ? (' 目标模型格式：' + modelProf.format) : ''}</div>
        </>
      ))}

      {sec('rules', 5, '格式与专业规则', (
        <>
          <div className="pst-grid2">
            {EXPERT_ROLE_ROWS.map(([role, label, desc]) => {
              const em = (draft.expertMap && typeof draft.expertMap === 'object') ? draft.expertMap : {}
              return (
                <div className="pst-row" key={role}>
                  <span className="pst-label">{label} <i>{desc}</i></span>
                  <select className="pst-select" value={em[role] || ''} onChange={e => applyExpert(role, e.target.value)}>
                    <option value="">自动（按专家名匹配）</option>
                    <option value="none">不使用技能</option>
                    {experts.map(ex => <option key={ex.id} value={ex.id}>{(ex.avatar ? ex.avatar + ' ' : '') + (ex.name || ex.id)}{ex.skills != null ? '（' + ex.skills + ' 技能）' : ''}</option>)}
                  </select>
                </div>
              )
            })}
          </div>
          <div className="pst-hint">写作规则、预设库与检查项统一在「接口配置 → 写作与分镜」与「规则与预设」维护；下方「检查生效」可预览本段实际注入的规则 / 预设 / 检查 / 写法 SKILL。</div>
        </>
      ))}

      {sec('output', 6, '出片设置', (
        <>
          <div className="pst-grid2">
            <div className="pst-row">
              <span className="pst-label">默认工作流 <i>新段未单独保存时继承</i></span>
              <select className="pst-select" value={(draft.output && draft.output.workflowId) || ''} onChange={e => applyOut({ workflowId: e.target.value })}>
                <option value="">未设（跟随导演台）</option>
                {workflows.map(w => <option key={w.id} value={w.id}>{w.name || w.id}</option>)}
              </select>
            </div>
            <div className="pst-row">
              <span className="pst-label">分辨率</span>
              <select className="pst-select" value={(draft.output && draft.output.resolution) || ''} onChange={e => applyOut({ resolution: e.target.value })}>
                {RES_OPTIONS.map(([k, lb]) => <option key={k} value={k}>{lb}</option>)}
              </select>
            </div>
            <div className="pst-row">
              <span className="pst-label">默认时长（秒）</span>
              <input className="pst-input" value={(draft.output && draft.output.duration) || ''} onChange={e => applyOut({ duration: e.target.value })} placeholder="如 9" maxLength={8} />
            </div>
            <div className="pst-row">
              <span className="pst-label">默认步数</span>
              <input className="pst-input" value={(draft.output && draft.output.steps) || ''} onChange={e => applyOut({ steps: e.target.value })} placeholder="如 8" maxLength={8} />
            </div>
            <div className="pst-row">
              <span className="pst-label">种子模式</span>
              <select className="pst-select" value={(draft.output && draft.output.seedMode) || ''} onChange={e => applyOut({ seedMode: e.target.value })}>
                {SEED_MODES.map(([k, lb]) => <option key={k} value={k}>{lb}</option>)}
              </select>
            </div>
            <div className="pst-row">
              <span className="pst-label">固定种子 <i>随机模式下留空</i></span>
              <input className="pst-input" value={(draft.output && draft.output.seed) || ''} onChange={e => applyOut({ seed: e.target.value })} placeholder="留空自动抽取" maxLength={16} />
            </div>
          </div>
          <div className="pst-hint">这里是方案级出片偏好：新建或未单独保存参数的段，在导演台会自动继承（工作流、画幅、分辨率、时长、步数、种子模式与种子）；导演台仍可按段单独修改并保存，修改后以段参数为准。</div>
        </>
      ))}

      {sec('recipe', 7, '写法配方（五维）', (
        <>
          <div className="pst-row">
            <span className="pst-label">配方路由 {ovTag('recipe')}</span>
            <div className="pst-chips">
              <button className={'pst-chipbtn' + (rc.routing !== 'off' ? ' on' : '')} onClick={() => applyRecipe({ routing: 'auto' })}>开启（逐维自动 / 指定 / 关闭）</button>
              <button className={'pst-chipbtn' + (rc.routing === 'off' ? ' on' : '')} onClick={() => applyRecipe({ routing: 'off' })}>整体关闭</button>
              <button className="pst-chipbtn" onClick={() => setMgrOpen(true)} title="自建 / 覆盖 / 停用 / 导入导出版配方，编辑画风兼容跳过表">配方库管理（{rnTotal || '…'} 条）</button>
            </div>
            <span className="pst-hint">写提示词时按本段画面描述与对白从五维配方库挑候选写法，作为「参考」追加；剧本已写明的运镜 / 光线 / 构图不覆盖；动作强度 R1/R2/R3 或打斗段不叠加运镜与双人关系；动画 / 手绘等画风自动跳过依赖摄影光学的配方。</span>
          </div>
          {RECIPE_DIMS.map(([d, lb, ds]) => {
            const s = (rc.dims && rc.dims[d]) || { mode: 'auto', id: '', level: '' }
            const opts = (rnLib && rnLib[d]) || []
            const hit = s.mode === 'fixed' && s.id ? opts.find(x => x.id === s.id) : null
            return (
              <div className="pst-row" key={d}>
                <span className="pst-label">{lb}配方 <i>{ds}</i></span>
                <div className="pst-chips">
                  {['auto', 'fixed', 'off'].map(m => <button key={m} className={'pst-chipbtn' + (s.mode === m ? ' on' : '')} onClick={() => applyRecipeDim(d, { mode: m })}>{RECIPE_MODE_LABEL[m]}</button>)}
                </div>
                {s.mode === 'fixed' && (
                  <>
                    <select className="pst-select" style={{ marginTop: 6 }} value={s.id || ''} onChange={e => applyRecipeDim(d, { id: e.target.value })}>
                      <option value="">选择一条{lb}配方…</option>
                      {opts.map(r => <option key={r.id} value={r.id}>{r.name}{r.group ? ' · ' + r.group : ''}</option>)}
                    </select>
                    {d === 'acting' && (
                      <div className="pst-chips" style={{ marginTop: 6 }}>
                        {[['', '强度自动'], ['restrained', '克制'], ['medium', '中等'], ['expressive', '外放']].map(([k, l]) => <button key={k} className={'pst-chipbtn' + ((s.level || '') === k ? ' on' : '')} onClick={() => applyRecipeDim(d, { level: k })}>{l}</button>)}
                      </div>
                    )}
                    {hit && <span className="pst-hint rn-hit">{hit.zh || hit.en}</span>}
                  </>
                )}
              </div>
            )
          })}
          <div className="pst-hint">每镜总预算约 900 字：超出时先丢自动补充的维度，人工指定的维度优先保留；同一段英文描述不会重复发送。修改自动保存，切换「本集」作用域可单独覆盖。</div>
          <details className="rn-lib-wrap">
            <summary className="pst-hint" style={{ cursor: 'pointer' }}>浏览五维配方库（{rnTotal || '…'} 条）</summary>
            {!rnLib && <div className="pst-hint" style={{ marginTop: 6 }}>配方库读取中…</div>}
            {rnLib && (
              <div className="rn-lib">
                {RECIPE_DIMS.map(([d, lb]) => (
                  <div key={d} className="rn-lib-dim">
                    <b>{lb}（{((rnLib && rnLib[d]) || []).length}）</b>
                    <div className="rn-lib-list">
                      {((rnLib && rnLib[d]) || []).map(r => (
                        <div className="rn-lib-item" key={r.id} title={r.en || r.zh || r.name}>
                          <span className="rn-lib-name">{r.name}{r.group ? <em> · {r.group}</em> : null}</span>
                          {r.zh ? <span className="rn-lib-zh">{r.zh}</span> : null}
                          {(r.cues && r.cues.length) ? <span className="rn-lib-cues">触发词：{r.cues.slice(0, 6).join('、')}</span> : null}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </details>
        </>
      ))}

      {sec('check', 8, '检查生效', (
        <div className="pst-pv">
          <div className="pst-grid2">
            <div className="pst-row">
              <span className="pst-label">用哪一段做注入预览</span>
              <select className="pst-select" value={pvShot || ((myShots[0] && myShots[0].id) || '')} onChange={e => { setPvShot(e.target.value); setPv(null) }}>
                {!(myShots || []).length && <option value="">当前集还没有分镜（按剧本文本判断）</option>}
                {(myShots || []).map((s, i) => <option key={s.id} value={s.id}>第 {String(s.idx || i + 1).padStart(2, '0')} 段 · {s.title || '未命名'}</option>)}
              </select>
            </div>
            <div className="pst-row">
              <span className="pst-label">生效检查 <i>只读预览，不调用模型</i></span>
              <div className="pst-chips">
                <button className="ws-btn primary" disabled={pvBusy} onClick={runPreview}>{pvBusy ? '检查中…' : '运行检查 / 注入预览'}</button>
                {pv ? <button className="ws-btn" onClick={runPreview} disabled={pvBusy}>重新运行</button> : null}
              </div>
            </div>
          </div>
          <div className="pst-warnlist">
            {warnings.map(([lv, t], i) => <div key={i} className={lv}>{lv === 'warn' ? '⚠ ' : '✓ '}{t}</div>)}
            {!warnings.length && !pv ? <div className="ok">✓ 方案字段齐全，可运行生效检查</div> : null}
          </div>
          {pv ? (
            <>
              <div className="pst-pv-chips">
                <span className="pst-chip ok">写作规则 {((pv.rules && pv.rules.trace && pv.rules.trace.rules) || []).length}</span>
                <span className="pst-chip ok">预设 {((pv.rules && pv.rules.trace && pv.rules.trace.presets) || []).length}</span>
                <span className="pst-chip">检查项 {((pv.rules && pv.rules.trace && pv.rules.trace.checks) || []).length}</span>
                <span className="pst-chip ok">写法 SKILL 已发送 {((pv.skills && pv.skills.sent) || []).length}</span>
                <span className="pst-chip">写法配方 {((pv.rules && pv.rules.trace && pv.rules.trace.recipe && pv.rules.trace.recipe.picked) || []).length}</span>
                <span className="pst-chip">故事档案 {((pv.rules && pv.rules.trace && pv.rules.trace.bible && pv.rules.trace.bible.chars) ? ('已注入 ' + pv.rules.trace.bible.chars + ' 字') : '未建立')}</span>
                <span className="pst-chip">未发送 {((pv.skills && pv.skills.skipped) || []).length}</span>
                <span className="pst-chip">模型：{(pv.rules && pv.rules.model) || 'h3'}</span>
                <span className="pst-chip">方案来源：项目默认{scope === 'episode' && epCount ? ' + 本集覆盖 ' + epCount + ' 项' : ''}</span>
              </div>
              <div className="pst-pv-grid">
                <div className="pst-pv-box"><b>生效写作规则</b>{((pv.rules && pv.rules.trace && pv.rules.trace.rules) || []).map(r => r.title || r.id).join('、') || '（无）'}</div>
                <div className="pst-pv-box"><b>生效预设 / 写法配方</b>{((pv.rules && pv.rules.trace && pv.rules.trace.presets) || []).map(p => (p.cat ? '[' + p.cat + '] ' : '') + (p.name || p.id)).join('、') || '（无）'}{((pv.rules && pv.rules.trace && pv.rules.trace.snippets) || []).length ? '；配方：' + (pv.rules.trace.snippets || []).map(s => s.name).join('、') : ''}</div>
                <div className="pst-pv-box"><b>写法配方五维（运镜 / 表演 / 关系 / 光线 / 构图）</b>{(() => {
                  const rcPv = pv.rules && pv.rules.trace && pv.rules.trace.recipe
                  if (!rcPv) return '（本次未返回配方路由）'
                  if (rcPv.error) return '配方路由出错：' + rcPv.error
                  const lines = []
                  if (rcPv.routing === 'off') lines.push('已在创作方案中整体关闭（不注入候选写法）')
                  const picks = rcPv.picked || []
                  picks.forEach(p => lines.push('[' + (RECIPE_KIND_LABEL[p.kind] || p.kind) + '] ' + p.name + (p.level ? ' · ' + ({ restrained: '克制', medium: '中等', expressive: '外放' }[p.level] || p.level) : '') + (p.why && p.why.length ? '（' + p.why.join('、') + '）' : '')))
                  if (!picks.length && rcPv.routing !== 'off') lines.push('本次没有选中配方' + ((rcPv.skipped || []).length ? '：' + (rcPv.skipped || []).slice(0, 3).join('；') : ''))
                  if ((rcPv.skipped || []).length && picks.length) lines.push('未注入：' + (rcPv.skipped || []).slice(0, 5).join('；'))
                  if (rcPv.conflict && rcPv.conflict.reason) lines.push('⚠ ' + rcPv.conflict.reason)
                  if (rcPv.compat && (rcPv.compat.labels || []).length) lines.push('画风兼容跳过：' + (rcPv.compat.labels || []).join('；') + '（' + (rcPv.compat.count || 0) + ' 条配方）')
                  lines.push('候选写法字数：' + (rcPv.chars || 0) + ' / 900')
                  return lines.join('\n')
                })()}</div>
                <div className="pst-pv-box"><b>写法 SKILL 已发送</b>{((pv.skills && pv.skills.sent) || []).map(s => s.name + '（' + (s.mode === 'on' ? '手动开启' : s.reason) + '）').join('\n') || '（无）'}</div>
                <div className="pst-pv-box"><b>故事档案（连续性台账注入）</b>{(() => {
                  const bv = pv.rules && pv.rules.trace && pv.rules.trace.bible
                  if (!bv) return '（本次未返回）'
                  if (bv.error) return '故事档案注入出错：' + bv.error
                  if (!bv.chars) return '未注入（项目还没有故事档案，或档案为空）'
                  const c = bv.counts || {}
                  const lines = []
                  lines.push(`人物 ${c.people || 0} · 关系 ${c.relations || 0} · 铁律 ${c.rules || 0} · 未收伏笔 ${c.threadsOpen || 0} · 已收 ${c.threadsClosed || 0} · 知情 ${c.knows || 0} · 事件 ${c.events || 0}`)
                  if ((bv.targetThreads || []).length) lines.push('本集相关伏笔：' + bv.targetThreads.join('、'))
                  lines.push('已注入段落：' + ((bv.sections || []).map(s => s.title + '（' + s.lines + '）').join('；') || '（无）'))
                  lines.push('字数：' + bv.chars + ' / ' + (bv.budget || 1800) + '；来自「故事档案」tab，修改档案后自动生效')
                  return lines.join('\n')
                })()}</div>
                <div className="pst-pv-box"><b>写法 SKILL 未发送</b>{((pv.skills && pv.skills.skipped) || []).filter(s => s.reason !== '已关闭').slice(0, 12).map(s => s.name + ' — ' + s.reason).join('\n') || '（无）'}</div>
              </div>
              <details>
                <summary className="pst-hint" style={{ cursor: 'pointer' }}>展开完整注入文本（供核对；实际写稿时系统提示会带上这些内容）</summary>
                <pre className="pst-pv-box" style={{ marginTop: 6 }}>{((pv.rules && pv.rules.text) || '') + '\n' + ((pv.skills && pv.skills.text) || '')}</pre>
              </details>
              <div className="pst-hint">每次生成 / 修正提示词后，导演台会记下回执「本稿写法 SKILL：已发送 N 条」，可点开核对。</div>
            </>
          ) : (
            <div className="pst-hint">点击「运行检查 / 注入预览」，查看当前方案 + 写法 SKILL + 五维写法配方 + 故事档案会对这一段实际注入哪些规则、预设、检查与写法纪律。</div>
          )}
        </div>
      ))}
    </div>
  )

  const renderVersions = () => (
    <div className="pst-wrap">
      <div className="pst-bar">
        <span className="pst-chip">当前：第 {String(versions.current || 0)} 版</span>
        <span className="ws-tip">修改结构化字段时自动记版（保留最近 12 版）；「向导」页的快速保存与自动保存不记版。可到「结构化方案」点「存为新版本」手动记版并写备注。</span>
        <span className="pst-grow" />
        <button className="ws-btn" onClick={loadVersions}>刷新</button>
      </div>
      <div className="pst-vers">
        {!(versions.versions || []).length && <div className="ws-empty">还没有版本记录。到「结构化方案」修改任意字段或点「存为新版本」后，这里会出现可恢复的版本。</div>}
        {(versions.versions || []).map(v => (
          <div className={'pst-ver' + (String(v.version) === String(versions.current) ? ' cur' : '')} key={v.version}>
            <span className="pst-ver-v">第 {v.version} 版</span>
            {String(v.version) === String(versions.current) ? <span className="pst-ver-tag">当前</span> : null}
            <span className="pst-ver-meta" title={(v.changed || []).join('、')}>
              {fmtTime(v.at)}{v.note ? ' · ' + v.note : ''}{(v.changed || []).length ? ' · 变更：' + (v.changed || []).slice(0, 6).join('、') + ((v.changed || []).length > 6 ? '…' : '') : ''}
            </span>
            <button className="ws-btn" disabled={verBusy === String(v.version)} onClick={() => restoreVersion(v)}>{verBusy === String(v.version) ? '恢复中…' : '恢复此版本'}</button>
          </div>
        ))}
      </div>
    </div>
  )

  return (
    <div className="pst-wrap">
      <div className="pst-bar" style={{ marginBottom: 2 }}>
        <div className="pst-seg" role="group" aria-label="创作方案子页">
          {TABS.map(([k, lb]) => <button key={k} className={sub === k ? 'on' : ''} onClick={() => setSub(k)}>{lb}</button>)}
        </div>
        <span className="pst-grow" />
        {sub !== 'wizard' && (
          <div className="pst-seg" role="group" aria-label="方案作用域">
            <button className={scope === 'project' ? 'on' : ''} onClick={() => setScope('project')} title="项目默认：所有集生效">项目默认</button>
            <button className={scope === 'episode' ? 'on' : ''} disabled={!(cur && cur.id)} onClick={() => { if (!(cur && cur.id)) { toast('当前还没有选中的集'); return } setScope('episode') }} title="本集覆盖：只影响当前这一集">本集{cur ? '（第' + (Math.max(1, (list || []).findIndex(x => x && x.id === cur.id) + 1)) + '集）' : ''}</button>
          </div>
        )}
        {sub !== 'wizard' && <span className="pst-chip">第 {String((eff && eff.version) || 0)} 版</span>}
      </div>

      {sub === 'wizard' && <PlanWizard {...props} />}
      {sub === 'sections' && (!loaded ? <div className="ws-empty">正在读取创作方案…</div> : noEpisode ? <div className="ws-empty">当前没有选中的集</div> : renderSections())}
      {sub === 'skills' && (
        <div className="pst-sec">
          <div className="pst-sec-b">
            <div className="pst-hint">写法 SKILL 直接注入写稿系统提示：常驻项每段生效，按需项按段文字 / 格式触发；设置按「项目默认 → 本集 → 本段」逐层覆盖，导演台也可按段开关并查看回执。</div>
            <SkillPanel pid={pid} scriptId={(cur && cur.id) || ''} shotId={''} scope={scope === 'episode' ? 'episode' : 'project'} text={String((cur && cur.content) || '').slice(0, 4000)} showScopeSwitch={false} />
          </div>
        </div>
      )}
      {sub === 'versions' && renderVersions()}
      <RecipeManageModal open={mgrOpen} onClose={() => setMgrOpen(false)} onChanged={refreshRecipeLib} />
    </div>
  )
}
