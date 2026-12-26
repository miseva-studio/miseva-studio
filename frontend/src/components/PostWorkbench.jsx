import React, { useEffect, useMemo, useRef, useState } from 'react'
import { get, post } from '../api.js'
import { toast, uiConfirm } from '../ui.js'
import '../post.css'

/* 后期工作台子页签 */
const PO_TAB_DEFAULTS = ['dialogue', 'subtitle', 'media', 'project']
const PO_TAB_LABELS = { dialogue: '对白', subtitle: '字幕', media: '配乐与环境音', project: '整集设置' }

/* 后期工作台：段列表 / 多段批量 + 逐句配音（上传录音或素材库音频）+ 字幕（按对白生成/自定义/不加）+ 配乐与环境音（跟随整集/本段自定义）+ 整集设置 + 时间轴。 */
const enc = encodeURIComponent
const FILTERS = [['all', '全部'], ['unvoiced', '缺配音'], ['nosub', '无字幕'], ['nomusic', '未开配乐'], ['noamb', '未开环境音'], ['stale', '提示词待更'], ['vstale', '成片待更'], ['archive', '档案待复核']]
const SUB_MODES = [['auto', '按对白生成'], ['custom', '自定义'], ['off', '本段不加字幕']]
const MEDIA_LABEL = { music: '配乐', ambience: '环境音' }
const RATE_OPTS = [[0, '正常'], [-20, '慢 (-20%)'], [-10, '稍慢 (-10%)'], [10, '稍快 (+10%)'], [20, '快 (+20%)']]
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100
const SUB_SIZE_PCT = { small: 4.0, medium: 5.2, large: 6.5 }
const hexRgba = (hex, op) => {
  const h = String(hex || '#000000').replace('#', '')
  const r = parseInt(h.slice(0, 2), 16) || 0, g = parseInt(h.slice(2, 4), 16) || 0, b = parseInt(h.slice(4, 6), 16) || 0
  return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, (Number(op) || 0) / 100))})`
}

const mediaToDraft = (m) => {
  if (!m) return { mode: 'follow', enabled: false, prompt: '', assetId: '' }
  const src = m.mode === 'custom' ? m.own : m.project
  return { mode: m.mode || 'follow', enabled: !!src.enabled, prompt: src.prompt || '', assetId: src.assetId || '' }
}

export default function PostWorkbench({ pid, cur, shots = [], assets = [], pad2, setTab, reload }) {
  const sid = (cur && cur.id) || ''
  const poTabs = { keys: PO_TAB_DEFAULTS }
  const scriptShots = useMemo(() => (shots || []).filter(s => s && s.script_id === sid).sort((a, b) => (a.idx || 0) - (b.idx || 0)), [shots, sid])
  const [ov, setOv] = useState(null)
  const [selId, setSelId] = useState('')
  const [view, setView] = useState(null)
  const [subTab, setSubTab] = useState('dialogue')
  const [filter, setFilter] = useState('all')
  const [sel, setSel] = useState([])
  const [busy, setBusy] = useState('')
  const [subDraft, setSubDraft] = useState({ mode: 'auto', lines: [] })
  const [mediaDraft, setMediaDraft] = useState({ music: { mode: 'follow', enabled: false, prompt: '', assetId: '' }, ambience: { mode: 'follow', enabled: false, prompt: '', assetId: '' } })
  const [projDraft, setProjDraft] = useState({ music: { enabled: false, prompt: '', assetId: '' }, ambience: { enabled: false, prompt: '', assetId: '' } })
  const [audioWfs, setAudioWfs] = useState({ music: [], ambience: [] })
  const [wfSel, setWfSel] = useState({ music: '', ambience: '' })
  const [ttsWfs, setTtsWfs] = useState([])
  const [ttsWf, setTtsWf] = useState('')
  const [genBusy, setGenBusy] = useState('')
  const [soundBusy, setSoundBusy] = useState('')
  const [asr, setAsr] = useState(null)   // 语音转写引擎状态：本机 Whisper 档位 / API 接口
  const [mixOpen, setMixOpen] = useState(false)
  const [mix, setMix] = useState({ only_accepted: false, keep_original: true, embed_subtitles: true, subtitle_export: 'soft', keep_resolution: false, orig_volume: '0.35', voice_volume: '1', music_volume: '0.35', ambience_volume: '0.5' })
  const [subPresets, setSubPresets] = useState([])
  const [subFonts, setSubFonts] = useState([])
  const [subStyle, setSubStyle] = useState(null)
  const [subStyleBusy, setSubStyleBusy] = useState('')
  const [mixDraft, setMixDraft] = useState({ skip: false, keep_original: '', orig_volume: '', voice_volume: '', music_volume: '', ambience_volume: '', voice_offset: '' })
  const fileRef = useRef(null)
  const refUpRef = useRef(null)
  const uploadSpk = useRef('')
  const uploadIdx = useRef(0)
  const ctxRef = useRef({ pid, sid })
  ctxRef.current = { pid, sid }
  const selRef = useRef(selId)
  selRef.current = selId
  const ctxKey = (p, s) => String(p || '') + '|' + String(s || '')
  const sameCtx = (p, s) => ctxKey(ctxRef.current.pid, ctxRef.current.sid) === ctxKey(p, s)

  const applyView = (r) => {
    if (!r || !r.shot_id) return
    setView(r)
    const lines = r.subtitle.mode === 'custom'
      ? ((r.subtitle.saved_lines && r.subtitle.saved_lines.length) ? r.subtitle.saved_lines : r.auto_subtitle || [])
      : (r.auto_subtitle || [])
    setSubDraft({ mode: r.subtitle.mode, lines: (lines || []).map(x => ({ idx: x.idx, speaker: x.speaker || '', kind: x.kind || 'on', text: x.text || '', start: Number(x.start) || 0, end: Number(x.end) || 0 })) })
    setMediaDraft({ music: mediaToDraft(r.music), ambience: mediaToDraft(r.ambience) })
    const _mx = r.mix || {}
    setMixDraft({
      skip: !!_mx.skip,
      keep_original: _mx.keep_original === true ? '1' : (_mx.keep_original === false ? '0' : ''),
      orig_volume: (_mx.orig_volume === null || _mx.orig_volume === undefined) ? '' : String(_mx.orig_volume),
      voice_volume: (_mx.voice_volume === null || _mx.voice_volume === undefined) ? '' : String(_mx.voice_volume),
      music_volume: (_mx.music_volume === null || _mx.music_volume === undefined) ? '' : String(_mx.music_volume),
      ambience_volume: (_mx.ambience_volume === null || _mx.ambience_volume === undefined) ? '' : String(_mx.ambience_volume),
      voice_offset: (_mx.voice_offset === null || _mx.voice_offset === undefined) ? '' : String(_mx.voice_offset),
    })
    const pp = r.project_post || {}
    setProjDraft({
      music: { enabled: !!(pp.music && pp.music.enabled), prompt: (pp.music && pp.music.prompt) || '', assetId: (pp.music && pp.music.assetId) || '' },
      ambience: { enabled: !!(pp.ambience && pp.ambience.enabled), prompt: (pp.ambience && pp.ambience.prompt) || '', assetId: (pp.ambience && pp.ambience.assetId) || '' },
    })
  }

  const loadOverview = async (autoPick = true) => {
    if (!sid) return
    const forPid = pid, forSid = sid
    try {
      const r = await get(`/api/scripts/${enc(forSid)}/post`)
      if (!sameCtx(forPid, forSid)) return
      setOv(r || null)
      if (autoPick) {
        const ids = ((r && r.shots) || []).map(x => x.id)
        setSelId(prev => (prev && ids.includes(prev)) ? prev : (ids[0] || ''))
      }
    } catch (e) { if (sameCtx(forPid, forSid)) toast('读取后期概览失败：' + (e.message || e)) }
  }
  const loadShot = async (id) => {
    const target = id || selId
    if (!target) { setView(null); return }
    const forPid = pid, forSid = sid
    try {
      const r = await get(`/api/shots/${enc(target)}/post`)
      if (!sameCtx(forPid, forSid) || (selRef.current && selRef.current !== target)) return
      applyView(r)
    } catch (e) {
      if (sameCtx(forPid, forSid) && (!selRef.current || selRef.current === target)) { setView(null); toast('读取本段后期设置失败：' + (e.message || e)) }
    }
  }
  const refresh = async () => { await loadOverview(false); if (selId) await loadShot(selId) }
  const doTranscribe = async () => {
    if (!view || soundBusy) return
    setSoundBusy('asr')
    try {
      const r = await post(`/api/shots/${enc(view.shot_id)}/post/transcribe`, { source: 'take', language: '' })
      await refresh()
      get('/api/asr/status').then(setAsr).catch(() => {})
      toast(`语音转写字幕完成：${r.count || 0} 条（${r.provider || ''} · ${r.model || ''}）`)
    } catch (e) { toast('语音转写失败：' + (e.message || e)) }
    setSoundBusy('')
  }
  /* 语音转写引擎：本机 Whisper（档位可切） / OpenAI 兼容 API 接口，写回 settings.active_asr */
  const asrChoice = !asr ? '' : (asr.engine === 'local' ? ('local:' + ((asr.local && asr.local.model) || 'medium'))
    : (asr.engine === 'api' ? ('api:' + ((asr.api && asr.api.provider_id) || '') + '|' + ((asr.api && asr.api.model) || '')) : ''))
  const asrOptions = []
  if (asr && asr.local && asr.local.available) {
    (asr.local.models || []).forEach(m => asrOptions.push(['local:' + m.id, '本机 Whisper · ' + m.id + (m.id === ((asr.local && asr.local.model) || '') ? '（当前档位）' : ''), m.note || '']))
  }
  if (asr && asr.api && asr.api.configured) asrOptions.push(['api:' + (asr.api.provider_id || '') + '|' + (asr.api.model || ''), 'API · ' + (asr.api.provider || '语音转写接口') + ' · ' + (asr.api.model || ''), 'OpenAI 兼容 /audio/transcriptions 接口'])
  const changeAsr = async (v) => {
    if (!v || v === asrChoice) return
    try {
      const st = v.startsWith('local:') ? await post('/api/asr/engine', { engine: 'local', local_model: v.slice(6) }) : await post('/api/asr/engine', { engine: 'api' })
      setAsr(st)
      toast('语音转写引擎已切换：' + (st.engine === 'local' ? ('本机 Whisper · ' + ((st.local && st.local.model) || '')) : ('API · ' + ((st.api && st.api.model) || ''))))
    } catch (e) { toast('切换语音转写引擎失败：' + (e.message || e)) }
  }
  const doDeriveSound = async () => {
    if (!view || soundBusy) return
    setSoundBusy('derive')
    try {
      const r = await post(`/api/shots/${enc(view.shot_id)}/post/derive-sound`, {})
      await refresh()
      const parts = [r.applied_music ? '配乐' : '', r.applied_ambience ? '环境音' : ''].filter(Boolean)
      toast(parts.length ? '已从提示词推导并填入：' + parts.join('、') : '提示词里没有找到配乐 / 环境音描述')
    } catch (e) { toast('推导失败：' + (e.message || e)) }
    setSoundBusy('')
  }

  useEffect(() => { setOv(null); setView(null); setSelId(''); setSel([]); setFilter('all'); setSubStyle(null); loadOverview(true) }, [pid, sid])
  useEffect(() => {
    if (ov && ov.subtitle_style) setSubStyle(s => s || ov.subtitle_style)
  }, [ov])
  useEffect(() => {
    get('/api/asr/status').then(setAsr).catch(() => {})
    get('/api/post/audio-workflows').then(r => {
      const m = (r && r.music) || (r && r.workflows) || []
      const a = (r && r.ambience) || (r && r.workflows) || []
      setAudioWfs({ music: m, ambience: a })
      setWfSel(s => ({ music: s.music || ((m[0] && m[0].id) || ''), ambience: s.ambience || ((a[0] && a[0].id) || '') }))
    }).catch(() => {})
    get('/api/post/tts-workflows').then(r => {
      const list = (r && r.workflows) || []
      setTtsWfs(list)
      const pref = list.find(w => w.runnable && !/emo/i.test(w.id || '')) || list.find(w => w.runnable) || list[0]
      setTtsWf(prev => prev || ((pref && pref.id) || ''))
    }).catch(() => {})
    get('/api/post/subtitle/fonts').then(r => {
      setSubPresets((r && r.presets) || [])
      setSubFonts((r && r.fonts) || [])
    }).catch(() => {})
  }, [])
  useEffect(() => { if (selId) { loadShot(selId); setSubTab(prev => prev) } }, [selId])
  useEffect(() => { setSel(v => v.filter(id => ((ov && ov.shots) || []).some(s => s.id === id))) }, [ov])

  const list = (ov && ov.shots) || []
  const filtered = useMemo(() => {
    return list.filter(s => {
      if (filter === 'unvoiced') return s.voiced_count < s.dialogue_count || (s.dialogue_count > 0 && s.voiced_count === 0)
      if (filter === 'nosub') return s.subtitle_count === 0
      if (filter === 'nomusic') return !s.music_on
      if (filter === 'noamb') return !s.ambience_on
      if (filter === 'stale') return !!s.prompt_stale
      if (filter === 'vstale') return !!s.video_stale
      if (filter === 'archive') return !!s.archive_review
      return true
    })
  }, [list, filter])
  const selSet = new Set(sel)
  const toggleSel = (id) => setSel(v => v.includes(id) ? v.filter(x => x !== id) : [...v, id])
  const allFilteredSel = filtered.length > 0 && filtered.every(s => selSet.has(s.id))
  const idxInList = list.findIndex(s => s.id === selId)
  const curMeta = list[idxInList >= 0 ? idxInList : 0] || null
  const audioAssets = (view && view.audio_assets) || (ov && ov.audio_assets) || []
  const stats = useMemo(() => {
    const o = { segs: list.length, dc: 0, vc: 0, sub: 0, mus: 0, amb: 0, pstale: 0, vstale: 0, arch: 0 }
    for (const s of list) { o.dc += s.dialogue_count || 0; o.vc += s.voiced_count || 0; if (s.subtitle_count > 0) o.sub += 1; if (s.music_on) o.mus += 1; if (s.ambience_on) o.amb += 1; if (s.prompt_stale) o.pstale += 1; if (s.video_stale) o.vstale += 1; if (s.archive_review) o.arch += 1 }
    return o
  }, [list])

  /* ---------- 对白 ---------- */
  const patchLine = async (idx, patch) => {
    if (!view) return
    setView(v => v ? { ...v, dialogue: { ...v.dialogue, lines: v.dialogue.lines.map(l => l.idx === idx ? { ...l, ...patch } : l) } } : v)
    try { await post(`/api/shots/${enc(view.shot_id)}/dialogue`, { meta: { [String(idx)]: patch } }); await refresh() }
    catch (e) { toast('保存失败：' + (e.message || e)) }
  }
  const playVoice = (url) => { try { const a = new Audio(url); a.play().catch(() => toast('无法播放该音频')); } catch (e) { toast('无法播放该音频') } }
  const onPickVoice = (idx) => { uploadIdx.current = idx; try { fileRef.current.value = '' } catch (e) {} if (fileRef.current) fileRef.current.click() }
  const onVoiceFile = async (e) => {
    const f = e.target.files && e.target.files[0]
    if (!f || !view) return
    const idx = uploadIdx.current
    const fd = new FormData(); fd.append('file', f)
    setBusy('voice' + idx)
    try {
      const r = await fetch(`/api/shots/${enc(view.shot_id)}/post/voice/upload?idx=${idx}`, { method: 'POST', body: fd })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(j.detail || ('HTTP ' + r.status))
      applyView(j); await loadOverview(false)
      toast('已上传本句配音：' + f.name)
    } catch (err) { toast('上传失败：' + (err.message || err)) } finally { setBusy('') }
  }
  const setVoice = async (idx, action, extra = {}) => {
    if (!view) return
    setBusy('voice' + idx)
    try { const r = await post(`/api/shots/${enc(view.shot_id)}/post/voice`, { idx, action, ...extra }); applyView(r); await loadOverview(false); toast(action === 'clear' ? '已移除本句配音' : '已绑定素材库音频') }
    catch (e) { toast('操作失败：' + (e.message || e)) } finally { setBusy('') }
  }

  /* ---------- 字幕 ---------- */
  const savePost = async (body, okMsg) => {
    if (!view) return null
    setBusy('save')
    try {
      const r = await post(`/api/shots/${enc(view.shot_id)}/post`, body)
      applyView(r); await loadOverview(false)
      if (okMsg) toast(okMsg)
      return r
    } catch (e) { toast('保存失败：' + (e.message || e)); return null } finally { setBusy('') }
  }
  const setSubMode = async (mode) => {
    if (!view || busy) return
    if (mode === 'custom') {
      const src = (view.subtitle.saved_lines && view.subtitle.saved_lines.length) ? view.subtitle.saved_lines : (view.subtitle.mode === 'off' ? view.auto_subtitle : view.subtitle.lines)
      const lines = (src && src.length ? src : view.auto_subtitle || []).map(x => ({ idx: x.idx, speaker: x.speaker || '', kind: x.kind || 'on', text: x.text || '', start: Number(x.start) || 0, end: Number(x.end) || 0 }))
      await savePost({ subtitle: { mode: 'custom', lines } }, '已转为自定义字幕，可逐句调整时间与文本')
    } else if (mode === 'auto') await savePost({ subtitle: { mode: 'auto' } }, '已按对白自动生成字幕')
    else await savePost({ subtitle: { mode: 'off' } }, '本段已设为不加字幕')
  }
  const updSub = (i, patch) => setSubDraft(d => ({ ...d, lines: d.lines.map((x, k) => k === i ? { ...x, ...patch } : x) }))
  const addSubRow = () => setSubDraft(d => {
    const last = d.lines[d.lines.length - 1]
    const st = last ? Number(last.end) || 0 : 0
    return { ...d, lines: [...d.lines, { idx: 0, speaker: '', kind: 'on', text: '', start: st, end: round2(st + 1) }] }
  })
  const delSubRow = (i) => setSubDraft(d => ({ ...d, lines: d.lines.filter((_, k) => k !== i) }))
  const saveSub = async () => {
    const lines = subDraft.lines.filter(x => String(x.text || '').trim())
    await savePost({ subtitle: { mode: 'custom', lines } }, '字幕已保存（' + lines.length + ' 条）')
  }
  const resetSubAuto = async () => {
    if (!view) return
    const lines = (view.auto_subtitle || []).map(x => ({ idx: x.idx, speaker: x.speaker || '', kind: x.kind || 'on', text: x.text || '', start: Number(x.start) || 0, end: Number(x.end) || 0 }))
    setSubDraft({ mode: 'custom', lines })
    await savePost({ subtitle: { mode: 'custom', lines } }, '已用对白自动时间轴重置自定义字幕')
  }

  /* ---------- 字幕样式（整集统一；导出 ASS / 烧录硬字幕共用） ---------- */
  const patchSubStyle = (patch) => setSubStyle(s => s ? { ...s, ...patch } : s)
  const applySubPreset = (p) => { if (p && p.style) setSubStyle({ ...p.style }) }
  const saveSubStyle = async () => {
    if (!subStyle || !pid) return
    setSubStyleBusy('save')
    try {
      const r = await post(`/api/projects/${enc(pid)}/post`, { subtitleStyle: subStyle })
      setSubStyle((r && r.subtitleStyle) || subStyle)
      await refresh()
      toast('字幕样式已保存（导出 ASS / 烧录硬字幕时生效）')
    } catch (e) { toast('保存字幕样式失败：' + (e.message || e)) } finally { setSubStyleBusy('') }
  }
  const curStylePreset = (subPresets || []).find(p => p.id === ((subStyle && subStyle.preset) || 'classic'))
  const curStyleLabel = (curStylePreset && curStylePreset.label) || ((subStyle && subStyle.preset) || '经典白字黑边')

  /* ---------- 配乐 / 环境音 ---------- */
  const setMediaMode = (kind, mode) => {
    if (!view) return
    if (mode === 'custom') {
      // 从当前生效值复制到本段自定义
      const m = view[kind] || {}
      setMediaDraft(d => ({ ...d, [kind]: { mode: 'custom', enabled: !!m.enabled, prompt: m.prompt || '', assetId: m.assetId || '' } }))
      savePost({ [kind]: { mode: 'custom', enabled: !!m.enabled, prompt: m.prompt || '', assetId: m.assetId || '' } }, '已改为本段自定义' + MEDIA_LABEL[kind])
    } else {
      setMediaDraft(d => ({ ...d, [kind]: { ...d[kind], mode: 'follow' } }))
      savePost({ [kind]: { mode: 'follow' } }, MEDIA_LABEL[kind] + '已改为跟随整集')
    }
  }
  const saveMedia = async (kind) => {
    const d = mediaDraft[kind] || {}
    if (d.mode !== 'custom') { toast('当前是跟随整集；切到「本段自定义」后再保存'); return }
    await savePost({ [kind]: { mode: 'custom', enabled: !!d.enabled, prompt: d.prompt || '', assetId: d.assetId || '' } }, MEDIA_LABEL[kind] + '已保存')
  }
  const batchApply = async (kind) => {
    if (!sid || !view || busy) return
    const ids = sel.length ? sel : []
    if (!ids.length) { toast('请先在左侧列表勾选要套用的段'); return }
    const d = mediaDraft[kind] || {}
    if (d.mode !== 'custom') { toast('请先把本段切到「本段自定义」并填好提示词'); return }
    const ok = await uiConfirm(`把本段${MEDIA_LABEL[kind]}设置（${d.enabled ? '启用' : '关闭'}${d.prompt ? '，提示词：' + String(d.prompt).slice(0, 30) : ''}）套用到选中的 ${ids.length} 段？`, '批量套用' + MEDIA_LABEL[kind])
    if (!ok) return
    setBusy('batch')
    try {
      const r = await post(`/api/scripts/${enc(sid)}/post/batch`, { shot_ids: ids, kind, patch: { enabled: !!d.enabled, prompt: d.prompt || '', assetId: d.assetId || '' } })
      toast(`已把${MEDIA_LABEL[kind]}设置套用到 ${r.updated} 段`)
      await refresh()
    } catch (e) { toast('批量套用失败：' + (e.message || e)) } finally { setBusy('') }
  }

  /* ---------- 一键生成配乐/环境音并绑定 ---------- */
  const pollTask = async (taskId) => {
    for (let i = 0; i < 150; i++) {
      await new Promise(r => setTimeout(r, 2000))
      let list = []
      try { list = await get('/api/tasks?project_id=' + enc(pid || '')) } catch (e) { continue }
      const t = (list || []).find(x => x && x.id === taskId)
      if (!t) continue
      if (t.status === 'done') return t
      if (t.status === 'failed' || t.status === 'cancelled') throw new Error(t.error || '生成失败')
    }
    throw new Error('生成超时（可到「任务中心」查看进度）')
  }
  const genAudio = async (kind, target) => {
    if (!view || genBusy) return
    const wfId = wfSel[kind] || ''
    const wf = (audioWfs[kind] || []).find(w => w.id === wfId)
    if (!wf) { toast('请先选择音频工作流'); return }
    if (!wf.runnable) { toast('这个工作流当前不可运行（缺节点或模型）'); return }
    const prompt = target === 'project'
      ? String((projDraft[kind] && projDraft[kind].prompt) || '').trim()
      : String((mediaDraft[kind] && mediaDraft[kind].mode === 'custom' ? mediaDraft[kind].prompt : view[kind].prompt) || '').trim()
    if (!prompt) { toast('请先填写' + MEDIA_LABEL[kind] + '提示词'); return }
    setGenBusy(target + kind)
    try {
      const url = target === 'project' ? `/api/projects/${enc(pid)}/post/audio/generate` : `/api/shots/${enc(view.shot_id)}/post/audio/generate`
      const r = await post(url, { kind, workflow_id: wfId, prompt })
      toast(`已提交${MEDIA_LABEL[kind]}生成（${wf.name || wfId} · ${r.seconds}s），正在生成…`)
      const t = await pollTask(r.task_id)
      const bound = (t.result && t.result.post_bound) || {}
      await refresh()
      toast(`已生成并绑定${MEDIA_LABEL[kind]}：${bound.name || ((t.result && t.result.assets && t.result.assets[0] && t.result.assets[0].url) || '完成')}`)
    } catch (e) { toast('生成失败：' + (e.message || e)) } finally { setGenBusy('') }
  }
  const wfSelect = (kind) => {    const list = audioWfs[kind] || []
    const wf = list.find(w => w.id === (wfSel[kind] || ''))
    if (!list.length) return <span className="po-hint">本机没有可用的{kind === 'music' ? '配乐' : '环境音'}工作流（检查 ComfyUI 节点/模型）</span>
    return (
      <>
        <select className="po-sel" value={wfSel[kind] || ''} onChange={e => setWfSel(s => ({ ...s, [kind]: e.target.value }))} title="选择音频工作流">
          {list.map(w => <option key={w.id} value={w.id}>{(w.name || w.id) + (w.runnable ? '' : '（不可运行）')}</option>)}
        </select>
        {wf && wf.durationMax ? <span className="po-hint">{wf.durationMin || 1}~{wf.durationMax}s</span> : null}
      </>
    )
  }

  /* ---------- 逐句 AI 配音（音色参考 + 零样本克隆工作流） ---------- */
  const setVoiceRef = async (assetId, speaker = '') => {
    if (!pid) return
    setBusy('ref')
    try {
      if (assetId) await post(`/api/projects/${enc(pid)}/post/voice-ref`, { action: 'pick', asset_id: assetId, speaker })
      else await post(`/api/projects/${enc(pid)}/post/voice-ref`, { action: 'clear', speaker })
      await refresh()
      toast(assetId ? ('已设置音色参考' + (speaker ? '：' + speaker : '')) : ('已清除' + (speaker ? '「' + speaker + '」的音色参考' : '默认音色参考')))
    } catch (e) { toast('设置音色参考失败：' + (e.message || e)) } finally { setBusy('') }
  }
  const uploadVoiceRef = async (e) => {
    const f = e.target.files && e.target.files[0]
    try { e.target.value = '' } catch (err) {}
    if (!f || !pid) return
    const sp = uploadSpk.current || ''
    const fd = new FormData(); fd.append('file', f); if (sp) fd.append('speaker', sp)
    setBusy('ref')
    try {
      const r = await fetch(`/api/projects/${enc(pid)}/post/voice-ref/upload`, { method: 'POST', body: fd })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(j.detail || ('HTTP ' + r.status))
      await refresh()
      toast('已上传音色参考音频' + (sp ? '（' + sp + '）' : '') + '：' + f.name)
    } catch (err2) { toast('上传参考音频失败：' + (err2.message || err2)) } finally { setBusy('') }
  }
  const genVoice = async (idx) => {
    if (!view || genBusy) return
    const wf = ttsWfs.find(w => w.id === ttsWf)
    if (!wf) { toast('本机没有可用的配音工作流'); return }
    if (!wf.runnable) { toast('配音工作流当前不可运行（缺节点或模型）'); return }
    const vr = view.voice_ref || {}
    if (!vr.url) { toast('请先设置音色参考音频（素材库选或上传 3~15 秒清晰人声）'); return }
    setGenBusy('tts' + idx)
    try {
      const r = await post(`/api/shots/${enc(view.shot_id)}/post/voice/generate`, { idx, workflow_id: ttsWf })
      const ap = r.applied || {}
      const tag = [ap.lang, (ap.duration_factor && Math.abs(ap.duration_factor - 1) > 0.01) ? ('语速×' + ap.duration_factor) : '', ap.tone_applied ? ('语气 ' + ap.tone) : ''].filter(Boolean).join(' · ')
      toast(`已提交第 ${idx + 1} 句 AI 配音（${wf.name || ttsWf}${tag ? ' · ' + tag : ''}），正在生成…`)
      const t = await pollTask(r.task_id)
      const bound = (t.result && t.result.post_bound) || {}
      await refresh()
      toast(`已生成并绑定本句配音：${bound.name || '完成'}`)
    } catch (e) { toast('AI 配音失败：' + (e.message || e)) } finally { setGenBusy('') }
  }

  /* ---------- 成片待更：一键重新出片（保留原采用版本，一次最多 12 段） ---------- */
  const regenTargets = list.filter(s => s && s.video_stale && s.has_prompt && s.status !== 'generating').map(s => s.id)
  const regenStale = async () => {
    if (!sid || genBusy || !regenTargets.length) return
    const n = Math.min(12, regenTargets.length)
    const ok = await uiConfirm(`批量重新出片：将对 ${n} 段「成片需更新」提交视频生成${regenTargets.length > 12 ? '（一次最多 12 段，其余请再次点击）' : '（每段生成 1 条新版本，原采用版本保留）'}。\n沿用各段当前出片口与工作流参数；云端接口会按量计费，本机出片会占用显卡。确认开始？`, '开始出片')
    if (!ok) return
    setGenBusy('regen')
    try {
      const r = await post(`/api/scripts/${enc(sid)}/batch/video-generate`, { shot_ids: regenTargets.slice(0, 12), force: true })
      const errs = r.errors || []
      toast(`已提交 ${r.count} 段重新出片${r.skipped ? `（跳过 ${r.skipped} 段）` : ''}${errs.length ? `，${errs.length} 段提交失败：${errs[0].error}` : ''}，到「任务中心」看进度`)
      if (reload) await reload()
      await refresh()
    } catch (e) { toast('批量重新出片失败：' + (e.message || e)) }
    finally { setGenBusy('') }
  }

  /* ---------- 混音导出 ---------- */
  /* 当前筛选范围：筛选非「全部」时只混音筛选出的段（与交付页一致，后端 shot_ids 过滤）；空范围不提交 */
  const mixScopeIds = filter === 'all' ? null : filtered.map(s => s.id)
  const mixScopeName = (FILTERS.find(([k]) => k === filter) || ['', ''])[1] || filter
  const mixScopeEmpty = !!mixScopeIds && !mixScopeIds.length
  const runMix = async () => {
    if (!sid || genBusy) return
    if (mixScopeEmpty) { toast('当前筛选没有可混音的段：请切换筛选或选「全部」'); return }
    setGenBusy('mix')
    try {
      const body = {
        only_accepted: !!mix.only_accepted, keep_original: !!mix.keep_original,
        subtitle_export: mix.subtitle_export || 'soft', embed_subtitles: (mix.subtitle_export || 'soft') !== 'none',
        keep_resolution: !!mix.keep_resolution,
        orig_volume: Number(mix.orig_volume) || 0.35, voice_volume: Number(mix.voice_volume) || 1,
        music_volume: Number(mix.music_volume) || 0.35, ambience_volume: Number(mix.ambience_volume) || 0.5,
      }
      if (mixScopeIds) body.shot_ids = mixScopeIds
      const r = await post(`/api/scripts/${enc(sid)}/post/mix`, body)
      toast(`已提交混音（${r.count} 段${r.skipped ? '，跳过 ' + r.skipped + ' 段' : ''}${mixScopeIds ? ' · 按当前筛选' : ''}），正在合成…`)
      const t = await pollTask(r.task_id)
      const res = t.result || {}
      const nm = (res.assets && res.assets[0] && res.assets[0].name) || '混音成片.mp4'
      if (reload) await reload()
      await refresh()
      toast('混音完成：' + nm + (res.burned ? '（已烧录硬字幕）' : (res.subtitles ? '（含软字幕轨）' : '（无字幕）')) + '，到项目素材 / 素材库查看')
      setMixOpen(false)
    } catch (e) { toast('混音失败：' + (e.message || e)) } finally { setGenBusy('') }
  }

  const saveSegMix = async () => {
    const d = mixDraft || {}
    const num = (v, lo, hi) => { const s = String(v == null ? '' : v).trim(); if (s === '') return null; const n = Number(s); return isFinite(n) ? Math.max(lo, Math.min(hi, n)) : null }
    const payload = {
      skip: !!d.skip,
      keep_original: d.keep_original === '1' ? true : (d.keep_original === '0' ? false : null),
      orig_volume: num(d.orig_volume, 0, 2), voice_volume: num(d.voice_volume, 0, 2),
      music_volume: num(d.music_volume, 0, 2), ambience_volume: num(d.ambience_volume, 0, 2),
      voice_offset: num(d.voice_offset, -3, 3),
    }
    await savePost({ mix: payload }, d.skip ? '已保存：本段混音时将跳过' : '本段混音微调已保存')
  }

  /* ---------- 整集设置 ---------- */
  const saveProjectPost = async (msg) => {
    if (!pid) return
    setBusy('proj')
    try {
      const body = { music: { enabled: !!projDraft.music.enabled, prompt: projDraft.music.prompt || '', assetId: projDraft.music.assetId || '' }, ambience: { enabled: !!projDraft.ambience.enabled, prompt: projDraft.ambience.prompt || '', assetId: projDraft.ambience.assetId || '' } }
      await post(`/api/projects/${enc(pid)}/post`, body)
      toast(msg || '整集后期设置已保存')
      await refresh()
    } catch (e) { toast('保存失败：' + (e.message || e)) } finally { setBusy('') }
  }
  const applyProject = async (kinds, scope) => {
    if (!pid || busy) return
    const label = (kinds || ['music', 'ambience']).map(k => MEDIA_LABEL[k]).join(' / ')
    const ok = await uiConfirm(`让${scope === 'all' ? '全项目' : '本集'}所有段都跟随整集${label}设置？（各段自定义会被覆盖为跟随整集）`, '套用到' + (scope === 'all' ? '全项目' : '本集'))
    if (!ok) return
    setBusy('apply')
    try {
      const r = await post(`/api/projects/${enc(pid)}/post/apply`, { scope, script_id: sid, kinds })
      toast(`已套用：${r.updated} 段跟随整集${label}`)
      await refresh()
    } catch (e) { toast('套用失败：' + (e.message || e)) } finally { setBusy('') }
  }

  const assetSelect = (val, onChange, disabled) => (
    <select className="po-sel" value={val || ''} disabled={disabled} onChange={e => onChange(e.target.value)} title="选择素材库里的音频素材">
      <option value="">（无音频素材）</option>
      {audioAssets.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
    </select>
  )

  const renderDialogue = () => {
    const lines = (view && view.dialogue && view.dialogue.lines) || []
    const vr = (view && view.voice_ref) || {}
    if (!lines.length) return <div className="po-empty">本段没有识别到台词（分镜台词为空，且剧本里没有「说话人：台词」行）。<br />请先在剧本/导演台补台词，再回来做配音与字幕。</div>
    const kinds = view.dialogue.kinds || []
    const tones = view.tone_options || []
    const ttsWfObj = ttsWfs.find(w => w.id === ttsWf)
    const vrefs = view.voice_refs || {}
    const speakers = [...new Set(lines.map(l => l.speaker || '').filter(s => s && s !== '未指定'))]
    return (
      <>
        <div className="po-card" style={{ padding: '7px 9px' }}>
          <div className="po-row">
            <b style={{ fontSize: 12.5 }}>AI 配音 · 默认音色参考</b>
            {vr.url ? (
              <span className="po-voice-on">
                <button className="po-btn sm" onClick={() => playVoice(vr.url)} title="试听音色参考">▶</button>
                <span title={vr.name}>{vr.name || '音色参考'}{vr.dur ? ` · ${vr.dur}s` : ''}</span>
                <button className="po-btn sm danger" disabled={!!busy} onClick={() => setVoiceRef('', '')}>清除</button>
              </span>
            ) : <span className="po-tag warn">未设置（未设专属的说话人都用默认；需要 3~15 秒清晰人声）</span>}
            {assetSelect(vr.assetId || '', (aid) => setVoiceRef(aid, ''), !!busy)}
            <button className="po-btn sm" disabled={!!busy} onClick={() => { uploadSpk.current = ''; refUpRef.current && refUpRef.current.click() }}>{busy === 'ref' ? '处理中…' : '上传默认参考'}</button>
            <input ref={refUpRef} type="file" accept="audio/*,.mp3,.wav,.m4a,.flac,.ogg" style={{ display: 'none' }} onChange={uploadVoiceRef} />
          </div>
          {speakers.map(sp => {
            const r = vrefs[sp] || {}
            return (
              <div className="po-row" key={sp}>
                <span className="po-label" style={{ minWidth: 96 }}>说话人「{sp}」</span>
                {r.url ? (
                  <span className="po-voice-on">
                    <button className="po-btn sm" onClick={() => playVoice(r.url)} title="试听专属音色参考">▶</button>
                    <span title={r.name}>{r.name || '专属参考'}{r.dur ? ` · ${r.dur}s` : ''}</span>
                    <button className="po-btn sm danger" disabled={!!busy} onClick={() => setVoiceRef('', sp)}>清除</button>
                  </span>
                ) : <span className="po-tag">未设专属（用默认参考）</span>}
                {assetSelect(r.assetId || '', (aid) => { if (aid) setVoiceRef(aid, sp) }, !!busy)}
                <button className="po-btn sm" disabled={!!busy} onClick={() => { uploadSpk.current = sp; refUpRef.current && refUpRef.current.click() }}>上传专属</button>
              </div>
            )
          })}
          <div className="po-row">
            <span className="po-label" style={{ minWidth: 56 }}>配音工作流</span>
            {ttsWfs.length ? (
              <>
                <select className="po-sel" value={ttsWf} onChange={e => setTtsWf(e.target.value)} title="配音工作流">
                  {ttsWfs.map(w => <option key={w.id} value={w.id}>{(w.name || w.id) + (w.runnable ? '' : '（不可运行）')}</option>)}
                </select>
                <span className="po-hint">按说话人优先用专属音色参考、未设则用默认；语气→情感向量、语速→duration_factor 自动生效（需情感向量工作流，未装时语速/语言仍生效）；{ttsWfObj && !ttsWfObj.runnable ? '当前工作流不可运行（缺节点/模型）' : '点某句「AI 配音」生成，完成后自动绑定到该句'}</span>
              </>
            ) : <span className="po-hint">本机没有可用的配音工作流（如 IndexTTS 零样本克隆）</span>}
          </div>
        </div>
        <div className="po-hint">逐句核对说话人、类别、语气、语速，并给每一句配录音：可直接「AI 配音」、上传本地录音，或从素材库选音频；出声与类别与「审片 → 对白核对」共用。</div>
        {lines.map(l => {
          const vc = l.voice || {}
          const lref = (vrefs[l.speaker] && vrefs[l.speaker].url) ? vrefs[l.speaker] : vr
          return (
            <div className="po-dlg-row" key={l.idx}>
              <input className="po-dlg-spk" value={l.speaker || ''} maxLength={24} title="说话人"
                onChange={e => setView(v => ({ ...v, dialogue: { ...v.dialogue, lines: v.dialogue.lines.map(x => x.idx === l.idx ? { ...x, speaker: e.target.value } : x) } }))}
                onBlur={e => patchLine(l.idx, { speaker: e.target.value })} />
              <select className="po-sel" value={l.kind} onChange={e => patchLine(l.idx, { kind: e.target.value })} title="声音类别">
                {kinds.map(k => <option key={k.key} value={k.key}>{k.label}</option>)}
              </select>
              <select className="po-sel" value={l.tone || ''} onChange={e => patchLine(l.idx, { tone: e.target.value })} title="语气（→ 情感向量）">
                {tones.map(t => <option key={t || 'auto'} value={t}>{t || '语气：自动'}</option>)}
              </select>
              <select className="po-sel" value={String(l.strength == null ? 1 : l.strength)} onChange={e => patchLine(l.idx, { strength: Number(e.target.value) })} title="语气强度（缩放情感向量；0=不启用语气）">
                <option value="1">强度：强</option>
                <option value="0.75">强度：中</option>
                <option value="0.5">强度：弱</option>
              </select>
              <select className="po-sel" value={String(l.rate || 0)} onChange={e => patchLine(l.idx, { rate: Number(e.target.value) })} title="语速">
                {RATE_OPTS.map(([v, lb]) => <option key={v} value={String(v)}>{'语速：' + lb}</option>)}
              </select>
              <label className="po-hint" title="取消勾选=不出声（不配音、不生成字幕）" style={{ display: 'inline-flex', alignItems: 'center', gap: 3, height: 28 }}>
                <input type="checkbox" checked={!!l.speak} onChange={e => patchLine(l.idx, { speak: e.target.checked })} /> 出声
              </label>
              <div className="po-dlg-main">
                <div className="po-dlg-txt">{l.text}</div>
                <div className="po-dlg-meta">「{l.speaker || '未指定'}」· {l.chars} 字 · 约 {l.est}s{l.tone ? ' · 语气 ' + l.tone : ''}{l.rate ? ' · 语速 ' + (l.rate > 0 ? '+' : '') + l.rate + '%' : ''}
                  {l.overflow ? <span className="warn">　超时长：建议精简至 ≤ {l.suggest_max} 字</span> : null}</div>
                <div className="po-voice">
                  {vc.url ? (
                    <span className="po-voice-on">
                      <button className="po-btn sm" onClick={() => playVoice(vc.url)} title="试听本句配音">▶</button>
                      <span title={vc.name}>{(vc.source === 'tts' ? 'AI · ' : '') + (vc.name || '本句配音')}{vc.dur ? ` · ${vc.dur}s` : ''}</span>
                      <button className="po-btn sm danger" disabled={!!busy} onClick={() => setVoice(l.idx, 'clear')} title="移除本句配音">移除</button>
                    </span>
                  ) : <span className="po-tag no">未配音</span>}
                  <button className="po-btn sm primary" disabled={!!busy || !!genBusy || !l.speak || !lref.url || !ttsWfObj || !ttsWfObj.runnable} onClick={() => genVoice(l.idx)} title={!lref.url ? '请先设置音色参考音频（可设专属或默认）' : (!l.speak ? '本句设为不出声' : ('用音色参考克隆本句台词' + (vrefs[l.speaker] && vrefs[l.speaker].url ? '（专属：' + l.speaker + '）' : '（默认参考）')))}>{genBusy === 'tts' + l.idx ? 'AI 配音中…' : 'AI 配音'}</button>
                  <button className="po-btn sm" disabled={!!busy || !l.speak} onClick={() => onPickVoice(l.idx)} title={l.speak ? '上传本地录音（mp3/wav/m4a/flac/ogg，≤30MB）' : '本句设为不出声'}>{busy === 'voice' + l.idx ? '上传中…' : '上传录音'}</button>
                  {assetSelect(vc.assetId || '', (aid) => { if (aid) setVoice(l.idx, 'pick', { asset_id: aid }); else if (vc.assetId) setVoice(l.idx, 'clear') }, !!busy || !l.speak)}
                </div>
              </div>
            </div>
          )
        })}
        <input ref={fileRef} type="file" accept="audio/*,.mp3,.wav,.m4a,.flac,.ogg,.aac,.opus,.webm" style={{ display: 'none' }} onChange={onVoiceFile} />
      </>
    )
  }

  const renderSubStyle = () => {
    if (!subStyle) return null
    const s = subStyle
    const fo = (subFonts || []).find(f => f.id === s.font)
    const fam = fo && fo.family ? `"${fo.family}", "SimHei", "KaiTi", "Microsoft YaHei", sans-serif` : '"SimHei", "KaiTi", "Microsoft YaHei", sans-serif'
    const previewSize = Math.max(12, Math.round(10 + Number(s.sizePct || 5.2) * 2.2))
    return (
      <div className="po-card po-substyle">
        <div className="po-card-h">
          <b>字幕样式（整集统一）</b>
          <span className="po-hint">导出 ASS 软字幕与混音烧录硬字幕共用；保存后对新导出/烧录生效，不改已有成片。</span>
          <span className="po-grow" />
          <button className="po-btn primary" disabled={subStyleBusy === 'save'} onClick={saveSubStyle}>{subStyleBusy === 'save' ? '保存中…' : '保存字幕样式'}</button>
        </div>
        <div className="po-row">
          <span className="po-label">样式预设</span>
          <div className="po-chips po-wrap">
            {(subPresets || []).map(p => <button key={p.id} className={'po-chip' + (s.preset === p.id ? ' on' : '')} onClick={() => applySubPreset(p)}>{p.label}</button>)}
          </div>
        </div>
        <div className="po-row">
          <span className="po-label">字体</span>
          <select className="po-inp po-sel" value={s.font} onChange={e => patchSubStyle({ font: e.target.value })}>
            {(subFonts || []).map(f => <option key={f.id} value={f.id} disabled={!f.available}>{f.label}{f.available ? '' : '（未安装）'}</option>)}
          </select>
          <span className="po-label">位置</span>
          <div className="po-chips">
            {[['bottom', '底部'], ['middle', '居中'], ['top', '顶部']].map(([k, lb]) => <button key={k} className={'po-chip' + (s.position === k && s.posX == null ? ' on' : '')} onClick={() => patchSubStyle({ position: k, posX: null, posY: null })}>{lb}</button>)}
          </div>
          <label className="po-hint po-chk"><input type="checkbox" checked={!!s.box} onChange={e => patchSubStyle({ box: e.target.checked })} /> 半透明底框</label>
          <label className="po-hint po-chk"><input type="checkbox" checked={!!s.bold} onChange={e => patchSubStyle({ bold: e.target.checked })} /> 粗体</label>
        </div>
        <div className="po-row">
          <span className="po-label">字号 {Number(s.sizePct || 5.2).toFixed(1)}%</span>
          <input type="range" min="2" max="15" step="0.1" value={Number(s.sizePct) || 5.2} onChange={e => patchSubStyle({ sizePct: Number(e.target.value) })} style={{ width: 110 }} />
          <div className="po-chips">
            {[['small', '小'], ['medium', '中'], ['large', '大']].map(([k, lb]) => <button key={k} className={'po-chip' + (s.size === k ? ' on' : '')} onClick={() => patchSubStyle({ size: k, sizePct: SUB_SIZE_PCT[k] })}>{lb}</button>)}
          </div>
          <span className="po-label">描边 {s.stroke}</span>
          <input type="range" min="0" max="3" step="1" value={Number(s.stroke) || 0} onChange={e => patchSubStyle({ stroke: Number(e.target.value) })} style={{ width: 70 }} />
          <span className="po-label">阴影 {s.shadow}</span>
          <input type="range" min="0" max="4" step="1" value={Number(s.shadow) || 0} onChange={e => patchSubStyle({ shadow: Number(e.target.value) })} style={{ width: 70 }} />
        </div>
        <div className="po-row">
          <span className="po-label">文字色</span>
          <input type="color" className="po-color" value={s.color} onChange={e => patchSubStyle({ color: e.target.value.toUpperCase() })} title={s.color} />
          <span className="po-label">描边/底框色</span>
          <input type="color" className="po-color" value={s.outlineColor} onChange={e => patchSubStyle({ outlineColor: e.target.value.toUpperCase() })} title={s.outlineColor} />
          {s.box && <><span className="po-label">底框不透明度 {s.boxOpacity}%</span><input type="range" min="0" max="100" step="5" value={Number(s.boxOpacity) || 0} onChange={e => patchSubStyle({ boxOpacity: Number(e.target.value) })} style={{ width: 90 }} /></>}
          <span className="po-grow" />
          {s.posX != null ? (
            <>
              <span className="po-label">自定义位置 X {s.posX}% · Y {s.posY}%</span>
              <input type="range" min="0" max="100" step="1" value={s.posX} onChange={e => patchSubStyle({ posX: Number(e.target.value) })} style={{ width: 80 }} title="横向位置（画面宽百分比）" />
              <input type="range" min="0" max="100" step="1" value={s.posY} onChange={e => patchSubStyle({ posY: Number(e.target.value) })} style={{ width: 80 }} title="纵向位置（画面高百分比）" />
              <button className="po-btn sm" onClick={() => patchSubStyle({ posX: null, posY: null })}>用位置档位</button>
            </>
          ) : <button className="po-btn sm" onClick={() => patchSubStyle({ posX: 50, posY: 78 })} title="按画面百分比定位（如竖屏短视频放在 78% 高度）">自定义位置…</button>}
        </div>
        <div className="po-sub-prev">
          <span style={{
            fontFamily: fam, color: s.color, fontWeight: s.bold ? 700 : 400, fontSize: previewSize + 'px', lineHeight: 1.35,
            WebkitTextStroke: s.box ? '0' : `${Math.max(0, Number(s.stroke) || 0) * 0.5}px ${s.outlineColor}`,
            textShadow: s.shadow ? '0 2px 4px rgba(0,0,0,.85)' : (s.box ? 'none' : `0 0 1px ${s.outlineColor}`),
            background: s.box ? hexRgba(s.outlineColor, s.boxOpacity) : 'transparent',
            padding: s.box ? '2px 9px' : 0, borderRadius: s.box ? 4 : 0, whiteSpace: 'nowrap',
          }}>夜色温柔，剑来！字幕预览</span>
        </div>
        <div className="po-hint">字体来自服务端已登记的中文字体（黑体 / 楷体 / 普惠体 / 竹石体）；硬字幕烧录会重新编码视频，软字幕轨不依赖字体。预览为网页近似效果，实际以 ffmpeg libass 烧录结果为准。</div>
      </div>
    )
  }

  const renderSubtitle = () => {
    if (!view) return null
    const mode = view.subtitle.mode
    const autoLines = view.auto_subtitle || []
    return (
      <>
        <div className="po-row">
          <span className="po-label">字幕来源</span>
          <div className="po-chips">
            {SUB_MODES.map(([k, lb]) => <button key={k} className={'po-chip' + (mode === k ? ' on' : '')} disabled={!!busy} onClick={() => setSubMode(k)}>{lb}</button>)}
          </div>
          <span className="po-hint">当前生效 {view.subtitle.count} 条 · 本段时长 {view.duration || '—'}s</span>
          <button className="po-btn sm" disabled={!!soundBusy || !!busy} onClick={doTranscribe} title="用本段已采用成片的音轨做语音转写（本机 Whisper 或 OpenAI 兼容 ASR 接口），自动写入本段自定义字幕（时间轴按成片时长缩放）">{soundBusy === 'asr' ? '转写中…' : '语音转写字幕（ASR）'}</button>
          {asrOptions.length > 0 && (
            <select className="po-sel" value={asrChoice} disabled={!!soundBusy || !!busy} onChange={e => changeAsr(e.target.value)}
              style={{ maxWidth: 230 }} title={"语音转写引擎与档位（本机 Whisper 首次转写需加载模型，之后复用；空闲 3 分钟自动释放显存）"}>
              {asrOptions.map(([v, lb, tip]) => <option key={v} value={v} title={tip}>{lb}</option>)}
            </select>
          )}
          {asr && !asr.configured && <span className="po-hint po-bad">{asr.hint || '还没有可用的语音转写引擎'}</span>}
        </div>
        {mode === 'off' && <div className="po-empty">本段已设为「不加字幕」：整集 SRT 导出时会跳过本段。</div>}
        {mode === 'auto' && (
          <>
            <div className="po-hint">按对白自动生成：只包含「出声」台词，按语速估算分配时间，超出时长会自动等比压缩到本段时长内。要微调时间或改字幕文本，请切到「自定义」。</div>
            {autoLines.length ? autoLines.map((x, i) => (
              <div className="po-sub-row" key={i}>
                <span className="po-tag">{x.start}s → {x.end}s</span>
                <span className="po-tag">{x.speaker || '—'}</span>
                <span style={{ flex: 1, minWidth: 160 }}>{x.text}</span>
                <span className="po-btn sm" onClick={() => setSubMode('custom')} style={{ display: 'inline-flex', alignItems: 'center' }}>转为自定义</span>
              </div>
            )) : <div className="po-empty">本段没有可生成字幕的出声台词</div>}
          </>
        )}
        {mode === 'custom' && (
          <>
            <div className="po-hint">自定义字幕可逐句改起止时间（秒，相对本段开头）与字幕文本；空文本行不会保存。想改时间轴脚本：先「用自动时间轴重置」再微调。</div>
            <div className="po-row">
              <button className="po-btn sm" onClick={addSubRow}>＋ 加一行</button>
              <button className="po-btn sm" disabled={!!busy} onClick={resetSubAuto}>用自动时间轴重置</button>
              <span className="po-grow" />
              <button className="po-btn primary" disabled={!!busy} onClick={saveSub}>{busy === 'save' ? '保存中…' : '保存字幕'}</button>
            </div>
            {subDraft.lines.length ? subDraft.lines.map((x, i) => (
              <div className="po-sub-row" key={i}>
                <input className="po-sub-time" type="number" step="0.1" min="0" value={x.start} onChange={e => updSub(i, { start: Number(e.target.value) })} title="开始（秒）" />
                <span className="po-hint">→</span>
                <input className="po-sub-time" type="number" step="0.1" min="0" value={x.end} onChange={e => updSub(i, { end: Number(e.target.value) })} title="结束（秒）" />
                <input className="po-sub-txt" value={x.text || ''} maxLength={200} placeholder="字幕文本" onChange={e => updSub(i, { text: e.target.value })} />
                <button className="po-btn sm danger" onClick={() => delSubRow(i)}>删</button>
              </div>
            )) : <div className="po-empty">还没有字幕行，点「加一行」或「用自动时间轴重置」</div>}
            {(view.duration > 0 && subDraft.lines.some(x => Number(x.end) > view.duration + 0.05)) ? <div className="po-hint po-bad">⚠ 有字幕结束时间超过本段时长 {view.duration}s，保存时会自动裁到段尾。</div> : null}
          </>
        )}
        {renderSubStyle()}
      </>
    )
  }

  const renderMediaCard = (kind) => {
    if (!view) return null
    const lb = MEDIA_LABEL[kind]
    const m = view[kind] || {}
    const d = mediaDraft[kind] || { mode: m.mode || 'follow' }
    const isCustom = d.mode === 'custom'
    const srcLabel = m.mode === 'custom' ? '本段自定义' : '跟随整集'
    return (
      <div className="po-card">
        <div className="po-card-h">
          <b>{lb}</b>
          <div className="po-chips">
            <button className={'po-chip' + (!isCustom ? ' on' : '')} disabled={!!busy} onClick={() => setMediaMode(kind, 'follow')}>跟随整集</button>
            <button className={'po-chip' + (isCustom ? ' on' : '')} disabled={!!busy} onClick={() => setMediaMode(kind, 'custom')}>本段自定义</button>
          </div>
          <span className={'po-tag ' + (m.enabled ? 'ok' : 'no')}>{m.enabled ? '当前生效：' + srcLabel : '未启用'}</span>
        </div>
        {!isCustom ? (
          <>
            <div className="po-hint">当前跟随整集设置：{m.enabled ? '启用' : '未启用'}{m.prompt ? ' · 提示词：' + m.prompt : ''}{m.name ? ' · 音频：' + m.name : ''}。可在「整集设置」页统一修改。</div>
            <div className="po-row"><button className="po-btn sm" onClick={() => setSubTab('project')}>打开整集设置 →</button></div>
          </>
        ) : (
          <>
            <div className="po-row">
              <label className="po-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                <input type="checkbox" checked={!!d.enabled} onChange={e => setMediaDraft(x => ({ ...x, [kind]: { ...x[kind], enabled: e.target.checked } }))} /> 启用本段{lb}
              </label>
              <span className="po-label" style={{ minWidth: 0 }}>音频</span>
              {assetSelect(d.assetId, (aid) => setMediaDraft(x => ({ ...x, [kind]: { ...x[kind], assetId: aid } })))}
              {d.assetId ? <button className="po-btn sm" onClick={() => setMediaDraft(x => ({ ...x, [kind]: { ...x[kind], assetId: '' } }))}>清除音频</button> : null}
            </div>
            <textarea className="po-area" rows={2} value={d.prompt || ''} maxLength={1000}
              placeholder={kind === 'music' ? '配乐提示词：例如 低沉钢琴 + 弦乐渐入，悬疑紧张，90BPM' : '环境音提示词：例如 雨夜风声、远处雷声、湿润地面脚步回声'}
              onChange={e => setMediaDraft(x => ({ ...x, [kind]: { ...x[kind], prompt: e.target.value } }))} />
            <div className="po-row">
              <button className="po-btn primary" disabled={!!busy} onClick={() => saveMedia(kind)}>{busy === 'save' ? '保存中…' : '保存本段' + lb}</button>
              <button className="po-btn" disabled={!!busy || !sel.length} onClick={() => batchApply(kind)} title="把提示词/开关/音频套用到左侧勾选的段">{`套用到选中段（${sel.length}）`}</button>
              <span className="po-hint">{kind === 'music' ? '配乐可用素材库里的音乐音频；环境音同理。' : '环境音可写多个关键词，批量套用到同场景的多段。'}</span>
            </div>
            <div className="po-row">
              <span className="po-label" style={{ minWidth: 56 }}>一键生成</span>
              {wfSelect(kind)}
              <button className="po-btn primary" disabled={!!busy || !!genBusy || !(audioWfs[kind] || []).length} onClick={() => genAudio(kind, 'shot')}>{genBusy === 'shot' + kind ? '生成中…' : '生成并绑定到本段'}</button>
              <span className="po-hint">用当前提示词调用本机音频工作流，完成后自动绑定为“本段自定义”。</span>
            </div>
          </>
        )}
      </div>
    )
  }

  const renderMedia = () => (
    <>
      <div className="po-row">
        <button className="po-btn sm" disabled={!!soundBusy || !!busy} onClick={doDeriveSound} title="从本段提示词里的 non_diegetic_music / overall_soundscape（或中文关键词）推导配乐与环境音并填入本段设置；已有自定义提示词的段不会被覆盖">{soundBusy === 'derive' ? '推导中…' : '从提示词推导配乐 / 环境音'}</button>
        <span className="po-hint">自动读提示词的配乐 / 环境音描述，填入本段「自定义」；已有自定义提示词不覆盖。</span>
      </div>
      {renderMediaCard('music')}
      {renderMediaCard('ambience')}
      <div className="po-card">
        <div className="po-card-h"><b>本段混音微调</b>
          <span className="po-hint">只影响本段混音导出；留空 = 跟随顶部「混音导出」面板的全局设置。</span>
        </div>
        <div className="po-row">
          <label className="po-hint" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><input type="checkbox" checked={!!mixDraft.skip} onChange={e => setMixDraft(m => ({ ...m, skip: e.target.checked }))} /> 本段不混入（跳过本段）</label>
          <span className="po-label" style={{ minWidth: 0, marginLeft: 8 }}>保留原声</span>
          <select className="po-sel" value={mixDraft.keep_original || ''} onChange={e => setMixDraft(m => ({ ...m, keep_original: e.target.value }))} title="覆盖全局的“保留原声”">
            <option value="">跟随全局</option>
            <option value="1">保留原声</option>
            <option value="0">不保留原声</option>
          </select>
        </div>
        <div className="po-row">
          <span className="po-label" style={{ minWidth: 0 }}>原声</span>
          <input className="po-inp" style={{ width: 66 }} type="number" step="0.05" min="0" max="2" placeholder="跟随" value={mixDraft.orig_volume} onChange={e => setMixDraft(m => ({ ...m, orig_volume: e.target.value }))} />
          <span className="po-label" style={{ minWidth: 0 }}>配音</span>
          <input className="po-inp" style={{ width: 66 }} type="number" step="0.05" min="0" max="2" placeholder="跟随" value={mixDraft.voice_volume} onChange={e => setMixDraft(m => ({ ...m, voice_volume: e.target.value }))} />
          <span className="po-label" style={{ minWidth: 0 }}>配乐</span>
          <input className="po-inp" style={{ width: 66 }} type="number" step="0.05" min="0" max="2" placeholder="跟随" value={mixDraft.music_volume} onChange={e => setMixDraft(m => ({ ...m, music_volume: e.target.value }))} />
          <span className="po-label" style={{ minWidth: 0 }}>环境音</span>
          <input className="po-inp" style={{ width: 66 }} type="number" step="0.05" min="0" max="2" placeholder="跟随" value={mixDraft.ambience_volume} onChange={e => setMixDraft(m => ({ ...m, ambience_volume: e.target.value }))} />
        </div>
        <div className="po-row">
          <span className="po-label" style={{ minWidth: 0 }}>配音偏移（秒）</span>
          <input className="po-inp" style={{ width: 76 }} type="number" step="0.1" min="-3" max="3" placeholder="0" value={mixDraft.voice_offset} onChange={e => setMixDraft(m => ({ ...m, voice_offset: e.target.value }))} title="正数=整段配音往后延，负数=提前；范围 -3~3 秒" />
          <span className="po-hint">正数把本段所有配音往后推，负数提前（-3~3 秒）</span>
          <span className="po-grow" />
          <button className="po-btn primary" disabled={!!busy} onClick={saveSegMix}>{busy === 'save' ? '保存中…' : '保存本段混音微调'}</button>
        </div>
      </div>
    </>
  )

  const renderProject = () => (
    <>
      <div className="po-hint">「整集设置」是本集/本项目的统一后期设置：各段设为「跟随整集」时使用这里的配乐与环境音。保存后可一键让本集或全项目所有段跟随。</div>
      <div className="po-proj-grid">
        {['music', 'ambience'].map(kind => {
          const d = projDraft[kind] || {}
          return (
            <div className="po-card" key={kind}>
              <div className="po-card-h"><b>整集{kind === 'music' ? '连续配乐' : '环境音'}</b>
                <label className="po-hint" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><input type="checkbox" checked={!!d.enabled} onChange={e => setProjDraft(x => ({ ...x, [kind]: { ...x[kind], enabled: e.target.checked } }))} /> 启用</label>
              </div>
              <div className="po-row">
                <span className="po-label">音频</span>
                {assetSelect(d.assetId, (aid) => setProjDraft(x => ({ ...x, [kind]: { ...x[kind], assetId: aid } })))}
                {d.assetId ? <button className="po-btn sm" onClick={() => setProjDraft(x => ({ ...x, [kind]: { ...x[kind], assetId: '' } }))}>清除音频</button> : null}
              </div>
              <textarea className="po-area" rows={2} value={d.prompt || ''} maxLength={1000}
                placeholder={kind === 'music' ? '整集连续配乐提示词：例如 全片统一钢琴主题，悬疑克制，随剧情逐渐加强' : '整集环境音提示词：例如 全片雨夜底噪、雷声与远处车流'}
                onChange={e => setProjDraft(x => ({ ...x, [kind]: { ...x[kind], prompt: e.target.value } }))} />
              <div className="po-row">
                <span className="po-label" style={{ minWidth: 56 }}>一键生成</span>
                {wfSelect(kind)}
                <button className="po-btn primary" disabled={!!busy || !!genBusy || !(audioWfs[kind] || []).length} onClick={() => genAudio(kind, 'project')}>{genBusy === 'project' + kind ? '生成中…' : '生成并绑定到整集'}</button>
              </div>
            </div>
          )
        })}
      </div>
      <div className="po-row">
        <button className="po-btn primary" disabled={!!busy} onClick={() => saveProjectPost()}>{busy === 'proj' ? '保存中…' : '保存整集设置'}</button>
        <button className="po-btn" disabled={!!busy} onClick={() => applyProject(['music', 'ambience'], 'episode')}>让本集所有段跟随整集</button>
        <button className="po-btn" disabled={!!busy} onClick={() => applyProject(['music', 'ambience'], 'all')}>套用到全项目（所有集）</button>
        <span className="po-hint">套用会把目标段的配乐/环境音改为「跟随整集」。</span>
      </div>
    </>
  )

  if (!sid) return <div className="po-empty">请先选择一集</div>
  const cn = (n) => pad2 ? pad2(n) : String(n).padStart(2, '0')
  return (
    <div className="po-wrap">
      <div className="po-top">
        <b style={{ fontSize: 13.5 }}>后期工作台</b>
        <div className="po-stats">
          <span className="po-stat">段落 <b>{stats.segs}</b></span>
          <span className="po-stat">总时长 <b>{ov ? ov.total_duration : '—'}s</b></span>
          <span className="po-stat">对白 <b>{stats.dc}</b> 句 · 已配音 <b>{stats.vc}</b></span>
          <span className="po-stat">有字幕 <b>{stats.sub}</b> 段</span>
          <span className="po-stat">配乐 <b>{stats.mus}</b> 段</span>
          <span className="po-stat">环境音 <b>{stats.amb}</b> 段</span>
          {stats.pstale ? <span className="po-stat warn" title="提示词待更新：需在导演台重新生成提示词">提示词待更 <b>{stats.pstale}</b></span> : null}
          {stats.vstale ? <span className="po-stat warn" title="成片需更新：提示词已更新或故事档案已变更，需重新出片">成片待更 <b>{stats.vstale}</b></span> : null}
          {stats.arch ? <span className="po-stat warn" title="故事档案已变更，提示词/成片需复核">档案待复核 <b>{stats.arch}</b></span> : null}
        </div>
        <span className="po-grow" />
        {regenTargets.length ? <button className="po-btn" disabled={!!genBusy} onClick={regenStale} title="对「成片需更新」且有提示词的段提交重新出片（保留原采用版本；一次最多 12 段）">{genBusy === 'regen' ? '重新出片中…' : `批量重新出片（${regenTargets.length}）`}</button> : null}
        <button className="po-btn" onClick={() => { loadOverview(false); if (selId) loadShot(selId); toast('已刷新后期数据') }}>刷新</button>
        <button className={'po-btn' + (mixOpen ? '' : ' primary')} onClick={() => setMixOpen(v => !v)} title="把采纳成片 + 逐句配音 + 配乐 + 环境音混成一个 MP4">混音导出</button>
        <button className="po-btn" onClick={() => setTab && setTab('deliver')} title="到「交付」串接成片与导出台账">去交付 →</button>
      </div>

      {mixOpen && (
        <div className="po-card">
          <div className="po-card-h"><b>混音导出成片</b>
            <span className="po-hint">按段顺序把采纳成片串接后混入：逐句配音（按配音时间点延后叠加）+ 生效的配乐 + 环境音；输出 MP4 到项目素材。字幕可选不处理 / 嵌入可开关的软字幕轨（不烧录画面）/ 按项目字幕样式烧录硬字幕（重新编码，中文由服务端字体渲染）。</span>
          </div>
          <div className="po-row">
            <span className={'po-tag ' + (mixScopeIds ? (mixScopeEmpty ? 'warn' : 'ok') : '')} title="混音范围跟随段落筛选：筛选非「全部」时只混音筛选出的段（按整集顺序）">
              {mixScopeIds ? `当前筛选「${mixScopeName}」：仅混音 ${filtered.length} 段（其余段不参与）` : '范围：整集全部段落'}
            </span>
            {mixScopeEmpty ? <span className="po-hint">当前筛选没有段落，无法提交混音；请切换筛选或选「全部」。</span> : null}
          </div>
          <div className="po-row">
            <label className="po-hint" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><input type="checkbox" checked={!!mix.only_accepted} onChange={e => setMix(m => ({ ...m, only_accepted: e.target.checked }))} /> 仅已通过审核的段</label>
            <label className="po-hint" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><input type="checkbox" checked={!!mix.keep_original} onChange={e => setMix(m => ({ ...m, keep_original: e.target.checked }))} /> 保留原声（有配音/配乐/环境音时压低）</label>
            <label className="po-hint" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }} title="不勾时统一按 1280×720@24 输出；勾选时按第一段成片的分辨率输出"><input type="checkbox" checked={!!mix.keep_resolution} onChange={e => setMix(m => ({ ...m, keep_resolution: e.target.checked }))} /> 保留原片分辨率（不勾=1280×720）</label>
          </div>
          <div className="po-row">
            <span className="po-label">字幕处理</span>
            <div className="po-chips">
              {[['none', '不加字幕'], ['soft', '嵌入软字幕轨'], ['burn', '烧录硬字幕']].map(([k, lb]) => (
                <button key={k} className={'po-chip' + ((mix.subtitle_export || 'soft') === k ? ' on' : '')} disabled={!!genBusy} onClick={() => setMix(m => ({ ...m, subtitle_export: k }))}>{lb}</button>
              ))}
            </div>
            <span className="po-hint">{((mix.subtitle_export || 'soft') === 'burn') ? ('按项目字幕样式「' + curStyleLabel + '」烧录进画面（需字体，已由服务端登记）') : ((mix.subtitle_export || 'soft') === 'soft' ? 'MP4 内可开关的字幕轨，不烧录、不依赖字体、不改画质' : '不嵌入也不烧录字幕')}</span>
            {((mix.subtitle_export || 'soft') === 'burn') ? <button className="po-btn sm" onClick={() => setSubTab('subtitle')} title="到本段「字幕」页修改整集字幕样式">改字幕样式…</button> : null}
          </div>
          <div className="po-row">
            <span className="po-label" style={{ minWidth: 0 }}>原声</span>
            <input className="po-inp" style={{ width: 64 }} type="number" step="0.05" min="0" max="2" value={mix.orig_volume} onChange={e => setMix(m => ({ ...m, orig_volume: e.target.value }))} title="无新增音频时不受影响" />
            <span className="po-label" style={{ minWidth: 0 }}>配音</span>
            <input className="po-inp" style={{ width: 64 }} type="number" step="0.05" min="0" max="2" value={mix.voice_volume} onChange={e => setMix(m => ({ ...m, voice_volume: e.target.value }))} />
            <span className="po-label" style={{ minWidth: 0 }}>配乐</span>
            <input className="po-inp" style={{ width: 64 }} type="number" step="0.05" min="0" max="2" value={mix.music_volume} onChange={e => setMix(m => ({ ...m, music_volume: e.target.value }))} />
            <span className="po-label" style={{ minWidth: 0 }}>环境音</span>
            <input className="po-inp" style={{ width: 64 }} type="number" step="0.05" min="0" max="2" value={mix.ambience_volume} onChange={e => setMix(m => ({ ...m, ambience_volume: e.target.value }))} />
          </div>
          <div className="po-row">
            <button className="po-btn primary" disabled={!!genBusy || !!busy || mixScopeEmpty} onClick={runMix} title={mixScopeEmpty ? '当前筛选没有段落' : (mixScopeIds ? `按当前筛选「${mixScopeName}」混音 ${filtered.length} 段` : '把整集采纳成片 + 逐句配音 + 配乐 + 环境音混成一个 MP4')}>{genBusy === 'mix' ? '混音中…' : (mixScopeIds ? `开始混音导出（筛选 ${filtered.length} 段）` : '开始混音导出')}</button>
            <button className="po-btn" onClick={() => setMixOpen(false)}>取消</button>
            <span className="po-hint">当前素材：有字幕 {stats.sub} 段 · 配乐 {stats.mus} 段 · 环境音 {stats.amb} 段 · 已配音 {stats.vc} 句</span>
          </div>
        </div>
      )}

      <div className="po-tlbar">
        <span className="po-hint">时间轴</span>
        <div className="po-tl" style={{ flex: 1 }}>
          {list.map(s => (
            <div key={s.id} className={'po-tl-seg' + (s.id === selId ? ' on' : '')} style={{ flexGrow: Math.max(0.6, Number(s.duration) || 3), flexBasis: 0 }}
              onClick={() => setSelId(s.id)} title={`片段 ${cn(s.idx)} · ${s.title || ''} · ${s.duration}s`}>
              <span className="po-tl-t">{cn(s.idx)} · {s.title || '未命名'} · {s.duration}s</span>
              <span className="po-tl-dots">
                <i className={'po-dot' + (s.dialogue_count > 0 && s.voiced_count >= s.dialogue_count ? ' on' : '')} title={'配音 ' + s.voiced_count + '/' + s.dialogue_count} />
                <i className={'po-dot' + (s.subtitle_count > 0 && s.subtitle_mode !== 'off' ? ' blue' : '')} title={'字幕 ' + s.subtitle_count + ' 条'} />
                <i className={'po-dot' + (s.music_on ? ' purple' : '')} title={'配乐' + (s.music_on ? '已启用' : '未启用') + '（' + (s.music_mode === 'custom' ? '本段' : '跟随整集') + '）'} />
                <i className={'po-dot' + (s.ambience_on ? ' warn' : '')} title={'环境音' + (s.ambience_on ? '已启用' : '未启用')} />
              </span>
            </div>
          ))}
          {!list.length && <span className="po-hint">还没有段落，先在剧本页一键解析剧本生成段落</span>}
        </div>
      </div>

      <div className="po-main">
        <div className="po-side">
          <div className="po-filters">
            {FILTERS.map(([k, lb]) => <button key={k} className={'po-filter' + (filter === k ? ' on' : '')} onClick={() => setFilter(k)}>{lb}</button>)}
          </div>
          <div className="po-row">
            <label className="po-hint" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <input type="checkbox" checked={allFilteredSel} onChange={() => setSel(allFilteredSel ? [] : filtered.map(s => s.id))} /> 全选匹配（{filtered.length}）
            </label>
          </div>
          <div className="po-list">
            {filtered.map(s => (
              <div key={s.id} className={'po-item' + (s.id === selId ? ' on' : '')} onClick={() => setSelId(s.id)}>
                <div className="po-item-h">
                  <input type="checkbox" checked={selSet.has(s.id)} onClick={e => e.stopPropagation()} onChange={() => toggleSel(s.id)} title="勾选用于批量套用" />
                  <b>片段 {cn(s.idx)}</b><span>{s.title || '未命名'}</span>
                </div>
                <div className="po-item-dots">
                  <span className={'po-tag ' + (s.dialogue_count > 0 && s.voiced_count >= s.dialogue_count ? 'ok' : (s.voiced_count > 0 ? 'warn' : 'no'))}>配音 {s.voiced_count}/{s.dialogue_count}</span>
                  <span className={'po-tag ' + (s.subtitle_count > 0 && s.subtitle_mode !== 'off' ? 'ok' : 'no')}>{s.subtitle_mode === 'off' ? '无字幕' : '字幕 ' + s.subtitle_count}</span>
                  <span className={'po-tag ' + (s.music_on ? 'ok' : 'no')}>配乐{s.music_on ? '✓' : '—'}</span>
                  <span className={'po-tag ' + (s.ambience_on ? 'ok' : 'no')}>环境{s.ambience_on ? '✓' : '—'}</span>
                  {s.prompt_stale ? <span className="po-tag warn" title={s.prompt_stale}>提示词待更</span> : null}
                  {s.video_stale ? <span className="po-tag warn" title={s.video_stale}>成片待更</span> : null}
                  {s.archive_review ? <span className="po-tag warn" title="故事档案已变更，需复核提示词 / 成片">档案待复核</span> : null}
                </div>
              </div>
            ))}
            {!filtered.length && <div className="po-hint">当前筛选没有匹配的段落</div>}
          </div>
        </div>

        <div className="po-editor">
          <div className="po-ed-head">
            <b>{view ? `片段 ${cn(view.idx)} · ${view.title || '未命名'}` : '未选择段落'}</b>
            {curMeta ? <span className="po-ed-sub">{curMeta.duration}s · {curMeta.has_video ? '已有成片' : '未出片'} · {curMeta.review === 'accepted' ? '已通过' : curMeta.review === 'rework' ? '需返工' : '待审核'}</span> : null}
            <span className="po-grow" />
            <button className="po-btn sm" disabled={idxInList <= 0} onClick={() => setSelId(list[idxInList - 1].id)}>← 上一段</button>
            <button className="po-btn sm" disabled={idxInList < 0 || idxInList >= list.length - 1} onClick={() => setSelId(list[idxInList + 1].id)}>下一段 →</button>
          </div>
          <div className="po-tabs">
            {poTabs.keys.map(k => (
              <button key={k} className={'po-tab' + (subTab === k ? ' on' : '')} onClick={() => setSubTab(k)}>{PO_TAB_LABELS[k] || k}</button>
            ))}
          </div>
          <div className="po-pane">
            {!view && <div className="po-empty">正在读取本段后期设置…</div>}
            {view && subTab === 'dialogue' && renderDialogue()}
            {view && subTab === 'subtitle' && renderSubtitle()}
            {view && subTab === 'media' && renderMedia()}
            {subTab === 'project' && renderProject()}
          </div>
        </div>
      </div>
    </div>
  )
}
