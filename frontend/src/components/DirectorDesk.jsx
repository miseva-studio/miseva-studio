import React, { useEffect, useMemo, useRef, useState } from 'react'
import { get, post, patch, del } from '../api.js'
import { toast, uiConfirm } from '../ui.js'
import { remOn } from '../reminders.js'
import { recommend, modelLabel } from '../director/modelMemory.js'
import TakeCompareModal from '../director/TakeCompareModal.jsx'
import DeliveryCenter from './DeliveryCenter.jsx'
import PromptRichView from './PromptRichView.jsx'
import SkillPanel from './SkillPanel.jsx'
import '../directorDesk.css'
import '../directorMatrix.css'
import '../writeSkills.css'
import '../directorExtras.css'

/* 短剧工作室 · 导演台：段落 + 资产卡 + 提示词 + 模型/显存推荐 + 多版本选片 */
const MATRIX_FILTERS = [['all', '全部'], ['missing', '缺提示词'], ['stale', '提示词待更新'], ['video', '成片需更新'], ['archive', '档案待复核'], ['issue', '有错误/提醒']]
const IMG_N = 9, AUD_N = 3, VID_N = 3
const _fmtCutT = (t) => {
  if (t == null || !isFinite(t)) return '—'
  const m = Math.floor(t / 60)
  const s = t - m * 60
  return String(m).padStart(2, '0') + ':' + s.toFixed(3).padStart(6, '0')
}
const _fmtCutSec = (t) => (t == null ? '—' : t.toFixed(2) + 's')
const _parseCutPoints = (text) => {
  const src = String(text || '')
  const re = /\[Shot\s+(\d+)\](?:\s*At\s+(\d{1,3}):(\d{1,2}(?:\.\d{1,3})?))?/gi
  const out = []
  let m
  while ((m = re.exec(src))) {
    const n = Number(m[1]) || (out.length + 1)
    const t = m[2] !== undefined ? Number(m[2]) * 60 + Number(m[3] || 0) : null
    out.push({ n, t, at: m.index })
  }
  for (let i = 0; i < out.length; i++) {
    const end = i + 1 < out.length ? out[i + 1].at : Math.min(src.length, out[i].at + 600)
    out[i].desc = src.slice(out[i].at, end).replace(/\s+/g, ' ').trim().slice(0, 180)
  }
  return out
}
const emptySlots = () => ({ img: Array(IMG_N).fill(''), aud: Array(AUD_N).fill(''), vid: Array(VID_N).fill('') })
const stripExt = (s) => String(s || '').replace(/\.[^.]+$/, '')
const parseJ = (s, d) => {
  if (s && typeof s === 'object') return s
  try { return JSON.parse(s || '') || d } catch (e) { return d }
}
const normSlots = (s) => {
  const o = emptySlots()
  if (s && typeof s === 'object') {
    for (const k of ['img', 'aud', 'vid']) {
      if (Array.isArray(s[k])) o[k] = o[k].map((_, i) => s[k][i] || '')
    }
  }
  return o
}
const mediaOf = (a) => {
  const k = String((a && a.kind) || '').toLowerCase()
  const p = String((a && (a.path || a.name)) || '').toLowerCase()
  if (k === 'audio' || k === 'aud' || /\.(mp3|wav|m4a|flac|ogg)$/.test(p)) return 'aud'
  if (k === 'video' || /\.(mp4|mov|mkv|webm)$/.test(p)) return 'vid'
  return 'img'
}
const fmtTime = (ts) => {
  if (!ts) return ''
  const ms = ts < 1e12 ? ts * 1000 : ts
  const d = new Date(ms)
  const p = (x) => String(x).padStart(2, '0')
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
const SRC_LABEL = { edit: '手动编辑', generate: 'AI 生成', 'before-restore': '恢复前', 'before-fix': '修正前' }
const STATUS_LABEL = { idle: '待生成', generating: '生成中', done: '已完成', failed: '失败' }
const TAKE_ST = { pending: '排队中', running: '生成中', done: '已完成', failed: '失败' }

const DEF_PARAMS = {
  endpoint: 'local', workflowId: 'cinecore-v24', mode: '精准模式', planMode: '按段自动判断', segMode: '首段',
  ratio: '16:9', resolution: '0.4', duration: '9', steps: '8',
  seedMode: '固定', seed: '', seedRolled: false, unetFile: '', clipFile: '', turboFile: '', turboStrength: 1,
  extraLora: '', extraLoraStrength: 0.8, upscaleModel: '', upscale: false,
  finalScale: '', lowresScale: '', lowresSteps: '', pass2Steps: '', refImageSize: '', loraSets: {},
  /* 以下只存 shots.params，不改表结构/素材库/项目库，不影响其他菜单与画布 */
  review: 'pending', reviewAt: 0, actionChoice: 'auto', seamMode: '', durationMode: '自动', styleAnchor: '', lockedPrompt: '', notes: '',
}
const ACTION_CHOICES = [['auto', '按段自动判断'], ['R1', 'R1 写实克制'], ['R2', 'R2 商业高燃'], ['R3', 'R3 玄幻大招'], ['none', '不加动作指导']]
const SEAM_MODES = [['', '跟随镜头衔接'], ['②', '硬切'], ['①+②', '末态承接'], ['③', '空镜'], ['①+③', '空镜＋末态']]
const STYLE_SEED_PRESETS = [
  { id: 'sty_cold', name: '冷冽悬疑', note: '冷色调、低饱和、雨夜霓虹、浅景深、手持跟拍' },
  { id: 'sty_warm', name: '暖调治愈', note: '暖金色阳光、柔和逆光、浅景深、慢镜头' },
  { id: 'sty_epic', name: '史诗玄幻', note: '宏大场景、体积光、高对比、粒子特效、仰拍' },
  { id: 'sty_cyber', name: '赛博霓虹', note: '青紫霓虹、夜景、湿润反光、赛博朋克' },
  { id: 'sty_cn', name: '国风古韵', note: '水墨质感、留白、柔和自然光、低饱和青绿' },
  { id: 'sty_doc', name: '写实纪实', note: '自然光、真实质感、手持镜头、胶片颗粒' },
]
const INHERIT_KEYS = ['workflowId', 'unetFile', 'clipFile', 'turboFile', 'turboStrength', 'extraLora', 'extraLoraStrength', 'mode', 'ratio', 'resolution', 'duration', 'steps', 'endpoint', 'upscale', 'upscaleModel', 'finalScale', 'lowresScale', 'lowresSteps', 'pass2Steps', 'refImageSize', 'loraSets', 'actionChoice', 'durationMode', 'seamMode', 'styleAnchor']
/* 创作方案「出片设置」→ 导演台新段默认参数（仅在本段尚未单独保存对应参数时继承） */
const PLAN_RES_MP = { '480p': '0.4', '720p': '0.9', '1080p': '2' }
const planOutputDefaults = (planCfg) => {
  const pc = (planCfg && typeof planCfg === 'object') ? planCfg : {}
  const out = (pc.output && typeof pc.output === 'object') ? pc.output : {}
  const d = {}
  const wf = String(out.workflowId || pc.videoModel || '').trim()
  if (wf) d.workflowId = wf
  const asp = String(pc.aspect || '')
  if (['16:9', '9:16', '1:1', '4:3', '3:4'].includes(asp)) d.ratio = asp
  if (out.resolution && PLAN_RES_MP[out.resolution]) d.resolution = PLAN_RES_MP[out.resolution]
  if (out.duration && /^\d+(\.\d+)?$/.test(String(out.duration).trim())) d.duration = String(out.duration).trim()
  if (out.steps && /^\d+$/.test(String(out.steps).trim())) d.steps = String(out.steps).trim()
  if (out.seedMode === '固定' || out.seedMode === '随机') d.seedMode = out.seedMode
  if (out.seed && /^\d+$/.test(String(out.seed).trim())) d.seed = String(out.seed).trim()
  return d
}
const RATIO_AR = { '16:9': '16 / 9', '9:16': '9 / 16', '1:1': '1 / 1', '4:3': '4 / 3', '3:4': '3 / 4' }
const rollSeed = () => Math.floor(Math.random() * 2147483646) + 1
const MP_TIERS = [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.98, 1, 1.2, 1.5, 1.8, 2, 2.5]
const baseSizeOfMp = (mp, ratio) => {
  const m = String(ratio || '16:9').match(/(\d+):(\d+)/)
  if (!m) return [0, 0]
  const w = Number(m[1]), h = Number(m[2]), mult = 32
  const scale = Math.sqrt(Math.max(0.01, Number(mp) || 0) * 1048576 / (w * h))
  const round = (x) => { const n = Math.floor(x), d = x - n; return d === 0.5 ? (n % 2 ? n + 1 : n) : Math.round(x) }
  return [Math.max(mult, round(w * scale / mult) * mult), Math.max(mult, round(h * scale / mult) * mult)]
}
const normMpRes = (v) => {
  if (v === undefined || v === null || v === '') return DEF_PARAMS.resolution
  const s = String(v).trim()
  if (/^\d*\.?\d+$/.test(s)) return String(Number(s))
  const m = s.match(/(\d+)\s*[×x]\s*(\d+)/i)
  if (m) {
    const mp = (Number(m[1]) * Number(m[2])) / 1048576
    return String(MP_TIERS.reduce((a, b) => Math.abs(b - mp) < Math.abs(a - mp) ? b : a, 0.4))
  }
  return DEF_PARAMS.resolution
}
const pxOfRes = (r) => {
  const s = String(r || '').trim()
  if (/^\d*\.?\d+$/.test(s)) return Number(s) * 1048576
  const m = s.match(/(\d+)\s*[×x]\s*(\d+)/i)
  return m ? Number(m[1]) * Number(m[2]) : 0.4 * 1048576
}
const slotsOrder = (slots) => ({
  img: (slots.img || []).filter(Boolean),
  aud: (slots.aud || []).filter(Boolean),
  vid: (slots.vid || []).filter(Boolean),
})
const remapPromptRefs = (text, oldSlots, newSlots) => {
  let s = String(text || '')
  if (!s) return s
  const before = slotsOrder(oldSlots), after = slotsOrder(newSlots)
  const kinds = [['Picture', 'img'], ['Audio', 'aud'], ['Video', 'vid']]
  for (const [tag, key] of kinds) {
    s = s.replace(new RegExp('<' + tag + '\\s+(\\d+)>', 'gi'), (m, n) => {
      const oldAsset = before[key][Number(n) - 1]
      if (!oldAsset) return m
      const idx = after[key].indexOf(oldAsset)
      return idx >= 0 ? `<${tag} ${idx + 1}>` : m
    })
  }
  return s
}

export default function DirectorDesk({ pid, cur, shots = [], assets = [], scripts = [], open, reload, setTab }) {
  const myShots = useMemo(
    () => (shots || []).filter(s => s.script_id === cur?.id).sort((a, b) => (a.idx || 0) - (b.idx || 0)),
    [shots, cur?.id],
  )
  /* 项目全部资产（含提取后尚未生成的占位卡：缺卡要显示名字+生成按钮） */
  const projectAssets = useMemo(() => (assets || []).filter(a => a && a.id), [assets])
  const assetReady = (a) => !!(a && String(a.path || "").trim() && a.exists !== false)
  const assetMap = useMemo(() => { const m = {}; for (const a of assets || []) if (a) m[a.id] = a; return m }, [assets])

  const [segments, setSegments] = useState([])
  const [selId, setSelId] = useState('')
  const [prompt, setPrompt] = useState('')
  const [promptSid, setPromptSid] = useState('')
  const [saveSt, setSaveSt] = useState('saved')
  const [genBusy, setGenBusy] = useState(false)
  const [lang, setLang] = useState('en')
  const [viewMode, setViewMode] = useState('visual')
  const [cnText, setCnText] = useState('')
  const [slots, setSlots] = useState(emptySlots)
  const [picker, setPicker] = useState(null)
  const [assetEdit, setAssetEdit] = useState(null)
  const [editBusy, setEditBusy] = useState(false)
  const [slotUp, setSlotUp] = useState(null)
  const slotUpRef = useRef(null)
  const dragSlotRef = useRef(null)
  const [dropSlot, setDropSlot] = useState('')
  const [epMenu, setEpMenu] = useState(false)
  const [mgrMenu, setMgrMenu] = useState(false)
  const [toolMenu, setToolMenu] = useState(false)
  const [loraOpen, setLoraOpen] = useState(false)
  const [fixMenu, setFixMenu] = useState(false)
  const [modeMenu, setModeMenu] = useState(false)
  const [refMenu, setRefMenu] = useState(false)
  const [styleOpen, setStyleOpen] = useState(false)
  const [remOpen, setRemOpen] = useState(false)
  const [matOpen, setMatOpen] = useState(false)
  const [histOpen, setHistOpen] = useState(false)
  const [histBusy, setHistBusy] = useState(false)
  const [versions, setVersions] = useState([])
  const [hasVersions, setHasVersions] = useState(false)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [skillOpen, setSkillOpen] = useState(false)
  const [topMenu, setTopMenu] = useState('')
  const [dcOpen, setDcOpen] = useState(false)
  const [cutOpen, setCutOpen] = useState(false)
  const [startFrameBusy, setStartFrameBusy] = useState(false)
  const [insertAfter, setInsertAfter] = useState(false)
  const [kfOpen, setKfOpen] = useState(false)
  const [kfList, setKfList] = useState([])
  const [kfTakeId, setKfTakeId] = useState('')
  const [kfT, setKfT] = useState('0.1')
  const [kfBusy, setKfBusy] = useState('')
  const [kfKey, setKfKey] = useState(0)
  const [patch, setPatch] = useState(null)
  const [patchBusy, setPatchBusy] = useState(false)
  const [outSetOpen, setOutSetOpen] = useState(false)
  const [advOpen, setAdvOpen] = useState(false)
  const [hoverAsset, setHoverAsset] = useState(null)
  const [reviewBusy, setReviewBusy] = useState(false)
  const [stylePresets, setStylePresets] = useState([])
  const [stylePresetName, setStylePresetName] = useState('')
  const [checkAllOpen, setCheckAllOpen] = useState(false)
  const [matrixOpen, setMatrixOpen] = useState(false)
  const [matrixFilter, setMatrixFilter] = useState('all')
  const [batchBusy, setBatchBusy] = useState('')
  const [takeOpen, setTakeOpen] = useState(false)
  const [prepareOpen, setPrepareOpen] = useState(false)
  const [prepareBusy, setPrepareBusy] = useState(false)
  const [prepareIssues, setPrepareIssues] = useState([])
  const [corrOpen, setCorrOpen] = useState(false)
  const [corrText, setCorrText] = useState('')
  const [addOpen, setAddOpen] = useState(false)
  const [newSeg, setNewSeg] = useState({ title: '', content: '' })
  const [addBusy, setAddBusy] = useState(false)
  const [videoBusy, setVideoBusy] = useState(false)
  const [styleScope, setStyleScope] = useState(() => { try { return localStorage.getItem('aistudio_dd_scope') || 'EP' } catch (e) { return 'EP' } })
  const [styleNote, setStyleNote] = useState('')
  const [params, setParams] = useState(DEF_PARAMS)
  const [paramsSid, setParamsSid] = useState('')
  const [modelCat, setModelCat] = useState(null)
  const [catErr, setCatErr] = useState('')
  const [issues, setIssues] = useState([])
  const [promptQuality, setPromptQuality] = useState(null)
  const [planModel, setPlanModel] = useState('')
  const [planCfg, setPlanCfg] = useState({})
  const [segManageOpen, setSegManageOpen] = useState(false)
  const [segRename, setSegRename] = useState('')
  const [splitOpen, setSplitOpen] = useState(false)
  const [splitText, setSplitText] = useState('')
  const [splitPos, setSplitPos] = useState(1)
  const splitTaRef = useRef(null)
  const [segEditOpen, setSegEditOpen] = useState(false)
  const [segEditTitle, setSegEditTitle] = useState('')
  const [segEditContent, setSegEditContent] = useState('')
  const [abOpen, setAbOpen] = useState(false)
  const [abBusy, setAbBusy] = useState(false)
  const [abList, setAbList] = useState([])
  const [abA, setAbA] = useState('')
  const [abB, setAbB] = useState('')
  const [abRes, setAbRes] = useState(null)
  const [checkBusy, setCheckBusy] = useState(false)
  const [fixBusy, setFixBusy] = useState(false)
  const [locked, setLocked] = useState(false)
  const [takes, setTakes] = useState({ items: [], chosen_id: '' })
  const taRef = useRef(null)
  const keepTakeRef = useRef(false)
  const pendingRef = useRef(null)
  const paramsTimer = useRef(null)
  const paramsPendingRef = useRef(null)
  const paramsRef = useRef(DEF_PARAMS)
  paramsRef.current = params
  const slotsRef = useRef(slots)
  slotsRef.current = slots
  const pidRef = useRef(pid)
  pidRef.current = pid
  const curIdRef = useRef((cur && cur.id) || '')
  curIdRef.current = (cur && cur.id) || ''
  const curShotIdRef = useRef('')

  /* ---------- 模型目录 / 段落 / 版本 ---------- */
  useEffect(() => {
    let alive = true
    get(`/api/projects/${encodeURIComponent(pid)}/plan/effective?script_id=${encodeURIComponent((cur && cur.id) || '')}`).then(r => { if (alive) { const pj = (r && r.plan && typeof r.plan === 'object') ? r.plan : ((r && typeof r === 'object') ? r : {}); setPlanModel(String(pj.promptModel || '')); setPlanCfg(pj) } }).catch(() => {})
    return () => { alive = false }
  }, [pid, cur && cur.id])
  useEffect(() => {
    let alive = true
    get('/api/director/models').then(r => { if (alive) { setModelCat(r || null); setCatErr('') } })
      .catch(e => { if (alive) setCatErr(e.message || '读取本机模型目录失败') })
    return () => { alive = false }
  }, [])
  const loadSegments = async () => {
    const forPid = pid, forCur = (cur && cur.id) || ''
    if (!forPid || !forCur) { setSegments([]); return }
    try {
      const all = await get(`/api/projects/${encodeURIComponent(forPid)}/segments`)
      if (pidRef.current !== forPid || curIdRef.current !== forCur) return
      setSegments((all || []).filter(x => x.script_id === forCur))
    } catch (e) { if (pidRef.current === forPid && curIdRef.current === forCur) setSegments([]) }
  }
  useEffect(() => { loadSegments() }, [pid, cur?.id])
  useEffect(() => {
    try { setStyleNote(localStorage.getItem('aistudio_dd_style_' + (pid || '')) || '') } catch (e) {}
  }, [pid])
  useEffect(() => {
    try {
      const raw = JSON.parse(localStorage.getItem('aistudio_dd_style_presets') || 'null')
      setStylePresets(Array.isArray(raw) && raw.length ? raw : STYLE_SEED_PRESETS)
    } catch (e) { setStylePresets(STYLE_SEED_PRESETS) }
  }, [])
  useEffect(() => {
    setSelId(''); setPicker(null); setEpMenu(false); setMgrMenu(false); setToolMenu(false); setFixMenu(false); setLoraOpen(false)
    setModeMenu(false); setRefMenu(false); setStyleOpen(false); setRemOpen(false); setMatOpen(false)
    setHistOpen(false); setPreviewOpen(false); setCorrOpen(false); setAddOpen(false); setTakeOpen(false); setPrepareOpen(false); setCnText(''); setIssues([])
    setTopMenu(''); setOutSetOpen(false); setAdvOpen(false); setHoverAsset(null)
    setCheckAllOpen(false); setMatrixOpen(false)
    setPromptQuality(null); setAbOpen(false); setAbRes(null)
  }, [pid, cur?.id])

  const segList = useMemo(() => {
    if (segments.length) return segments.map((g, i) => ({ ...g, idx: i + 1 }))
    return myShots.map((s, i) => ({
      id: 'shot:' + s.id, _shot: s, idx: i + 1, title: s.title || ('片段 ' + (i + 1)),
      content: s.description || '', duration: Number(String(s.duration || '').replace(/[^\d.]/g, '')) || 5,
    }))
  }, [segments, myShots])
  useEffect(() => {
    if (!segList.length) { if (selId) setSelId(''); return }
    if (selId && segList.some(x => x.id === selId)) return
    try {
      const want = localStorage.getItem('aistudio_dd_seg')
      if (want && segList.some(x => x.id === want)) { localStorage.removeItem('aistudio_dd_seg'); setSelId(want); return }
    } catch (e) {}
    setSelId(segList[0].id)
  }, [segList])
  const seg = segList.find(x => x.id === selId) || segList[0] || null
  const curShot = seg ? (seg._shot || myShots.find(s => s.segment_id === seg.id) || myShots.find(s => s.id === seg.id) || null) : null
  const segNo = seg ? String(seg.idx || (segList.findIndex(x => x.id === seg.id) + 1)).padStart(2, '0') : '--'
  const curShotId = curShot?.id || ''
  curShotIdRef.current = curShotId
  const skillReceipt = useMemo(() => {
    try {
      const p = parseJ(curShot?.params, {}) || {}
      return (p.skillReceipt && typeof p.skillReceipt === 'object') ? p.skillReceipt : null
    } catch (e) { return null }
  }, [curShot?.id, curShot?.params])

  useEffect(() => {
    setPicker(null); setMatOpen(false); setCorrOpen(false); setPreviewOpen(false)
    setHistOpen(false); setRemOpen(false); setFixMenu(false); setToolMenu(false); setRefMenu(false)
    setIssues([]); setPrepareOpen(false); setHoverAsset(null)
    setPromptQuality(null); setAbOpen(false); setAbRes(null)
    setTakeOpen(prev => { if (keepTakeRef.current) { keepTakeRef.current = false; return true } return false })
  }, [seg?.id, curShotId])

  /* ---------- 外部（剧本医生工具箱）动作联动：切段 / 提示词写回 / 参数调整 ---------- */
  useEffect(() => {
    const onSel = (e) => {
      const gid = (e && e.detail && e.detail.segmentId) || ''
      if (!gid) return
      const hit = segList.find(x => x.id === gid)
      if (hit) { setSelId(gid); toast(`已切到第 ${String(hit.idx || '').padStart(2, '0')} 段 · ${hit.title || ''}`) }
    }
    const onPrompt = (e) => {
      const d = (e && e.detail) || {}
      if (!d.shotId || d.shotId !== (curShot?.id || '')) return
      setPrompt(String(d.prompt || '')); setPromptSid(d.shotId); setSaveSt('saved'); setLang('en'); setCnText(''); pendingRef.current = null
      refreshVersionFlag(d.shotId)
    }
    const onParams = (e) => {
      const d = (e && e.detail) || {}
      if (!d.shotId || d.shotId !== (curShot?.id || '')) return
      const part = (d.params && typeof d.params === 'object') ? d.params : {}
      if (!Object.keys(part).length) return
      setParams(prev => { const nx = { ...prev, ...part }; paramsRef.current = nx; return nx })
    }
    window.addEventListener('aistudio:dd-select-seg', onSel)
    window.addEventListener('aistudio:dd-prompt-applied', onPrompt)
    window.addEventListener('aistudio:dd-params-applied', onParams)
    return () => {
      window.removeEventListener('aistudio:dd-select-seg', onSel)
      window.removeEventListener('aistudio:dd-prompt-applied', onPrompt)
      window.removeEventListener('aistudio:dd-params-applied', onParams)
    }
  }, [segList, curShot?.id])

  /* ---------- 初始化当前镜头参数 / 槽位 / 中文对照 ---------- */
  useEffect(() => {
    const sid = curShot?.id || ''
    if (sid !== paramsSid) {
      setParamsSid(sid)
      const p0 = { ...DEF_PARAMS, ...(parseJ(curShot?.params, {}) || {}) }
      const _savedP = parseJ(curShot?.params, {}) || {}
      const _po = planOutputDefaults(planCfg)
      for (const _k of Object.keys(_po)) {
        if (_savedP[_k] === undefined || _savedP[_k] === null || _savedP[_k] === '') p0[_k] = _po[_k]
      }
      p0.resolution = normMpRes(p0.resolution)
      /* 种子：面板始终显示正整数；随机模式下 seedRolled=true 表示已预抽，显示数=下次实际用的种子 */
      if (p0.seedMode === 'random') p0.seedMode = '随机'
      if (p0.seedMode === 'fixed') p0.seedMode = '固定'
      let seedDirty = false
      const sdNum = Number(p0.seed)
      if (!Number.isSafeInteger(sdNum) || sdNum <= 0) {
        p0.seed = String(rollSeed())
        seedDirty = true
      }
      if (p0.seedMode === '随机' && p0.seedRolled !== true) { p0.seedRolled = true; seedDirty = true }
      if (p0.seedMode !== '随机') p0.seedRolled = false
      setParams(p0)
      if (seedDirty && sid) {
        try { patch(`/api/shots/${encodeURIComponent(sid)}/director`, { params: p0 }).catch(() => {}) } catch (e) {}
      }
      setSlots(normSlots(parseJ(curShot?.slots, {})))
      setLocked(!!curShot?.prompt_locked)
      if (!sid) { setPrompt(''); setPromptSid(''); setCnText('') }
    }
  }, [curShotId])
  /* 创作方案「出片设置」默认值：工作流/画幅/分辨率/时长/步数/种子（本段未单独保存时继承，方案晚到也能补上） */
  useEffect(() => {
    if (!curShot || paramsSid !== curShot.id) return
    const saved = parseJ(curShot.params, {}) || {}
    const curP = paramsRef.current || {}
    const _po = planOutputDefaults(planCfg)
    const upd = {}
    for (const k of Object.keys(_po)) {
      const sv = saved[k]
      if ((sv === undefined || sv === null || sv === '') && String(curP[k]) === String(DEF_PARAMS[k])) upd[k] = _po[k]
    }
    if (Object.keys(upd).length) updateParams(upd)
  }, [planCfg, paramsSid, curShot?.id])
  useEffect(() => {
    if (!planCfg || !planCfg.styleNote) return
    try { if (localStorage.getItem('aistudio_dd_style_' + (pid || ''))) return } catch (e) {}
    setStyleNote(prev => (prev && String(prev).trim()) ? prev : String(planCfg.styleNote))
  }, [planCfg, pid])
  useEffect(() => {
    const sid = curShot?.id || ''
    if (sid && sid !== promptSid) {
      setPromptSid(sid)
      setPrompt(curShot.prompt || '')
      setCnText(curShot.prompt_cn || '')
      setSaveSt('saved')
      setIssues([])
    } else if (!sid && promptSid) {
      setPromptSid(''); setPrompt(''); setCnText(''); setSaveSt('saved')
    }
  }, [curShotId])

  /* ---------- 提示词自动保存 ---------- */
  useEffect(() => {
    if (!curShot || promptSid !== curShot.id) return
    if ((curShot.prompt || '') === prompt) { pendingRef.current = null; if (saveSt !== 'saved') setSaveSt('saved'); return }
    setSaveSt('saving')
    const sid = curShot.id, val = prompt
    pendingRef.current = { sid, val }
    const t = setTimeout(async () => {
      try { await patch('/api/shots/' + sid, { prompt: val }); pendingRef.current = null; setSaveSt('saved'); refreshVersionFlag(sid); if (reload) reload() }
      catch (e) { setSaveSt('error') }
    }, 900)
    return () => clearTimeout(t)
  }, [prompt, curShot?.id, curShot?.prompt])
  useEffect(() => {
    return () => {
      const p = pendingRef.current
      if (p && p.sid && p.val !== undefined) {
        pendingRef.current = null
        try { patch('/api/shots/' + p.sid, { prompt: p.val }) } catch (e) {}
      }
    }
  }, [curShotId])
  /* 参数保存（防抖） */
  const saveDirector = async (body) => {
    if (!curShot) return null
    try { return await patch(`/api/shots/${encodeURIComponent(curShot.id)}/director`, body) } catch (e) { return null }
  }
  const updateParams = (patchObj) => {
    const sidNow = curShot?.id || ''
    setParams(prev => {
      const next = { ...prev, ...patchObj }
      paramsRef.current = next
      if (sidNow) {
        paramsPendingRef.current = { sid: sidNow, val: next }
        clearTimeout(paramsTimer.current)
        paramsTimer.current = setTimeout(() => {
          const p = paramsPendingRef.current
          if (!p) return
          paramsPendingRef.current = null
          try { patch(`/api/shots/${encodeURIComponent(p.sid)}/director`, { params: p.val }).catch(() => {}) } catch (e) {}
        }, 500)
      }
      return next
    })
  }
  /* 切段/离开时把尚未落库的参数写回原段，避免 500ms 内切换丢设置 */
  useEffect(() => () => {
    clearTimeout(paramsTimer.current)
    const p = paramsPendingRef.current
    if (p && p.sid) {
      paramsPendingRef.current = null
      try { patch(`/api/shots/${encodeURIComponent(p.sid)}/director`, { params: p.val }) } catch (e) {}
    }
  }, [curShotId])

  const updateSlots = (next, remap = true) => {
    const compact = (arr, n) => {
      const ids = (arr || []).filter(Boolean).slice(0, n)
      return [...ids, ...Array(Math.max(0, n - ids.length)).fill('')]
    }
    const fixed = { img: compact(next.img, IMG_N), aud: compact(next.aud, AUD_N), vid: compact(next.vid, VID_N) }
    const old = slotsRef.current
    slotsRef.current = fixed
    setSlots(fixed)
    if (remap && curShot && promptSid === curShot.id) {
      const np = remapPromptRefs(prompt, old, fixed)
      if (np !== prompt) setPrompt(np)
    }
    if (curShot) saveDirector({ slots: fixed })
  }

  /* ---------- 关闭弹出菜单 ---------- */
  useEffect(() => {
    if (!epMenu && !mgrMenu && !toolMenu && !loraOpen && !fixMenu && !modeMenu && !refMenu && !styleOpen && !remOpen && !matOpen && !topMenu) return
    const close = (e) => {
      if (e.target.closest && e.target.closest('.dd-menu-wrap')) return
      setEpMenu(false); setMgrMenu(false); setToolMenu(false); setLoraOpen(false); setFixMenu(false); setModeMenu(false); setRefMenu(false)
      setStyleOpen(false); setRemOpen(false); setMatOpen(false); setTopMenu('')
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [epMenu, mgrMenu, toolMenu, loraOpen, fixMenu, modeMenu, refMenu, styleOpen, remOpen, matOpen, topMenu])

  /* ---------- 集信息 ---------- */
  const epInfo = useMemo(() => {
    const raw = String(cur?.title || '').trim()
    const m = raw.match(/^第\s*([0-9一二三四五六七八九十百千]+)\s*[集话章]\s*[·\-—_.:：、\s]*(.*)$/)
    const idx = Math.max(0, (scripts || []).findIndex(x => x.id === cur?.id))
    return { epNo: m ? m[1] : String(idx + 1), epName: ((m ? m[2] : raw).trim()) || '未命名' }
  }, [cur, scripts])
  const epLabel = `第${epInfo.epNo}集 · ${epInfo.epName}`
  const segmentTitle = seg?.title || curShot?.title || '未命名段落'
  const durSec = (curShot && String(curShot.duration || '').replace(/[^\d.]/g, '')) || (seg && String(seg.duration || '')) || params.duration || '9'
  const stLabel = curShot ? (STATUS_LABEL[curShot.status] || curShot.status || '待生成') : '待生成'

  /* ---------- 模型与显存推荐 ---------- */
  const cat = modelCat || { models: [], encoders: [], loras: [], upscalers: [], displayCatalog: {}, workflowModels: {}, workflows: [], gpu: null, gpuPlan: null }
  const wfCur = (cat.workflows || []).find(w => w.id === params.workflowId) || null
  const wfm = (cat.workflowModels || {})[params.workflowId] || null
  const wfModeNow = (wfm && wfm.mode) || (wfCur && wfCur.mode) || ''
  const mode = useMemo(() => {
    if (wfModeNow) return wfModeNow
    const t = ((params.workflowId || '') + ' ' + (params.mode || '')).toLowerCase()
    if (t.includes('fasth3') || t.includes('fastvideo')) return 'fasth3'
    if (t.includes('hybrid')) return 'hybrid'
    if (t.includes('singularity')) return 'ref2va_singularity'
    if (t.includes('ref2va') || t.includes('ref2v')) return 'ref2va'
    return 'fl2va'
  }, [params.workflowId, params.mode, wfModeNow])
  const disp = wfm || (cat.displayCatalog && cat.displayCatalog[mode]) || { models: [], encoders: [], loras: [] }
  const curModel = (cat.models || []).find(x => x.name === params.unetFile) || null
  const curEnc = (cat.encoders || []).find(x => x.name === params.clipFile) || null
  const pixels = pxOfRes(params.resolution)
  const recModel = params.unetFile ? recommend('model', params.unetFile, curModel, curEnc, cat.gpu, cat.gpuPlan, pixels) : null
  const recEnc = params.clipFile ? recommend('encoder', params.clipFile, curEnc, curModel, cat.gpu, cat.gpuPlan, pixels) : null
  const staleReason = '不在当前工作流候选内（旧保存值保留，可换回推荐档）'
  const modelOpts = useMemo(() => {
    let arr = (disp.models || []).slice()
    if (params.unetFile && !arr.some(x => x.name === params.unetFile)) {
      const c = (cat.models || []).find(x => x.name === params.unetFile)
      if (c) arr = [{ ...c, compatible: false, incompatReason: staleReason, reason: staleReason, tier: 'other' }, ...arr]
    }
    return arr
  }, [cat, disp, params.unetFile])
  const encOpts = useMemo(() => {
    let arr = (disp.encoders || cat.encoders || []).slice()
    if (params.clipFile && !arr.some(x => x.name === params.clipFile)) {
      const c = (cat.encoders || []).find(x => x.name === params.clipFile)
      if (c) arr = [{ ...c, compatible: false, incompatReason: staleReason, reason: staleReason, tier: 'other' }, ...arr]
    }
    return arr
  }, [cat, disp, params.clipFile])
  const selModelOpt = modelOpts.find(x => x.name === params.unetFile) || null
  const selEncOpt = encOpts.find(x => x.name === params.clipFile) || null
  const baseUnet = wfm?.defaultUnet ? String(wfm.defaultUnet).split('/').pop() : ''
  const baseClip = wfm?.defaultClip ? String(wfm.defaultClip).split('/').pop() : ''
  const fmtOpt = (it) => {
    const st = it?.structure === 'full' ? '● ' : it?.structure === 'pruned' ? '◆ ' : ''
    const gb = Number.isFinite(Number(it?.gb)) ? Number(it.gb).toFixed(1) + 'G · ' : ''
    const base = String(it?.base || it?.name || '').replace(/\.(safetensors|gguf|pth)$/i, '').replaceAll('_', ' ')
    return st + gb + (base.length > 40 ? base.slice(0, 38) + '…' : base)
  }
  const defaultModelItem = modelOpts.find(x => x.isDefault) || null
  const defaultEncItem = encOpts.find(x => x.isDefault) || null
  const defaultModelLabel = defaultModelItem ? fmtOpt(defaultModelItem) + ' · 默认' : (baseUnet ? baseUnet.replace(/\.(safetensors|gguf)$/i, '') + ' · 默认' : '使用工作流默认')
  const defaultEncLabel = defaultEncItem ? fmtOpt(defaultEncItem) + ' · 默认' : (baseClip ? baseClip.replace(/\.(safetensors|gguf)$/i, '') + ' · 默认' : '使用工作流默认')
  /* 当前生效的模型/编码器（未手动指定时取工作流默认项），用于显存推荐上色与提示 */
  const effModelItem = params.unetFile ? (modelOpts.find(x => x.name === params.unetFile) || curModel) : defaultModelItem
  const effEncItem = params.clipFile ? (encOpts.find(x => x.name === params.clipFile) || curEnc) : defaultEncItem
  const effRecModel = effModelItem ? recommend('model', effModelItem.name, effModelItem, effEncItem, cat.gpu, cat.gpuPlan, pixels) : null
  const effRecEnc = effEncItem ? recommend('encoder', effEncItem.name, effEncItem, effModelItem, cat.gpu, cat.gpuPlan, pixels) : null
  const baseStruct = curModel?.structure || ''
  const loraCompatible = (l) => !baseStruct || !l?.structure || l.structure === 'universal' || l.structure === baseStruct
  const loraOpts = useMemo(() => (cat.loras || []).filter(loraCompatible), [cat, baseStruct])
  const turboOpts = useMemo(() => loraOpts.filter(x => /turbo|lightx2v|dmad|pdd|加速|fast/i.test(x.base || x.name)), [loraOpts])
  const styleOpts = useMemo(() => loraOpts, [loraOpts])
  const workflows = useMemo(() => {
    const arr = cat.workflows && cat.workflows.length ? cat.workflows : []
    if (arr.some(x => x.id === params.workflowId)) return arr
    return [{ id: params.workflowId, name: params.workflowId, durationMin: 1, durationMax: 15 }, ...arr]
  }, [cat.workflows, params.workflowId])
  /* ---------- 分辨率档位与显存风险（显存 × 时长 × 二采/低清倍率） ---------- */
  const resSpec = wfm?.resolution || null
  const resChain = resSpec?.chain || null
  const resExtras = resSpec?.extras || []
  const resTiers = (resSpec?.tiers && resSpec.tiers.length ? resSpec.tiers : MP_TIERS)
  const scaleVal = resChain ? (() => {
    const key = resChain.kind === 'scale' ? 'finalScale' : 'lowresScale'
    const dv = Number(resChain.value != null ? resChain.value : (resChain.default != null ? resChain.default : 1)) || 1
    return Number(params[key] || dv) || dv
  })() : 1
  const chainKey = resChain ? (resChain.kind === 'scale' ? 'finalScale' : 'lowresScale') : ''
  const chainDefault = resChain ? (Number(resChain.value != null ? resChain.value : (resChain.default != null ? resChain.default : 1)) || 1) : 1
  const chainSelVal = resChain ? String(Number(params[chainKey] || chainDefault || 1)) : ''
  const resRows = useMemo(() => {
    const gpu = cat.gpu?.available ? cat.gpu : cat.gpuPlan
    const total = Number(gpu?.totalGB || 0)
    const k = total > 0 ? total / 32 : 0
    const safeLoad = Number(resSpec?.safeLoad32 || 16) * k
    const tightLoad = Number(resSpec?.tightLoad32 || 22.5) * k
    const dur = Number(String(params.duration || '').replace(/[^\d.]/g, '')) || 9
    const ratio = params.ratio || '16:9'
    const f = Number(scaleVal) > 0 ? Number(scaleVal) : 1
    return resTiers.map(t => {
      const mp = Number(t)
      const scaleChain = resChain && resChain.kind === 'scale'
      const lowChain = resChain && resChain.kind === 'lowres'
      const finMp = scaleChain ? mp * f * f : mp
      const lowMp = lowChain ? mp * f * f : mp
      const low = baseSizeOfMp(lowMp, ratio)
      const fin = baseSizeOfMp(finMp, ratio)
      const load = finMp * dur
      const tone = k > 0 ? (load <= safeLoad ? 'blue' : (load <= tightLoad ? 'yellow' : 'red')) : ''
      return { mp, mpText: String(t), low, fin, finMp, tone }
    })
  }, [cat.gpu, cat.gpuPlan, resSpec, resTiers, resChain, scaleVal, params.duration, params.ratio])
  const recRes = useMemo(() => {
    let best = null
    for (const r of resRows) if (r.tone === 'blue' && (best == null || r.mp > best)) best = r.mp
    return best != null ? String(best) : ''
  }, [resRows])
  const curResRow = resRows.find(r => r.mpText === String(params.resolution)) || resRows[0] || null
  const resRiskText = (r) => (!r ? '' : (r.tone === 'yellow' ? '显存吃紧' : (r.tone === 'red' ? '可能超显存' : '')))
  const recSteps = /turbo/i.test(params.turboFile || params.workflowId || '') ? 4 : 8

  /* ---------- LoRA 设置（按工作流采样链分组） ---------- */
  const loraStages = wfm?.loraStages || []
  const loraGroups = useMemo(() => {
    const m = new Map()
    for (const r of loraStages) {
      const k = r.group || 'LoRA'
      if (!m.has(k)) m.set(k, [])
      m.get(k).push(r)
    }
    return [...m.entries()]
  }, [loraStages])
  const loraPool = useMemo(() => (cat.loras || []).filter(l => (l.h3 && l.adapter) || l.h3 === undefined), [cat.loras])
  const loraSets = params.loraSets || {}
  const fmtLoraName = (name, it) => {
    if (name === 'None') return '不使用 LoRA'
    const base = String((it && it.base) || name || '').split('/').pop().replace(/\.(safetensors|pt|pth|bin)$/i, '').replaceAll('_', ' ')
    const gb = it && Number.isFinite(Number(it.gb)) ? Number(it.gb).toFixed(1) + 'G · ' : ''
    return gb + (base.length > 46 ? base.slice(0, 44) + '…' : base)
  }
  const setLoraVal = (target, val, defaultVal) => {
    const cur = { ...(paramsRef.current.loraSets || {}) }
    const dv = defaultVal === null || defaultVal === undefined ? '' : String(defaultVal)
    if (String(val) === dv) delete cur[target]
    else cur[target] = val
    updateParams({ loraSets: cur })
  }
  const resetLoraRow = (r) => {
    const cur = { ...(paramsRef.current.loraSets || {}) }
    delete cur[r.target]
    if (r.strengthTarget) delete cur[r.strengthTarget]
    updateParams({ loraSets: cur })
  }

  const slotAsset = (type, idx) => assetMap[slots[type]?.[idx]] || null
  const usedIds = useMemo(() => [...slots.img, ...slots.aud, ...slots.vid].filter(Boolean), [slots])
  const slotCount = usedIds.length
  /* ---------- 槽位拖拽（同类槽位：空槽＝移动，有素材＝互换） ---------- */
  const dragStartSlot = (e, type, idx) => {
    dragSlotRef.current = { type, idx }
    try { e.dataTransfer.setData('text/plain', type + ':' + idx); e.dataTransfer.effectAllowed = 'move' } catch (err) {}
  }
  const dragEndSlot = () => { dragSlotRef.current = null; setDropSlot('') }
  const dragOverSlot = (e, type, idx) => {
    const src = dragSlotRef.current
    if (!src || src.type !== type || src.idx === idx) return
    e.preventDefault()
    try { e.dataTransfer.dropEffect = 'move' } catch (err) {}
    const key = type + ':' + idx
    if (dropSlot !== key) setDropSlot(key)
  }
  const dropOnSlot = (e, type, idx) => {
    e.preventDefault()
    let src = dragSlotRef.current
    if (!src) { try { const p = String(e.dataTransfer.getData('text/plain') || '').split(':'); if (p.length === 2) src = { type: p[0], idx: Number(p[1]) } } catch (err) {} }
    dragSlotRef.current = null; setDropSlot('')
    if (!src || src.type !== type || src.idx === idx) return
    const arr = [...(slots[type] || [])]
    if (!arr[src.idx]) return
    const target = arr[idx] || ''
    arr[idx] = arr[src.idx]
    arr[src.idx] = target
    updateSlots({ ...slots, [type]: arr })
    const prefix = type === 'img' ? '图 ' : type === 'aud' ? '音 ' : '视 '
    toast(target ? `已互换 ${prefix}${src.idx + 1} 与 ${prefix}${idx + 1}` : `已移动到 ${prefix}${idx + 1}`)
  }
  const removedRef = useRef({})   // 每段用户手动移除过的资产：自动对应不再补回，点「一键匹配素材」才恢复
  const setSlot = (type, idx, aid) => {
    const prevId = (slots[type] || [])[idx] || ''
    if (aid) {
      const st = removedRef.current[curShotId]
      if (st) st.delete(aid)
    } else if (prevId) {
      if (!removedRef.current[curShotId]) removedRef.current[curShotId] = new Set()
      removedRef.current[curShotId].add(prevId)
    }
    const next = { ...slots, [type]: slots[type].map((x, i) => i === idx ? (aid || '') : x) }
    updateSlots(next)
  }
  const slotAssets = useMemo(() => usedIds.map(id => assetMap[id]).filter(Boolean), [usedIds, assetMap])
  const refTags = useMemo(() => {
    const out = []
    const add = (arr, kind, tagName) => {
      let n = 0
      arr.forEach((id, i) => {
        if (!id) return
        const a = assetMap[id]
        if (!assetReady(a)) return
        n += 1
        out.push({ kind, tag: `<${tagName} ${n}>`, assetId: id, name: (a && a.name) || id, slot: i + 1 })
      })
    }
    add(slots.img || [], 'img', 'Picture')
    add(slots.aud || [], 'aud', 'Audio')
    add(slots.vid || [], 'vid', 'Video')
    return out
  }, [slots, assetMap])

  const assetTypeKey = (a) => {
    const k = String((a && a.kind) || '').toUpperCase()
    if (k === 'AUD' || k === 'SND') return 'aud'
    if (k === 'VID') return 'vid'
    return mediaOf(a)
  }
  /* 本段需要的资产：优先取「提取资产清单」写入 meta.shots 的镜头关联；旧数据按名称在段/镜文本里兜底匹配 */
  const plannedForShot = (sh) => {
    if (!sh) return []
    const txt = [seg?.title, seg?.content, sh.title, sh.scene, sh.description, sh.dialogue].filter(Boolean).join(' ')
    const out = [], seen = new Set()
    for (const a of projectAssets) {
      if (!a || !a.id || seen.has(a.id)) continue
      const m = a.meta || {}
      let hit = Array.isArray(m.shots) && m.shots.includes(sh.id)
      if (!hit) {
        const nm = stripExt(a.name || '').split(/[_\-—\s]/)[0]
        if (nm.length >= 2 && !/^[a-z0-9]+$/i.test(nm) && txt.includes(nm)) hit = true
      }
      if (hit) { seen.add(a.id); out.push(a) }
    }
    const rank = { CHR: 0, SCN: 1, PRP: 2, VFX: 3, AUD: 4, SND: 5, VID: 6 }
    out.sort((x, y) => (rank[String(x.kind || '').toUpperCase()] ?? 9) - (rank[String(y.kind || '').toUpperCase()] ?? 9))
    return out
  }
  const fillPlanned = (quiet = false) => {
    if (!curShot) return 0
    const planned = plannedForShot(curShot)
    if (!planned.length) { if (!quiet) toast('本段还没有对应资产，请先「提取资产清单」或点击卡位手动选择'); return 0 }
    const cur = slotsRef.current || slots
    const next = { img: [...(cur.img || [])], aud: [...(cur.aud || [])], vid: [...(cur.vid || [])] }
    const LIM = { img: 6, aud: 3, vid: 3 }
    let added = 0
    const rm = removedRef.current[curShot.id]
    for (const a of planned) {
      if (rm && rm.has(a.id)) continue
      const t = assetTypeKey(a)
      if (!next[t]) continue
      if (next[t].includes(a.id) || next.img.includes(a.id) || next.aud.includes(a.id) || next.vid.includes(a.id)) continue
      const free = next[t].findIndex((x, i) => i < LIM[t] && !x)
      if (free >= 0) { next[t][free] = a.id; added += 1 }
    }
    if (added) { updateSlots(next); if (!quiet) toast(`已对应 ${added} 项资产到资产卡（未生成的显示「生成」按钮）`) }
    else if (!quiet) toast('资产卡已对应本段资产')
    return added
  }
  const autoMatch = () => { delete removedRef.current[curShotId]; fillPlanned(false) }
  const [genAssetBusy, setGenAssetBusy] = useState({})
  const genAsset = async (a) => {
    if (!a || !a.id || !pid) return
    if (genAssetBusy[a.id]) return
    setGenAssetBusy(m => ({ ...m, [a.id]: 1 }))
    try {
      await post(`/api/projects/${encodeURIComponent(pid)}/assets/${encodeURIComponent(a.id)}/generate`, {})
      toast(`已开始生成：${a.name || ''}（完成后自动显示在卡上）`)
      setTimeout(() => { if (reload) reload() }, 900)
    } catch (e) {
      toast('生成失败：' + (e.message || e))
    } finally {
      setTimeout(() => { setGenAssetBusy(m => { const n = { ...m }; delete n[a.id]; return n }) }, 6000)
    }
  }
  /* ---------- 资产卡：清空图片 / 上传到槽位 / 编辑提示词 ---------- */
  const clearAssetImage = async (a) => {
    if (!a || !a.id) return
    try {
      await post(`/api/assets/${encodeURIComponent(a.id)}/clear-image`, {})
      toast(`已清空「${a.name || '资产'}」的图片；卡片和描述保留，可重新生成或上传`)
      if (reload) await reload()
    } catch (e) { toast('清空失败：' + (e.message || e)) }
  }
  const startSlotUpload = (type, idx) => {
    setPicker(null)
    setSlotUp({ type, idx })
    setTimeout(() => { try { if (slotUpRef.current) { slotUpRef.current.value = ''; slotUpRef.current.click() } } catch (e) {} }, 0)
  }
  const onSlotUploadFile = async (e) => {
    const f = e.target.files && e.target.files[0]
    const tg = slotUp
    setSlotUp(null)
    if (!f || !tg) return
    const curA = assetMap[slots[tg.type]?.[tg.idx] || ''] || null
    try {
      const fd = new FormData()
      fd.append('file', f)
      if (curA && curA.id) {
        /* 槽位已有资产（已放入或缺卡）：就地替换这张卡的文件，卡位 / 提示词 / 关联不变 */
        const r = await fetch('/api/assets/' + encodeURIComponent(curA.id) + '/replace-file', { method: 'POST', body: fd })
        let j = null
        try { j = await r.json() } catch (err) {}
        if (!r.ok) throw new Error((j && j.detail) || r.statusText || '上传失败')
        toast(`已替换「${curA.name || '资产'}」的素材（卡位不变）`)
      } else {
        const fallback = tg.type === 'img' ? 'IMG' : tg.type === 'aud' ? 'AUD' : 'VID'
        fd.append('kind', fallback)
        fd.append('project_id', pid || '')
        const r = await fetch('/api/assets/upload', { method: 'POST', body: fd })
        let j = null
        try { j = await r.json() } catch (err) {}
        if (!r.ok) throw new Error((j && j.detail) || r.statusText || '上传失败')
        const aid = j && j.asset && j.asset.id
        if (!aid) throw new Error('上传后没有返回素材')
        setSlot(tg.type, tg.idx, aid)
        toast(`已上传并放入 ${(tg.type === 'img' ? '图 ' : tg.type === 'aud' ? '音 ' : '视 ') + (tg.idx + 1)}：${(j.asset && j.asset.name) || f.name}`)
      }
      if (reload) await reload()
    } catch (err) { toast('上传失败：' + (err.message || err)) }
  }
  const openAssetEdit = (a) => {
    if (!a || !a.id) return
    setHoverAsset(null)
    setAssetEdit({ id: a.id, name: a.name || '', prompt: a.prompt || '', desc: (a.meta && a.meta.desc) || '' })
  }
  const saveAssetEdit = async () => {
    if (!assetEdit || editBusy) return
    setEditBusy(true)
    try {
      await patch('/api/assets/' + encodeURIComponent(assetEdit.id), { name: assetEdit.name, prompt: assetEdit.prompt, desc: assetEdit.desc })
      toast('已保存资产卡')
      setAssetEdit(null)
      if (reload) await reload()
    } catch (e) { toast('保存失败：' + (e.message || e)) }
    finally { setEditBusy(false) }
  }
  const pickerAssets = useMemo(() => {
    if (!picker) return []
    const type = picker.type
    const arr = projectAssets.filter(a => assetTypeKey(a) === type)
    return [...arr].sort((x, y) => Number(assetReady(y)) - Number(assetReady(x)))
  }, [picker, projectAssets])
  /* 切段 / 提取资产完成 / 素材刷新后：把本段需要的资产对应进空卡位（已绑定不动；用户移除的卡不会被重复补回，除非清单变了） */
  const planAutoRef = useRef({})
  const planSig = useMemo(() => {
    if (!curShot) return ''
    return curShot.id + '|' + plannedForShot(curShot).map(a => a.id + ':' + (assetReady(a) ? '1' : '0')).join(',')
  }, [curShotId, projectAssets, seg?.id])
  useEffect(() => {
    if (!curShotId || paramsSid !== curShotId || !planSig) return
    if (planAutoRef.current[curShotId] === planSig) return
    planAutoRef.current[curShotId] = planSig
    fillPlanned(true)
  }, [planSig, curShotId, paramsSid, slots])

  /* ---------- 生成 / 历史 / 对照 / 机检 ---------- */
  const segOverrideObj = (params.presetOverride && typeof params.presetOverride === 'object' && !Array.isArray(params.presetOverride)) ? params.presetOverride : {}
  const projModel = planModel || 'h3'
  const effModel = segOverrideObj.model || projModel
  const abName = (id) => { const p = abList.find(x => x.id === id); return p ? `${p.cat}｜${p.name}` : '不启用预设' }
  const openAb = async () => {
    if (!curShot) return toast('当前段还没有对应分镜镜头')
    setRemOpen(false); setMatOpen(false); setToolMenu(false); setTopMenu('')
    setAbOpen(true); setAbRes(null); setAbBusy(true)
    try {
      const s = await get('/api/settings')
      const all = [...((s && s.rule_catalog && s.rule_catalog.presets) || []), ...((s && s.rules && s.rules.presets) || [])]
      const en = (s && s.rules && s.rules.enabled_presets) || []
      setAbList(all.map(p => ({ id: p.id, name: p.name, cat: p.cat || '自定义' })))
      setAbA(en[0] || '')
      setAbB(en[1] || (all[1] ? all[1].id : ''))
    } catch (e) { toast('读取预设失败：' + (e.message || e)) }
    finally { setAbBusy(false) }
  }
  const runAb = async () => {
    if (!curShot || abBusy) return
    setAbBusy(true); setAbRes(null)
    try {
      const base = { style_scope: styleScope, style_note: [styleNote, paramsRef.current.styleAnchor].filter(Boolean).join('；'), asset_ids: usedIds, params: paramsRef.current, dry_run: true, auto_fix: false, model: effModel }
      const ra = await post(`/api/shots/${encodeURIComponent(curShot.id)}/prompt/generate`, { ...base, preset_override: abA ? [abA] : [] })
      const rb = await post(`/api/shots/${encodeURIComponent(curShot.id)}/prompt/generate`, { ...base, preset_override: abB ? [abB] : [] })
      setAbRes({ a: ra, b: rb })
    } catch (e) { toast('A/B 生成失败：' + (e.message || e)) }
    finally { setAbBusy(false) }
  }
  const applyAb = async (side) => {
    const r = abRes && abRes[side]
    if (!r || !r.prompt || !curShot) return
    if (locked) return toast('提示词已锁定，请先解除锁定后再采用')
    try {
      await patch('/api/shots/' + encodeURIComponent(curShot.id), { prompt: r.prompt })
      let _cnAb = ''
      try {
        const tr = await post(`/api/shots/${encodeURIComponent(curShot.id)}/prompt/translate`, { prompt: r.prompt })
        _cnAb = (tr && tr.text) || ''
      } catch (e) {}
      setPrompt(r.prompt); setPromptSid(curShot.id); setSaveSt('saved'); setLang('en'); setCnText(_cnAb); setViewMode('visual')
      setPromptQuality(r.quality != null ? r.quality : null)
      setAbOpen(false)
      toast('已采用方案 ' + side.toUpperCase() + (r.quality != null ? `（质量 ${r.quality}）` : ''))
      refreshVersionFlag(curShot.id)
      if (reload) reload()
    } catch (e) { toast('采用失败：' + (e.message || e)) }
  }
  const genPrompt = async (instruction = '') => {
    if (!curShot) { toast('当前段还没有对应分镜镜头，请先到「剧本」页重新解析剧本'); return }
    if (locked) { toast('提示词已锁定，请先解除锁定再重新生成'); return }
    if (genBusy) return
    setGenBusy(true)
    try {
      const planIds = plannedForShot(curShot).map(a => a.id)
      const _pv = paramsRef.current.presetOverride
      const _ovBody = (_pv && typeof _pv === 'object' && Object.keys(_pv).length) ? _pv : undefined
      const r = await post(`/api/shots/${encodeURIComponent(curShot.id)}/prompt/generate`, {
        instruction: instruction || '', style_scope: styleScope, style_note: [styleNote, paramsRef.current.styleAnchor].filter(Boolean).join('；'),
        asset_ids: [...new Set([...usedIds, ...planIds])], params: paramsRef.current,
        preset_override: _ovBody, model: (_ovBody && _ovBody.model) || projModel,
      })
      if (r && r.prompt) {
        setPrompt(r.prompt); setPromptSid(curShot.id); setSaveSt('saved'); setLang('en'); setViewMode('visual')
        setPromptQuality(r.quality != null ? r.quality : null)
        setCorrOpen(false); setCorrText(''); setFixMenu(false); setCnText(r.prompt_cn || '')
        const _extra = []
        if (r.prompt_cn) _extra.push('已同步中文对照')
        if (r.compose) {
          const _rc = (r.compose.rules || []).length, _pc = (r.compose.presets || []).length, _cc = (r.compose.checks || []).length
          if (_rc + _pc + _cc > 0) _extra.push(`已注入规则 ${_rc} · 预设 ${_pc} · 检查 ${_cc}`)
          const _rpc = (r.compose.recipe && r.compose.recipe.chars) || 0
          if (_rpc > 0) _extra.push(`写法配方 ${_rpc} 字`)
          const _bc = (r.compose.bible && r.compose.bible.chars) || 0
          if (_bc > 0) _extra.push(`故事档案 ${_bc} 字`)
        }
        if (r.skills && (r.skills.sent || []).length) _extra.push(`写法 SKILL ${r.skills.sent.length} 条`)
        if (r.quality != null) _extra.push(`质量 ${r.quality}`)
        if (r.auto_fix && r.auto_fix.improved) _extra.push('已按检查自动修正错误')
        if (r.issues && r.issues.length) _extra.push(`规则检查提醒 ${r.issues.length} 项`)
        toast((instruction ? '已按指令修正提示词' : (hasPrompt ? '已重新生成提示词' : '已生成本段提示词')) + (_extra.length ? '（' + _extra.join('，') + '）' : ''))
        fillPlanned(true)
        refreshVersionFlag(curShot.id)
        if (reload) reload()
      }
    } catch (e) { toast('生成失败：' + (e.message || e)) }
    finally { setGenBusy(false) }
  }
  const savePromptNow = async () => {
    if (!curShot) return toast('当前段还没有对应分镜镜头')
    try { await patch('/api/shots/' + curShot.id, { prompt }); pendingRef.current = null; setSaveSt('saved'); refreshVersionFlag(curShot.id); toast('已保存本段提示词'); if (reload) reload() }
    catch (e) { toast('保存失败：' + (e.message || e)) }
  }
  const openHistory = async () => {
    if (!curShot) return toast('当前段还没有对应分镜镜头')
    const forShot = curShot.id, forPid = pid
    setHistOpen(true); setHistBusy(true)
    try {
      const list = (await get(`/api/shots/${encodeURIComponent(forShot)}/prompt/versions`)) || []
      if (pidRef.current !== forPid || curShotIdRef.current !== forShot) return
      setVersions(list)
      setHasVersions(Array.isArray(list) && list.length > 0)
    } catch (e) { if (pidRef.current === forPid && curShotIdRef.current === forShot) { setVersions([]); setHasVersions(false) } }
    finally { if (pidRef.current === forPid && curShotIdRef.current === forShot) setHistBusy(false) }
  }
  /* 历史版本按钮只在当前段确有历史版本时显示于顶栏 */
  const refreshVersionFlag = async (sid) => {
    const id = sid || ''
    if (!id) { setHasVersions(false); return }
    const forPid = pid
    try {
      const list = (await get(`/api/shots/${encodeURIComponent(id)}/prompt/versions`)) || []
      if (pidRef.current !== forPid || curShotIdRef.current !== id) return
      setHasVersions(Array.isArray(list) && list.length > 0)
    } catch (e) { if (pidRef.current === forPid && curShotIdRef.current === id) setHasVersions(false) }
  }
  useEffect(() => { setVersions([]); setHistOpen(false); refreshVersionFlag(curShotId) }, [curShotId])
  const restoreVersion = async (v) => {
    try {
      const r = await post(`/api/shots/${encodeURIComponent(curShot.id)}/prompt/restore`, { version_id: v.id })
      setPrompt((r && r.prompt) || v.prompt || ''); setPromptSid(curShot.id); setSaveSt('saved')
      setCnText(''); saveDirector({ prompt_cn: '' })
      setHistOpen(false); toast('已恢复历史版本')
      refreshVersionFlag(curShot.id)
      if (reload) reload()
    } catch (e) { toast('恢复失败：' + (e.message || e)) }
  }
  const runCheck = async (silent = false) => {
    if (!curShot) return
    const forShot = curShot.id, forPid = pid
    if (!silent) setCheckBusy(true)
    try {
      const r = await post(`/api/shots/${encodeURIComponent(forShot)}/prompt/check`, { prompt, params: paramsRef.current })
      if (pidRef.current !== forPid || curShotIdRef.current !== forShot) return null
      setIssues(r.issues || [])
      if (!silent && remOn('prompt')) { setRemOpen(true); toast((r.issues || []).length ? `发现 ${r.issues.length} 项提醒` : '提示词检查通过') }
      return r
    } catch (e) { if (!silent && pidRef.current === forPid) toast('检查失败：' + (e.message || e)); return null }
    finally { if (!silent) setCheckBusy(false) }
  }
  useEffect(() => {
    if (!curShotId) return
    const t = setTimeout(() => { runCheck(true) }, 1200)
    return () => clearTimeout(t)
  }, [curShotId, prompt, params.workflowId, params.unetFile, params.clipFile, params.duration, JSON.stringify(slots)])
  const fixPrompt = async () => {
    if (!curShot) return
    if (locked) return toast('提示词已锁定，请先解除锁定再修正')
    if (!prompt.trim()) return toast('请先填写提示词')
    if (fixBusy) return
    setFixBusy(true)
    try {
      const _pvF = paramsRef.current.presetOverride
      const _ovF = (_pvF && typeof _pvF === 'object' && Object.keys(_pvF).length) ? _pvF : undefined
      const r = await post(`/api/shots/${encodeURIComponent(curShot.id)}/prompt/fix`, { prompt, params: paramsRef.current, preset_override: _ovF, model: (_ovF && _ovF.model) || projModel })
      if (r && r.prompt) {
        setPrompt(r.prompt); setPromptSid(curShot.id); setSaveSt('saved'); setLang('en'); setCnText(r.prompt_cn || ''); setViewMode('visual')
        setPromptQuality(r.quality != null ? r.quality : null)
        toast('已修正提示词（旧稿已存入历史版本）' + (r.quality != null ? `，质量 ${r.quality}` : '') + (r.issues && r.issues.length ? `，规则检查提醒 ${r.issues.length} 项` : ''))
        refreshVersionFlag(curShot.id)
        if (reload) reload()
        setTimeout(() => runCheck(true), 300)
      }
    } catch (e) { toast('修正失败：' + (e.message || e)) }
    finally { setFixBusy(false) }
  }
  const insertRef = (tag) => {
    const ta = taRef.current
    const s = prompt || ''
    let pos = s.length
    if (ta && document.activeElement === ta && typeof ta.selectionStart === 'number') pos = ta.selectionStart
    const before = s.slice(0, pos), after = s.slice(pos)
    const sep = before && !/\s$/.test(before) ? ' ' : ''
    const next = before + sep + tag + (after && !/^\s/.test(after) ? ' ' : '') + after
    setPrompt(next); setLang('en'); setViewMode('raw'); setRefMenu(false)
    setTimeout(() => { try { if (ta) { ta.focus(); const p = pos + sep.length + tag.length; ta.setSelectionRange(p, p) } } catch (e) {} }, 30)
  }

  /* ---------- 视频版本 ---------- */
  const loadTakes = async () => {
    const forShot = curShotId
    if (!forShot) { setTakes({ items: [], chosen_id: '' }); return }
    const forPid = pid
    try {
      const r = await get(`/api/shots/${encodeURIComponent(forShot)}/takes`) || { items: [], chosen_id: '' }
      if (pidRef.current !== forPid || curShotIdRef.current !== forShot) return
      setTakes(r)
    } catch (e) {}
  }
  useEffect(() => { loadTakes() }, [curShotId])
  const takesPending = (takes.items || []).some(t => t.status === 'pending' || t.status === 'running')
  useEffect(() => {
    if (!takesPending || !curShotId) return
    const t = setInterval(() => { loadTakes() }, 3000)
    return () => clearInterval(t)
  }, [takesPending, curShotId])
  const takeAlts = useMemo(() => (takes.items || []).filter(t => t.status === 'done' && !t.chosen).length, [takes])
  const chosenTake = (takes.items || []).find(t => t.chosen) || null
  const videoState = takesPending ? 'generating' : (chosenTake || curShot?.status === 'done' ? 'done' : (curShot?.status === 'failed' ? 'failed' : 'idle'))
  const vLabel = { generating: '生成中', done: '已出片', failed: '失败', idle: '待生成' }[videoState]
  const hasPrompt = !!String(prompt || '').trim()
  const promptDirty = !!curShot && String(prompt || '') !== String(curShot.prompt || '')
  const genVideo = async () => {
    if (!curShot) return toast('当前段还没有对应分镜镜头')
    if (videoBusy) return
    const _isCloud = paramsRef.current.endpoint === 'cloud'
    if (_isCloud) {
      if (remOn('billing')) {
        const ok = await uiConfirm('将通过云端视频接口生成，可能按实际调用计费；确认提交？', '确认生成')
        if (!ok) return
      }
    } else if (modelCat && modelCat.gpu && modelCat.gpu.available === false && remOn('workflow')) {
      const g = modelCat.gpuPlan || modelCat.gpu || {}
      const ok = await uiConfirm(`本机显卡当前未检测到在线（按上次开卡估算：${g.name || '显卡'} · ${Number(g.totalGB || 0).toFixed(1)}GB）。仍要提交本机视频生成吗？`, '继续提交')
      if (!ok) return
    }
    setVideoBusy(true)
    try {
      let p = String(prompt || '').trim()
      if (!p) {
        /* 同 CineCore：没提示词时按钮为「准备提示词并生成视频」，先自动准备本段提示词再生成视频 */
        const _pvG = paramsRef.current.presetOverride
        const _ovG = (_pvG && typeof _pvG === 'object' && Object.keys(_pvG).length) ? _pvG : undefined
        const pr = await post(`/api/shots/${encodeURIComponent(curShot.id)}/prompt/generate`, {
          instruction: '', style_scope: styleScope, style_note: [styleNote, paramsRef.current.styleAnchor].filter(Boolean).join('；'),
          asset_ids: [...new Set([...usedIds, ...plannedForShot(curShot).map(a => a.id)])], params: paramsRef.current,
          preset_override: _ovG, model: (_ovG && _ovG.model) || projModel,
        })
        p = String((pr && pr.prompt) || '').trim()
        if (!p) throw new Error('准备提示词失败：模型没有返回提示词')
        setPrompt(p); setPromptSid(curShot.id); setSaveSt('saved'); setLang('en'); setCnText((pr && pr.prompt_cn) || ''); fillPlanned(true)
      }
      const r = await post(`/api/shots/${encodeURIComponent(curShot.id)}/takes/generate`, {
        workflowId: params.workflowId, prompt: p, params: paramsRef.current, endpoint: params.endpoint || 'local', count: 1,
      })
      if (r && r.seed_next != null && paramsRef.current.seedMode === '随机') {
        const ns = String(r.seed_next)
        setParams(prev => { const nx = { ...prev, seed: ns, seedRolled: true }; paramsRef.current = nx; return nx })
      }
      toast(`${chosenTake ? '已提交更新视频' : '已提交视频生成'}（第 ${(r.items && r.items[0] && r.items[0].number) || ''} 版），完成后来「选片」查看`)
      loadTakes()
      if (reload) reload()
    } catch (e) { toast('生成失败：' + (e.message || e)) }
    finally { setVideoBusy(false) }
  }
  const openPrepare = async () => {
    if (!curShot) return
    setPrepareOpen(true); setPrepareBusy(true); setPrepareIssues([])
    try {
      const r = await get(`/api/shots/${encodeURIComponent(curShot.id)}/prepare`)
      setPrepareIssues(r.issues || [])
    } catch (e) { setPrepareIssues([{ level: 'error', message: '读取准备检查失败：' + (e.message || e) }]) }
    finally { setPrepareBusy(false) }
  }
  const updateParam = (k, v) => updateParams({ [k]: v })
  const applyAllSegments = async () => {
    const ok = remOn('changes') ? await uiConfirm('把当前模型 / 分辨率 / 时长等参数应用到项目全部段？\n各段原有参数会被覆盖（提示词、审核、锁稿与资产卡不变）。', '应用到全部段') : true
    if (!ok) return
    try {
      const r = await post(`/api/projects/${encodeURIComponent(pid)}/director/apply-params`, { params: paramsRef.current })
      toast(`已应用到项目全部段（${(r && r.updated) || 0} 段）`)
      if (reload) reload()
    } catch (e) { toast('应用失败：' + (e.message || e)) }
  }
  const resetParams = async () => {
    const ok = remOn('changes') ? await uiConfirm('恢复当前工作流的默认参数？\n本段的模型 / 分辨率 / 时长 / 种子等参数会恢复到默认值（提示词、审核、锁稿与备注保留）。', '恢复默认') : true
    if (!ok) return
    const keep = { review: paramsRef.current.review, reviewAt: paramsRef.current.reviewAt, reviewedTakeId: paramsRef.current.reviewedTakeId, reviewedAt: paramsRef.current.reviewedAt, reworkReason: paramsRef.current.reworkReason, reviewNotes: paramsRef.current.reviewNotes, lockedPrompt: paramsRef.current.lockedPrompt, notes: paramsRef.current.notes }
    updateParams({ ...DEF_PARAMS, ...keep })
    toast('已恢复默认参数')
  }
  /* ---------- 审核验收 / 锁稿提醒 / 一键制作 / 参数继承 / 风格锚 ---------- */
  const reviewState = params.review === 'accepted' ? 'accepted' : 'pending'
  const reviewRework = params.review === 'rework'
  const lockStale = !!locked && !!params.lockedPrompt && String(params.lockedPrompt) !== String(prompt || '')
  const newTakePending = !!(reviewState === 'accepted' && params.reviewedTakeId && chosenTake && chosenTake.id !== params.reviewedTakeId)
  const markReview = async (state) => {
    if (!curShot) return toast('当前段还没有对应分镜镜头')
    if (state === 'accepted') {
      /* 同 CineCore：通过本段只在有已采用成片时出现/生效 */
      if (!chosenTake) return toast('本段还没有采用成片，无法通过；请先生成视频并在「选片」采用一版')
      if (!String(prompt || '').trim()) return toast('请先生成或填写本段提示词，再通过审核')
      if (issues.some(x => x.level === 'error')) return toast('本段还有错误级提醒，请先修正后再通过')
    }
    setReviewBusy(true)
    try {
      updateParams({ review: state, reviewAt: state === 'accepted' ? Date.now() : 0, reviewedTakeId: state === 'accepted' ? ((chosenTake && chosenTake.id) || paramsRef.current.chosenTakeId || '') : '', reviewedAt: state === 'accepted' ? Date.now() : 0, reworkReason: '' })
      toast(state === 'accepted' ? '已通过本段审核' : '已撤回通过，恢复为待审核')
    } finally { setReviewBusy(false) }
  }
  const ackLock = () => {
    updateParams({ lockedPrompt: prompt || '' })
    toast('已按当前提示词更新锁稿')
  }
  const inheritPrev = async () => {
    if (!segList.length) return toast('当前集还没有段落')
    const i = segList.findIndex(x => x.id === (seg && seg.id))
    if (i <= 0) return toast('这是第一段，没有上一段可继承')
    const pg = segList[i - 1]
    const ps = pg._shot || myShots.find(s => s.segment_id === pg.id) || null
    if (!ps) return toast('上一段还没有对应镜头参数')
    let pp = parseJ(ps.params, {}) || {}
    try {
      const r = await get(`/api/shots/${encodeURIComponent(ps.id)}/director`)
      if (r && r.params && typeof r.params === 'object') pp = r.params
    } catch (e) {}
    const out = {}
    for (const k of INHERIT_KEYS) {
      if (pp[k] !== undefined && pp[k] !== null && pp[k] !== '') out[k] = pp[k]
    }
    if (!Object.keys(out).length) return toast('上一段还没有保存过可继承的参数')
    updateParams(out)
    toast('已继承上一段参数')
  }
  const persistStylePresets = (arr) => {
    setStylePresets(arr)
    try { localStorage.setItem('aistudio_dd_style_presets', JSON.stringify(arr)) } catch (e) {}
  }
  const applyStyleAnchor = (v) => {
    updateParams({ styleAnchor: v || '' })
    toast(v ? '已设置本段风格锚，重新生成提示词时生效' : '已取消本段风格锚')
  }
  const saveStylePreset = () => {
    const nm = String(stylePresetName || '').trim()
    const nt = String(styleNote || '').trim()
    if (!nm) return toast('请先填写预设名称')
    if (!nt) return toast('请先填写本段画风说明')
    const arr = stylePresets.filter(x => x.name !== nm)
    arr.unshift({ id: 'sty_' + Date.now(), name: nm.slice(0, 20), note: nt.slice(0, 300) })
    persistStylePresets(arr.slice(0, 30))
    setStylePresetName('')
    toast('已存为画风预设：' + nm)
  }
  const delStylePreset = (id) => {
    persistStylePresets(stylePresets.filter(x => x.id !== id))
    toast('已删除画风预设')
  }
  const promptStats = useMemo(() => {
    const s = String(prompt || '')
    const noSpace = s.replace(/\s/g, '')
    const cjk = (s.match(/[\u4e00-\u9fff]/g) || []).length
    const words = (s.replace(/[\u4e00-\u9fff]/g, ' ').match(/[A-Za-z0-9_'-]+/g) || []).length
    const usedRefs = refTags.filter(r => s.includes(r.tag)).length
    const tokens = Math.round(words * 1.3 + cjk * 1.6)
    return { chars: noSpace.length, words, cjk, usedRefs, tokens, lines: s.split(/\n+/).filter(x => x.trim()).length }
  }, [prompt, refTags])

  /* ---------- 卡位体检（纯本地，只读） ---------- */
  const SLOT_MAX = { img: 6, aud: 3, vid: 3 }
  const SLOT_NAME = { img: '图片', aud: '音频', vid: '视频' }
  /* 可见卡位：图片侧固定 6 张卡（默认 5 个空位 + 「+」；绑定后最多 6 张，满 6 无「+」）；音频/视频空时 1 个空位 + 「+」，最多 3 */
  const visibleSlots = useMemo(() => {
    const out = { img: [], aud: [], vid: [] }
    for (const type of ['img', 'aud', 'vid']) {
      const arr = slots[type] || []
      const bound = [], empties = []
      arr.forEach((id, i) => {
        if (id) bound.push({ kind: 'bound', idx: i, aid: id })
        else empties.push(i)
      })
      if (type === 'img') {
        bound.forEach(x => out.img.push(x))
        const want = Math.min(SLOT_MAX.img, Math.max(5, bound.length + 1))
        const showEmpty = Math.max(0, want - bound.length)
        empties.slice(0, showEmpty).forEach(i => out.img.push({ kind: 'empty', idx: i }))
        const shown = bound.length + showEmpty
        if (bound.length < SLOT_MAX.img && shown < SLOT_MAX.img && empties.length) {
          out.img.push({ kind: 'add', idx: empties[0] })
        }
      } else {
        bound.forEach(x => out[type].push(x))
        if (bound.length < SLOT_MAX[type]) {
          if (!bound.length) out[type].push({ kind: 'empty', idx: empties[0] !== undefined ? empties[0] : 0 })
          out[type].push({ kind: 'add', idx: empties[0] !== undefined ? empties[0] : 0 })
        }
      }
    }
    return out
  }, [slots])
  useEffect(() => {
    if (!hoverAsset) return
    const hide = () => setHoverAsset(null)
    window.addEventListener('blur', hide)
    window.addEventListener('hashchange', hide)
    window.addEventListener('resize', hide)
    window.addEventListener('scroll', hide, true)
    window.addEventListener('pointerdown', hide, true)
    return () => {
      window.removeEventListener('blur', hide)
      window.removeEventListener('hashchange', hide)
      window.removeEventListener('resize', hide)
      window.removeEventListener('scroll', hide, true)
      window.removeEventListener('pointerdown', hide, true)
    }
  }, [hoverAsset])
  const slotIssues = useMemo(() => {
    const arr = []
    const seen = {}
    const tagOf = { img: '图', aud: '音', vid: '视' }
    for (const type of ['img', 'aud', 'vid']) {
      (slots[type] || []).forEach((id, i) => {
        if (!id) return
        const lb = tagOf[type] + (i + 1)
        const a = assetMap[id]
        if (seen[id]) arr.push(`素材重复绑定：${(a && a.name) || id}（${seen[id]} / ${lb}）`)
        else seen[id] = lb
        if (!a) { arr.push(`槽位 ${lb} 引用的素材不存在（${id}）`); return }
        const am = a.meta || {}
        const planPending = !String(a.path || '').trim() && (am.source === 'extract' || ['pending', 'generating', 'failed'].includes(String(am.status || '')))
        if (!planPending && (a.exists === false || !a.url)) arr.push(`槽位 ${lb} 素材文件缺失：${a.name || id}`)
        const m = mediaOf(a)
        if (m !== type) arr.push(`槽位 ${lb} 类型不符：绑了${m === 'aud' ? '音频' : m === 'vid' ? '视频' : '图片'}素材 ${a.name || id}`)
      })
    }
    return arr
  }, [slots, assetMap])

  /* ---------- 整集体检 / 总览矩阵 / 导出（只读） ---------- */
  const epRows = useMemo(() => segList.map((g, i) => {
    const sh = g._shot || myShots.find(s => s.segment_id === g.id) || myShots[i] || null
    const p = parseJ(sh?.params, {}) || {}
    const sl = normSlots(parseJ(sh?.slots, {}))
    const pr = String(sh?.prompt || '')
    const maxRef = (tag) => {
      let mx = 0, n = 0
      const re = new RegExp('<' + tag + '\\s+(\\d+)>', 'gi')
      let m
      while ((m = re.exec(pr))) { n++; mx = Math.max(mx, Number(m[1]) || 0) }
      return { n, mx }
    }
    const pic = maxRef('(?:Picture|Image)'), aud = maxRef('Audio'), vid = maxRef('Video')
    const imgN = (sl.img || []).filter(Boolean).length
    const audN = (sl.aud || []).filter(Boolean).length
    const vidN = (sl.vid || []).filter(Boolean).length
    const issues = []
    if (!sh) issues.push({ level: 'error', message: '没有对应分镜镜头' })
    else {
      if (!pr.trim()) issues.push({ level: 'error', message: '缺提示词' })
      else {
        const cjk = (pr.match(/[\u4e00-\u9fff]/g) || []).length
        if (cjk) issues.push({ level: 'warn', message: `含中文 ${cjk} 字` })
        if (pr.length > 3500) issues.push({ level: 'warn', message: `提示词偏长 ${pr.length} 字符` })
        if (pic.mx > imgN) issues.push({ level: 'warn', message: `引用了 <Picture ${pic.mx}>，但只绑了 ${imgN} 张图` })
        if (aud.mx > audN) issues.push({ level: 'warn', message: `引用了 <Audio ${aud.mx}>，但只绑了 ${audN} 个音频` })
        if (vid.mx > vidN) issues.push({ level: 'warn', message: `引用了 <Video ${vid.mx}>，但只绑了 ${vidN} 个视频` })
        if (imgN && !pic.n) issues.push({ level: 'info', message: `绑了 ${imgN} 张图但提示词未写 <Picture N>` })
      }
      if (!imgN && !audN && !vidN) issues.push({ level: 'info', message: '未绑定资产卡素材' })
      if (sh.prompt_locked && p.lockedPrompt && String(p.lockedPrompt) !== pr) issues.push({ level: 'warn', message: '锁稿后被修改' })
      const wf = (cat.workflows || []).find(w => w.id === p.workflowId)
      const dur = Number(p.duration || 0)
      if (wf && dur) {
        if (wf.durationMin != null && dur < Number(wf.durationMin)) issues.push({ level: 'warn', message: `时长 ${dur}s 小于工作流下限 ${wf.durationMin}s` })
        if (wf.durationMax != null && dur > Number(wf.durationMax)) issues.push({ level: 'warn', message: `时长 ${dur}s 超过工作流上限 ${wf.durationMax}s` })
      }
      if (p.unetFile && !(cat.models || []).some(x => x.name === p.unetFile)) issues.push({ level: 'error', message: `主模型不在本机：${p.unetFile}` })
      if (p.clipFile && !(cat.encoders || []).some(x => x.name === p.clipFile)) issues.push({ level: 'error', message: `编码器不在本机：${p.clipFile}` })
      const wm = (cat.workflowModels || {})[p.workflowId]
      if (p.unetFile && wm && wm.models) {
        const hit = wm.models.find(x => x.name === p.unetFile)
        if (hit && hit.compatible === false) issues.push({ level: 'warn', message: '主模型与工作流不匹配：' + (hit.reason || '') })
      }
    }
    const stalePrompt = String(sh?.prompt_stale || '')
    const staleVideoRaw = String(sh?.video_stale || '')
    const hasChosen = !!p.chosenTakeId
    const videoStale = staleVideoRaw || (hasChosen && stalePrompt ? '提示词已更新，现有成片需重新生成' : '')
    const archiveReview = /故事档案/.test(stalePrompt + ' ' + staleVideoRaw)
    if (sh) {
      if (stalePrompt) issues.push({ level: 'warn', message: '提示词待更新：' + stalePrompt })
      if (staleVideoRaw) issues.push({ level: 'warn', message: '成片需更新：' + staleVideoRaw })
      else if (hasChosen && stalePrompt) issues.push({ level: 'warn', message: '成片需更新：提示词已更新，现有成片需重新生成' })
    }
    return {
      id: g.id, idx: g.idx || (i + 1), title: g.title || (sh && sh.title) || ('片段 ' + (i + 1)),
      duration: g.duration || (sh && sh.duration) || '', shotId: sh?.id || '', status: sh?.status || 'idle',
      prompt: pr, params: p, slots: sl, locked: !!sh?.prompt_locked,
      review: p.review === 'accepted' ? 'accepted' : (p.review === 'rework' ? 'rework' : 'pending'), notes: p.notes || '', issues,
      imgN, audN, vidN, hasChosen, promptStale: stalePrompt, videoStale, archiveReview, promptLocked: !!sh?.prompt_locked,
    }
  }), [segList, myShots, cat])
  const epStats = useMemo(() => ({
    err: epRows.reduce((n, r) => n + r.issues.filter(x => x.level === 'error').length, 0),
    warn: epRows.reduce((n, r) => n + r.issues.filter(x => x.level === 'warn').length, 0),
    info: epRows.reduce((n, r) => n + r.issues.filter(x => x.level === 'info').length, 0),
    noPrompt: epRows.filter(r => !r.prompt.trim()).length,
    accepted: epRows.filter(r => r.review === 'accepted').length,
    pending: epRows.filter(r => r.review !== 'accepted').length,
    locked: epRows.filter(r => r.locked).length,
    withChosen: epRows.filter(r => r.hasChosen).length,
    promptStale: epRows.filter(r => !!r.promptStale).length,
    videoStale: epRows.filter(r => !!r.videoStale).length,
    archiveReview: epRows.filter(r => !!r.archiveReview).length,
    badRows: epRows.filter(r => r.issues.some(x => x.level === 'error' || x.level === 'warn')).length,
  }), [epRows])
  /* 选片弹窗「下一待批段」：按段顺序找下一个尚未通过的段（跳完一轮回到前面） */
  const nextPendingRow = useMemo(() => {
    if (!epRows.length) return null
    const ci = epRows.findIndex(r => r.id === (seg && seg.id))
    const order = ci >= 0 ? [...epRows.slice(ci + 1), ...epRows.slice(0, ci)] : epRows
    return order.find(r => r.review !== 'accepted') || null
  }, [epRows, seg?.id])

  /* 提示词中解析出的镜头切点（[Shot N] At MM:SS.mmm） */
  const cutPoints = useMemo(() => _parseCutPoints(prompt), [prompt])

  /* 总览矩阵筛选 + 批量重生成（只对当前筛选的段） */
  const matrixRows = useMemo(() => epRows.filter(r => {
    if (matrixFilter === 'missing') return !r.prompt.trim()
    if (matrixFilter === 'stale') return !!r.promptStale
    if (matrixFilter === 'video') return !!r.videoStale
    if (matrixFilter === 'archive') return !!r.archiveReview
    if (matrixFilter === 'issue') return r.issues.some(x => x.level === 'error' || x.level === 'warn')
    return true
  }), [epRows, matrixFilter])
  const matrixPromptTargets = useMemo(() => matrixRows.filter(r => r.shotId && !r.locked && r.status !== 'generating' && (!r.prompt.trim() || !!r.promptStale)), [matrixRows])
  const matrixVideoTargets = useMemo(() => matrixRows.filter(r => r.shotId && !!r.prompt.trim() && !!r.videoStale && r.status !== 'generating'), [matrixRows])
  const matrixBatchPrompt = async () => {
    if (batchBusy || !cur || !cur.id) return
    const ids = matrixPromptTargets.map(r => r.shotId)
    if (!ids.length) { toast('当前筛选下没有需要重生成提示词的段（缺提示词或待更新且未锁稿）'); return }
    const lockedN = matrixRows.filter(r => r.locked && (!r.prompt.trim() || r.promptStale)).length
    const ok = remOn('billing') ? await uiConfirm(`批量生成提示词：将为 ${ids.length} 段生成提示词${lockedN ? `（已锁稿 ${lockedN} 段自动跳过）` : ''}。\n使用当前写作模型，在线模型会产生接口费用，逐段处理需要等待。确认开始？`, '开始生成') : true
    if (!ok) return
    setBatchBusy('p')
    try {
      const r = await post(`/api/scripts/${encodeURIComponent(cur.id)}/batch/prompt-generate`, { shot_ids: ids })
      toast(r.count ? `已提交批量生成提示词任务（${r.count} 段），可在任务中心查看进度` : (r.note || '没有需要处理的段'))
      if (reload) reload()
    } catch (e) { toast('批量生成提示词失败：' + (e.message || e)) }
    finally { setBatchBusy('') }
  }
  const matrixBatchVideo = async () => {
    if (batchBusy || !cur || !cur.id) return
    const ids = matrixVideoTargets.map(r => r.shotId)
    if (!ids.length) { toast('当前筛选下没有「成片需更新」的段'); return }
    const n = Math.min(12, ids.length)
    const ok = remOn('billing') ? await uiConfirm(`批量重新出片：将对 ${n} 段（成片需更新）提交视频生成${ids.length > 12 ? '（一次最多 12 段，其余请再次点击）' : '（每段生成 1 条新版本，原采用版本会保留）'}。\n沿用各段当前出片口与工作流参数；云端接口会按量计费，本机出片会占用显卡并需要等待。确认开始？`, '开始出片') : true
    if (!ok) return
    setBatchBusy('v')
    try {
      const r = await post(`/api/scripts/${encodeURIComponent(cur.id)}/batch/video-generate`, { shot_ids: ids.slice(0, 12), force: true })
      const errs = r.errors || []
      toast(`已提交 ${r.count} 段重新出片${r.skipped ? `（跳过 ${r.skipped} 段）` : ''}${errs.length ? `，${errs.length} 段提交失败：${errs[0].error}` : ''}，到「任务中心」看进度`)
      if (reload) await reload()
    } catch (e) { toast('批量重新出片失败：' + (e.message || e)) }
    finally { setBatchBusy('') }
  }
  const buildEpisodeData = () => ({
    project_id: pid, script_id: cur?.id || '', episode: epLabel, exported_at: new Date().toISOString(),
    stats: epStats,
    segments: epRows.map(r => ({
      idx: r.idx, title: r.title, duration: r.duration, status: r.status, review: r.review, locked: r.locked, notes: r.notes,
      issues: r.issues.map(x => ({ level: x.level, message: x.message })), prompt: r.prompt, params: r.params,
      slots: {
        img: r.slots.img.filter(Boolean).map(id => (assetMap[id] && assetMap[id].name) || id),
        aud: r.slots.aud.filter(Boolean).map(id => (assetMap[id] && assetMap[id].name) || id),
        vid: r.slots.vid.filter(Boolean).map(id => (assetMap[id] && assetMap[id].name) || id),
      },
    })),
  })
  const exportEpisode = (kind) => {
    if (!epRows.length) return toast('当前集还没有段落')
    const data = buildEpisodeData()
    const base = String(epLabel || '本集').replace(/[\\/:*?"<>|\s·]+/g, '')
    let text = '', mime = 'text/plain;charset=utf-8', ext = 'txt'
    if (kind === 'json') {
      text = JSON.stringify(data, null, 2); mime = 'application/json;charset=utf-8'; ext = 'json'
    } else {
      const lines = [
        `${epLabel} · 出片清单`,
        `导出时间：${new Date().toLocaleString()}`,
        `段落 ${epRows.length} · 已通过 ${epStats.accepted} · 待审核 ${epStats.pending} · 缺提示词 ${epStats.noPrompt} · 已锁稿 ${epStats.locked} · 有版本 ${epStats.withChosen}`,
        `体检：错误 ${epStats.err} · 提醒 ${epStats.warn} · 提示 ${epStats.info}（有错误/提醒的段：${epStats.badRows}）`,
        '',
      ]
      for (const r of epRows) {
        lines.push(`【第${String(r.idx).padStart(2, '0')}段】${r.title} · ${r.duration || '—'}s · ${r.hasChosen ? '已出片' : (STATUS_LABEL[r.status] || '待生成')} · 审核：${r.review === 'accepted' ? '已通过' : '待审核'}${r.locked ? ' · 已锁稿' : ''}${r.hasChosen ? ' · 有采用版本' : ''}`)
        if (r.issues.length) lines.push(`体检：${r.issues.map(x => x.message).join('；')}`)
        lines.push(`资产：图 ${r.imgN} / 音 ${r.audN} / 视 ${r.vidN}`)
        const p = r.params || {}
        const ps = [p.workflowId, p.unetFile, p.clipFile, p.ratio, p.resolution ? (String(p.resolution) + 'MP') : '', p.duration ? (p.duration + 's') : '', p.steps ? (p.steps + '步') : '', p.seedMode ? (p.seedMode + ':' + (p.seed || '—')) : ''].filter(Boolean)
        if (ps.length) lines.push(`参数：${ps.join(' · ')}`)
        if (p.actionChoice && p.actionChoice !== 'auto') lines.push(`动作强度：${p.actionChoice}`)
        if (p.durationMode) lines.push(`时长方式：${p.durationMode}`)
        if (p.seamMode) lines.push(`衔接方式：${(SEAM_MODES.find(x => x[0] === p.seamMode) || ['', p.seamMode])[1]}`)
        if (p.styleAnchor) lines.push(`风格锚：${p.styleAnchor}`)
        lines.push('提示词：', r.prompt || '（未填写）', '')
      }
      text = lines.join('\n')
    }
    const blob = new Blob([text], { type: mime })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a'); a.href = url; a.download = `${base}-出片清单.${ext}`; a.click()
    setTimeout(() => URL.revokeObjectURL(url), 800)
    toast(kind === 'json' ? '已导出 JSON 出片清单' : '已导出 TXT 出片清单')
  }

  /* ---------- 导演台快捷键 ---------- */
  useEffect(() => {
    const onKey = (e) => {
      const t = e.target
      const tag = (t && t.tagName ? t.tagName : '').toLowerCase()
      const editing = tag === 'input' || tag === 'textarea' || tag === 'select' || (t && t.isContentEditable)
      const mod = e.ctrlKey || e.metaKey
      if (mod && String(e.key || '').toLowerCase() === 's') { e.preventDefault(); if (curShot) savePromptNow(); return }
      if (e.key === 'Escape') {
        if (checkAllOpen) { setCheckAllOpen(false); return }
        if (matrixOpen) { setMatrixOpen(false); return }
        if (outSetOpen) { setOutSetOpen(false); return }
        if (advOpen) { setAdvOpen(false); return }
        if (cardPreview) { setCardPreview(null); return }
        if (topMenu) { setTopMenu(''); return }
        if (hoverAsset) { setHoverAsset(null); return }
        return
      }
      if (editing) return
      if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault()
        if (!segList.length) return
        const i = segList.findIndex(x => x.id === (seg && seg.id))
        const ni = i + (e.key === 'ArrowDown' ? 1 : -1)
        if (ni >= 0 && ni < segList.length) {
          setSelId(segList[ni].id)
          toast(`第 ${String(segList[ni].idx || ni + 1).padStart(2, '0')} 段 · ${segList[ni].title || ''}`)
        }
        return
      }
      if (e.altKey && e.key === 'Enter') { e.preventDefault(); markReview('accepted'); return }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [curShot?.id, segList, seg?.id, prompt, locked, issues, checkAllOpen, matrixOpen, outSetOpen, advOpen, hoverAsset, topMenu])
  const saveStyleNote = (v) => {
    setStyleNote(v)
    try { localStorage.setItem('aistudio_dd_style_' + (pid || ''), v) } catch (e) {}
  }
  const toggleLock = async () => {
    const nv = !locked
    setLocked(nv)
    await saveDirector({ prompt_locked: nv ? 1 : 0 })
    updateParams({ lockedPrompt: nv ? (prompt || '') : '' })
    toast(nv ? '已锁定当前提示词' : '已解除提示词锁定')
  }

  /* 取本段已采用成片首帧 → 写入资产卡图 1（起始图） */
  const takeStartFrame = async () => {
    if (!curShot || startFrameBusy) return
    setStartFrameBusy(true)
    try {
      const r = await post(`/api/shots/${encodeURIComponent(curShot.id)}/start-frame`, {})
      if (r && r.asset_id) {
        const prev = slotsRef.current || { img: [], aud: [], vid: [] }
        const nextImg = [r.asset_id, ...((prev.img || []).filter(x => x && x !== r.asset_id))]
        updateSlots({ ...prev, img: nextImg }, true)
        toast('已提取成片首帧，并写入资产卡图 1（起始图）')
        if (reload) reload()
      }
    } catch (e) { toast('提取首帧失败：' + (e.message || e)) }
    setStartFrameBusy(false)
  }

  /* ---------- 关键帧 / 起始图管理 ---------- */
  const loadKeyframes = async (sidArg) => {
    const sid = sidArg || curShotId
    if (!sid) { setKfList([]); return }
    try { const r = await get(`/api/shots/${encodeURIComponent(sid)}/keyframes`); setKfList((r && r.items) || []) } catch (e) { setKfList([]) }
  }
  const openKf = () => {
    const doneTakes = (takes.items || []).filter(t => t.status === 'done')
    const def = chosenTake || doneTakes[0]
    setKfTakeId(def ? def.id : '')
    setKfT('0.1'); setKfBusy(''); setKfKey(k => k + 1)
    setKfOpen(true)
    loadKeyframes()
    if (!(takes.items || []).length) loadTakes()
  }
  const saveKeyframe = async () => {
    if (!curShot || kfBusy) return
    const t = Math.max(0, Number(kfT) || 0.1)
    setKfBusy('save')
    try {
      const r = await post(`/api/shots/${encodeURIComponent(curShot.id)}/keyframes`, { take_id: kfTakeId || undefined, t, activate: true })
      if (r && r.slots) updateSlots(normSlots(r.slots), true)
      toast('已保存关键帧并设为起始图（资产卡图 1）')
      await loadKeyframes()
      if (reload) reload()
    } catch (e) { toast('保存关键帧失败：' + (e.message || e)) }
    setKfBusy('')
  }
  const activateKeyframe = async (kf) => {
    if (!curShot || kfBusy) return
    setKfBusy('act:' + kf.id)
    try {
      const r = await post(`/api/shots/${encodeURIComponent(curShot.id)}/keyframes/${encodeURIComponent(kf.id)}/activate`, {})
      if (r && r.slots) updateSlots(normSlots(r.slots), true)
      toast('已设为起始图（资产卡图 1）')
      await loadKeyframes()
    } catch (e) { toast('启用失败：' + (e.message || e)) }
    setKfBusy('')
  }
  const removeKeyframe = async (kf) => {
    if (!curShot || kfBusy) return
    const ok = await uiConfirm('删除这个关键帧？' + (kf.active ? '（当前是起始图，会同时从资产卡图 1 移除）' : ''), '删除')
    if (!ok) return
    setKfBusy('del:' + kf.id)
    try {
      const r = await del(`/api/shots/${encodeURIComponent(curShot.id)}/keyframes/${encodeURIComponent(kf.id)}`)
      if (r && r.slots) updateSlots(normSlots(r.slots), true)
      toast('已删除关键帧')
      await loadKeyframes()
    } catch (e) { toast('删除失败：' + (e.message || e)) }
    setKfBusy('')
  }

  /* ---------- 局部补拍 ---------- */
  const openPatch = (p) => {
    const idx = cutPoints.findIndex(x => x === p || (x.n === p.n && x.t === p.t))
    const next = cutPoints.slice(idx + 1).find(x => x.t != null)
    const baseEnd = next ? next.t : Math.round(((Number(p.t) || 0) + 3) * 100) / 100
    const fullPrompt = String(prompt || '')
    const nextAt = idx >= 0 && idx + 1 < cutPoints.length ? cutPoints[idx + 1].at : fullPrompt.length
    const excerpt = idx >= 0 ? fullPrompt.slice(cutPoints[idx].at, nextAt).trim().slice(0, 1500) : (p.desc || '')
    const doneTakes = (takes.items || []).filter(t => t.status === 'done')
    const def = chosenTake || doneTakes[0]
    setPatch({
      shotNo: p.n, start: p.t != null ? Math.round(p.t * 100) / 100 : 0, end: Math.round(baseEnd * 100) / 100,
      prompt: excerpt, baseTakeId: def ? def.id : '', workflowId: paramsRef.current?.workflowId || '',
      takeId: '', status: '', error: '',
    })
    setCutOpen(false)
  }
  const submitPatch = async () => {
    if (!curShot || !patch || patchBusy) return
    const s = Number(patch.start), e = Number(patch.end)
    if (!(s >= 0) || !(e > s + 0.1)) { toast('请填写正确的开始 / 结束秒数（结束需大于开始）'); return }
    if (!String(patch.prompt || '').trim()) { toast('请填写补拍片段提示词'); return }
    setPatchBusy(true)
    setPatch(p => ({ ...p, status: 'submitting', error: '' }))
    try {
      const body = { start: s, end: e, prompt: String(patch.prompt).trim(), shot_no: patch.shotNo }
      if (patch.baseTakeId) body.base_take_id = patch.baseTakeId
      if (patch.workflowId) body.workflowId = patch.workflowId
      const r = await post(`/api/shots/${encodeURIComponent(curShot.id)}/partial-reshoot`, body)
      if (!r || !r.take_id) throw new Error('提交失败')
      setPatch(p => ({ ...p, takeId: r.take_id, status: 'pending' }))
      toast('已提交局部补拍，正在生成片段并拼接…')
      await loadTakes()
    } catch (er) {
      setPatchBusy(false)
      setPatch(p => ({ ...p, status: 'failed', error: er.message || '提交失败' }))
      toast('提交局部补拍失败：' + (er.message || er))
    }
  }
  useEffect(() => {
    if (!patch || !patch.takeId) return
    const it = (takes.items || []).find(t => t.id === patch.takeId)
    if (!it) return
    if (it.status === 'done' && patch.status !== 'done') {
      setPatch(p => p ? ({ ...p, status: 'done', error: '' }) : p)
      setPatchBusy(false)
      toast('局部补拍完成：已新增第 ' + (it.number || '') + ' 版候选，请到「选片」查看')
    } else if (it.status === 'failed' && patch.status !== 'failed') {
      setPatch(p => p ? ({ ...p, status: 'failed', error: it.error || '补拍失败' }) : p)
      setPatchBusy(false)
    } else if ((it.status === 'running' || it.status === 'pending') && patch.status !== it.status && patch.status !== 'done') {
      setPatch(p => p ? ({ ...p, status: it.status }) : p)
    }
  }, [takes, patch && patch.takeId, patch && patch.status])

  /* ---------- 段落操作 ---------- */
  const addSegment = async () => {
    if (!cur) return
    const title = newSeg.title.trim() || ('片段 ' + (segList.length + 1))
    const content = newSeg.content.trim()
    if (!content) return toast('请填写片段内容')
    setAddBusy(true)
    try {
      const body = { title, content }
      if (insertAfter && seg && !seg._shot) body.after_id = seg.id
      const g = await post(`/api/scripts/${encodeURIComponent(cur.id)}/segments`, body)
      setAddOpen(false); setNewSeg({ title: '', content: '' }); setInsertAfter(false)
      await loadSegments(); if (reload) reload()
      if (g && g.id) setSelId(g.id)
      toast(insertAfter && seg && !seg._shot ? '已插入段落（当前段之后）' : '已新增段落')
    } catch (e) { toast('新增失败：' + (e.message || e)) }
    finally { setAddBusy(false) }
  }
  const refreshSegs = async (selectId) => {
    await loadSegments()
    if (reload) await reload()
    if (selectId) setSelId(selectId)
  }
  const openSegManage = () => {
    if (!seg || seg._shot) return toast('当前是分镜兼容模式，请先在「剧本」页解析剧本生成段落')
    setSegRename(seg.title || '')
    setSegManageOpen(true)
  }
  const openSegEdit = () => {
    if (!seg || seg._shot) return toast('当前段还没有对应段落记录')
    setSegEditTitle(seg.title || '')
    setSegEditContent(seg.content || '')
    setSegEditOpen(true)
  }
  const segRenameSave = async () => {
    if (!seg || seg._shot) return
    const t = String(segRename || '').trim()
    if (!t) return toast('请填写段落标题')
    try {
      await patch('/api/segments/' + encodeURIComponent(seg.id), { title: t.slice(0, 30) })
      toast('段落已重命名')
      setSegManageOpen(false)
      await refreshSegs(seg.id)
    } catch (e) { toast('重命名失败：' + (e.message || e)) }
  }
  const segMove = async (dir) => {
    if (!seg || seg._shot) return
    try {
      await post('/api/segments/' + encodeURIComponent(seg.id) + '/move', { dir })
      toast(dir < 0 ? '已上移本段' : '已下移本段')
      await refreshSegs(seg.id)
    } catch (e) { toast('移动失败：' + (e.message || e)) }
  }
  const segDuplicate = async () => {
    if (!seg || seg._shot) return
    try {
      const r = await post('/api/segments/' + encodeURIComponent(seg.id) + '/duplicate', {})
      toast('已复制本段（新副本插在当前段后面）')
      setSegManageOpen(false)
      await refreshSegs((r && r.segment_id) || '')
    } catch (e) { toast('复制失败：' + (e.message || e)) }
  }
  const segMergeNext = async () => {
    if (!seg || seg._shot) return
    const i = segList.findIndex(x => x.id === seg.id)
    if (i < 0 || i >= segList.length - 1) return toast('本段后面没有可合并的下一段')
    const ok = await uiConfirm(`将本段与下一段「${segList[i + 1].title || ''}」合并？\n合并后本段正文变为两段相加；下一段的分镜、历史版本与视频版本会被删除，不可恢复。`, '合并下一段')
    if (!ok) return
    try {
      await post('/api/segments/' + encodeURIComponent(seg.id) + '/merge-next', {})
      toast('已合并下一段；请重新生成提示词')
      setSegManageOpen(false)
      await refreshSegs(seg.id)
    } catch (e) { toast('合并失败：' + (e.message || e)) }
  }
  const openSplit = () => {
    if (!seg || seg._shot) return
    const c = String(seg.content || '')
    if (c.trim().length < 6) return toast('本段内容太短，无法拆分')
    const mid = c.indexOf('\n', Math.floor(c.length / 2))
    setSplitText(c)
    setSplitPos(mid > 0 ? mid : Math.max(1, Math.floor(c.length / 2)))
    setSplitOpen(true)
    setSegManageOpen(false)
  }
  const segDoSplit = async () => {
    if (!seg || seg._shot) return
    const c = splitText || ''
    const p = Math.max(1, Math.min(c.length - 1, Number(splitPos) || 1))
    if (!c.slice(0, p).trim() || !c.slice(p).trim()) return toast('拆分点不能靠前或靠后到使某一段为空')
    try {
      const r = await post('/api/segments/' + encodeURIComponent(seg.id) + '/split', { offset: p })
      toast(`已拆分为两段：本段 + 续段`)
      setSplitOpen(false)
      await refreshSegs((r && r.new_segment_id) || seg.id)
    } catch (e) { toast('拆分失败：' + (e.message || e)) }
  }
  const segDelete = async () => {
    if (!seg || seg._shot) return
    const ok = await uiConfirm(`删除本段「${segmentTitle}」？\n该段的分镜提示词、历史版本与已出视频版本会一并删除，不可恢复。`, '删除本段')
    if (!ok) return
    try {
      await del('/api/segments/' + encodeURIComponent(seg.id))
      toast('已删除本段')
      setSegManageOpen(false)
      await refreshSegs('')
    } catch (e) { toast('删除失败：' + (e.message || e)) }
  }
  const saveSegEdit = async () => {
    if (!seg || seg._shot) return
    const txt = String(segEditContent || '').trim()
    if (!txt) return toast('本段正文不能为空')
    try {
      await patch('/api/segments/' + encodeURIComponent(seg.id), { title: String(segEditTitle || '').trim().slice(0, 30) || segmentTitle, content: txt })
      toast('本段剧本已保存；提示词已标记待更新，请重新生成')
      setSegEditOpen(false)
      await refreshSegs(seg.id)
    } catch (e) { toast('保存失败：' + (e.message || e)) }
  }
  const archiveSegments = async () => {
    if (!segList.length) return toast('当前集还没有段落')
    const ok = await uiConfirm(`将本集 ${segList.length} 个段落存档到项目项目库？存档后可在项目库查看与回溯。`, '存档')
    if (!ok) return
    try { await post(`/api/projects/${encodeURIComponent(pid)}/kb-sync`, {}); toast('已存档到项目项目库') }
    catch (e) { toast('存档失败：' + (e.message || e)) }
  }
  const focusPrompt = () => {
    setLang('en'); setViewMode('raw')
    setTimeout(() => { try { if (taRef.current) { taRef.current.focus(); taRef.current.scrollIntoView({ block: 'center', behavior: 'smooth' }) } } catch (e) {} }, 60)
  }

  /* ---------- 提醒（本地 + 服务端机检） ---------- */
  const reminders = useMemo(() => {
    const arr = []
    if (!curShot) arr.push({ level: 'error', message: '当前段落还没有对应分镜镜头，请先到「剧本」页重新解析剧本' })
    else {
      if (!(prompt || curShot.prompt || '').trim()) arr.push({ level: 'error', message: '本段还没有填写/生成英文提示词' })
      if (!slotCount) arr.push({ level: 'warn', message: '本段还没有匹配资产卡素材' })
      if (Number(durSec) > 15) arr.push({ level: 'warn', message: '本段时长偏长，注意节奏或拆段' })
    }
    if (seg && !String(seg.content || '').trim()) arr.push({ level: 'warn', message: '本段正文为空' })
    for (const it of issues || []) if (!arr.some(x => x.message === it.message)) arr.push(it)
    return arr
  }, [curShot, prompt, slotCount, durSec, seg, issues])
  const segShots = useMemo(() => {
    if (!seg) return []
    return myShots.filter(s => s.id === curShot?.id || s.segment_id === seg.id)
  }, [myShots, seg, curShot?.id])

  const gpuLabel = (() => {
    const g = cat.gpu?.available ? cat.gpu : cat.gpuPlan
    if (!g) return '显卡未检测'
    return `${g.name || '显卡'} · ${Number(g.totalGB).toFixed(1)}GB${g.estimated ? '（上次开卡估算）' : ''}`
  })()

  return (
    <div className="dd-wrap">
      {/* 顶部状态条：整块只有一行（审核 chip / 通过本段 / 锁稿提醒全部并入此行，不再另起审核条） */}
      <div className="dd-topbar">
        <div className="dd-top-left">
          <span className="dd-top-title" title={'第' + epInfo.epNo + '集 · 第' + segNo + '段 · ' + segmentTitle}>第{epInfo.epNo}集 · 第{segNo}段 · {segmentTitle}</span>
          <span className={'dd-chip ' + (videoState === 'done' ? 'ok' : videoState === 'generating' ? 'run' : videoState === 'failed' ? 'bad' : '')}>{vLabel}</span>
          <span className={'dd-chip ' + (reviewRework ? 'bad' : reviewState === 'accepted' ? 'ok' : 'run')}>{reviewRework ? '需返工' : (reviewState === 'accepted' ? '✓ 已通过' : '待审核')}</span>
          {newTakePending ? <span className="dd-chip warn" title="审核通过后采用成片换了新版本；请到「交付」复看新版并核对，或撤回通过">新版待复核</span> : null}
          {curShot && curShot.prompt_stale ? <span className="dd-chip warn" title={curShot.prompt_stale || '提示词待更新，请重新生成'}>{'提示词待更新'}</span> : null}
          {curShot && curShot.video_stale && (takes.items || []).length ? <span className="dd-chip warn" title={curShot.video_stale || '视频需更新，请重新生成'}>{'视频需更新'}</span> : null}
          {lockStale && <><span className="dd-chip bad" title="锁稿之后提示词又被修改，请更新锁稿或解除锁定">锁稿已变更</span><button className="dd-mini-btn" onClick={ackLock}>更新锁稿</button></>}
        </div>
        <div className="dd-top-right">
          {reviewState === 'accepted'
            ? <button className="dd-mini-btn" onClick={() => markReview('pending')} disabled={reviewBusy} title="撤回通过，恢复待审核">撤回通过</button>
            : (chosenTake ? <button className="dd-mini-btn primary" onClick={() => markReview('accepted')} disabled={reviewBusy || !curShot} title="有成片后才能验收：通过本段（Alt+Enter）">通过本段</button> : null)}
          {hasVersions && <button className="dd-mini-btn" onClick={openHistory} title="提示词历史版本">历史版本</button>}
          <div className="dd-menu-wrap">
            <button className="dd-mini-btn" onClick={() => setTopMenu(topMenu === 'trial' ? '' : 'trial')}>试拍与补拍 ▾</button>
            {topMenu === 'trial' && (
              <div className="dd-menu dd-topmenu">
                <button onClick={() => { setTopMenu(''); genVideo() }}>再试一版（生成新视频版本）</button>
                <button onClick={() => { setTopMenu(''); openHistory() }}>用候选提示词试拍（历史版本）</button>
                <button onClick={() => { setTopMenu(''); setTakeOpen(true); loadTakes() }}>选片对比（{takes.items.length} 版）</button>
                <button onClick={() => { setTopMenu(''); genPrompt() }}>重新生成本段提示词</button>
                <button onClick={() => { setTopMenu(''); setCutOpen(true) }}>镜头切点列表（{cutPoints.length} 个切点）</button>
                <button disabled={startFrameBusy || !chosenTake} onClick={() => { setTopMenu(''); takeStartFrame() }} title={chosenTake ? '取本段已采用成片首帧，写入资产卡图 1（起始图）' : '本段还没有已采用成片'}>{startFrameBusy ? '提取中…' : '取成片首帧为起始图'}</button>
                <button onClick={() => { setTopMenu(''); openKf() }}>关键帧 / 起始图管理…</button>
                <button onClick={async () => { setTopMenu(''); if (!curShot) return; try { const r = await post('/api/shots/' + encodeURIComponent(curShot.id) + '/tail-frame', {}); if (r && r.ok) { if (r.slots) setSlots(r.slots); toast('已自动接上段尾帧，写入本段图 1（起始图）'); if (reload) reload() } else { toast(r.reason || '无需接尾帧') } } catch (e) { toast('自动接尾帧失败：' + (e.message || e)) } }} title="取同集上一段已采用成片的尾帧，写入本段图 1（起始图）与关键帧">自动接上段尾帧</button>
              </div>
            )}
          </div>
          <div className="dd-menu-wrap">
            <button className="dd-mini-btn" onClick={() => setTopMenu(topMenu === 'post' ? '' : 'post')}>后期 ▾</button>
            {topMenu === 'post' && (
              <div className="dd-menu dd-topmenu">
                <button onClick={() => { setTopMenu(''); setOutSetOpen(true) }}>查看本段出片设置</button>
                <button onClick={() => { setTopMenu(''); setTab && setTab('deliver') }}>交付</button>
                <button onClick={() => { setTopMenu(''); setTab && setTab('links') }}>镜头衔接</button>
                <button onClick={() => { setTopMenu(''); setTab && setTab('assets') }}>素材</button>
                <button onClick={() => { setTopMenu(''); focusPrompt() }}>回到提示词</button>
              </div>
            )}
          </div>
          <div className="dd-menu-wrap">
            <button className="dd-mini-btn" onClick={() => setTopMenu(topMenu === 'proj' ? '' : 'proj')}>项目 ▾</button>
            {topMenu === 'proj' && (
              <div className="dd-menu dd-topmenu">
                <button onClick={() => { setTopMenu(''); inheritPrev() }}>继承上一段参数</button>
                <button onClick={() => { setTopMenu(''); setAdvOpen(true) }}>高级参数</button>
                <button onClick={() => { setTopMenu(''); setMatrixFilter('all'); setMatrixOpen(true) }}>分镜总览矩阵</button>
              <button onClick={() => { setTopMenu(''); setMatrixFilter(epStats.archiveReview ? 'archive' : (epStats.promptStale ? 'stale' : (epStats.videoStale ? 'video' : 'all'))); setMatrixOpen(true) }} title="打开总览矩阵并筛出：档案待复核 / 提示词待更新 / 成片需更新">待复核 · 待更新筛选</button>
                <button onClick={() => { setTopMenu(''); setCheckAllOpen(true) }}>本集提示词体检</button>
                <button onClick={() => { setTopMenu(''); setDcOpen(true) }}>交付中心 · 剪辑导出…</button>
                <button onClick={() => { setTopMenu(''); exportEpisode('txt') }}>导出本集出片清单 TXT</button>
                <button onClick={() => { setTopMenu(''); exportEpisode('json') }}>导出本集出片清单 JSON</button>
                <button onClick={() => { setTopMenu(''); loadSegments(); if (reload) reload(); toast('已刷新项目数据') }}>刷新项目数据</button>
                <button onClick={() => { setTopMenu(''); location.hash = '#/assets' }}>前往素材库</button>
                <button onClick={() => { setTopMenu(''); location.hash = '#/projects' }}>前往项目页</button>
              </div>
            )}
          </div>
          <button className={'dd-mini-btn' + (takeAlts ? ' take-badge' : '')} onClick={() => { setTakeOpen(true); loadTakes() }}
            title={chosenTake ? `出片回看 / 选片对比 · 已采用第 ${chosenTake.number} 版${chosenTake.duration ? ' · ' + Number(chosenTake.duration).toFixed(1) + 's' : ''}` : '出片回看 / 选片对比'}>
            选片{chosenTake ? ` · 第${chosenTake.number}版` : ''}{takeAlts ? ` +${takeAlts}` : ''}
          </button>
        </div>
      </div>

      <div className="dd-body">
        {/* 左侧段落列表 */}
        <aside className="dd-side">
          <div className="dd-side-head">
            <b>段·{segList.length}</b>
            <div className="dd-menu-wrap">
              <button className="dd-side-sel" onClick={() => setEpMenu(v => !v)} title={epLabel}>{epLabel} ▾</button>
              {epMenu && (
                <div className="dd-menu dd-epmenu">
                  {(scripts || []).map((s, i) => (
                    <button key={s.id} className={s.id === cur?.id ? 'on' : ''} onClick={() => { setEpMenu(false); open && open(s) }}>
                      第{i + 1}集 · {String(s.title || '未命名').replace(/^第\s*[0-9一二三四五六七八九十百千]+\s*[集话章]\s*[·\-—_.:：、\s]*/, '') || '未命名'}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="dd-menu-wrap" style={{ marginLeft: 'auto' }}>
              <button className="dd-side-sel" onClick={() => setMgrMenu(v => !v)}>段管理 ▾</button>
              {mgrMenu && (
                <div className="dd-menu dd-mgr">
                  <button onClick={() => { setMgrMenu(false); openSegManage() }}>段管理（改名 / 移动 / 拆分 / 合并 / 复制 / 删除）</button>
                  <button onClick={() => { setMgrMenu(false); loadSegments(); if (reload) reload(); toast('已刷新段落') }}>刷新段落</button>
                  <button onClick={() => { setMgrMenu(false); setInsertAfter(false); setNewSeg({ title: '', content: '' }); setAddOpen(true) }}>新增段落</button>
                  <button onClick={() => { setMgrMenu(false); archiveSegments() }}>段落存档</button>
                  <button onClick={() => { setMgrMenu(false); setTab && setTab('assets') }}>前往素材</button>
                </div>
              )}
            </div>
          </div>
          <div className="dd-seg-list">
            {segList.map((g, i) => {
              const sh = g._shot || myShots.find(s => s.segment_id === g.id) || myShots[i]
              const st = sh ? sh.status : 'idle'
              const gp = parseJ(sh?.params, {}) || {}
              const rv = gp.review === 'accepted'
              const hasP = !!String(sh?.prompt || '').trim()
              const dotCls = st === 'generating' ? 'run' : st === 'failed' ? 'bad' : (rv ? 'ok' : (st === 'done' || hasP ? 'pend' : 'idle'))
              const dotTip = `审核：${rv ? '已通过' : '待审核'} · ${hasP ? '有提示词' : '缺提示词'}${sh && sh.prompt_stale ? ' · 提示词待更新' : ''}${sh && sh.video_stale ? ' · 视频需更新' : ''}${sh && sh.prompt_locked && gp.lockedPrompt && String(gp.lockedPrompt) !== String(sh.prompt || '') ? ' · 锁稿已变更' : ''}`
              return (
                <button key={g.id} className={'dd-seg' + (seg && g.id === seg.id ? ' on' : '')} onClick={() => setSelId(g.id)}>
                  <span className="dd-seg-no">{String(g.idx || i + 1).padStart(2, '0')}</span>
                  <span className="dd-seg-t" title={g.title || ''}>{g.title || ('片段 ' + (i + 1))}</span>
                  <span className={'dd-seg-dot ' + dotCls} title={dotTip} />
                </button>
              )
            })}
            {!segList.length && <div className="dd-seg-empty">还没有段落，请先解析剧本或点「加段」</div>}
          </div>
          <div className="dd-side-foot">
            <button className="dd-add-btn" onClick={() => { setInsertAfter(false); setNewSeg({ title: '', content: '' }); setAddOpen(true) }}>加段 ▾</button>
            <button className="dd-add-btn" onClick={archiveSegments}>段落存档</button>
          </div>
          <div className="dd-side-stat">{epInfo.epNo}集{segList.length}段 · 镜头 · {myShots.length} · 视频版本 · {(takes.items || []).length}</div>
        </aside>

        {/* 右侧主区 */}
        <section className="dd-main">
          {/* 02 资产卡 */}
          <div className="dd-sec-head">
            <b className="dd-sec-title">资产卡 · {slotCount} 项</b>
            <button className="dd-btn primary" onClick={autoMatch}>一键匹配素材</button>
            <div className="dd-menu-wrap">
              <button className="dd-btn" onClick={() => setToolMenu(v => !v)}>素材工具 ▾</button>
              {toolMenu && (
                <div className="dd-menu">
                  <button onClick={() => { setToolMenu(false); autoMatch() }}>按本段名称匹配</button>
                  <button onClick={() => { setToolMenu(false); updateSlots(emptySlots()); toast('已清空资产卡') }}>清空资产卡</button>
                  <button onClick={() => { setToolMenu(false); if (reload) reload(); toast('已刷新素材') }}>刷新素材</button>
                  <button onClick={() => { setToolMenu(false); location.hash = '#/assets' }}>前往素材库</button>
                </div>
              )}
            </div>
            <span className="dd-sec-label">本段画风</span>
            <select className="dd-inline-sel" value={styleScope} onChange={e => { setStyleScope(e.target.value); try { localStorage.setItem('aistudio_dd_scope', e.target.value) } catch (err) {} }}>
              <option value="EP">跟随 EP / 场景 / 项目</option>
              <option value="SCN">跟随场景</option>
              <option value="PRJ">跟随项目</option>
            </select>
            <div className="dd-menu-wrap">
              <button className="dd-btn" onClick={() => setStyleOpen(v => !v)}>画风设置</button>
              {styleOpen && (
                <div className="dd-pop dd-style-pop">
                  <div className="dd-pop-t">本段画风 / 风格锚（会随提示词一起投喂）</div>
                  <div className="dd-style-row">
                    <span>风格锚</span>
                    <select className="dd-style-sel" value={params.styleAnchor || ''} onChange={e => applyStyleAnchor(e.target.value)} title="选一个风格锚，重新生成提示词时并入画风说明；不写镜头衔接表，不影响其他菜单">
                      <option value="">不使用风格锚</option>
                      {stylePresets.map(sp => <option key={sp.id} value={sp.note}>{sp.name}</option>)}
                      {params.styleAnchor && !stylePresets.some(sp => sp.note === params.styleAnchor) && <option value={params.styleAnchor}>自定义风格锚</option>}
                    </select>
                  </div>
                  <textarea value={styleNote} onChange={e => saveStyleNote(e.target.value)} placeholder="例如：冷冽悬疑、青灰低饱和、雨夜霓虹、手持跟拍…" />
                  <div className="dd-pop-foot"><span>自动保存{params.styleAnchor ? ' · 已设风格锚' : ''}</span><button className="dd-btn primary" onClick={() => setStyleOpen(false)}>完成</button></div>
                  <div className="dd-pop-t">风格预设库</div>
                  <div className="dd-style-presets">
                    {stylePresets.map(sp => (
                      <div key={sp.id} className={'dd-style-preset' + (styleNote === sp.note ? ' on' : '')}>
                        <button className="dd-style-preset-main" title={sp.note} onClick={() => saveStyleNote(sp.note)}>{sp.name}</button>
                        <button className="dd-style-preset-del" title="删除预设" onClick={() => delStylePreset(sp.id)}>×</button>
                      </div>
                    ))}
                    {!stylePresets.length && <div className="dd-pop-empty">还没有风格预设</div>}
                  </div>
                  <div className="dd-style-save">
                    <input value={stylePresetName} onChange={e => setStylePresetName(e.target.value)} placeholder="预设名称（把当前画风说明存为预设）" />
                    <button className="dd-btn" onClick={saveStylePreset}>保存为预设</button>
                  </div>
                </div>
              )}
            </div>
          </div>
          {slotIssues.length > 0 && (
            <div className="dd-slot-issues">
              <span className="dd-slot-issues-t">卡位体检 · {slotIssues.length}</span>
              {slotIssues.slice(0, 4).map((m, i) => <span key={i} className="dd-slot-issue">· {m}</span>)}
              {slotIssues.length > 4 && <span className="dd-slot-issue">… 还有 {slotIssues.length - 4} 项</span>}
            </div>
          )}
          <div className="dd-cards" style={{ '--dd-ar': RATIO_AR[params.ratio] || '16 / 9' }}>
            {['img', 'aud', 'vid'].map(type => (visibleSlots[type] || []).map(item => {
              const lb = (type === 'img' ? '图 ' : type === 'aud' ? '音 ' : '视 ') + (item.idx + 1)
              if (item.kind === 'bound') {
                const a = assetMap[item.aid]
                const openPicker = () => setPicker({ type, idx: item.idx })
                const clearSlot = () => { setHoverAsset(null); setSlot(type, item.idx, '') }
                if (!assetReady(a)) {
                  return (
                    <MissingSlotCard key={type + 'b' + item.idx} type={type} idx={item.idx} label={lb}
                      asset={a || { id: item.aid, name: item.aid }}
                      busy={!!genAssetBusy[item.aid]}
                      onClick={openPicker}
                      onClear={async () => { const ok = await uiConfirm(`把「${(a && a.name) || item.aid}」从本段资产卡移出？\n资产卡仍保留在项目里，可再点空位选回。`, '移出本段'); if (ok) clearSlot() }}
                      onGenerate={genAsset}
                      onUpload={() => startSlotUpload(type, item.idx)}
                      onEdit={() => openAssetEdit(a)}
                      isTarget={dropSlot === type + ':' + item.idx}
                      onDragStart={e => dragStartSlot(e, type, item.idx)} onDragEnd={dragEndSlot}
                      onDragOver={e => dragOverSlot(e, type, item.idx)} onDrop={e => dropOnSlot(e, type, item.idx)} />
                  )
                }
                return (
                  <SlotCard key={type + 'b' + item.idx} type={type} idx={item.idx} label={lb} asset={a}
                    onClick={openPicker}
                    onClear={clearSlot}
                    onClearImage={() => clearAssetImage(a)}
                    onUpload={() => startSlotUpload(type, item.idx)}
                    onEdit={() => openAssetEdit(a)}
                    isTarget={dropSlot === type + ':' + item.idx}
                    onDragStart={e => dragStartSlot(e, type, item.idx)} onDragEnd={dragEndSlot}
                    onDragOver={e => dragOverSlot(e, type, item.idx)} onDrop={e => dropOnSlot(e, type, item.idx)}
                    onHover={(asset, rect) => {
                      if (asset && rect && asset.url) setHoverAsset({ url: asset.url, name: asset.name || '', rect: { right: rect.right, left: rect.left, top: rect.top } })
                      else setHoverAsset(null)
                    }} />
                )
              }
              return <EmptySlotCard key={type + item.kind + item.idx} type={type} isAdd={item.kind === 'add'} label={lb} onClick={() => setPicker({ type, idx: item.idx })}
                isTarget={dropSlot === type + ':' + item.idx}
                onDragOver={e => dragOverSlot(e, type, item.idx)} onDrop={e => dropOnSlot(e, type, item.idx)} />
            }))}
          </div>

          {/* 03 镜头提示词 */}
          <div className="dd-sec-head dd-prompt-head">
            <b className="dd-sec-title">镜头提示词</b>
            {curShot && curShot.prompt_stale ? <span className="dd-chip warn" title={curShot.prompt_stale || '提示词待更新'}>待更新</span> : null}
            {hasPrompt && promptQuality != null && <span className={'dd-q-badge' + (promptQuality < 70 ? ' warn' : '')} title="按已启用检查规则计算的质量分（0-100）">质量 {promptQuality}</span>}
            <button className="dd-btn primary" disabled={genBusy || !curShot || locked} onClick={() => genPrompt()} title={locked ? '提示词已锁定，请先解除锁定再重新生成' : (hasPrompt ? '重新生成会覆盖当前提示词（旧稿自动存入历史版本）' : '按本段剧本、资产卡与项目默认模型生成提示词')}>{genBusy ? '生成中…' : (hasPrompt ? '重新生成提示词' : '生成本段提示词')}</button>
            {hasPrompt && <button className="dd-btn" disabled={checkBusy || !curShot} onClick={() => runCheck(false)}>{checkBusy ? '检查中…' : '检查提示词'}</button>}
            <button className={'dd-btn' + (epStats.err || epStats.warn ? ' warn' : '')} onClick={() => setCheckAllOpen(true)} title="整集只读体检：缺提示词/中文/引用越界/超长/模型/时长">本集体检{epStats.err || epStats.warn ? `（${epStats.badRows}）` : ''}</button>
            <button className="dd-btn" disabled={!curShot} onClick={() => setSkillOpen(true)} title="本段写法 SKILL：分层开关 / 触发匹配 / 注入预览">写法 SKILL{skillReceipt ? `（${(skillReceipt.sent || []).length}）` : ''}</button>
            {hasPrompt && <button className="dd-btn" disabled={fixBusy || !curShot || !prompt.trim() || locked} onClick={fixPrompt} title={locked ? '提示词已锁定，请先解除锁定' : '修正格式与英文正文（旧稿自动存入历史版本）'}>{fixBusy ? '修正中…' : '一键修正'}</button>}
            <button className="dd-btn" disabled={!curShot} onClick={openAb} title="用两套预设各生成一版提示词（不保存到本段），对比质量分与检查结果后采用">A/B 对比</button>
            <div className="dd-menu-wrap">
              <button className={'dd-btn' + (reminders.length ? ' warn' : '')} onClick={() => setRemOpen(v => !v)}>本段提醒{reminders.length ? `（${reminders.length}项）` : ''}</button>
              {remOpen && (
                <div className="dd-pop dd-rem-pop">
                  <div className="dd-pop-t">本段提醒</div>
                  {reminders.length ? reminders.map((r, i) => <div key={i} className={'dd-rem-item lv-' + (r.level || 'warn')}>· {r.message}</div>) : <div className="dd-pop-empty">本段检查通过，没有提醒</div>}
                  <div className="dd-pop-foot"><button className="dd-btn" onClick={() => runCheck(true)}>重新检查</button><button className="dd-btn primary" onClick={() => setRemOpen(false)}>知道了</button></div>
                </div>
              )}
            </div>
            <div className="dd-menu-wrap">
              <button className={'dd-btn' + (matOpen ? ' active' : '')} onClick={() => setMatOpen(v => !v)}>稿件和素材</button>
              {matOpen && (
                <div className="dd-pop dd-mat-pop">
                  <div className="dd-pop-t dd-pop-t-row">本段稿件
                    {(seg && !seg._shot) ? <button className="dd-mini-btn" onClick={() => { setMatOpen(false); openSegEdit() }} title="编辑本段剧本；保存后提示词会标记待更新">编辑本段剧本</button> : null}
                  </div>
                  <pre className="dd-mat-pre">{(seg && seg.content) || '（本段暂无正文）'}</pre>
                  {curShot && curShot.description && curShot.description !== (seg && seg.content) && (
                    <><div className="dd-pop-t">镜头画面</div><div className="dd-mat-line">{curShot.description}</div></>
                  )}
                  {curShot && curShot.dialogue && (<><div className="dd-pop-t">台词</div><div className="dd-mat-line">{curShot.dialogue}</div></>)}
                  <div className="dd-pop-t">提示词状态</div>
                  <div className="dd-mat-line">{locked ? '已锁定' : (saveSt === 'saved' ? '已保存' : '编辑中/待保存')} · 中文对照{cnText ? '已生成' : '未生成'}</div>
                  <div className="dd-pop-t">已选素材（{slotAssets.length}）</div>
                  {slotAssets.length ? slotAssets.map((a, i) => <div key={a.id} className="dd-mat-line">· {i + 1}. {a.name || a.id}（{mediaOf(a) === 'aud' ? '音频' : mediaOf(a) === 'vid' ? '视频' : '图片'}）</div>) : <div className="dd-pop-empty">还没有匹配资产卡素材</div>}
                </div>
              )}
            </div>
            <div className="dd-menu-wrap">
              <button className={'dd-btn' + (corrOpen ? ' active' : '')} onClick={() => setCorrOpen(v => !v)}>定向修正 ▾</button>
              {corrOpen && (
                <div className="dd-pop dd-corr-pop">
                  <div className="dd-pop-t">定向修正本段提示词</div>
                  <textarea value={corrText} onChange={e => setCorrText(e.target.value)} placeholder="例如：把镜头拉远一点，加入雨夜霓虹倒影，人物回头看向镜头…" />
                  <div className="dd-pop-foot">
                    <button className="dd-btn" onClick={() => { setCorrOpen(false); setCorrText('') }}>取消</button>
                    <button className="dd-btn primary" disabled={genBusy || !corrText.trim() || locked} onClick={() => genPrompt(corrText)}>{genBusy ? '修正中…' : '应用修正'}</button>
                  </div>
                </div>
              )}
            </div>
            <button className="dd-btn" onClick={() => setPreviewOpen(true)}>分镜预剪</button>
          </div>

          {skillReceipt ? (
            <div className="dd-skill-bar">
              <span>本稿写法 SKILL：已发送 <b>{(skillReceipt.sent || []).length}</b> 条{(skillReceipt.skipped || 0) ? ` · 未发送 ${skillReceipt.skipped} 条` : ''}</span>
              {(skillReceipt.sent || []).length ? <span className="dd-skill-names">{(skillReceipt.sent || []).map(x => x.name).join(' · ')}</span> : <span className="dd-skill-names">（本段没有生效的写法 SKILL）</span>}
              <button className="dd-linkbtn" onClick={() => setSkillOpen(true)}>调整 / 预览</button>
            </div>
          ) : null}

          {curShot && curShot.prompt_stale ? (
            <div className="dd-stale-bar">提示词待更新：{curShot.prompt_stale}　点「重新生成提示词」或「一键修正」更新。</div>
          ) : null}
          {/* 工具栏：未生成提示词时不显示（同 CineCore，只给手写框 + 生成本段提示词） */}
          {hasPrompt && (
          <div className="dd-toolrow">
            <div className="dd-seg-toggle" role="group" aria-label="提示词语言">
              <button className={lang === 'en' ? 'on' : ''} onClick={() => setLang('en')}>英文</button>
              <button className={lang === 'cn' ? 'on' : ''} disabled={!cnText} title={cnText ? '查看中文对照' : '生成或重新生成提示词时会同时生成中文对照'} onClick={() => setLang('cn')}>中文</button>
            </div>
            <div className="dd-seg-toggle" role="group" aria-label="提示词显示模式">
              <button className={viewMode === 'visual' ? 'on' : ''} onClick={() => setViewMode('visual')} title="彩色芯片显示引用与分段标题">@ 模式</button>
              <button className={viewMode === 'raw' ? 'on' : ''} onClick={() => setViewMode('raw')} title="编辑原始提示词文本">原文</button>
            </div>
            <div className="dd-menu-wrap">
              <button className="dd-btn" onClick={() => setRefMenu(v => !v)}>插入引用 ▾</button>
              {refMenu && (
                <div className="dd-menu dd-refmenu">
                  {refTags.length ? refTags.map(r => (
                    <button key={r.kind + r.slot} onClick={() => insertRef(r.tag)}>{r.tag} · {stripExt(r.name)}</button>
                  )) : <div className="dd-pop-empty" style={{ padding: '6px 8px' }}>先在资产卡绑定素材</div>}
                </div>
              )}
            </div>
            <button className={'dd-btn' + (locked ? ' active' : '')} onClick={toggleLock}>{locked ? '已锁定' : '锁定提示词'}</button>
            <div className="dd-menu-wrap">
              <button className="dd-btn" onClick={() => setModeMenu(v => !v)}>⚙ {params.mode}</button>
              {modeMenu && (
                <div className="dd-menu">
                  {['精准模式', '快速模式', '创意模式'].map(m => (
                    <button key={m} className={params.mode === m ? 'on' : ''} onClick={() => { updateParam('mode', m); setModeMenu(false) }}>{m}</button>
                  ))}
                </div>
              )}
            </div>
            <button className="dd-btn" disabled={!curShot || !promptDirty} onClick={() => { setPrompt(curShot?.prompt || ''); setSaveSt('saved'); setCnText(curShot?.prompt_cn || ''); toast('已还原为已保存版本') }} title="还原为已保存的提示词">还原</button>
            <button className="dd-btn" onClick={savePromptNow} disabled={!curShot || !promptDirty || saveSt === 'saving'} title={promptDirty ? '立即保存当前提示词（平时会自动保存）' : '当前内容已保存'}>{saveSt === 'saving' ? '保存中…' : '保存'}</button>
            <div className="dd-menu-wrap">
              <button className="dd-btn" disabled={genBusy || !curShot || locked} onClick={() => setFixMenu(v => !v)} title={locked ? '提示词已锁定，请先解除锁定' : '按常用方向重新生成本段提示词'}>修改提示词 ▾</button>
              {fixMenu && (
                <div className="dd-menu">
                  <button onClick={() => genPrompt('让画面更有电影感，强化光影、构图与氛围')}>电影感强化</button>
                  <button onClick={() => genPrompt('在保留关键信息的前提下去掉冗余描述，让提示词更简洁精准')}>精简提示词</button>
                  <button onClick={() => genPrompt('强化运镜与镜头运动描述，明确推拉摇移和节奏')}>强化运镜</button>
                  <button onClick={() => genPrompt('强化人物表情、动作和情绪细节')}>强化人物表演</button>
                </div>
              )}
            </div>
            <span className="dd-status-line">{segmentTitle} · {durSec}s · {vLabel}</span>
          </div>
          )}

          {/* 编辑区 */}
          {!hasPrompt ? (
            <>
              <textarea ref={taRef} className="dd-prompt" value={prompt} onChange={e => { setPrompt(e.target.value); if (lang !== 'en') setLang('en') }}
                disabled={!curShot}
                placeholder={curShot ? '直接在这里写本段的 H3 英文提示词（例如：[Shot 1] At 0.00s, wide shot: …），写完会自动保存；\n也可以点上方「生成本段提示词」，让 AI 按剧本和参考素材来写。' : '当前段还没有对应分镜镜头，请先到「剧本」页解析剧本'} />
              <div className="dd-prompt-foot">
                <span>正文 {prompt.length} 字符</span>
                <span>· 上次投喂稿 {(curShot?.prompt || '').length} 字符</span>
                <span>· 引用素材 {refTags.length} 项</span>
                <span className={'dd-save-st ' + saveSt}>{saveSt === 'saving' ? '保存中…' : saveSt === 'error' ? '保存失败' : '已自动保存'}</span>
              </div>
            </>
          ) : lang === 'en' ? (
            <>
              {viewMode === 'raw' ? (
                <textarea ref={taRef} className="dd-prompt" value={prompt} onChange={e => setPrompt(e.target.value)}
                  disabled={!curShot}
                  placeholder="编辑原始提示词文本（原生标记：<Picture 1> / <Audio 1> / [Shot 1] …）" />
              ) : (
                <div className="dd-prompt-view" role="region" aria-label="提示词彩色视图，点「原文」可编辑">
                  <PromptRichView text={prompt} refs={refTags} assetMap={assetMap}
                    onHoverAsset={setHoverAsset} onLeaveAsset={() => setHoverAsset(null)} />
                </div>
              )}
              <div className="dd-prompt-foot">
                <span>正文 {prompt.length} 字符</span>
                <span>· 上次投喂稿 {(curShot?.prompt || '').length} 字符</span>
                <span>· 引用素材 {refTags.length} 项</span>
                {viewMode === 'visual' ? <span>· 彩色视图（点「原文」可编辑）</span> : null}
                <span className={'dd-save-st ' + saveSt}>{saveSt === 'saving' ? '保存中…' : saveSt === 'error' ? '保存失败' : '已自动保存'}</span>
              </div>
            </>
          ) : (
            <>
              {cnText && viewMode === 'visual' ? (
                <div className="dd-prompt-view" role="region" aria-label="中文对照彩色视图">
                  <PromptRichView text={cnText} refs={refTags} assetMap={assetMap}
                    onHoverAsset={setHoverAsset} onLeaveAsset={() => setHoverAsset(null)} />
                </div>
              ) : (
                <div className="dd-cn-box">
                  {cnText ? <pre className="dd-cn-text">{cnText}</pre> : (
                    <div className="dd-cn-ref">
                      <div className="dd-cn-t">中文对照（生成 / 重新生成 / 修正提示词时会自动同步中文对照）</div>
                      <pre>{(seg && seg.content) || curShot?.description || '（暂无内容）'}</pre>
                      {curShot && curShot.dialogue && <div className="dd-cn-d">台词：{curShot.dialogue}</div>}
                      {curShot && curShot.camera && <div className="dd-cn-d">运镜：{curShot.camera}</div>}
                    </div>
                  )}
                </div>
              )}
              <div className="dd-prompt-foot">
                <span>{cnText ? `中文对照 ${cnText.length} 字符` : '中文对照 · 稿件参考'}</span>
                {cnText && viewMode === 'visual' ? <span>· 彩色视图（点「原文」可看纯文本）</span> : null}
                <span className={'dd-save-st ' + saveSt}>{saveSt === 'saving' ? '保存中…' : saveSt === 'error' ? '保存失败' : '已自动保存'}</span>
              </div>
            </>
          )}

        </section>
      </div>

          {/* 底部参数栏 */}
          <div className="dd-params">
            <div className="dd-param-main">
            <div className="dd-param-row">
              <button className="dd-param-btn" onClick={resetParams} title="恢复当前工作流的默认参数">恢复默认</button>
              <select className="dd-param-sel" value={params.endpoint || 'local'} onChange={e => updateParam('endpoint', e.target.value)} title="本机＝这台机器 ComfyUI；云端＝接口配置里的视频接口">
                <option value="local">本机能力</option>
                <option value="cloud">云端视频接口</option>
              </select>
              <select className="dd-param-sel dd-param-wf" value={params.workflowId || ''} onChange={e => updateParams({ workflowId: e.target.value, unetFile: '', clipFile: '', turboFile: '', extraLora: '', finalScale: '', lowresScale: '', lowresSteps: '', pass2Steps: '', refImageSize: '', loraSets: {} })}
                title={(wfm?.notes || []).join('；') || '选择视频输出工作流；切换后会重置主模型/编码器/LoRA，并按该工作流声明的模式给出模型候选与默认值'}>
                {workflows.map(w => <option key={w.id} value={w.id}>{w.name || w.id}</option>)}
              </select>
              <select className={'dd-param-sel wide ' + (effRecModel ? 'cc-parameter-' + effRecModel.grade : '')} value={params.unetFile || ''}
                onChange={e => updateParam('unetFile', e.target.value)}
                title={selModelOpt ? (selModelOpt.reason || recModel?.reason || '') : ((defaultModelItem?.reason || effRecModel?.reason || (wfm?.notes || []).join('；') || '使用工作流默认主模型；候选来自当前工作流声明的模式'))}>
                <option value="">{defaultModelLabel}</option>
                {modelOpts.filter(it => !it.isDefault).map(it => {
                  const rec = recommend('model', it.name, it, curEnc, cat.gpu, cat.gpuPlan, pixels)
                  const suffix = it.compatible === false ? ' · 不兼容' : (it.tier === 'rec' ? ' · 推荐' : '')
                  return <option key={it.name} value={it.name} className={'cc-parameter-' + rec.grade} title={it.reason || rec.reason}>{fmtOpt(it) + suffix}</option>
                })}
              </select>
              <select className={'dd-param-sel wide ' + (effRecEnc ? 'cc-parameter-' + effRecEnc.grade : '')} value={params.clipFile || ''}
                onChange={e => updateParam('clipFile', e.target.value)}
                title={selEncOpt ? (selEncOpt.reason || recEnc?.reason || '') : ((defaultEncItem?.reason || effRecEnc?.reason || '文本与视觉条件编码器，要和主模型配套；候选来自当前工作流声明的模式'))}>
                <option value="">{defaultEncLabel}</option>
                {encOpts.filter(it => !it.isDefault).map(it => {
                  const rec = recommend('encoder', it.name, it, curModel, cat.gpu, cat.gpuPlan, pixels)
                  const suffix = it.compatible === false ? ' · 不兼容' : (it.tier === 'rec' ? ' · 推荐' : '')
                  return <option key={it.name} value={it.name} className={'cc-parameter-' + rec.grade} title={it.reason || rec.reason}>{fmtOpt(it) + suffix}</option>
                })}
              </select>
              <select className="dd-param-sel" value={params.duration} onChange={e => updateParam('duration', e.target.value)} title="本段目标时长（秒）；不同工作流有各自时长范围">
                {['5', '8', '9', '10', '12', '15'].map(v => <option key={v} value={v}>{v} 秒</option>)}
              </select>
              <select className="dd-param-sel" value={params.ratio} onChange={e => updateParam('ratio', e.target.value)} title="输出画幅比例">
                {['16:9', '9:16', '1:1', '4:3', '3:4'].map(v => <option key={v} value={v}>{v}{v === '16:9' ? ' 横屏' : v === '9:16' ? ' 竖屏' : ''}</option>)}
              </select>
              <select className={'dd-param-sel res-sel' + (curResRow && curResRow.tone ? ' res-risk-' + curResRow.tone : '') + (recRes && String(params.resolution) !== recRes ? ' offrec' : '')} value={String(params.resolution)} onChange={e => updateParam('resolution', e.target.value)}
                title={`${curResRow ? `成片 ${curResRow.fin[0]}×${curResRow.fin[1]} · ${curResRow.finMp.toFixed(2)} MP` : '分辨率'}${resRiskText(curResRow) ? ' · ' + resRiskText(curResRow) : ''}${recRes ? '；按显存稳妥档推荐 ' + recRes + ' MP' : ''}`}>
                {resRows.map(r => {
                  const showLow = resChain && resChain.kind === 'scale'
                  const sz = showLow ? r.low : r.fin
                  const recTag = r.mpText === recRes ? ' · 推荐' : ''
                  const riskTag = resRiskText(r) ? ' · ' + resRiskText(r) : ''
                  return <option key={r.mpText} value={r.mpText} className={'res-opt-' + (r.tone || 'ok')}>{`${sz[0]}×${sz[1]} - ${r.mpText}${recTag}${riskTag}`}</option>
                })}
              </select>
              {resChain ? (
                <select className="dd-param-sel" value={chainSelVal}
                  onChange={e => updateParam(chainKey, e.target.value)}
                  title={resChain.hint || (resChain.kind === 'scale' ? '二采潜空间放大倍率' : '低清一采比例（相对成片）')}>
                  {(resChain.choices || []).map(c => {
                    const v = Array.isArray(c) ? c[0] : c
                    const lb = Array.isArray(c) ? c[1] : ''
                    const sv = typeof v === 'number' ? String(Number(v)) : String(v)
                    const text = resChain.kind === 'scale' ? `${resChain.label || '二采'} ×${sv}` : `${resChain.label || '低清比例'} ${Math.round(Number(v) * 100)}%`
                    return <option key={sv} value={sv}>{lb || text}</option>
                  })}
                </select>
              ) : null}
              <input className={'dd-param-input' + (Number(params.steps) !== recSteps ? ' offrec' : '')} style={{ width: 56 }} value={params.steps}
                onChange={e => updateParam('steps', e.target.value.replace(/[^\d]/g, ''))} placeholder={'推荐 ' + recSteps} title={'采样步数；按当前加速方式推荐 ' + recSteps + ' 步'} />
            </div>
            <div className="dd-param-row second">
              {loraStages.length ? (
                <button className={'dd-param-btn' + (loraOpen ? ' active' : '')} onClick={() => setLoraOpen(true)} title="按工作流的实际采样链选择权重和强度">
                  LoRA 设置 · {loraStages.length}
                </button>
              ) : null}
              <label className="dd-param-check"><input type="checkbox" checked={!!params.upscale} onChange={e => updateParam('upscale', e.target.checked)} /> 成片超分</label>
              <select className="dd-param-sel" disabled={!params.upscale} value={params.upscaleModel || ''} onChange={e => updateParam('upscaleModel', e.target.value)}>
                <option value="">默认 4x-UltraSharp</option>
                {(cat.upscalers || []).map(it => <option key={it.name} value={it.name}>{it.base || it.name}</option>)}
              </select>
              {resExtras.map(ex => {
                const raw = params[ex.param]
                const pick = (raw !== undefined && raw !== '') ? raw : ((ex.value !== undefined && ex.value !== null && ex.value !== '') ? ex.value : ex.default)
                const choices = (ex.choices || []).map(c => {
                  const v = Array.isArray(c) ? c[0] : c
                  const lb = Array.isArray(c) ? c[1] : ''
                  return { v: typeof v === 'number' ? String(Number(v)) : String(v), lb }
                })
                let curV = typeof pick === 'number' ? String(Number(pick)) : String(pick ?? '')
                if (!choices.some(c => c.v === curV)) curV = choices[0]?.v ?? ''
                return (
                  <select key={ex.param} className="dd-param-sel" value={curV} onChange={e => updateParam(ex.param, e.target.value)} title={ex.hint || ex.label || ''}>
                    {choices.map(c => (
                      <option key={c.v} value={c.v}>{c.lb || `${ex.label || ''} ${c.v}`}</option>
                    ))}
                  </select>
                )
              })}
              <button className="dd-param-btn" onClick={applyAllSegments} title="把当前模型/时长/分辨率等参数应用到项目全部段">应用到项目全部段</button>
              <select className="dd-param-sel" value={params.seedMode} onChange={e => {
                const m = e.target.value
                const curSeed = paramsRef.current.seed || String(rollSeed())
                if (m === '随机') updateParams({ seedMode: '随机', seed: curSeed, seedRolled: true })
                else updateParams({ seedMode: '固定', seed: curSeed, seedRolled: false })
              }} title="固定＝同设置复现；随机＝面板显示的就是本次要用的种子，用完自动换下一个">
                <option value="固定">固定</option><option value="随机">随机</option>
              </select>
              <input className="dd-param-input" style={{ width: 98 }} value={params.seed} disabled={params.seedMode === '随机'}
                onChange={e => updateParams({ seed: e.target.value.replace(/[^\d]/g, ''), seedMode: '固定', seedRolled: false })}
                placeholder="种子" title={params.seedMode === '随机' ? '随机：这个数就是下一次生成要用的种子，用完自动换下一个；想复现某次结果，切到「固定」保留它' : '固定种子：其他条件相同时可复现；修改数字会锁定为固定'} />
              <span className="dd-param-note">{catErr ? catErr : (cat.gpu?.available ? '本机显卡已检测' : '无实时显卡：按上次开卡记录估算')}</span>
            </div>
            </div>
            <div className="dd-param-actions">
              <button className="dd-gen-video" disabled={videoBusy || !curShot} onClick={genVideo}
                title={chosenTake ? '按当前配置制作，保留已有版本' : (String(prompt || '').trim() ? '按当前配置生成视频版本，完成后到「选片」采用' : '提交后先自动准备本段提示词，再生成视频；在线接口按实际调用计费')}>
                {videoBusy ? '提交中…' : (!String(prompt || '').trim() ? '准备提示词并生成视频' : (chosenTake ? '更新视频' : '生成视频'))}
              </button>
            </div>
          </div>

      {/* LoRA 设置弹窗（按工作流采样链分组） */}
      {loraOpen && (
        <div className="dd-mask" onClick={() => setLoraOpen(false)}>
          <div className="dd-modal dd-lora-modal" onClick={e => e.stopPropagation()}>
            <div className="dd-modal-head">
              <b>LoRA 设置</b>
              <button className="dd-modal-x" onClick={() => setLoraOpen(false)} title="关闭">×</button>
            </div>
            <div className="dd-lora-help">按当前工作流的实际连接分组。修改后自动保存；支持“不使用”的槽可直接跳过，其余槽把强度设为 0 可关闭作用。</div>
            <div className="dd-lora-body">
              {!loraStages.length ? <div className="dd-pop-empty">该工作流没有可编辑的 LoRA 槽位</div> : loraGroups.map(([g, rows]) => (
                <div className="dd-lora-sec" key={g}>
                  <div className="dd-lora-sec-h">{g}</div>
                  <div className="dd-lora-sec-d">{rows[0]?.description || ''}</div>
                  {rows.map((r, i) => {
                    const curFileRaw = loraSets[r.target] !== undefined ? loraSets[r.target] : (r.none ? 'None' : r.file)
                    const curFile = curFileRaw === 'None' ? 'None' : String(curFileRaw || '')
                    const defFile = r.none ? 'None' : r.file
                    const curStr = loraSets[r.strengthTarget] !== undefined ? loraSets[r.strengthTarget] : (r.strength ?? 1)
                    const changed = String(curFile) !== String(defFile) || (r.strengthTarget && Math.abs(Number(curStr) - Number(r.strength ?? 0)) > 1e-6)
                    const label = (r.nodeTitle && !/^(Lora|LoRA|加载)/.test(r.nodeTitle) ? r.nodeTitle : `LoRA ${i + 1}`) + (r.optional && r.slot ? ` ${r.slot}` : '')
                    const hasDefault = r.file && loraPool.some(l => l.name === r.file)
                    const hasCur = curFile !== 'None' && (loraPool.some(l => l.name === curFile) || curFile === r.file)
                    return (
                      <div className="dd-lora-row" key={r.target}>
                        <span className="dd-lora-row-n" title={`节点 ${r.node} · ${r.target}`}>{label}</span>
                        <select className="dd-lora-f" value={curFile} onChange={e => setLoraVal(r.target, e.target.value, defFile)} title="选择这一条使用的 LoRA 权重文件">
                          {r.optional ? <option value="None">不使用 LoRA</option> : null}
                          {r.file && !hasDefault ? <option value={r.file}>{fmtLoraName(r.file)} · 默认</option> : null}
                          {loraPool.map(l => <option key={l.name} value={l.name}>{fmtLoraName(l.name, l) + (l.name === r.file ? ' · 默认' : '')}</option>)}
                          {!hasCur ? <option value={curFile}>{fmtLoraName(curFile)}</option> : null}
                        </select>
                        {r.strengthTarget ? (
                          <input type="number" className="dd-lora-str" min="0" max="2" step="0.05" value={Number(curStr)}
                            onChange={e => setLoraVal(r.strengthTarget, e.target.value, r.strength)} title="强度（0 可关闭作用；可继续调小/调大）" />
                        ) : null}
                        <button className="dd-lora-reset" onClick={() => resetLoraRow(r)} title="恢复这一条的作者原始文件和强度">默认</button>
                        <span className="dd-lora-changed">{changed ? '已修改' : ''}</span>
                      </div>
                    )
                  })}
                </div>
              ))}
            </div>
            <div className="dd-lora-foot">
              <span>修改后自动保存。关闭窗口不会撤销已保存的设置。</span>
              <button className="dd-btn primary" onClick={() => setLoraOpen(false)}>完成</button>
            </div>
          </div>
        </div>
      )}

      {/* 段管理弹窗（改名 / 移动 / 拆分 / 合并 / 复制 / 删除） */}
      {segManageOpen && seg && (
        <div className="dd-mask" onClick={() => setSegManageOpen(false)}>
          <div className="dd-modal" onClick={e => e.stopPropagation()}>
            <div className="dd-modal-head"><b>段管理 · 第{epInfo.epNo}集 第{segNo}段 · {segmentTitle}</b><button className="dd-modal-x" onClick={() => setSegManageOpen(false)}>×</button></div>
            <div className="dd-add-form">
              <div className="dd-sec-label">重命名</div>
              <div className="dd-inline-row">
                <input className="dd-add-input" value={segRename} maxLength={30} onChange={e => setSegRename(e.target.value)} placeholder="段落标题" />
                <button className="dd-btn primary" onClick={segRenameSave}>保存标题</button>
              </div>
              <div className="dd-sec-label">顺序与复制</div>
              <div className="dd-inline-row">
                <button className="dd-btn" onClick={() => segMove(-1)} title="与上一段交换位置">↑ 上移</button>
                <button className="dd-btn" onClick={() => segMove(1)} title="与下一段交换位置">↓ 下移</button>
                <button className="dd-btn" onClick={segDuplicate} title="复制本段并插在当前段后面（保留参数/资产卡/提示词）">复制本段</button>
              </div>
              <div className="dd-sec-label">拆分与合并</div>
              <div className="dd-inline-row">
                <button className="dd-btn" onClick={openSplit} title="按字符位置把本段拆成两段">拆分本段…</button>
                <button className="dd-btn" onClick={segMergeNext} title="把本段与下一段合并（下一段分镜与视频版本会删除）">合并下一段</button>
              </div>
              <div className="dd-sec-label">危险操作</div>
              <div className="dd-inline-row">
                <button className="dd-btn danger" onClick={segDelete} title="删除本段及其分镜、提示词历史与视频版本">删除本段</button>
                <span className="dd-hint">删除会同时删除本段分镜、提示词历史与视频版本，不可恢复</span>
              </div>
            </div>
            <div className="dd-modal-foot"><button className="dd-btn" onClick={() => setSegManageOpen(false)}>关闭</button></div>
          </div>
        </div>
      )}

      {/* 拆分段落弹窗 */}
      {splitOpen && seg && (
        <div className="dd-mask" onClick={() => setSplitOpen(false)}>
          <div className="dd-modal wide" onClick={e => e.stopPropagation()}>
            <div className="dd-modal-head"><b>拆分段落 · {segmentTitle}</b><button className="dd-modal-x" onClick={() => setSplitOpen(false)}>×</button></div>
            <div className="dd-add-form">
              <div className="dd-hint">把光标放到要拆开的位置后点「按当前光标设拆分点」，或拖动滑块；前半留在本段，后半新建为「{String(segmentTitle).slice(0, 14)}（续）」。</div>
              <textarea ref={splitTaRef} className="dd-add-textarea" style={{ minHeight: 180 }} value={splitText} onChange={e => { setSplitText(e.target.value); setSplitPos(p => Math.max(1, Math.min(Math.max(1, e.target.value.length - 1), p))) }} />
              <div className="dd-inline-row">
                <button className="dd-btn" onClick={() => { const ta = splitTaRef.current; if (ta && typeof ta.selectionStart === 'number') setSplitPos(Math.max(1, Math.min(Math.max(1, (ta.value || '').length - 1), ta.selectionStart))) }}>按当前光标设拆分点</button>
                <input type="range" min={1} max={Math.max(2, (splitText || '').length - 1)} value={Math.max(1, Math.min(Math.max(1, (splitText || '').length - 1), Number(splitPos) || 1))} onChange={e => setSplitPos(Number(e.target.value))} style={{ flex: 1, minWidth: 160 }} />
              </div>
              <div className="dd-stale-bar">拆分点：第 {Math.max(1, Math.min(Math.max(1, (splitText || '').length - 1), Number(splitPos) || 1))} / {(splitText || '').length} 字符</div>
              <div className="dd-split-prev">
                <div><b>前半段（留在本段）</b><pre>{(splitText || '').slice(0, Math.max(1, Math.min(Math.max(1, (splitText || '').length - 1), Number(splitPos) || 1))) || '（空）'}</pre></div>
                <div><b>后半段（新建续段）</b><pre>{(splitText || '').slice(Math.max(1, Math.min(Math.max(1, (splitText || '').length - 1), Number(splitPos) || 1))) || '（空）'}</pre></div>
              </div>
            </div>
            <div className="dd-modal-foot">
              <button className="dd-btn" onClick={() => setSplitOpen(false)}>取消</button>
              <button className="dd-btn primary" onClick={segDoSplit}>确认拆分</button>
            </div>
          </div>
        </div>
      )}

      {/* 编辑本段剧本弹窗 */}
      {segEditOpen && seg && (
        <div className="dd-mask" onClick={() => setSegEditOpen(false)}>
          <div className="dd-modal wide" onClick={e => e.stopPropagation()}>
            <div className="dd-modal-head"><b>编辑本段剧本 · 第{segNo}段</b><button className="dd-modal-x" onClick={() => setSegEditOpen(false)}>×</button></div>
            <div className="dd-add-form">
              <input className="dd-add-input" value={segEditTitle} maxLength={30} onChange={e => setSegEditTitle(e.target.value)} placeholder="段落标题" />
              <textarea className="dd-add-textarea" style={{ minHeight: 200 }} value={segEditContent} onChange={e => setSegEditContent(e.target.value)} placeholder="本段正文…" />
              <div className="dd-hint">保存后本段提示词会标记「待更新」，提示词与已出视频需要重新生成。</div>
            </div>
            <div className="dd-modal-foot">
              <button className="dd-btn" onClick={() => setSegEditOpen(false)}>取消</button>
              <button className="dd-btn primary" onClick={saveSegEdit}>保存本段剧本</button>
            </div>
          </div>
        </div>
      )}

      {/* 资产卡选择弹窗 */}
      <input ref={slotUpRef} type="file" style={{ display: 'none' }}
        accept={(slotUp && slotUp.type === 'aud') ? 'audio/*,.mp3,.wav,.m4a,.flac,.ogg' : ((slotUp && slotUp.type === 'vid') ? 'video/*,.mp4,.mov,.mkv,.webm' : 'image/*,.jpg,.jpeg,.png,.webp,.bmp,.gif')}
        onChange={onSlotUploadFile} />
      {picker && (
        <div className="dd-mask" onClick={() => setPicker(null)}>
          <div className="dd-modal" onClick={e => e.stopPropagation()}>
            <div className="dd-modal-head">
              <b>选择{picker.type === 'img' ? '图片' : picker.type === 'aud' ? '音频' : '视频'}素材</b>
              <button className="dd-modal-x" onClick={() => setPicker(null)}>×</button>
            </div>
            <div className="dd-pick-grid">
              {pickerAssets.map(a => {
                const ready = assetReady(a)
                return (
                  <button key={a.id} className={'dd-pick' + (slots[picker.type][picker.idx] === a.id ? ' on' : '') + (ready ? '' : ' miss')}
                    onClick={() => { setSlot(picker.type, picker.idx, a.id); setPicker(null) }}
                    title={a.name || a.path || a.id}>
                    <span className="dd-pick-th">
                      {picker.type === 'img' && ready && a.url ? <img src={a.url} alt="" /> : <i>{picker.type === 'aud' ? '♪' : picker.type === 'vid' ? '▶' : '▣'}</i>}
                    </span>
                    <span className="dd-pick-name" title={a.name || a.path}>{a.name || a.path || a.id}{ready ? '' : '（未生成）'}</span>
                  </button>
                )
              })}
              {!pickerAssets.length && <div className="dd-pop-empty">还没有这类素材，请先到素材库或「素材」添加</div>}
            </div>
            <div className="dd-modal-foot">
              <button className="dd-btn" onClick={() => startSlotUpload(picker.type, picker.idx)} title="上传新文件到当前槽位并绑定">上传新文件到此槽位</button>
              <button className="dd-btn" onClick={() => { setPicker(null); if (slots[picker.type]?.[picker.idx]) { uiConfirm(`去掉「${(assetMap[slots[picker.type][picker.idx]] || {}).name || '该素材'}」在这一格的引用？\n资产卡和图片都保留。`, '去掉本槽').then(ok => { if (ok) setSlot(picker.type, picker.idx, '') }) } else setSlot(picker.type, picker.idx, '') }}>清空此卡位</button>
              <button className="dd-btn" onClick={() => setPicker(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {/* 编辑资产卡（名称 / 描述 / 出图提示词） */}
      {assetEdit && (
        <div className="dd-mask" onClick={() => setAssetEdit(null)}>
          <div className="dd-modal" onClick={e => e.stopPropagation()}>
            <div className="dd-modal-head"><b>编辑资产卡 · {assetEdit.name || ''}</b><button className="dd-modal-x" onClick={() => setAssetEdit(null)}>×</button></div>
            <div className="dd-adv-grid" style={{ gridTemplateColumns: '1fr' }}>
              <label>名称<input className="dd-input" value={assetEdit.name} maxLength={60} onChange={e => setAssetEdit(v => ({ ...v, name: e.target.value }))} /></label>
              <label>描述<input className="dd-input" value={assetEdit.desc} maxLength={400} onChange={e => setAssetEdit(v => ({ ...v, desc: e.target.value }))} /></label>
              <label>出图提示词<textarea className="dd-input" rows={6} value={assetEdit.prompt} onChange={e => setAssetEdit(v => ({ ...v, prompt: e.target.value }))} /></label>
            </div>
            <div className="dd-modal-foot">
              <button className="dd-btn" onClick={() => setAssetEdit(null)}>取消</button>
              <button className="dd-btn primary" disabled={editBusy} onClick={saveAssetEdit}>{editBusy ? '保存中…' : '保存'}</button>
            </div>
          </div>
        </div>
      )}

      {/* A/B 预设对比弹窗 */}
      {abOpen && (
        <div className="dd-mask" onClick={() => setAbOpen(false)}>
          <div className="dd-modal dd-ab-modal" onClick={e => e.stopPropagation()}>
            <div className="dd-modal-head"><b>A/B 预设对比（试写两版，不保存到本段）</b><button className="dd-modal-x" onClick={() => setAbOpen(false)}>×</button></div>
            <div className="dd-ab-pick">
              <label>方案 A 预设
                <select className="dd-input" value={abA} onChange={e => setAbA(e.target.value)}>
                  <option value="">不启用预设（仅写作规则）</option>
                  {abList.map(p => <option key={p.id} value={p.id}>{p.cat}｜{p.name}</option>)}
                </select>
              </label>
              <label>方案 B 预设
                <select className="dd-input" value={abB} onChange={e => setAbB(e.target.value)}>
                  <option value="">不启用预设（仅写作规则）</option>
                  {abList.map(p => <option key={p.id} value={p.id}>{p.cat}｜{p.name}</option>)}
                </select>
              </label>
              <button className="dd-btn primary" disabled={abBusy} onClick={runAb}>{abBusy ? '生成中…' : '开始对比'}</button>
            </div>
            {abBusy && !abRes && <div className="dd-pop-empty">正在分别生成 A / B 两版提示词…</div>}
            {abRes && (
              <div className="dd-ab-grid">
                {['a', 'b'].map(side => {
                  const r = abRes[side] || {}
                  const issues = r.issues || []
                  return (
                    <div className="dd-ab-col" key={side}>
                      <div className="dd-ab-col-h">
                        <b>方案 {side.toUpperCase()}：{abName(side === 'a' ? abA : abB)}</b>
                        <span className={'dd-q-badge' + ((r.quality != null && r.quality < 70) ? ' warn' : '')}>质量 {r.quality != null ? r.quality : '—'}</span>
                      </div>
                      <div className="dd-ab-issues">
                        {issues.length ? issues.map((x, i) => <span key={i} className={'dd-ab-issue ' + (x.level || 'warn')}>· {x.message}</span>) : <span className="dd-ab-ok">检查通过，无提醒</span>}
                      </div>
                      <pre className="dd-ab-pre">{r.prompt || '（无结果）'}</pre>
                      <button className="dd-btn primary" disabled={!r.prompt} onClick={() => applyAb(side)}>采用方案 {side.toUpperCase()}</button>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 写法 SKILL 弹窗（项目 / 本集 / 本段分层） */}
      {skillOpen && (
        <div className="dd-mask" onClick={() => setSkillOpen(false)}>
          <div className="dd-modal wide" onClick={e => e.stopPropagation()}>
            <div className="dd-modal-head">
              <b>写法 SKILL · {segmentTitle}</b>
              <button className="dd-modal-x" onClick={() => setSkillOpen(false)}>×</button>
            </div>
            <div className="dd-skill-modal-body">
              <SkillPanel pid={pid} scriptId={(cur && cur.id) || (curShot && curShot.script_id) || ''} shotId={curShotId} scope="segment" text={[prompt, (seg && seg.content) || ''].filter(Boolean).join(' ').slice(0, 6000)} showScopeSwitch onSaved={() => { if (reload) reload() }} />
            </div>
          </div>
        </div>
      )}

      {/* 历史版本弹窗 */}
      {histOpen && (
        <div className="dd-mask" onClick={() => setHistOpen(false)}>
          <div className="dd-modal" onClick={e => e.stopPropagation()}>
            <div className="dd-modal-head">
              <b>提示词历史版本 · {segmentTitle}</b>
              <button className="dd-modal-x" onClick={() => setHistOpen(false)}>×</button>
            </div>
            <div className="dd-hist-list">
              {histBusy && <div className="dd-pop-empty">加载中…</div>}
              {!histBusy && !versions.length && <div className="dd-pop-empty">暂无历史版本。保存、生成或恢复前的旧提示词会自动存档（每镜最多保留 30 条）。</div>}
              {versions.map(v => (
                <div key={v.id} className="dd-hist-item">
                  <div className="dd-hist-meta"><span>{fmtTime(v.created_at)}</span><span>{SRC_LABEL[v.source] || v.source || '保存'}</span></div>
                  <pre className="dd-hist-pv">{v.prompt}</pre>
                  <div className="dd-hist-ops">
                    <button className="dd-btn" onClick={() => { setPrompt(v.prompt || ''); setLang('en'); setHistOpen(false); toast('已填入该版本，可继续编辑或点保存') }}>查看/填入</button>
                    <button className="dd-btn primary" onClick={() => restoreVersion(v)}>恢复此版本</button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 分镜预剪弹窗 */}
      {previewOpen && (
        <div className="dd-mask" onClick={() => setPreviewOpen(false)}>
          <div className="dd-modal wide" onClick={e => e.stopPropagation()}>
            <div className="dd-modal-head">
              <b>分镜预剪 · {epLabel}</b>
              <button className="dd-modal-x" onClick={() => setPreviewOpen(false)}>×</button>
            </div>
            <div className="dd-preview-grid">
              {myShots.map((s, i) => {
                const a = s.asset_id ? assetMap[s.asset_id] : null
                const active = curShot && s.id === curShot.id
                return (
                  <button key={s.id} className={'dd-preview-card' + (active ? ' on' : '')} onClick={() => {
                    const g = segList.find(x => x.id === s.segment_id) || segList.find(x => x._shot && x._shot.id === s.id)
                    if (g) setSelId(g.id); else if (segList[i]) setSelId(segList[i].id)
                    setPreviewOpen(false)
                  }}>
                    <span className="dd-preview-th">{a && a.url ? <img src={a.url} alt="" /> : <i>{s.status === 'generating' ? '…' : '▶'}</i>}</span>
                    <span className="dd-preview-t">{String(s.idx || i + 1).padStart(2, '0')} · {s.title || '镜头'}</span>
                    <span className="dd-preview-m">{s.duration || durSec}s · {STATUS_LABEL[s.status] || '待生成'}</span>
                  </button>
                )
              })}
              {!myShots.length && <div className="dd-pop-empty">本集还没有分镜</div>}
            </div>
          </div>
        </div>
      )}

      {/* 准备检查弹窗 */}
      {prepareOpen && (
        <div className="dd-mask" onClick={() => setPrepareOpen(false)}>
          <div className="dd-modal" onClick={e => e.stopPropagation()}>
            <div className="dd-modal-head">
              <b>准备检查 · {segmentTitle}</b>
              <button className="dd-modal-x" onClick={() => setPrepareOpen(false)}>×</button>
            </div>
            <div className="dd-prep-list">
              {prepareBusy && <div className="dd-pop-empty">正在检查…</div>}
              {!prepareBusy && !prepareIssues.length && <div className="dd-pop-empty">检查通过：可以出片。</div>}
              {!prepareBusy && prepareIssues.map((it, i) => (
                <div key={i} className={'dd-prep-item lv-' + (it.level || 'warn')}>
                  <span>{it.level === 'error' ? '⛔' : it.level === 'info' ? 'ℹ' : '⚠'}</span>{it.message}
                </div>
              ))}
              {!prepareBusy && chosenTake && <div className="dd-prep-item lv-info">已采用视频：第 {chosenTake.number} 版（{chosenTake.seed || ''}）</div>}
            </div>
            <div className="dd-modal-foot">
              <button className="dd-btn" onClick={openPrepare}>重新检查</button>
              <button className="dd-btn" onClick={() => { setPrepareOpen(false); setTakeOpen(true); loadTakes() }}>打开选片</button>
              <button className="dd-btn primary" onClick={() => setPrepareOpen(false)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {/* 选片弹窗 */}
      {takeOpen && curShot && (
        <TakeCompareModal shotId={curShot.id} title={segmentTitle} prompt={prompt} params={paramsRef.current} pid={pid}
          onClose={() => setTakeOpen(false)} onChanged={() => { loadTakes(); if (reload) reload() }}
          onNextPending={nextPendingRow ? () => { keepTakeRef.current = true; setSelId(nextPendingRow.id) } : null} />
      )}

      {/* 镜头切点列表（只读：解析当前提示词中的 [Shot N] At MM:SS.mmm） */}
      {cutOpen && (
        <div className="dd-mask" onClick={() => setCutOpen(false)}>
          <div className="dd-modal wide dd-cutmodal" onClick={e => e.stopPropagation()}>
            <div className="dd-modal-head">
              <b>镜头切点列表 · {segmentTitle}</b>
              <button className="dd-modal-x" onClick={() => setCutOpen(false)}>×</button>
            </div>
            {!cutPoints.length ? (
              <div className="dd-cut-empty">当前提示词中没有找到切点标记（如 <code>[Shot 1] At 00:00.000</code>）。生成 H3 提示词后这里会自动列出各镜头切点。</div>
            ) : (
              <>
                <div className="dd-cut-sum">
                  <span className="dd-chip">切点 {cutPoints.length} 个</span>
                  {cutPoints.some(x => x.t != null) && <span className="dd-chip">首切点 {_fmtCutT(cutPoints.find(x => x.t != null).t)}</span>}
                  {cutPoints.some(x => x.t != null) && <span className="dd-chip">最后切点 {_fmtCutT([...cutPoints].reverse().find(x => x.t != null).t)}</span>}
                  <button className="dd-btn" onClick={() => { const s = cutPoints.map(x => (x.t != null ? _fmtCutSec(x.t) : '—')).join(', '); try { navigator.clipboard.writeText(s).then(() => toast('已复制切点时间'), () => toast('复制失败')) } catch (e) { toast('复制失败') } }}>复制全部时间</button>
                </div>
                <div className="dd-cut-list">
                  {cutPoints.map((p, i) => (
                    <div className="dd-cut-row" key={i}>
                      <span className="dd-cut-no">镜头 {p.n}</span>
                      <span className="dd-cut-t">{p.t != null ? _fmtCutT(p.t) : '—'}</span>
                      <span className="dd-cut-desc" title={p.desc}>{p.desc}</span>
                      {curShot && <button className="dd-btn dd-cut-patch" disabled={p.t == null} onClick={() => openPatch(p)} title={p.t == null ? '该镜头没有时间码，无法局部补拍' : '局部补拍：重生成该时间段并拼回原片'}>{p.t == null ? '无时间码' : '补拍此镜'}</button>}
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* 关键帧 / 起始图管理 */}
      {kfOpen && curShot && (
        <div className="dd-mask" onClick={() => { if (!kfBusy) setKfOpen(false) }}>
          <div className="dd-modal wide dd-kfmodal" onClick={e => e.stopPropagation()}>
            <div className="dd-modal-head">
              <b>关键帧 / 起始图 · {segmentTitle}</b>
              <button className="dd-modal-x" onClick={() => { if (!kfBusy) setKfOpen(false) }}>×</button>
            </div>
            <div className="dd-kf-pick">
              <div className="dd-kf-row">
                <label>候选版本</label>
                <select value={kfTakeId} onChange={e => { setKfTakeId(e.target.value); setKfKey(k => k + 1) }}>
                  {(takes.items || []).filter(t => t.status === 'done').map(t => <option key={t.id} value={t.id}>{`第 ${t.number} 版${t.chosen ? ' · 已采用' : ''}${t.source === 'patch' ? ' · 局部补拍' : ''}`}</option>)}
                  {!(takes.items || []).some(t => t.status === 'done') && <option value="">（暂无已完成版本）</option>}
                </select>
              </div>
              <div className="dd-kf-row">
                <label>时间点（秒）</label>
                <input type="number" step="0.1" min="0" value={kfT} onChange={e => { setKfT(e.target.value); setKfKey(k => k + 1) }} style={{ width: 92 }} />
                <button className="dd-btn" onClick={() => { setKfT('0.1'); setKfKey(k => k + 1) }}>取首帧 0.1s</button>
                <button className="dd-btn" onClick={() => { setKfT('1.0'); setKfKey(k => k + 1) }}>1.0s</button>
                <button className="dd-btn primary" disabled={!!kfBusy || !kfTakeId} onClick={saveKeyframe}>{kfBusy === 'save' ? '保存中…' : '保存为关键帧并设为起始图'}</button>
              </div>
              <div className="dd-kf-preview">
                {kfTakeId ? <img src={`/api/shots/${encodeURIComponent(curShot.id)}/thumb?take_id=${encodeURIComponent(kfTakeId)}&t=${encodeURIComponent(kfT || 0)}&k=${kfKey}`} alt="关键帧预览" /> : <span className="dd-kf-empty">本段还没有已完成的成片版本，先到「试拍与补拍」生成视频</span>}
              </div>
            </div>
            <div className="dd-kf-list">
              {!kfList.length && <div className="dd-kf-empty">还没有保存的关键帧。选好候选版本与时间点后点「保存为关键帧并设为起始图」。</div>}
              {kfList.map(k => (
                <div className={'dd-kf-item' + (k.active ? ' on' : '')} key={k.id}>
                  <img src={k.url} alt="" />
                  <div className="dd-kf-info">
                    <b>{Number(k.t || 0).toFixed(2)}s{k.take_number ? ` · 第 ${k.take_number} 版` : ''}</b>
                    <span>{k.active ? '当前起始图（资产卡图 1）' : '未启用'}</span>
                  </div>
                  <div className="dd-kf-ops">
                    {!k.active && <button className="dd-btn" disabled={!!kfBusy} onClick={() => activateKeyframe(k)}>{kfBusy === 'act:' + k.id ? '启用中…' : '设为起始图'}</button>}
                    <button className="dd-btn danger" disabled={!!kfBusy} onClick={() => removeKeyframe(k)}>{kfBusy === 'del:' + k.id ? '删除中…' : '删除'}</button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 局部补拍 */}
      {patch && (
        <div className="dd-mask" onClick={() => { if (!patchBusy) setPatch(null) }}>
          <div className="dd-modal wide dd-patchmodal" onClick={e => e.stopPropagation()}>
            <div className="dd-modal-head">
              <b>局部补拍 · 镜头 {patch.shotNo} · {segmentTitle}</b>
              <button className="dd-modal-x" onClick={() => { if (!patchBusy) setPatch(null) }}>×</button>
            </div>
            <div className="dd-patch-body">
              <div className="dd-kf-row">
                <label>基准成片</label>
                <select value={patch.baseTakeId} onChange={e => setPatch(p => ({ ...p, baseTakeId: e.target.value }))}>
                  {(takes.items || []).filter(t => t.status === 'done').map(t => <option key={t.id} value={t.id}>{`第 ${t.number} 版${t.chosen ? ' · 已采用' : ''}${t.duration ? ' · ' + Number(t.duration).toFixed(1) + 's' : ''}`}</option>)}
                </select>
              </div>
              <div className="dd-kf-row">
                <label>替换时间范围（秒）</label>
                <input type="number" step="0.1" min="0" value={patch.start} onChange={e => setPatch(p => ({ ...p, start: e.target.value }))} style={{ width: 92 }} />
                <span>→</span>
                <input type="number" step="0.1" min="0" value={patch.end} onChange={e => setPatch(p => ({ ...p, end: e.target.value }))} style={{ width: 92 }} />
                <span className="hint">用新生成片段替换原片的这段时间（时长 {Math.max(0, Number(patch.end) - Number(patch.start)).toFixed(2)}s；短于工作流最短时长会自动生成更长片段再裁剪）</span>
              </div>
              <div className="dd-fld">
                <label>补拍提示词（默认取该镜头对应片段，可继续修改）</label>
                <textarea rows={6} value={patch.prompt} onChange={e => setPatch(p => ({ ...p, prompt: e.target.value }))} />
              </div>
              {(patch.status === 'pending' || patch.status === 'running' || patch.status === 'submitting') && (
                <div className="dd-patch-st"><span className="dd-cut-spin" /> {patch.status === 'running' ? '正在生成补拍片段…' : (patch.status === 'submitting' ? '正在提交…' : '已排队…')}（完成后自动拼回原片生成新候选版本）</div>
              )}
              {patch.status === 'done' && <div className="dd-patch-st ok">● 局部补拍完成，已新增候选版本（可在「选片对比」查看 / 采用）</div>}
              {patch.error && <div className="dd-patch-st bad">● 失败：{patch.error}</div>}
            </div>
            <div className="dd-modal-foot">
              <button className="dd-btn" disabled={patchBusy} onClick={() => setPatch(null)}>{patch.status === 'done' ? '关闭' : '取消'}</button>
              <button className="dd-btn primary" disabled={patchBusy || !patch.baseTakeId} onClick={submitPatch}>{patchBusy ? '补拍中…' : (patch.status === 'done' ? '再次补拍' : '开始补拍')}</button>
            </div>
          </div>
        </div>
      )}

      {/* 加段弹窗 */}
      {addOpen && (
        <div className="dd-mask" onClick={() => { if (!addBusy) setAddOpen(false) }}>
          <div className="dd-modal" onClick={e => e.stopPropagation()}>
            <div className="dd-modal-head">
              <b>加段 · {epLabel}</b>
              <button className="dd-modal-x" onClick={() => { if (!addBusy) setAddOpen(false) }}>×</button>
            </div>
            <div className="dd-add-form">
              <input className="dd-add-input" placeholder={'段落标题（默认：片段 ' + (segList.length + 1) + '）'} value={newSeg.title} onChange={e => setNewSeg(s => ({ ...s, title: e.target.value }))} />
              <textarea className="dd-add-textarea" placeholder="本段剧情 / 镜头内容…" value={newSeg.content} onChange={e => setNewSeg(s => ({ ...s, content: e.target.value }))} />
              {seg && !seg._shot && (
                <label className="dd-add-insert">
                  <input type="checkbox" checked={insertAfter} onChange={e => setInsertAfter(e.target.checked)} /> 插入到当前段「{segmentTitle}」之后（不勾选则加到本集末尾）
                </label>
              )}
              <div className="dd-add-tip">{insertAfter && seg && !seg._shot ? '插入后会自动在当前段之后创建一个对应分镜镜头，后续段序号依次后移。' : '新增后会自动在本集末尾创建一个对应分镜镜头，可继续生成提示词。'}</div>
            </div>
            <div className="dd-modal-foot">
              <button className="dd-btn" disabled={addBusy} onClick={() => setAddOpen(false)}>取消</button>
              <button className="dd-btn primary" disabled={addBusy} onClick={addSegment}>{addBusy ? '新增中…' : '确认新增'}</button>
            </div>
          </div>
        </div>
      )}

      {/* 本集提示词体检（只读） */}
      {checkAllOpen && (
        <div className="dd-mask" onClick={() => setCheckAllOpen(false)}>
          <div className="dd-modal wide dd-checkmodal" onClick={e => e.stopPropagation()}>
            <div className="dd-modal-head">
              <b>本集提示词体检 · {epLabel}</b>
              <button className="dd-modal-x" onClick={() => setCheckAllOpen(false)}>×</button>
            </div>
            <div className="dd-check-sum">
              <span className="dd-chip">段落 {epRows.length}</span>
              <span className={'dd-chip' + (epStats.err ? ' bad' : ' ok')}>错误 {epStats.err}</span>
              <span className={'dd-chip' + (epStats.warn ? ' run' : ' ok')}>提醒 {epStats.warn}</span>
              <span className="dd-chip">提示 {epStats.info}</span>
              <span className={'dd-chip' + (epStats.noPrompt ? ' bad' : ' ok')}>缺提示词 {epStats.noPrompt}</span>
              <span className={'dd-chip' + (epStats.pending ? ' run' : ' ok')}>待审核 {epStats.pending}</span>
              <span className="dd-chip">已通过 {epStats.accepted}</span>
              <span className="dd-chip">已锁稿 {epStats.locked}</span>
              <span className="dd-readonly">只读体检 · 不改任何数据</span>
            </div>
            <div className="dd-check-list">
              {epRows.map(r => {
                const lv = r.issues.some(x => x.level === 'error') ? 'error' : r.issues.some(x => x.level === 'warn') ? 'warn' : r.issues.length ? 'info' : 'ok'
                return (
                  <button key={r.id} className={'dd-check-row' + (lv === 'ok' ? ' ok' : '')} onClick={() => { setSelId(r.id); setCheckAllOpen(false) }}>
                    <span className="dd-check-no">{String(r.idx).padStart(2, '0')}</span>
                    <span className="dd-check-title" title={r.title}>{r.title}</span>
                    <span className="dd-check-flags">
                      {!r.prompt.trim() ? <i className="f bad">缺提示词</i> : <i className="f">提示词 {r.prompt.length}</i>}
                      {r.locked && <i className="f">{r.params.lockedPrompt && r.params.lockedPrompt !== r.prompt ? '锁稿已变更' : '已锁稿'}</i>}
                      {r.review === 'accepted' && <i className="f ok">已通过</i>}
                    </span>
                    <span className="dd-check-msgs">
                      {r.issues.length
                        ? r.issues.map((x, i) => <span key={i} className={'dd-issue lv-' + x.level}>{x.message}</span>)
                        : <span className="dd-issue lv-ok">通过</span>}
                    </span>
                  </button>
                )
              })}
              {!epRows.length && <div className="dd-pop-empty">当前集还没有段落</div>}
            </div>
            <div className="dd-modal-foot">
              <button className="dd-btn" onClick={() => { setCheckAllOpen(false); setMatrixFilter('all'); setMatrixOpen(true) }}>分镜总览矩阵</button>
              <button className="dd-btn" onClick={() => exportEpisode('json')}>导出 JSON</button>
              <button className="dd-btn primary" onClick={() => exportEpisode('txt')}>导出 TXT</button>
              <button className="dd-btn" onClick={() => setCheckAllOpen(false)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {/* 分镜总览矩阵（只读，点行跳转） */}
      {matrixOpen && (
        <div className="dd-mask" onClick={() => setMatrixOpen(false)}>
          <div className="dd-modal wide dd-matrixmodal" onClick={e => e.stopPropagation()}>
            <div className="dd-modal-head">
              <b>分镜总览矩阵 · {epLabel}</b>
              <button className="dd-modal-x" onClick={() => setMatrixOpen(false)}>×</button>
            </div>
            <div className="dd-check-sum">
              <span className="dd-chip">段落 {epRows.length}</span>
              <span className="dd-chip ok">已通过 {epStats.accepted}</span>
              <span className="dd-chip run">待审核 {epStats.pending}</span>
              <span className="dd-chip">缺提示词 {epStats.noPrompt}</span>
              {epStats.promptStale ? <span className="dd-chip warn">提示词待更新 {epStats.promptStale}</span> : null}
              {epStats.videoStale ? <span className="dd-chip warn">成片需更新 {epStats.videoStale}</span> : null}
              {epStats.archiveReview ? <span className="dd-chip warn">档案待复核 {epStats.archiveReview}</span> : null}
              <span className="dd-chip">已锁稿 {epStats.locked}</span>
              <span className="dd-chip">有采用版本 {epStats.withChosen}</span>
              <span className="dd-readonly">点行跳转 · 支持筛选与批量重生成</span>
            </div>
            <div className="dd-matrix-filters">
              {MATRIX_FILTERS.map(([k, lb]) => (
                <button key={k} className={'dd-filter' + (matrixFilter === k ? ' on' : '')} onClick={() => setMatrixFilter(k)}>
                  {lb}{k === 'missing' ? ' ' + epStats.noPrompt : k === 'stale' ? ' ' + epStats.promptStale : k === 'video' ? ' ' + epStats.videoStale : k === 'archive' ? ' ' + epStats.archiveReview : ''}
                </button>
              ))}
              <span className="dd-readonly">显示 {matrixRows.length} / {epRows.length}</span>
              <span className="dd-grow" />
              <button className="dd-btn" disabled={!!batchBusy || !matrixPromptTargets.length} onClick={matrixBatchPrompt}
                title="对当前筛选里缺提示词 / 提示词待更新且未锁稿的段提交批量生成（在线模型会计费）">
                {batchBusy === 'p' ? '提交中…' : `批量生成提示词${matrixPromptTargets.length ? '（' + matrixPromptTargets.length + '）' : ''}`}
              </button>
              <button className="dd-btn" disabled={!!batchBusy || !matrixVideoTargets.length} onClick={matrixBatchVideo}
                title="对当前筛选里「成片需更新」且有提示词的段提交重新出片（保留原采用版本；一次最多 12 段）">
                {batchBusy === 'v' ? '提交中…' : `批量重新出片${matrixVideoTargets.length ? '（' + matrixVideoTargets.length + '）' : ''}`}
              </button>
            </div>
            <div className="dd-matrix">
              <div className="dd-matrix-head">
                <span>段</span><span>标题</span><span>时长</span><span>提示词</span><span>资产 图/音/视</span><span>审核</span><span>版本</span><span>状态</span><span>体检</span>
              </div>
              {matrixRows.map(r => {
                const lv = r.issues.some(x => x.level === 'error') ? 'error' : r.issues.some(x => x.level === 'warn') ? 'warn' : r.issues.length ? 'info' : 'ok'
                return (
                  <button key={r.id} className={'dd-matrix-row' + (seg && r.id === seg.id ? ' on' : '')} onClick={() => { setSelId(r.id); setMatrixOpen(false) }}
                    title={[r.promptStale ? '提示词待更新：' + r.promptStale : '', r.videoStale ? '成片需更新：' + r.videoStale : '', r.archiveReview ? '档案待复核' : ''].filter(Boolean).join('\n') || undefined}>
                    <span className="dd-matrix-no">{String(r.idx).padStart(2, '0')}</span>
                    <span className="dd-matrix-title" title={r.title || ''}>{r.title}</span>
                    <span>{r.duration ? r.duration + 's' : '—'}</span>
                    <span>{r.prompt ? r.prompt.length + '字' + (r.locked ? '·锁' : '') + (r.promptStale ? '·待更' : '') : '缺'}</span>
                    <span>{r.imgN}/{r.audN}/{r.vidN}</span>
                    <span className={'dd-matrix-rv ' + (r.review === 'accepted' ? 'ok' : 'wa')}>{r.review === 'accepted' ? '已通过' : '待审核'}</span>
                    <span>{r.hasChosen ? '已采用' : '—'}</span>
                    <span className={r.videoStale ? 'dd-stale' : ''}>{r.archiveReview ? '档案·' : ''}{r.videoStale ? '成片待更' : (r.hasChosen ? '已出片' : (STATUS_LABEL[r.status] || '待生成'))}</span>
                    <span className={'dd-matrix-lv lv-' + lv}>{lv === 'ok' ? '通过' : (lv === 'error' ? '错误' : lv === 'warn' ? '提醒' : '提示') + ' ' + r.issues.length}</span>
                  </button>
                )
              })}
              {!matrixRows.length && <div className="dd-pop-empty">{epRows.length ? '当前筛选没有匹配的段落' : '当前集还没有段落'}</div>}
            </div>
            <div className="dd-modal-foot">
              <button className="dd-btn" onClick={() => { setMatrixOpen(false); setCheckAllOpen(true) }}>提示词体检</button>
              <button className="dd-btn" onClick={() => exportEpisode('json')}>导出 JSON</button>
              <button className="dd-btn primary" onClick={() => exportEpisode('txt')}>导出 TXT</button>
              <button className="dd-btn" onClick={() => setMatrixOpen(false)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {/* 资产图片悬停放大预览（鼠标移开即隐藏，参考 CineCore manualImageHover） */}
      {hoverAsset && (() => {
        const r = hoverAsset.rect || { right: 0, left: 0, top: 80 }
        const vw = typeof window !== 'undefined' ? window.innerWidth : 1440
        const vh = typeof window !== 'undefined' ? window.innerHeight : 900
        const w = Math.max(240, Math.min(520, Math.round(vw * 0.4)))
        const left = (r.right + 12 + w <= vw - 8) ? Math.round(r.right + 12) : Math.max(8, Math.round(r.left - 12 - w))
        const top = Math.max(8, Math.min(Math.round(r.top - 8), Math.max(8, vh - 360)))
        return (
          <figure className="dd-hover-preview" style={{ left, top, width: w }}>
            <img src={hoverAsset.url} alt={hoverAsset.name || ''} />
            {hoverAsset.name && <figcaption>{hoverAsset.name}</figcaption>}
          </figure>
        )
      })()}

      {/* 查看本段出片设置 */}
      {outSetOpen && (
        <div className="dd-mask" onClick={() => setOutSetOpen(false)}>
          <div className="dd-modal" onClick={e => e.stopPropagation()}>
            <div className="dd-modal-head">
              <b>本段出片设置 · 第{epInfo.epNo}集 · 第{segNo}段 · {segmentTitle}</b>
              <button className="dd-modal-x" onClick={() => setOutSetOpen(false)}>×</button>
            </div>
            <div className="dd-set-grid">
              <div><i>工作流</i><span>{wfCur?.name || params.workflowId || '—'}</span></div>
              <div><i>主模型</i><span>{params.unetFile || defaultModelLabel}</span></div>
              <div><i>编码器</i><span>{params.clipFile || defaultEncLabel}</span></div>
              <div><i>画幅 / 分辨率</i><span>{params.ratio} · {curResRow ? `${curResRow.fin[0]}×${curResRow.fin[1]}（${curResRow.mpText} MP）` : params.resolution}</span></div>
              <div><i>时长 / 方式</i><span>{params.duration}s · {params.durationMode || '自动'}{params.durationMode === '固定' ? '（不按剧本重算）' : '（按剧本内容重算）'}</span></div>
              <div><i>步数</i><span>{params.steps}</span></div>
              <div><i>成片超分</i><span>{params.upscale ? (params.upscaleModel || '4x-UltraSharp') : '关闭'}</span></div>
              <div><i>LoRA 槽</i><span>{loraStages.length ? `${loraStages.length} 组（可在弹窗里逐槽调整）` : '该工作流无 LoRA 槽'}</span></div>
              <div><i>种子</i><span>{params.seedMode} · {params.seed || '—'}{params.seedMode === '随机' ? '（用完自动换下一个）' : ''}</span></div>
              <div><i>动作强度</i><span>{(ACTION_CHOICES.find(x => x[0] === (params.actionChoice || 'auto')) || ACTION_CHOICES[0])[1]}</span></div>
              <div><i>衔接方式</i><span>{(SEAM_MODES.find(x => x[0] === (params.seamMode || '')) || SEAM_MODES[0])[1]}（导演台内记录）</span></div>
              <div><i>画风范围 / 风格锚</i><span>{styleScope === 'EP' ? '跟随 EP / 场景 / 项目' : styleScope === 'SCN' ? '跟随场景' : '跟随项目'}{params.styleAnchor ? ' · 锚：' + params.styleAnchor : ''}</span></div>
              <div><i>资产卡</i><span>{slotCount} 项（图 {slots.img.filter(Boolean).length} / 音 {slots.aud.filter(Boolean).length} / 视 {slots.vid.filter(Boolean).length}）</span></div>
              <div><i>提示词</i><span>{promptStats.chars} 字符 · {locked ? (lockStale ? '锁稿已变更' : '已锁稿') : '未锁稿'} · 引用 {promptStats.usedRefs}/{refTags.length}</span></div>
              <div><i>审核</i><span>{reviewState === 'accepted' ? '已通过本段' : '待审核'}</span></div>
              <div><i>出片版本</i><span>{takes.items.length} 版{chosenTake ? ` · 已采用第 ${chosenTake.number} 版` : ' · 还没有采用'}</span></div>
              <div><i>显卡依据</i><span title="当前显存推荐依据">{gpuLabel}</span></div>
            </div>
            {reminders.length ? (
              <div className="dd-set-issues">
                <div className="dd-pop-t">本段提醒（{reminders.length}）</div>
                {reminders.slice(0, 8).map((r, i) => <div key={i} className={'dd-rem-item lv-' + (r.level || 'warn')}>· {r.message}</div>)}
              </div>
            ) : null}
            <div className="dd-modal-foot">
              <button className="dd-btn" onClick={() => { setOutSetOpen(false); setAdvOpen(true) }}>高级参数</button>
              {loraStages.length ? <button className="dd-btn" onClick={() => { setOutSetOpen(false); setLoraOpen(true) }}>LoRA 设置 · {loraStages.length}</button> : null}
              <button className="dd-btn" onClick={() => setOutSetOpen(false)}>关闭</button>
              <button className="dd-btn primary" onClick={() => { markReview('accepted'); setOutSetOpen(false) }} disabled={reviewState === 'accepted'}>通过本段</button>
            </div>
          </div>
        </div>
      )}

      {/* 高级参数对话框 */}
      {advOpen && (
        <div className="dd-mask" onClick={() => setAdvOpen(false)}>
          <div className="dd-modal" onClick={e => e.stopPropagation()}>
            <div className="dd-modal-head">
              <b>高级参数 · 第{epInfo.epNo}集 · 第{segNo}段 · {segmentTitle}</b>
              <button className="dd-modal-x" onClick={() => setAdvOpen(false)}>×</button>
            </div>
            <div className="dd-adv-grid">
              <label>规划方式<select value={params.planMode} onChange={e => updateParam('planMode', e.target.value)}><option>按段自动判断</option><option>按镜手动拆分</option><option>整集合成</option></select></label>
              <label>段位置<select value={params.segMode} onChange={e => updateParam('segMode', e.target.value)}><option>首段</option><option>尾段</option><option>中段</option></select></label>
              <label>生成模式<select value={params.mode} onChange={e => updateParam('mode', e.target.value)}><option>精准模式</option><option>快速模式</option><option>创意模式</option></select></label>
              <label>出口<select value={params.endpoint || 'local'} onChange={e => updateParam('endpoint', e.target.value)}><option value="local">本机</option><option value="cloud">云端</option></select></label>
              <label>动作强度<select value={params.actionChoice || 'auto'} onChange={e => updateParam('actionChoice', e.target.value)}>{ACTION_CHOICES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
              <label>衔接方式<select value={params.seamMode || ''} onChange={e => updateParam('seamMode', e.target.value)}>{SEAM_MODES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
              <label>时长方式<select value={params.durationMode || '自动'} onChange={e => updateParam('durationMode', e.target.value)}><option>自动</option><option>固定</option></select></label>
              <label>画风范围<select value={styleScope} onChange={e => { setStyleScope(e.target.value); try { localStorage.setItem('aistudio_dd_scope', e.target.value) } catch (err) {} }}><option value="EP">跟随 EP / 场景 / 项目</option><option value="SCN">跟随场景</option><option value="PRJ">跟随项目</option></select></label>
              <label>种子模式<select value={params.seedMode} onChange={e => {
                const m = e.target.value
                const curSeed = paramsRef.current.seed || String(rollSeed())
                if (m === '随机') updateParams({ seedMode: '随机', seed: curSeed, seedRolled: true })
                else updateParams({ seedMode: '固定', seed: curSeed, seedRolled: false })
              }}><option value="固定">固定</option><option value="随机">随机</option></select></label>
              <label>成片超分<select value={params.upscale ? 'on' : 'off'} onChange={e => updateParam('upscale', e.target.value === 'on')}><option value="off">关闭</option><option value="on">开启</option></select></label>
            </div>
            <div className="dd-adv-note">高级参数只写入本段 shots.params：衔接方式只做导演台内记录，不改镜头衔接表；画风范围与风格锚只随提示词投喂；模型、工作流、分辨率、LoRA 仍用下方参数栏与 LoRA 设置。</div>
            <div className="dd-modal-foot">
              <button className="dd-btn" onClick={inheritPrev}>继承上一段</button>
              <button className="dd-btn" onClick={() => setAdvOpen(false)}>关闭</button>
              <button className="dd-btn primary" onClick={() => setAdvOpen(false)}>完成</button>
            </div>
          </div>
        </div>
      )}
      <DeliveryCenter pid={pid} scriptId={(curShot && curShot.script_id) || ''} open={dcOpen} onClose={() => setDcOpen(false)} onChanged={() => { if (reload) reload() }} />
    </div>
  )
}

function SlotCard({ type, idx, label, asset, onClick, onClear, onClearImage, onUpload, onEdit, onHover, isTarget, onDragStart, onDragEnd, onDragOver, onDrop }) {
  const [menu, setMenu] = useState(null)
  const hasUrl = !!(asset && asset.url)
  const kind = String((asset && asset.kind) || '').toUpperCase()
  const isCardImg = type === 'img' && !!asset && !['AUD', 'SND', 'VID'].includes(kind)
  const openMenu = (e) => {
    const r = e.currentTarget.getBoundingClientRect()
    const vw = (typeof window !== 'undefined' && window.innerWidth) || 1440
    setMenu({ left: Math.max(8, Math.min(r.right - 204, vw - 212)), top: r.bottom + 6 })
  }
  const askClearSlot = async () => {
    setMenu(null)
    const ok = await uiConfirm(`去掉「${(asset && asset.name) || ''}」在这一格的引用？\n资产卡和图片都保留。`, '去掉本槽')
    if (ok && onClear) onClear()
  }
  const askClearImage = async () => {
    setMenu(null)
    const ok = await uiConfirm(`清空「${(asset && asset.name) || ''}」这张卡的图片？\n卡片和描述保留，之后可重新生成或上传；用到它的段会显示缺卡。`, '清空图片')
    if (ok && onClearImage) onClearImage()
  }
  return (
    <div className={'dd-card has' + (isTarget ? ' is-drop-target' : '')} onClick={onClick} title={`${(asset && asset.name) || ''}（点击更换；按住拖到同类槽位：空槽＝移动，有素材＝互换）`}
      draggable
      onDragStart={e => { if (e.target && e.target.closest && e.target.closest('button')) { e.preventDefault(); return } if (onDragStart) onDragStart(e) }}
      onDragEnd={() => onDragEnd && onDragEnd()}
      onDragOver={e => onDragOver && onDragOver(e)}
      onDrop={e => onDrop && onDrop(e)}
      onMouseEnter={e => { if (type === 'img' && hasUrl && onHover) onHover(asset, e.currentTarget.getBoundingClientRect()) }}
      onMouseLeave={() => { if (onHover) onHover(null) }}>
      <div className="dd-card-thumb">
        {type === 'img' && hasUrl
          ? <img src={asset.url} alt="" draggable={false} />
          : (type === 'vid' && hasUrl ? <video src={asset.url} muted preload="metadata" /> : <span className="dd-card-slot-ic">{type === 'aud' ? '♫' : '▶'}</span>)}
        <div className="dd-card-cap"><b>{label}</b><span title={(asset && asset.name) || ''}>{stripExt((asset && asset.name) || '') || label}</span></div>
      </div>
      <div className="dd-card-actions">
        <button onClick={e => { e.stopPropagation(); if (onClick) onClick() }} title="换成素材库里的另一个素材">替换</button>
        {onUpload ? <button onClick={e => { e.stopPropagation(); onUpload() }} title="上传新文件放进这个槽位">上传</button> : null}
        {type === 'img' && onEdit ? <button onClick={e => { e.stopPropagation(); onEdit() }} title="编辑资产卡名称 / 描述 / 出图提示词">提示词</button> : null}
      </div>
      <button className="dd-card-x" title={isCardImg ? '去掉本槽 / 清空资产卡图片' : '移除本槽引用'}
        onClick={e => { e.stopPropagation(); if (onHover) onHover(null); if (isCardImg) openMenu(e); else if (onClear) onClear() }}>×</button>
      {menu && (
        <>
          <div className="dd-card-delmask" onClick={e => { e.stopPropagation(); setMenu(null) }} />
          <div className="dd-card-delmenu" style={{ left: menu.left, top: menu.top }} onClick={e => e.stopPropagation()}>
            <button onClick={askClearSlot}>去掉本槽<em>只解除这一格的引用，资产卡和图片都保留</em></button>
            <button className="danger" onClick={askClearImage}>清空资产卡图片<em>卡片和描述保留，之后可重新生成或上传</em></button>
          </div>
        </>
      )}
    </div>
  )
}

function MissingSlotCard({ type, idx, label, asset, busy, onClick, onClear, onGenerate, onUpload, onEdit, isTarget, onDragStart, onDragEnd, onDragOver, onDrop }) {
  const name = stripExt((asset && asset.name) || '') || (asset && asset.id) || '未命名'
  const meta = (asset && asset.meta) || {}
  const st = String(meta.status || '')
  const running = !!busy || st === 'generating'
  const failed = st === 'failed'
  const kind = String((asset && asset.kind) || '').toUpperCase()
  const canGen = type === 'img' && asset && asset.id && kind !== 'AUD' && !!onGenerate
  const badge = running ? '生成中' : (failed ? '失败' : '缺卡')
  return (
    <div className={'dd-card dd-card-miss' + (running ? ' is-running' : '') + (failed ? ' is-failed' : '') + (isTarget ? ' is-drop-target' : '')}
      onClick={onClick} title={`${name}（点击从素材库选择素材；按住可拖到同类槽位）`}
      draggable
      onDragStart={e => { if (e.target && e.target.closest && e.target.closest('button')) { e.preventDefault(); return } if (onDragStart) onDragStart(e) }}
      onDragEnd={() => onDragEnd && onDragEnd()}
      onDragOver={e => onDragOver && onDragOver(e)}
      onDrop={e => onDrop && onDrop(e)}>
      <div className="dd-card-thumb dd-miss-thumb">
        <span className="dd-miss-label">{label}</span>
        <div className="dd-miss-name" title={name}>{name}</div>
        <div className="dd-miss-sub"><span>{kind === 'AUD' || type === 'aud' ? '音色' : (kind || '素材')}</span>
          <em className={'dd-miss-badge' + (failed ? ' bad' : running ? ' run' : '')}>{badge}</em></div>
        {canGen && (
          <button className="dd-miss-gen" disabled={running}
            title={failed ? '重试生成该资产' : '生成该资产：完成后自动显示在卡上'}
            onClick={e => { e.stopPropagation(); if (onGenerate) onGenerate(asset) }}>
            {running ? '生成中…' : (failed ? '重试' : '生成')}
          </button>
        )}
        {(onUpload || onEdit) && (
          <div className="dd-miss-extra">
            {onUpload ? <button onClick={e => { e.stopPropagation(); onUpload() }} title="上传文件替换这张卡的图片">上传</button> : null}
            {onEdit ? <button onClick={e => { e.stopPropagation(); onEdit() }} title="编辑资产卡名称 / 描述 / 出图提示词">提示词</button> : null}
          </div>
        )}
      </div>
      <button className="dd-card-x" title="移出本段（资产卡保留）" onClick={e => { e.stopPropagation(); if (onClear) onClear() }}>×</button>
    </div>
  )
}

function EmptySlotCard({ type, isAdd, label, onClick, isTarget, onDragOver, onDrop }) {
  const typ = type === 'img' ? '图片' : type === 'aud' ? '音频' : '视频'
  const max = type === 'img' ? 6 : 3
  return (
    <div className={'dd-card ' + (isAdd ? 'is-add' : 'is-empty') + (isTarget ? ' is-drop-target' : '')} onClick={onClick}
      title={(isAdd ? `添加${typ}（最多 ${max} 张）` : `点击选择${label}`) + '；可接收同类素材拖入'}
      onDragOver={e => onDragOver && onDragOver(e)} onDrop={e => onDrop && onDrop(e)}>
      <span className="dd-card-slot-ic">{isAdd ? '＋' : (type === 'img' ? '🖼' : type === 'aud' ? '♫' : '▶')}</span>
      <span className="dd-card-slot-label">{isAdd ? (typ + '+') : label}</span>
    </div>
  )
}
