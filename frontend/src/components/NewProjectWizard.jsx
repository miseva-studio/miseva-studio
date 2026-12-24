import React, { useEffect, useMemo, useRef, useState } from 'react'
import { get, post } from '../api.js'
import { toast } from '../ui.js'
import '../projectWizard.css'

/* 新建项目向导：上传原文 / AI 编剧（梗概→大纲→第一场）/ 整曲 MV（原曲→歌词→按乐句排镜）/ 续卷交接（带入上卷前情与档案） */

const ENTRIES = [
  { id: 'import', icon: '📄', title: '上传原文', source: '已有正文', desc: '粘贴小说或剧本，整理人物和分场', steps: ['导入原文', '识别人物与分场', '核对剧本'] },
  { id: 'ai', icon: '✦', title: 'AI 编剧', source: '有个想法', desc: '从一句梗概出发，写大纲和剧本', steps: ['给出梗概', '确认大纲', '写第一场'] },
  { id: 'mv', icon: '♪', title: '整曲 MV', source: '已有歌曲', desc: '从原曲出发，跟着歌词与节奏排镜', steps: ['放入原曲', '校准歌词', '按乐句排镜'] },
  { id: 'handoff', icon: '↪', title: '续卷交接', source: '已有上卷', desc: '带入上卷前情、人物与未回收伏笔，开始新一卷', steps: ['选择上卷', '确认带入', '创建新卷'] },
]

const GENRES = ['都市逆袭', '古装宫斗', '玄幻修仙', '悬疑推理', '甜宠恋爱', '战神归来', '校园青春', '家庭伦理']
const STYLES = [
  ['写实电影感', '写实电影质感，自然肤色与真实光影，浅景深，电影级调色'],
  ['国漫厚涂', '国漫厚涂质感，线条干净，光影层次分明，高饱和不过曝'],
  ['赛博霓虹', '青紫霓虹、高饱和、雨夜反光、科技感建筑'],
  ['冷冽悬疑', '冷色调、低饱和、雨夜霓虹、浅景深、手持跟拍'],
  ['暖调治愈', '暖金色阳光、柔和逆光、浅景深、慢镜头'],
]
const EP_COUNTS = [5, 10, 20, 30]
const EP_DURS = [[60, '60 秒'], [90, '90 秒'], [120, '120 秒']]
const ASPECTS = [['9:16', '9:16 竖屏'], ['16:9', '16:9 横屏'], ['1:1', '1:1 方形']]

const styleNoteOf = (name) => (STYLES.find(s => s[0] === name) || ['', ''])[1] || ''

/* 与后端 wizard.mv_lines 对齐：LRC 按时间戳，纯文本按字数比例分配整曲时长 */
function parseLyricLines(lyrics, duration) {
  const raw = String(lyrics || '').replace(/\r/g, '').split('\n').map(s => s.trim()).filter(Boolean)
  if (!raw.length) return []
  const dur = Number(duration) || 0
  const hasTs = raw.some(l => /^\[\d{1,2}:\d{2}/.test(l))
  let items = []
  if (hasTs) {
    const entries = []
    raw.forEach(l => {
      const m = l.match(/^((?:\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\])+)(.*)$/)
      if (!m) return
      const text = m[2].trim()
      const re = /\[(\d{1,2}):(\d{2}(?:[.:]\d{1,3})?)\]/g
      let t
      while ((t = re.exec(m[1]))) entries.push({ st: Number(t[1]) * 60 + Number(String(t[2]).replace(':', '.')), text })
    })
    entries.sort((a, b) => a.st - b.st)
    entries.forEach((e, i) => {
      if (!e.text) return  // 纯时间戳行只作为上一句的结束边界
      const en = entries[i + 1] ? entries[i + 1].st : Math.max(e.st + 2, dur || e.st + 4)
      items.push({ text: e.text, start: e.st, end: en })
    })
  } else {
    const total = dur > 0 ? dur : Math.max(15, raw.length * 4)
    const weights = raw.map(l => Math.max(1, l.replace(/\s/g, '').length))
    const sum = weights.reduce((a, b) => a + b, 0) || 1
    let acc = 0
    items = raw.map((text, i) => { const st = acc; acc += total * weights[i] / sum; return { text, start: st, end: acc } })
  }
  return items.map((it, i) => {
    let start = Math.max(0, Number(it.start) || 0)
    let end = Math.max(start + 1, Number(it.end) || start + 2)
    if (dur > 0) end = Math.min(end, Math.max(dur, start + 1))
    return { idx: i + 1, text: it.text, start: Math.round(start * 100) / 100, end: Math.round(end * 100) / 100, duration: Math.max(2, Math.round(end - start)) }
  })
}

const fmtTime = (s) => {
  const t = Math.max(0, Number(s) || 0)
  return Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0')
}
const fmtSec = (s) => (Math.max(0, Number(s) || 0).toFixed(1)) + 's'
const fmtDateMs = (ms) => {
  if (!ms) return ''
  const d = new Date(ms < 1e12 ? ms * 1000 : ms)
  const p = (x) => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function Steps({ steps, cur }) {
  return (
    <div className="npw-steps">
      {steps.map((s, i) => (
        <React.Fragment key={s}>
          {i > 0 && <span className="npw-step-arrow">→</span>}
          <span className={'npw-step' + (i + 1 === cur ? ' on' : '') + (i + 1 < cur ? ' done' : '')}>
            <i>{i + 1 < cur ? '✓' : i + 1}</i>{s}
          </span>
        </React.Fragment>
      ))}
    </div>
  )
}

export default function NewProjectWizard({ open, onClose, onCreated }) {
  const [mode, setMode] = useState('')
  const [sub, setSub] = useState(1)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const docRef = useRef(null)
  const songRef = useRef(null)
  const hoFileRef = useRef(null)

  // 上传原文
  const [doc, setDoc] = useState(null)
  const [paste, setPaste] = useState('')
  const [importParse, setImportParse] = useState(true)

  // AI 编剧
  const [idea, setIdea] = useState('')
  const [genre, setGenre] = useState('')
  const [style, setStyle] = useState('写实电影感')
  const [episodes, setEpisodes] = useState(10)
  const [epDur, setEpDur] = useState(90)
  const [aspect, setAspect] = useState('9:16')
  const [outline, setOutline] = useState(null)
  const [scriptScope, setScriptScope] = useState('scene')
  const [script, setScript] = useState(null)

  // 整曲 MV
  const [song, setSong] = useState(null)
  const [lyrics, setLyrics] = useState('')
  const [mvAspect, setMvAspect] = useState('9:16')
  const [mvStyle, setMvStyle] = useState('写实电影感')

  // 续卷交接
  const [handoffs, setHandoffs] = useState([])
  const [handoffSel, setHandoffSel] = useState(null)
  const [hoBible, setHoBible] = useState(true)
  const [hoPlan, setHoPlan] = useState(true)
  const [hoWrite, setHoWrite] = useState(true)

  const reset = () => {
    setMode(''); setSub(1); setName(''); setBusy(''); setErr('')
    setDoc(null); setPaste(''); setImportParse(true)
    setIdea(''); setGenre(''); setStyle('写实电影感'); setEpisodes(10); setEpDur(90); setAspect('9:16')
    setOutline(null); setScriptScope('scene'); setScript(null)
    setSong(null); setLyrics(''); setMvAspect('9:16'); setMvStyle('写实电影感')
    setHandoffs([]); setHandoffSel(null); setHoBible(true); setHoPlan(true); setHoWrite(true)
  }

  useEffect(() => { if (open) reset() }, [open])
  useEffect(() => {
    if (!open) return
    const onKey = (e) => { if (e.key === 'Escape' && !busy && onClose) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, busy, onClose])

  const entry = ENTRIES.find(e => e.id === mode)
  const mvLines = useMemo(() => parseLyricLines(lyrics, song ? song.duration : 0), [lyrics, song])

  const chooseMode = (m) => { setMode(m); setSub(1); setErr('') }
  const backToEntries = () => { if (busy) return; setMode(''); setSub(1); setErr('') }

  /* ---------- 续卷交接：读取交接单列表 / 选择 / 上传 ---------- */
  useEffect(() => {
    if (!open || mode !== 'handoff' || sub !== 1) return
    let alive = true
    setBusy('handoffs')
    get('/api/handoffs').then(r => { if (alive) setHandoffs((r && r.handoffs) || []) })
      .catch(e => { if (alive) setErr('读取交接单失败：' + (e.message || e)) })
      .finally(() => { if (alive) setBusy('') })
    return () => { alive = false }
  }, [open, mode, sub])

  const pickHandoff = async (h) => {
    if (!h) return
    setErr('')
    setHandoffSel(h)
    if (!name.trim()) setName((`《${h.project_name || '上卷'}》· 续卷`).slice(0, 60))
    if (!h._upload) {
      try {
        const g = await get(`/api/projects/${encodeURIComponent(h.project_id)}/bible/handoff`)
        const t = (g && g.handoff && g.handoff.text) || ''
        if (t) setHandoffSel({ ...h, text: t, summary: String(t).slice(0, 600) })
      } catch (e) {}
    }
    setSub(2)
  }

  const onPickHandoffFile = async (e) => {
    const f = e.target.files && e.target.files[0]
    e.target.value = ''
    if (!f) return
    setErr('')
    try {
      const txt = await f.text()
      const obj = JSON.parse(txt)
      if (!obj || obj.format !== 'miseva-series-handoff' || !String(obj.text || '').trim()) {
        throw new Error('不是有效的续卷交接单 JSON（需要 miseva-series-handoff 且包含正文）')
      }
      const src = obj.source || {}
      const h = {
        _upload: true, _handoff: obj, project_id: '', project_name: String(src.title || '上传的交接单'),
        episode: Number(src.episode) || 0, episodeTitle: String(src.episodeTitle || ''), totalEpisodes: Number(src.totalEpisodes) || 0,
        at: Number(src.at) || 0, summary: String(obj.text || '').slice(0, 600), text: String(obj.text || ''),
        chars: String(obj.text || '').length, has_bible: false, engine: obj.engine || '', note: (obj.story && obj.story.note) || '',
      }
      pickHandoff(h)
    } catch (e2) { setErr('读取交接单失败：' + (e2.message || e2)) }
  }

  const createHandoff = async () => {
    const h = handoffSel
    if (!h) { setErr('请先选择上卷交接单'); return }
    setBusy('create'); setErr('')
    try {
      const body = { name: name.trim(), import_bible: !!(hoBible && h.has_bible && !h._upload), import_plan: !!hoPlan, write_scene: !!hoWrite }
      if (h._upload) body.handoff = h._handoff
      else body.source_pid = h.project_id
      const res = await post('/api/wizard/from-handoff', body)
      const bits = []
      if (res.bible && res.bible.imported) bits.push(`带入档案：人物 ${(res.bible.stats || {}).people || 0} · 未收伏笔 ${(res.bible.stats || {}).openThreads || 0}`)
      bits.push(res.engine === 'ai' ? 'AI 已写第 1 集第一场' : '已放入开篇占位稿')
      toast(`续卷项目已创建：${res.segments || 0} 段 · ${res.shots || 0} 镜（${bits.join('；')}）`)
      if (onCreated) onCreated(res)
    } catch (e) { setErr(e.message || '创建失败') }
    setBusy('')
  }

  /* ---------- 上传原文 ---------- */
  const onPickDoc = async (e) => {
    const f = e.target.files && e.target.files[0]
    e.target.value = ''
    if (!f) return
    setErr(''); setBusy('doc')
    try {
      const fd = new FormData()
      fd.append('file', f)
      const r = await fetch('/api/uploads/script', { method: 'POST', body: fd })
      const j = await r.json()
      if (!r.ok) throw new Error(j.detail || '上传失败')
      if (!String(j.content || '').trim()) throw new Error('文件里没有文字内容')
      setDoc({ title: j.title || f.name, content: j.content, chars: j.chars || j.content.length, filename: j.filename || f.name })
      if (!name.trim()) setName(j.title || f.name)
      setSub(2)
    } catch (e2) { setErr('解析失败：' + (e2.message || e2)) }
    setBusy('')
  }

  const usePaste = () => {
    const t = paste.trim()
    if (!t) { setErr('请先粘贴原文'); return }
    setErr('')
    setDoc({ title: name.trim() || '粘贴的剧本', content: t, chars: t.length, filename: '粘贴文本' })
    if (!name.trim()) setName('粘贴的剧本')
    setSub(2)
  }

  const sceneEstimate = (text) => {
    const t = String(text || '')
    const n = (t.match(/场景\s*\d|第[一二三四五六七八九十百0-9]+场|^\s*(?:内景|外景|INT\.|EXT\.)/mg) || []).length
    return n > 0 ? n : Math.max(1, Math.round(t.replace(/\s+/g, '').length / 80))
  }

  const createImport = async () => {
    if (!doc || !doc.content.trim()) { setErr('原文内容为空'); return }
    setBusy('create'); setErr('')
    const nm = name.trim() || doc.title || '导入原文项目'
    try {
      const res = await post('/api/wizard/create', {
        mode: 'import', name: nm, description: '',
        script: { title: doc.title || nm, content: doc.content },
        parse: importParse,
        plan: { source: 'import', mode: 'quick', projectName: nm, text: doc.content.slice(0, 200000) },
      })
      toast(`项目已创建「${nm}」${res.segments ? `：已分 ${res.segments} 段 · ${res.shots} 镜` : '，可在剧本页继续拆段'}`)
      if (onCreated) onCreated(res)
    } catch (e) { setErr(e.message || '创建失败') }
    setBusy('')
  }

  /* ---------- AI 编剧 ---------- */
  const genOutline = async () => {
    if (!idea.trim()) { setErr('请先写下故事梗概或想法'); return }
    setBusy('outline'); setErr('')
    try {
      const res = await post('/api/wizard/outline', { idea: idea.trim(), genre, style, episodes, episode_duration: epDur })
      const o = res.outline || {}
      setOutline({
        title: o.title || name || '未命名短剧', logline: o.logline || '', synopsis: o.synopsis || '',
        characters: Array.isArray(o.characters) ? o.characters : [],
        episodes: Array.isArray(o.episodes) ? o.episodes : [],
      })
      if (!name.trim() && o.title) setName(o.title)
      setSub(2)
    } catch (e) { setErr(e.message || '生成大纲失败') }
    setBusy('')
  }

  const setO = (patch) => setOutline(o => ({ ...o, ...patch }))
  const setChar = (i, k, v) => setOutline(o => ({ ...o, characters: (o.characters || []).map((c, j) => j === i ? { ...c, [k]: v } : c) }))
  const delChar = (i) => setOutline(o => ({ ...o, characters: (o.characters || []).filter((_, j) => j !== i) }))
  const addChar = () => setOutline(o => ({ ...o, characters: [...(o.characters || []), { name: '', role: '配角', desc: '' }] }))
  const setEp = (i, k, v) => setOutline(o => ({ ...o, episodes: (o.episodes || []).map((e, j) => j === i ? { ...e, [k]: v } : e) }))
  const delEp = (i) => setOutline(o => ({ ...o, episodes: (o.episodes || []).filter((_, j) => j !== i) }))
  const addEp = () => setOutline(o => ({ ...o, episodes: [...(o.episodes || []), { no: (o.episodes || []).length + 1, title: '', summary: '' }] }))

  const genScript = async () => {
    if (!outline) return
    setBusy('script'); setErr('')
    try {
      const res = await post('/api/wizard/script', { idea: idea.trim(), outline, scope: scriptScope, episode_index: 1, genre, style })
      const t = (outline.episodes && outline.episodes[0] && outline.episodes[0].title) || outline.title || '第1集'
      setScript({ title: t, content: res.content || '', scope: scriptScope })
      setSub(3)
    } catch (e) { setErr(e.message || '写剧本失败') }
    setBusy('')
  }

  const createAI = async () => {
    if (!script || !script.content.trim()) { setErr('剧本正文为空'); return }
    setBusy('create'); setErr('')
    const nm = name.trim() || (outline && outline.title) || 'AI 编剧项目'
    const sn = styleNoteOf(style)
    const chars = (outline.characters || []).map(c => `- ${c.name || ''}（${c.role || ''}）：${c.desc || ''}`).join('\n')
    const eps = (outline.episodes || []).map(e => `第${e.no || ''}集 ${e.title || ''}：${e.summary || ''}`).join('\n')
    const epGuide = `【题材】${genre || '不限'}\n【画风】${style}\n【故事梗概】${outline.synopsis || ''}\n【主要人物】\n${chars}\n【分集大纲】\n${eps}`.slice(0, 4000)
    try {
      const res = await post('/api/wizard/create', {
        mode: 'ai', name: nm, description: (outline.logline || outline.synopsis || '').slice(0, 400),
        script: { title: `第1集 ${script.title || ''}`.trim(), content: script.content },
        parse: true,
        plan: {
          source: 'ai', mode: 'quick', idea: idea.trim(), projectName: nm,
          aspect, aspects: [aspect], aesthetic: 'free', styleNote: sn,
          visualBrief: `${sn}${outline.logline ? `\n卖点：${outline.logline}` : ''}`.slice(0, 3000),
          episodeGuide: epGuide,
        },
      })
      toast(`项目已创建「${nm}」：已写第 1 集并拆为 ${res.segments || 0} 段 · ${res.shots || 0} 镜`)
      if (onCreated) onCreated(res)
    } catch (e) { setErr(e.message || '创建失败') }
    setBusy('')
  }

  /* ---------- 整曲 MV ---------- */
  const onPickSong = async (e) => {
    const f = e.target.files && e.target.files[0]
    e.target.value = ''
    if (!f) return
    if (!/\.(mp3|wav|flac|m4a|ogg|aac)$/i.test(f.name)) { setErr('仅支持 MP3 / WAV / FLAC / M4A / OGG / AAC'); return }
    if (!f.size) { setErr('音频文件是空的'); return }
    setErr(''); setBusy('song')
    try {
      const fd = new FormData()
      fd.append('file', f)
      const r = await fetch('/api/uploads/audio', { method: 'POST', body: fd })
      const j = await r.json()
      if (!r.ok) throw new Error(j.detail || '上传失败')
      setSong({ url: j.url, name: j.name || f.name, duration: Number(j.duration) || 0, size: j.size || f.size })
      const stem = (j.name || f.name || '').replace(/\.[^.]+$/, '')
      if (!name.trim()) setName(stem.length > 28 ? stem.slice(0, 28) : stem)
    } catch (e2) { setErr('上传失败：' + (e2.message || e2)) }
    setBusy('')
  }

  const createMV = async () => {
    if (!song) { setErr('请先选择原曲'); return }
    setBusy('create'); setErr('')
    const nm = name.trim() || song.name.replace(/\.[^.]+$/, '') || '未命名 MV'
    const sn = styleNoteOf(mvStyle)
    try {
      const res = await post('/api/wizard/create', {
        mode: 'mv', name: nm,
        description: `整曲 MV · 原曲 ${song.name} · ${Math.round(song.duration || 0)}s · ${mvLines.length || 1} 句`,
        script: { title: nm, content: lyrics },
        parse: false,
        plan: {
          source: 'mv', mode: 'quick', projectName: nm, aspect: mvAspect, aspects: [mvAspect],
          aesthetic: 'free', styleNote: sn, visualBrief: sn,
          episodeGuide: `整曲 MV：原曲 ${song.name}。每句歌词一个镜头，按乐句时长（秒）安排画面，情绪跟着歌词走；镜头衔接以硬切与跟拍为主。`,
        },
        mv: { audio_url: song.url, audio_name: song.name, duration: song.duration || 0, lyrics },
      })
      toast(`MV 项目已创建「${nm}」：${res.segments || 0} 句 · ${res.shots || 0} 镜`)
      if (onCreated) onCreated(res)
    } catch (e) { setErr(e.message || '创建失败') }
    setBusy('')
  }

  if (!open) return null

  const maskClose = (e) => { if (e.target === e.currentTarget && !busy && onClose) onClose() }

  return (
    <div className="npw-mask" onMouseDown={maskClose}>
      <div className="npw-modal" role="dialog" aria-label="新建项目">
        <div className="npw-head">
          <div className="npw-head-l">
            <b className="npw-title">新建项目</b>
            {entry && <Steps steps={entry.steps} cur={sub} />}
          </div>
          <button className="npw-x" onClick={() => { if (!busy && onClose) onClose() }} title="关闭" aria-label="关闭">×</button>
        </div>

        <div className="npw-body">
          {err && <div className="npw-err">{err}</div>}

          {!mode && (
            <>
              <div className="npw-lead">从哪儿开始？选一个入口，三步建好项目，直接进入短剧工作室。</div>
              <div className="npw-entries">
                {ENTRIES.map(e => (
                  <button key={e.id} className="npw-entry" onClick={() => chooseMode(e.id)} type="button">
                    <span className="npw-entry-ic">{e.icon}</span>
                    <span className="npw-entry-badge">{e.source}</span>
                    <span className="npw-entry-tt">{e.title}</span>
                    <span className="npw-entry-ds">{e.desc}</span>
                    <span className="npw-entry-st">{e.steps.join(' · ')}</span>
                  </button>
                ))}
              </div>
              <div className="npw-field">
                <label className="npw-lb">项目名称 <i>可留空，选文件后自动填</i></label>
                <input className="npw-input" value={name} maxLength={60} onChange={e => setName(e.target.value)} placeholder="例如：被退婚后我觉醒了" />
              </div>
            </>
          )}

          {mode === 'import' && sub === 1 && (
            <>
              <div className="npw-pane-head"><b>导入原文</b><span>粘贴小说或剧本，支持 TXT / MD / DOCX</span></div>
              <div className="npw-drop">
                <button className="npw-btn primary" disabled={!!busy} onClick={() => docRef.current && docRef.current.click()}>
                  {busy === 'doc' ? '正在解析文档…' : '选择剧本文件'}
                </button>
                <span className="npw-hint">TXT / MD / DOCX，最大 8 MB</span>
                <input ref={docRef} type="file" accept=".txt,.md,.markdown,.docx,.text,.fountain" style={{ display: 'none' }} onChange={onPickDoc} />
              </div>
              <div className="npw-field">
                <label className="npw-lb">或直接粘贴原文</label>
                <textarea className="npw-area" rows={6} value={paste} onChange={e => setPaste(e.target.value)} placeholder="把小说 / 剧本正文粘贴到这里…" spellCheck={false} />
                <div className="npw-row">
                  <span className="npw-hint">{paste.trim().length.toLocaleString()} 字</span>
                  <span className="npw-flex" />
                  <button className="npw-btn" disabled={!paste.trim() || !!busy} onClick={usePaste}>使用这段文字</button>
                </div>
              </div>
              <div className="npw-foot">
                <button className="npw-btn ghost" onClick={backToEntries} disabled={!!busy}>← 换个入口</button>
              </div>
            </>
          )}

          {mode === 'import' && sub === 2 && doc && (
            <>
              <div className="npw-pane-head"><b>识别人物与分场</b><span>{doc.filename} · {Number(doc.chars || doc.content.length).toLocaleString()} 字</span></div>
              <div className="npw-info-card">
                <div className="npw-info-row"><span>文件</span><b>{doc.filename}</b></div>
                <div className="npw-info-row"><span>字数</span><b>{Number(doc.chars || doc.content.length).toLocaleString()} 字</b></div>
                <div className="npw-info-row"><span>预计分场</span><b>{sceneEstimate(doc.content)} 段</b></div>
              </div>
              <label className={'npw-check' + (importParse ? ' on' : '')}>
                <input type="checkbox" checked={importParse} onChange={e => setImportParse(e.target.checked)} />
                <span><b>创建后自动识别人物与分场</b><i>按「场景N / 第N场」或每约 80 字拆段，并为每段生成对应分镜（只做规则拆分，不调用模型；进工作室后可再「重新解析」让 AI 起标题）</i></span>
              </label>
              <div className="npw-foot">
                <button className="npw-btn ghost" onClick={() => setSub(1)} disabled={!!busy}>← 重选原文</button>
                <span className="npw-flex" />
                <button className="npw-btn primary" onClick={() => setSub(3)} disabled={!!busy}>下一步：核对剧本 →</button>
              </div>
            </>
          )}

          {mode === 'import' && sub === 3 && doc && (
            <>
              <div className="npw-pane-head"><b>核对剧本</b><span>确认后创建项目并进入短剧工作室</span></div>
              <div className="npw-field">
                <label className="npw-lb">项目名称</label>
                <input className="npw-input" value={name} maxLength={60} onChange={e => setName(e.target.value)} placeholder="项目名称" />
              </div>
              <div className="npw-field">
                <label className="npw-lb">第 1 集标题</label>
                <input className="npw-input" value={doc.title} maxLength={60} onChange={e => setDoc(d => ({ ...d, title: e.target.value }))} placeholder="第1集 标题" />
              </div>
              <div className="npw-field">
                <label className="npw-lb">正文 <i>可在此微调，共 {doc.content.length.toLocaleString()} 字</i></label>
                <textarea className="npw-area" rows={10} value={doc.content} onChange={e => setDoc(d => ({ ...d, content: e.target.value, chars: e.target.value.length }))} spellCheck={false} />
              </div>
              <div className="npw-foot">
                <button className="npw-btn ghost" onClick={() => setSub(2)} disabled={!!busy}>← 上一步</button>
                <span className="npw-flex" />
                <button className="npw-btn primary" onClick={createImport} disabled={!!busy || !doc.content.trim()}>
                  {busy === 'create' ? '正在创建…' : (importParse ? '创建项目并分场' : '创建项目')}
                </button>
              </div>
            </>
          )}

          {mode === 'ai' && sub === 1 && (
            <>
              <div className="npw-pane-head"><b>给出梗概</b><span>一句话也行，越具体写得越准</span></div>
              <div className="npw-field">
                <label className="npw-lb">项目名称 <i>可留空，生成大纲后自动用剧名</i></label>
                <input className="npw-input" value={name} maxLength={60} onChange={e => setName(e.target.value)} placeholder="例如：被退婚后我觉醒了" />
              </div>
              <div className="npw-field">
                <label className="npw-lb">故事想法 / 梗概</label>
                <textarea className="npw-area" rows={4} value={idea} onChange={e => setIdea(e.target.value)}
                  placeholder="例如：都市逆袭短剧，被退婚的男主在婚礼现场觉醒鉴宝能力，第一集天台受辱后当众翻盘，后续一路打脸反派…" spellCheck={false} />
              </div>
              <div className="npw-field">
                <label className="npw-lb">题材</label>
                <div className="npw-chips">
                  {GENRES.map(g => <button key={g} type="button" className={'npw-chip' + (genre === g ? ' on' : '')} onClick={() => setGenre(genre === g ? '' : g)}>{g}</button>)}
                </div>
              </div>
              <div className="npw-field">
                <label className="npw-lb">画风</label>
                <div className="npw-chips">
                  {STYLES.map(([k, note]) => <button key={k} type="button" title={note} className={'npw-chip' + (style === k ? ' on' : '')} onClick={() => setStyle(k)}>{k}</button>)}
                </div>
              </div>
              <div className="npw-grid2">
                <div className="npw-field">
                  <label className="npw-lb">目标集数</label>
                  <div className="npw-chips">
                    {EP_COUNTS.map(n => <button key={n} type="button" className={'npw-chip' + (episodes === n ? ' on' : '')} onClick={() => setEpisodes(n)}>{n} 集</button>)}
                  </div>
                </div>
                <div className="npw-field">
                  <label className="npw-lb">每集时长</label>
                  <div className="npw-chips">
                    {EP_DURS.map(([n, lb]) => <button key={n} type="button" className={'npw-chip' + (epDur === n ? ' on' : '')} onClick={() => setEpDur(n)}>{lb}</button>)}
                  </div>
                </div>
              </div>
              <div className="npw-field">
                <label className="npw-lb">画幅</label>
                <div className="npw-chips">
                  {ASPECTS.map(([k, lb]) => <button key={k} type="button" className={'npw-chip' + (aspect === k ? ' on' : '')} onClick={() => setAspect(k)}>{lb}</button>)}
                </div>
              </div>
              <div className="npw-foot">
                <button className="npw-btn ghost" onClick={backToEntries} disabled={!!busy}>← 换个入口</button>
                <span className="npw-flex" />
                <button className="npw-btn primary" onClick={genOutline} disabled={!!busy || idea.trim().length < 2}>
                  {busy === 'outline' ? 'AI 正在构思大纲…' : '生成大纲 →'}
                </button>
              </div>
            </>
          )}

          {mode === 'ai' && sub === 2 && outline && (
            <>
              <div className="npw-pane-head"><b>确认大纲</b><span>可直接修改，AI 会按这份大纲写第 1 集</span></div>
              <div className="npw-grid2">
                <div className="npw-field">
                  <label className="npw-lb">剧名</label>
                  <input className="npw-input" value={outline.title} maxLength={24} onChange={e => setO({ title: e.target.value })} />
                </div>
                <div className="npw-field">
                  <label className="npw-lb">项目名称</label>
                  <input className="npw-input" value={name} maxLength={60} onChange={e => setName(e.target.value)} />
                </div>
              </div>
              <div className="npw-field">
                <label className="npw-lb">一句话卖点</label>
                <input className="npw-input" value={outline.logline} maxLength={60} onChange={e => setO({ logline: e.target.value })} />
              </div>
              <div className="npw-field">
                <label className="npw-lb">故事梗概</label>
                <textarea className="npw-area" rows={3} value={outline.synopsis} onChange={e => setO({ synopsis: e.target.value })} />
              </div>
              <div className="npw-field">
                <label className="npw-lb">主要人物 <i>{(outline.characters || []).length} 人</i></label>
                <div className="npw-chars">
                  {(outline.characters || []).map((c, i) => (
                    <div className="npw-char" key={i}>
                      <input className="npw-input sm" value={c.name || ''} maxLength={16} placeholder="角色名" onChange={e => setChar(i, 'name', e.target.value)} />
                      <input className="npw-input xs" value={c.role || ''} maxLength={8} placeholder="定位" onChange={e => setChar(i, 'role', e.target.value)} />
                      <input className="npw-input" value={c.desc || ''} maxLength={120} placeholder="身份、性格、动机" onChange={e => setChar(i, 'desc', e.target.value)} />
                      <button className="npw-ic-btn" title="删除角色" onClick={() => delChar(i)}>×</button>
                    </div>
                  ))}
                  <button className="npw-btn sm ghost" onClick={addChar}>＋ 添加角色</button>
                </div>
              </div>
              <div className="npw-field">
                <label className="npw-lb">分集大纲 <i>{(outline.episodes || []).length} 集</i></label>
                <div className="npw-eps">
                  {(outline.episodes || []).map((ep, i) => (
                    <div className="npw-ep" key={i}>
                      <div className="npw-ep-head">
                        <b>第{ep.no || i + 1}集</b>
                        <input className="npw-input" value={ep.title || ''} maxLength={30} placeholder="本集标题" onChange={e => setEp(i, 'title', e.target.value)} />
                        <button className="npw-ic-btn" title="删除本集" onClick={() => delEp(i)}>×</button>
                      </div>
                      <textarea className="npw-area" rows={2} value={ep.summary || ''} placeholder="本集剧情（钩子 / 冲突 / 悬念）" onChange={e => setEp(i, 'summary', e.target.value)} />
                    </div>
                  ))}
                  <button className="npw-btn sm ghost" onClick={addEp}>＋ 添加一集</button>
                </div>
              </div>
              <div className="npw-field">
                <label className="npw-lb">这次先写</label>
                <div className="npw-chips">
                  <button type="button" className={'npw-chip' + (scriptScope === 'scene' ? ' on' : '')} onClick={() => setScriptScope('scene')}>第一场（约 500-900 字）</button>
                  <button type="button" className={'npw-chip' + (scriptScope === 'episode' ? ' on' : '')} onClick={() => setScriptScope('episode')}>完整第一集（约 1200-2200 字）</button>
                </div>
              </div>
              <div className="npw-foot">
                <button className="npw-btn ghost" onClick={() => setSub(1)} disabled={!!busy}>← 改梗概</button>
                <span className="npw-flex" />
                <button className="npw-btn primary" onClick={genScript} disabled={!!busy}>
                  {busy === 'script' ? 'AI 正在写剧本…' : (scriptScope === 'scene' ? '确认大纲，写第一场 →' : '确认大纲，写第一集 →')}
                </button>
              </div>
            </>
          )}

          {mode === 'ai' && sub === 3 && script && (
            <>
              <div className="npw-pane-head"><b>写第一场</b><span>{script.scope === 'scene' ? '第一场' : '完整第一集'} · {script.content.length.toLocaleString()} 字 · 可修改后创建</span></div>
              <div className="npw-field">
                <label className="npw-lb">本集标题</label>
                <input className="npw-input" value={script.title} maxLength={40} onChange={e => setScript(s => ({ ...s, title: e.target.value }))} />
              </div>
              <div className="npw-field">
                <label className="npw-lb">剧本正文</label>
                <textarea className="npw-area" rows={12} value={script.content} onChange={e => setScript(s => ({ ...s, content: e.target.value }))} spellCheck={false} />
                <div className="npw-hint">创建后自动按场景拆段并生成分镜；提示词、素材卡、出片在导演台继续。</div>
              </div>
              <div className="npw-foot">
                <button className="npw-btn ghost" onClick={() => setSub(2)} disabled={!!busy}>← 改大纲</button>
                <button className="npw-btn ghost" onClick={genScript} disabled={!!busy}>{busy === 'script' ? '重写中…' : '让 AI 重写'}</button>
                <span className="npw-flex" />
                <button className="npw-btn primary" onClick={createAI} disabled={!!busy || !script.content.trim()}>
                  {busy === 'create' ? '正在创建…' : '创建项目并进入'}
                </button>
              </div>
            </>
          )}

          {mode === 'mv' && sub === 1 && (
            <>
              <div className="npw-pane-head"><b>放入原曲</b><span>MP3 / WAV / FLAC / M4A / OGG / AAC，最大 40 MB</span></div>
              <div className="npw-drop">
                <button className="npw-btn primary" disabled={!!busy} onClick={() => songRef.current && songRef.current.click()}>
                  {busy === 'song' ? '正在上传原曲…' : (song ? '换一首' : '选择原曲')}
                </button>
                <input ref={songRef} type="file" accept=".mp3,.wav,.flac,.m4a,.ogg,.aac,audio/*" style={{ display: 'none' }} onChange={onPickSong} />
                {song && <span className="npw-hint">{song.name} · {fmtTime(song.duration)}</span>}
              </div>
              {song && (
                <div className="npw-song">
                  <audio controls preload="metadata" src={song.url} onLoadedMetadata={e => {
                    const d = Number(e.currentTarget.duration) || 0
                    if (d > 0 && (!song.duration || Math.abs(d - song.duration) > 0.5)) setSong(s => ({ ...s, duration: Math.round(d * 100) / 100 }))
                  }} />
                </div>
              )}
              <div className="npw-field">
                <label className="npw-lb">项目名称 <i>可留空，默认用歌曲名</i></label>
                <input className="npw-input" value={name} maxLength={60} onChange={e => setName(e.target.value)} placeholder="例如：夜曲 MV" />
              </div>
              <div className="npw-field">
                <label className="npw-lb">画风</label>
                <div className="npw-chips">
                  {STYLES.map(([k, note]) => <button key={k} type="button" title={note} className={'npw-chip' + (mvStyle === k ? ' on' : '')} onClick={() => setMvStyle(k)}>{k}</button>)}
                </div>
              </div>
              <div className="npw-field">
                <label className="npw-lb">画幅</label>
                <div className="npw-chips">
                  {ASPECTS.map(([k, lb]) => <button key={k} type="button" className={'npw-chip' + (mvAspect === k ? ' on' : '')} onClick={() => setMvAspect(k)}>{lb}</button>)}
                </div>
              </div>
              <div className="npw-foot">
                <button className="npw-btn ghost" onClick={backToEntries} disabled={!!busy}>← 换个入口</button>
                <span className="npw-flex" />
                <button className="npw-btn primary" onClick={() => setSub(2)} disabled={!!busy || !song}>下一步：校准歌词 →</button>
              </div>
            </>
          )}

          {mode === 'mv' && sub === 2 && (
            <>
              <div className="npw-pane-head"><b>校准歌词</b><span>每行一句乐句；支持粘贴带时间戳的 LRC</span></div>
              <div className="npw-field">
                <label className="npw-lb">歌词 <i>留空 = 器乐，整曲一镜</i></label>
                <textarea className="npw-area" rows={8} value={lyrics} onChange={e => setLyrics(e.target.value)}
                  placeholder={'夜风吹过空荡的街\n你的名字还留在耳边\n…\n（或粘贴 LRC：\n[00:12.50]夜风吹过空荡的街）'} spellCheck={false} />
              </div>
              <div className="npw-mv-sum">
                <span>原曲时长 <b>{fmtTime(song ? song.duration : 0)}</b></span>
                <span>识别乐句 <b>{mvLines.length || 0}</b> 句</span>
                <span>按字数比例排时（无时间戳时）或按 LRC 时间戳</span>
              </div>
              {mvLines.length > 0 && (
                <div className="npw-mv-peek">
                  {mvLines.slice(0, 6).map(l => (
                    <div className="npw-mv-row" key={l.idx}>
                      <i>{l.idx}</i><span className="npw-mv-tx">{l.text}</span>
                      <em>{fmtSec(l.start)} - {fmtSec(l.end)}</em><b>{l.duration}s</b>
                    </div>
                  ))}
                  {mvLines.length > 6 && <div className="npw-hint">… 共 {mvLines.length} 句，下一步查看全部</div>}
                </div>
              )}
              <div className="npw-foot">
                <button className="npw-btn ghost" onClick={() => setSub(1)} disabled={!!busy}>← 换原曲</button>
                <span className="npw-flex" />
                <button className="npw-btn primary" onClick={() => setSub(3)} disabled={!!busy}>下一步：按乐句排镜 →</button>
              </div>
            </>
          )}

          {mode === 'mv' && sub === 3 && (
            <>
              <div className="npw-pane-head"><b>按乐句排镜</b><span>{song ? song.name : ''} · {fmtTime(song ? song.duration : 0)} · {mvLines.length ? `${mvLines.length} 句` : '器乐整曲一镜'}</span></div>
              <div className="npw-mv-list">
                {mvLines.length ? mvLines.map(l => (
                  <div className="npw-mv-row" key={l.idx}>
                    <i>{l.idx}</i><span className="npw-mv-tx">{l.text}</span>
                    <em>{fmtSec(l.start)} - {fmtSec(l.end)}</em><b>{l.duration}s</b>
                  </div>
                )) : <div className="npw-hint">未填歌词：创建后整曲作为一个段落 / 镜头。</div>}
              </div>
              <div className="npw-hint">创建后：每句歌词 = 1 个段落 = 1 个分镜，时长按乐句秒数写入；原曲存入项目素材并记为 mv 方案，可在导演台逐句写提示词、生成视频。</div>
              <div className="npw-foot">
                <button className="npw-btn ghost" onClick={() => setSub(2)} disabled={!!busy}>← 改歌词</button>
                <span className="npw-flex" />
                <button className="npw-btn primary" onClick={createMV} disabled={!!busy}>
                  {busy === 'create' ? '正在创建…' : '创建 MV 项目'}
                </button>
              </div>
            </>
          )}

          {mode === 'handoff' && sub === 1 && (
            <>
              <div className="npw-pane-head"><b>选择上卷</b><span>选择一份已生成的续卷交接单，或上传交接单 JSON</span></div>
              <div className="npw-drop">
                <button className="npw-btn" onClick={() => hoFileRef.current && hoFileRef.current.click()} disabled={!!busy}>上传交接单 JSON</button>
                <span className="npw-hint">在源项目「短剧工作室 → 故事档案 → 续卷交接」生成后可下载 JSON，或直接在这里选择</span>
                <input ref={hoFileRef} type="file" accept=".json,application/json" style={{ display: 'none' }} onChange={onPickHandoffFile} />
              </div>
              {busy === 'handoffs' && <div className="npw-hint">正在读取交接单…</div>}
              {busy !== 'handoffs' && !handoffs.length && (
                <div className="npw-empty">还没有项目生成过续卷交接单：先到上卷项目的「故事档案 → 续卷交接」点「生成续卷交接单」，或上传交接单 JSON。</div>
              )}
              <div className="npw-hos">
                {handoffs.map(h => (
                  <button key={h.project_id} type="button" className="npw-ho" onClick={() => pickHandoff(h)}>
                    <div className="npw-ho-t"><b>{h.project_name}</b><span>{h.at ? fmtDateMs(h.at) : ''}</span></div>
                    <div className="npw-ho-m">截至第{h.episode || '?'}集{h.episodeTitle ? '《' + h.episodeTitle + '》' : ''} · 共 {h.totalEpisodes || '?'} 集{h.chars ? ' · ' + h.chars + ' 字' : ''}{h.engine === 'llm' ? ' · AI 润色' : ' · 本地模板'}{h.edited ? ' · 已人工修改' : ''}</div>
                    <div className="npw-ho-s">{h.summary}</div>
                    <div className="npw-ho-b">
                      {h.has_bible
                        ? <em>可带入档案：人物 {h.bible_counts?.people || 0} · 伏笔 {h.bible_counts?.threads || 0} · 规则 {h.bible_counts?.rules || 0}</em>
                        : <em className="warn">上卷未建立故事档案（只带入前情与制作约定）</em>}
                    </div>
                  </button>
                ))}
              </div>
              <div className="npw-foot">
                <button className="npw-btn ghost" onClick={backToEntries} disabled={!!busy}>← 换个入口</button>
              </div>
            </>
          )}

          {mode === 'handoff' && sub === 2 && handoffSel && (
            <>
              <div className="npw-pane-head"><b>确认带入</b><span>{handoffSel.project_name} · 截至第{handoffSel.episode || '?'}集</span></div>
              <div className="npw-field">
                <label className="npw-lb">新卷项目名称</label>
                <input className="npw-input" value={name} maxLength={60} onChange={e => setName(e.target.value)} placeholder="例如：某剧 · 续卷" />
              </div>
              <label className={'npw-check' + (hoBible && handoffSel.has_bible ? ' on' : '')}>
                <input type="checkbox" checked={!!hoBible && !!handoffSel.has_bible} disabled={!handoffSel.has_bible} onChange={e => setHoBible(e.target.checked)} />
                <span><b>带入故事档案</b><i>{handoffSel.has_bible
                  ? `复制人物 ${handoffSel.bible_counts?.people || 0}、关系 / 规则 / 地点 / 道具、伏笔 ${handoffSel.bible_counts?.threads || 0}、知情与事件到新项目（之后在新项目的「故事档案」里继续维护）`
                  : (handoffSel._upload ? '上传的交接单 JSON 不含结构化故事档案，将跳过（只带入前情与制作约定）' : '上卷还没有故事档案，将跳过')}</i></span>
              </label>
              <label className={'npw-check' + (hoPlan ? ' on' : '')}>
                <input type="checkbox" checked={hoPlan} onChange={e => setHoPlan(e.target.checked)} />
                <span><b>带入制作约定与前情到创作方案</b><i>画幅 / 统一画面要求 / 画风说明 / 出片设置沿用上卷；交接单全文写入「本集创作要求」，写提示词时会参考</i></span>
              </label>
              <label className={'npw-check' + (hoWrite ? ' on' : '')}>
                <input type="checkbox" checked={hoWrite} onChange={e => setHoWrite(e.target.checked)} />
                <span><b>让 AI 按交接单写第 1 集第一场</b><i>承接上卷结尾悬念并抛出新的冲突；未配置写作模型、调用失败或取消勾选时，自动放入开篇占位稿（可到剧本页继续写）</i></span>
              </label>
              <div className="npw-field">
                <label className="npw-lb">交接单摘录 <i>{handoffSel.chars || (handoffSel.text || '').length || 0} 字；完整内容会写入新项目方案</i></label>
                <pre className="npw-ho-preview">{String(handoffSel.text || handoffSel._handoff?.text || handoffSel.summary || '').slice(0, 900)}</pre>
              </div>
              <div className="npw-foot">
                <button className="npw-btn ghost" onClick={() => { setSub(1); setErr('') }} disabled={!!busy}>← 重选上卷</button>
                <span className="npw-flex" />
                <button className="npw-btn primary" onClick={() => setSub(3)} disabled={!!busy || !name.trim()}>下一步：确认创建 →</button>
              </div>
            </>
          )}

          {mode === 'handoff' && sub === 3 && handoffSel && (
            <>
              <div className="npw-pane-head"><b>创建新卷</b><span>确认后将创建项目、带入档案与方案，并生成第 1 集开篇</span></div>
              <div className="npw-info-card">
                <div className="npw-info-row"><span>新卷项目</span><b>{name.trim()}</b></div>
                <div className="npw-info-row"><span>上卷来源</span><b>{handoffSel.project_name} · 第{handoffSel.episode || '?'}集</b></div>
                <div className="npw-info-row"><span>故事档案</span><b>{hoBible && handoffSel.has_bible ? `带入（人物 ${handoffSel.bible_counts?.people || 0} · 伏笔 ${handoffSel.bible_counts?.threads || 0} 等）` : '不带入'}</b></div>
                <div className="npw-info-row"><span>创作方案</span><b>{hoPlan ? '带入制作约定 + 交接单前情写入本集创作要求' : '不带入'}</b></div>
                <div className="npw-info-row"><span>第 1 集</span><b>{hoWrite ? 'AI 写第一场（失败自动用开篇占位稿）' : '开篇占位稿'}</b></div>
              </div>
              <div className="npw-hint">创建后会进入短剧工作室：可在剧本页查看 / 改写开篇，在故事档案核对带入的伏笔，在创作方案查看交接前情。</div>
              <div className="npw-foot">
                <button className="npw-btn ghost" onClick={() => setSub(2)} disabled={!!busy}>← 上一步</button>
                <span className="npw-flex" />
                <button className="npw-btn primary" onClick={createHandoff} disabled={!!busy || !name.trim()}>
                  {busy === 'create' ? '正在创建…' : '创建续卷项目'}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
