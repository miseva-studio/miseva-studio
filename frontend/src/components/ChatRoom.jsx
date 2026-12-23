import React, { useEffect, useRef, useState } from 'react'
import { uiConfirm, uiPrompt, toast } from '../ui.js'
import { get, post } from '../api.js'
import HomePromptCard from './HomePromptCard.jsx'
import SaveKbModal from './SaveKbModal.jsx'

/* 轻量 Markdown：粗体 / 行内代码 / 无序与有序列表 / 段落 */
function renderRich(text) {
  if (!text) return null
  const inline = (s) => {
    const parts = []
    const re = /(\*\*[^*]+\*\*|`[^`]+`)/g
    let k = 0, m
    while ((m = re.exec(s))) {
      if (m.index > k) parts.push(s.slice(k, m.index))
      const t = m[0]
      if (t.startsWith('**')) parts.push(<strong key={parts.length}>{t.slice(2, -2)}</strong>)
      else parts.push(<code key={parts.length}>{t.slice(1, -1)}</code>)
      k = m.index + t.length
    }
    if (k < s.length) parts.push(s.slice(k))
    return parts
  }
  const out = []
  let list = null
  const flush = () => { if (list) { out.push(<ul className="md-list" key={'l' + out.length}>{list}</ul>); list = null } }
  String(text).replace(/\r/g, '').split('\n').forEach((ln, i) => {
    const t = ln.trim()
    if (!t) { flush(); out.push(<div className="md-gap" key={'g' + i} />); return }
    const b = t.match(/^[-*•]\s+(.*)$/)
    const o = t.match(/^(\d+)[.)]\s+(.*)$/)
    if (b) { if (!list) list = []; list.push(<li key={i}>{inline(b[1])}</li>); return }
    if (o) { if (!list) list = []; list.push(<li key={i}>{inline(o[2])}</li>); return }
    flush()
    out.push(<p className="md-p" key={i}>{inline(t)}</p>)
  })
  flush()
  if (!out.length) return text
  return out
}

/* 解析 AI 回复末尾的可点击选项块：<!--options-->1. xxx\n2. xxx<!--/options--> */
const OPT_RE = /<!--\s*options?\s*-->([\s\S]*?)<!--\s*\/\s*options?\s*-->/i
function splitOptions(text) {
  const s = String(text || '')
  const m = s.match(OPT_RE)
  if (!m) return { body: s, options: [] }
  const body = (s.slice(0, m.index) + s.slice(m.index + m[0].length)).replace(/\n{3,}/g, '\n\n').trim()
  const options = m[1].split('\n').map(l => l.trim()).filter(Boolean)
    .map(l => l.replace(/^[-*•]\s*/, '').replace(/^\d+\s*[.、)：:]\s*/, '').replace(/\*\*/g, '').trim())
    .filter(Boolean)
  return { body, options }
}
/* 流式输出时隐藏不完整的选项块标签 */
function streamSafeText(text) {
  let s = String(text || '')
  if (OPT_RE.test(s)) return s.replace(OPT_RE, '')
  const i = s.search(/<!--\s*options?\s*-->/i)
  if (i >= 0) return s.slice(0, i)
  const lt = s.lastIndexOf('<')
  if (lt >= 0) {
    const tail = s.slice(lt).toLowerCase()
    if (tail.length < 24 && '<!--options-->'.startsWith(tail.replace(/\s+/g, ''))) return s.slice(0, lt)
  }
  return s
}

const toMs = (ts) => { const n = Number(ts || 0); return n && n < 1e12 ? n * 1000 : n }
function dayLabel(ts) {
  const ms = toMs(ts) || Date.now()
  const d = new Date(ms)
  const now = new Date()
  const d0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const t0 = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  if (t0 === d0) return '今天'
  if (t0 === d0 - 86400000) return '昨天'
  return `${d.getMonth() + 1}月${d.getDate()}日`
}

const IcPin = () => <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 17v5" /><path d="M9 10.8V4h6v6.8l2 2.2H7l2-2.2z" /></svg>
const IcEdit = () => <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 20h4l10-10-4-4L4 16v4z" /><path d="M13.5 6.5l4 4" /></svg>
const IcTrash = () => <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 7h16" /><path d="M9 7V4h6v3" /><path d="M6 7l1 13h10l1-13" /></svg>
const IcChat = () => <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12a8 8 0 0 1-8 8H5l-2 2V12a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8z" /></svg>
const IcCopy = () => <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h10" /></svg>
const IcRegen = () => <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 12a8 8 0 1 1-2.3-5.6" /><path d="M20 4v5h-5" /></svg>
const IcUp = () => <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M7 10v10H4V10h3z" /><path d="M7 10l4-7a2 2 0 0 1 3 2l-1 4h5a2 2 0 0 1 2 2.3l-1.3 7A2 2 0 0 1 16.7 20H7" /></svg>
const IcDown = () => <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 14V4h3v10h-3z" /><path d="M17 14l-4 7a2 2 0 0 1-3-2l1-4H6a2 2 0 0 1-2-2.3l1.3-7A2 2 0 0 1 7.3 4H17" /></svg>
const IcDownload = () => <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 4v11" /><path d="M7 11l5 5 5-5" /><path d="M5 20h14" /></svg>
const IcQuote = () => <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M7.5 6C4.9 6 3 8 3 10.7c0 2.5 1.8 4.3 4.1 4.3.3 0 .6 0 .8-.1-.5 1.7-1.9 3-3.9 3.4v1.9c4.5-.5 7.8-4 7.8-9.2C11.8 8 10 6 7.5 6zm9 0C14 6 12 8 12 10.7c0 2.5 1.8 4.3 4.1 4.3.3 0 .6 0 .8-.1-.5 1.7-1.9 3-3.9 3.4v1.9c4.5-.5 7.8-4 7.8-9.2C20.8 8 19 6 16.5 6z" /></svg>

const SUGGESTIONS = [
  '帮我把上面的内容整理成可执行的分镜清单',
  '为这个项目写一段 15 秒的开场强钩子',
  '把关键镜头转成可直接出图的提示词'
]
const ARCHIVE_KINDS = [
  { id: 'script', label: '剧本', icon: '📜' },
  { id: 'storyboard', label: '分镜', icon: '🎬' },
  { id: 'novel', label: '小说', icon: '📖' },
  { id: 'outline', label: '大纲/设定', icon: '🧭' },
]
function guessArchiveKind(text) {
  const s = String(text || '')
  if (/\|\s*镜号\s*\||镜号\s*\|\s*标题|分镜(脚本|表|稿|方案)/.test(s)) return 'storyboard'
  if (/(^|\n)\s*#{1,3}\s*第[\d一二三四五六七八九十百零两]+章|第[\d一二三四五六七八九十百零两]+章\s/.test(s)) return 'novel'
  if (/大纲|世界观|人物小传/.test(s)) return 'outline'
  return 'script'
}
/* 中文/阿拉伯集数转数字 */
function epNum(s) {
  if (/^\d+$/.test(s)) return parseInt(s, 10)
  const d = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
  let n = 0, cur = 0
  for (const ch of s) {
    if (ch === '十') { n += (cur || 1) * 10; cur = 0 }
    else if (ch === '百') { n += (cur || 1) * 100; cur = 0 }
    else if (d[ch] != null) cur = d[ch]
  }
  return n + cur
}
/* 从回复内容识别集数：优先看 Markdown 标题里的「第 X 集」，否则看开头几行 */
function episodeOfText(text) {
  const EP_RE = /第\s*(\d{1,3}|[一二三四五六七八九十百零两]{1,5})\s*[集话回]/
  const lines = String(text || '').replace(/\r/g, '').split('\n').map(s => s.trim()).filter(Boolean).slice(0, 14)
  for (const ln of lines) {
    if (!/^#{1,6}\s/.test(ln)) continue
    const m = ln.match(EP_RE)
    if (m) return epNum(m[1])
  }
  for (const ln of lines.slice(0, 3)) {
    if (ln.length > 70) continue
    const m = ln.match(EP_RE)
    if (m) return epNum(m[1])
  }
  return 0
}
function episodeOfName(name) {
  const m = String(name || '').match(/第\s*(\d{1,3}|[一二三四五六七八九十百零两]{1,5})\s*[集话回]/)
  return m ? epNum(m[1]) : 0
}
/* 内容类型识别：返回 storyboard / novel / outline / script，无法判断返回 '' */
function detectArchiveKind(text) {
  const s = String(text || '')
  const lines = s.replace(/\r/g, '').split('\n').map(x => x.trim()).filter(Boolean)
  const titles = lines.slice(0, 8).filter(l => l.startsWith('#')).map(l => l.replace(/^#+\s*/, ''))
  const head = (titles.join(' ') + ' ' + lines.slice(0, 4).join(' ')).slice(0, 400)
  // 分镜：镜号表格 / 标题带「分镜」
  if (/\|\s*镜号\s*\|/.test(s) || /(^|\n)\s*#{1,4}[^\n]*分镜/.test(s) || /(^|\n)\s*\*\*[^\n]{0,20}分镜[^\n]{0,10}\*\*/.test(s)) return 'storyboard'
  // 小说：章节体
  if (/(^|\n)\s*#{1,4}\s*第\s*[\d一二三四五六七八九十百零两]+\s*章/.test(s) || /(^|\n)\s*第\s*[\d一二三四五六七八九十百零两]+\s*章\s/.test(s) || /(^|\n)\s*#{1,4}[^\n]*小说/.test(head)) return 'novel'
  // 大纲 / 设定（先于剧本判断，避免「**XX**：」台词格式误伤）
  if (/(^|\n)\s*#{1,4}[^\n]*(大纲|世界观|人物小传|人物速览|设定|方案|简纲|分集目录|分集提纲|故事提案|简要提案|运行规则|势力图谱|力量体系|角色表)/.test(s) || /(简要|故事|分集|前十集)大纲/.test(head) || ((/创作方案|故事方案|一句话概念|核心看点/.test(head)) && !/场景\s*[\d一二三四五六七八九十]+\s*[｜|：:]/.test(s))) return 'outline'
  // 剧本：场景标记 / 环境画面音效 / 角色台词格式
  if (/场景\s*[\d一二三四五六七八九十]+\s*[｜|：:]/.test(s) || /【(场景|环境|画面|音效|旁白|字幕|时间|地点)】/.test(s) || /（旁白）|\(旁白\)/.test(s) || /\*\*[^*\n]{1,12}\*\*\s*[（(][^）)\n]{0,16}[）)]?\s*[：:]/.test(s) || /\*\*[^*\n]{1,12}\*\*\s*[：:]/.test(s)) return 'script'
  return ''
}
/* 把一条混合回复切成多个归档片段：按二级/一级标题分段 → 每段识别类型与集数 → 相邻同类型同集数合并 */
function splitArchiveParts(text) {
  const raw = String(text || '').replace(/\r/g, '').trim()
  if (!raw) return []
  const lines = raw.split('\n')
  const count2 = lines.filter(l => /^##\s+\S/.test(l)).length
  const count1 = lines.filter(l => /^#\s+\S/.test(l)).length
  let splitRe = null
  if (count2 >= 2) splitRe = /^##\s+/
  else if (count2 === 1 && count1 === 0) splitRe = /^##\s+/
  else if (count1 >= 2) splitRe = /^#\s+/
  let secs = []
  if (!splitRe) {
    secs = [raw]
  } else {
    let cur = []
    for (const ln of lines) {
      if (splitRe.test(ln)) {
        if (cur.some(x => x.trim())) secs.push(cur.join('\n').trim())
        cur = [ln]
      } else cur.push(ln)
    }
    if (cur.some(x => x.trim())) secs.push(cur.join('\n').trim())
  }
  const out = []
  for (const sec of secs) {
    const kind = detectArchiveKind(sec)
    const ep = episodeOfText(sec)
    const txt = sec.trim()
    if (!txt) continue
    const last = out[out.length - 1]
    if (!kind) {
      if (last) last.text += '\n\n' + txt
      else out.push({ kind: '', ep, text: txt })
      continue
    }
    if (last && last.kind === kind && last.ep === ep) last.text += '\n\n' + txt
    else out.push({ kind, ep, text: txt })
  }
  if (out.length > 1 && !out[0].kind) {
    out[1].text = out[0].text + '\n\n' + out[1].text
    out.shift()
  }
  return out.filter(p => p.kind)
}
const TASK_LABEL = { image: '图片生成', video: '视频生成', music: '音乐生成', audio: '音频生成' }
const TASK_TOTAL = { image: 40, video: 120, music: 45, audio: 25 }

/* 生成任务卡片：轮询任务进度 + 预计剩余时间，完成后展示生成结果 */
function TaskCard({ m, pid, onZoom, onDelete }) {
  const meta = m.meta || {}
  const [task, setTask] = useState(null)
  const [assetUrl, setAssetUrl] = useState('')
  const [opsOpen, setOpsOpen] = useState(false)
  const doneRef = useRef(false)
  useEffect(() => {
    let alive = true
    const load = async () => {
      try {
        const list = await get('/api/tasks?project_id=' + encodeURIComponent(pid || ''))
        const t = (list || []).find(x => x.id === meta.task_id)
        if (!alive) return
        if (t) setTask(t)
        if (t && t.status === 'done' && !doneRef.current) {
          doneRef.current = true
          const r = t.result || {}
          const aid = r.asset_id || r.id
          if (aid) {
            const assets = await get('/api/assets?project_id=' + encodeURIComponent(pid || ''))
            const hit = (assets || []).find(x => x.id === aid)
            if (alive && hit) setAssetUrl(hit.url || ('/media/' + (hit.path || '')))
          } else if (r.url) setAssetUrl(r.url)
        }
        if (t && (t.status === 'done' || t.status === 'failed') && alive) clearInterval(iv)
      } catch (e) {}
    }
    load()
    const iv = setInterval(load, 1500)
    return () => { alive = false; clearInterval(iv) }
  }, [pid, meta.task_id])
  const kind = meta.kind || 'image'
  const status = task ? task.status : 'pending'
  const prog = task ? Math.max(0, Math.min(100, Number(task.progress) || 0)) : 0
  const total = TASK_TOTAL[kind] || 60
  const remain = Math.max(1, Math.round(total * (1 - prog / 100)))
  const stText = status === 'done' ? '已完成' : status === 'failed' ? '生成失败' : status === 'running' ? `生成中 ${prog}%` : '排队中'
  const eta = status === 'done' ? '' : status === 'failed' ? '' : `预计还需约 ${remain} 秒`
  const opsMenu = opsOpen ? (
    <div className="jm-task-menu" onClick={e => e.stopPropagation()}>
      <button className="conv-mi danger" onClick={() => { setOpsOpen(false); onDelete && onDelete(m) }}><IcTrash />删除</button>
    </div>
  ) : null
  return (
    <div className="msg assistant">
      <div className="msg-col">
        <div className="jm-task">
          <div className="jm-task-head">
            <span className="jm-task-kind">{TASK_LABEL[kind] || '生成任务'}</span>
            <span className={'jm-task-st ' + status}>{stText}</span>
          </div>
          {m.content && <div className="jm-task-prompt">{m.content}</div>}
          {meta.aspect || meta.seconds ? <div className="jm-task-params">{[meta.aspect, meta.seconds ? meta.seconds + ' 秒' : '', meta.model].filter(Boolean).join(' · ')}</div> : null}
          <div className="jm-task-bar"><i style={{ width: prog + '%' }} /></div>
          <div className="jm-task-meta">{eta || (status === 'done' ? '生成完成，结果已保存到素材库' : (task && task.error ? String(task.error).slice(0, 120) : '正在提交…'))}</div>
          {assetUrl && (kind === 'image' || kind === 'video') && (
            <div className="jm-task-media">
              {kind === 'image'
                ? <img className="jm-task-img" src={assetUrl} alt="生成结果" title="点击放大" onClick={() => onZoom && onZoom(assetUrl, 'image')} />
                : <video className="jm-task-img" src={assetUrl} controls />}
              <div className="jm-task-ops">
                <a className="jm-task-op" href={assetUrl} download={(kind === 'image' ? '生成图片' : '生成视频') + '.' + ((assetUrl.split('?')[0].split('.').pop() || 'png').slice(0, 5))} title="下载" onClick={e => e.stopPropagation()}><IcDownload /></a>
                <button className="jm-task-op" title="更多" onClick={e => { e.stopPropagation(); setOpsOpen(v => !v) }}>⋯</button>
                {opsMenu}
              </div>
            </div>
          )}
          {assetUrl && (kind === 'music' || kind === 'audio') && (
            <div className="jm-task-media">
              <audio className="jm-task-audio" src={assetUrl} controls />
              <div className="jm-task-ops">
                <a className="jm-task-op" href={assetUrl} download="生成音频.mp3" title="下载"><IcDownload /></a>
                <button className="jm-task-op" title="更多" onClick={e => { e.stopPropagation(); setOpsOpen(v => !v) }}>⋯</button>
                {opsMenu}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

/* AI 对话 · 会话列（置顶/重命名/删除） + 消息区 + 复用首页同款 Agent 输入台（弹层向上展开） */
export default function ChatRoom(P) {
  const { boxRef, cid, convs, err, imgs, info, input, msgs, newConv, removeConv, renameConv, togglePinConv, send, regen, removeMsg, addTaskMsg, sending, sugLoading, setCid, setImgs, setInput, pid, home, convHasMore, convLoadingMore, loadMoreConvs, msgHasMore, msgLoadingMore, loadOlderMsgs } = P
  const taRef = useRef(null)
  const [menu, setMenu] = useState(null)
  const [msgMenu, setMsgMenu] = useState(null)
  const [saveKb, setSaveKb] = useState(null)
  const [quote, setQuote] = useState(null)
  const [zoom, setZoom] = useState(null)
  const [thinkOpen, setThinkOpen] = useState({})
  const toggleThink = (key) => setThinkOpen(o => ({ ...o, [key]: !o[key] }))
  const [arcBusy, setArcBusy] = useState('')
  const [arcMap, setArcMap] = useState({})
  const [arcOpen, setArcOpen] = useState('')
  const [arcWarn, setArcWarn] = useState({})
  const [arcRemoved, setArcRemoved] = useState({})
  const [arcPartial, setArcPartial] = useState({})
  const arcWarnTimers = useRef({})
  useEffect(() => () => { Object.values(arcWarnTimers.current).forEach(t => clearTimeout(t)) }, [])
  const [likes, setLikes] = useState({})
  const [atBottom, setAtBottom] = useState(true)
  const [showJump, setShowJump] = useState(false)
  const [sb, setSb] = useState({ show: false, top: 0, h: 0, base: 0 })
  const [compH, setCompH] = useState(0)
  const compWrapRef = useRef(null)
  const [navActive, setNavActive] = useState(0)
  const sbTimer = useRef(null)
  const stickRef = useRef(true)
  const prependRef = useRef(null)

  /* 从首页/创作页点发送跳转过来：直接自动发出带过来的草稿与参考图，无需重新输入 */
  const bootSentRef = useRef(false)
  useEffect(() => {
    if (bootSentRef.current) return
    bootSentRef.current = true
    let draft = ''
    try { draft = localStorage.getItem('aistudio_chat_draft') || '' } catch (e) {}
    if (!draft.trim()) return
    try { localStorage.removeItem('aistudio_chat_draft') } catch (e) {}
    let imgsPending = []
    try { imgsPending = JSON.parse(localStorage.getItem('aistudio_chat_images_pending') || '[]') || [] } catch (e) {}
    try { localStorage.removeItem('aistudio_chat_images_pending') } catch (e) {}
    stickRef.current = true
    send(draft, undefined, Array.isArray(imgsPending) ? imgsPending : [])
  }, [])

  /* 输入框变高时对话区跟着上移：若本来在底部，保持最新消息紧贴输入台上方 */
  useEffect(() => {
    const el = compWrapRef.current
    if (!el) return
    const upd = () => setCompH(el.offsetHeight || 0)
    upd()
    let ro = null
    try { ro = new ResizeObserver(upd); ro.observe(el) } catch (e) { window.addEventListener('resize', upd) }
    return () => { if (ro) ro.disconnect(); else window.removeEventListener('resize', upd) }
  }, [])
  const syncScrollUi = (reveal) => {
    const el = boxRef && boxRef.current
    if (!el) return
    const max = el.scrollHeight - el.clientHeight
    setShowJump(max - el.scrollTop > 240)
    if (max > 4) {
      const h = Math.max(28, Math.round((el.clientHeight / el.scrollHeight) * el.clientHeight))
      const top = Math.round((el.scrollTop / el.scrollHeight) * el.clientHeight)
      setSb(s => ({ show: reveal || s.show, base: el.offsetTop || 0, h, top: Math.min(Math.max(0, top), el.clientHeight - h) }))
    } else {
      setSb(s => (s.show ? { ...s, show: false } : s))
    }
    const inner = el.querySelector('.msgs-inner')
    if (inner) {
      const turns = [...inner.querySelectorAll('[data-turn]')]
      const line = el.getBoundingClientRect().top + el.clientHeight * 0.35
      let act = 0
      turns.forEach((t, k) => { if (t.getBoundingClientRect().top <= line) act = k })
      setNavActive(act)
    }
    if (reveal) {
      if (sbTimer.current) clearTimeout(sbTimer.current)
      sbTimer.current = setTimeout(() => setSb(s => ({ ...s, show: false })), 850)
    }
  }
  useEffect(() => {
    const el = boxRef && boxRef.current
    if (!el) return
    if (prependRef.current) {
      const p = prependRef.current
      prependRef.current = null
      el.scrollTop = el.scrollHeight - p.h + p.top
    } else if (stickRef.current) el.scrollTop = el.scrollHeight
    requestAnimationFrame(() => syncScrollUi(false))
  }, [msgs])
  useEffect(() => {
    const el = boxRef && boxRef.current
    if (!el) return
    if (stickRef.current) el.scrollTop = el.scrollHeight
    requestAnimationFrame(() => syncScrollUi(false))
  }, [compH])
  useEffect(() => () => { if (sbTimer.current) clearTimeout(sbTimer.current) }, [])
  const handleLoadOlder = async () => {
    const el = boxRef && boxRef.current
    if (!el || !msgHasMore || msgLoadingMore) return
    prependRef.current = { h: el.scrollHeight, top: el.scrollTop }
    await loadOlderMsgs()
  }
  const onMsgsScroll = () => {
    const el = boxRef && boxRef.current
    if (!el) return
    if (el.scrollTop < 24 && msgHasMore && !msgLoadingMore && el.scrollHeight > el.clientHeight) handleLoadOlder()
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 60
    stickRef.current = near
    setAtBottom(near)
    syncScrollUi(true)
  }
  const jumpBottom = () => {
    const el = boxRef && boxRef.current
    if (!el) return
    stickRef.current = true
    setAtBottom(true)
    setShowJump(false)
    el.scrollTop = el.scrollHeight
  }
  const jumpToTurn = (k) => {
    const el = boxRef && boxRef.current
    if (!el) return
    const inner = el.querySelector('.msgs-inner')
    const t = inner && inner.querySelector('[data-turn="' + k + '"]')
    if (!t) return
    const top = el.scrollTop + (t.getBoundingClientRect().top - el.getBoundingClientRect().top) - 16
    stickRef.current = false
    el.scrollTop = Math.max(0, top)
    syncScrollUi(true)
  }

  /* 引用 / 会话菜单 / 消息菜单 */
  useEffect(() => {
    if (!msgMenu) return
    const close = (e) => { if (!(e.target.closest && e.target.closest('.msg-menu, .jm-more'))) setMsgMenu(null) }
    const esc = (e) => { if (e.key === 'Escape') setMsgMenu(null) }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', esc)
    const hide = () => setMsgMenu(null)
    window.addEventListener('resize', hide)
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); window.removeEventListener('resize', hide) }
  }, [msgMenu])
  const openMsgMenu = (e, key) => {
    e.stopPropagation()
    if (msgMenu && msgMenu.key === key) { setMsgMenu(null); return }
    const r = e.currentTarget.getBoundingClientRect()
    const w = 116
    const left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8))
    const top = Math.min(r.bottom + 6, window.innerHeight - 70)
    setMsgMenu({ key, left, top })
  }
  const doRemoveMsg = async (m) => {
    setMsgMenu(null)
    try {
      const ok = await removeMsg(m)
      if (ok) toast('已删除该条消息')
    } catch (e) { toast('删除失败') }
  }
  const doDeleteTask = async (m) => {
    try { const ok = await removeMsg(m); if (ok) toast('已删除该条消息') } catch (e) { toast('删除失败') }
  }
  const startQuote = (m) => {
    setQuote({ content: String(splitOptions(m.content).body || '').trim() })
  }
  const openSaveKb = (m) => {
    const txt = String(splitOptions(m.content).body || '').trim()
    if (!txt) return
    const first = txt.split('\n').map(s => s.trim()).find(Boolean) || '对话整理'
    setSaveKb({ content: txt, title: first.replace(/^#+\s*/, '').slice(0, 28) || '对话整理' })
  }

  useEffect(() => {
    if (!zoom) return
    const h = (e) => { if (e.key === 'Escape') setZoom(null) }
    document.addEventListener('keydown', h)
    return () => document.removeEventListener('keydown', h)
  }, [zoom])

  useEffect(() => {
    if (!menu) return
    const close = (e) => { if (!(e.target.closest && e.target.closest('.conv-menu, .conv-more'))) setMenu(null) }
    const esc = (e) => { if (e.key === 'Escape') setMenu(null) }
    const hide = () => setMenu(null)
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', esc)
    window.addEventListener('resize', hide)
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); window.removeEventListener('resize', hide) }
  }, [menu])

  const openMenu = (e, c) => {
    e.stopPropagation()
    if (menu && menu.id === c.id) { setMenu(null); return }
    const r = e.currentTarget.getBoundingClientRect()
    const w = 132
    const left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8))
    const top = Math.min(r.bottom + 6, window.innerHeight - 150)
    setMenu({ id: c.id, left, top })
  }
  const doPin = async (c) => { setMenu(null); try { await togglePinConv(c) } catch (err) {} }
  const doRename = async (c) => {
    setMenu(null)
    const t = await uiPrompt('重命名对话', c.title || '')
    if (t == null) return
    const v = String(t).trim()
    if (!v || v === c.title) return
    try { await renameConv(c, v) } catch (err) {}
  }
  const doDelete = async (c) => {
    setMenu(null)
    const ok = await uiConfirm(`确定删除对话「${c.title || '新对话'}」吗？消息记录将一并删除。`, '删除')
    if (!ok) return
    try { await removeConv(c) } catch (err) {}
  }
  const copyMsg = async (m) => {
    try { await navigator.clipboard.writeText(splitOptions(m.content).body || ''); toast('已复制') } catch (e) { toast('复制失败') }
  }
  const fillInput = (text) => { if (home && home.setPrompt) home.setPrompt(text) }

  const type = home ? home.type : 'agent'
  const busyAll = sending || (home && home.busy)
  const pickers = P.chatPickers || {}
  const pickedKb = (pickers.kbs || []).find(k => k.id === pickers.kbId) || null
  const sendNow = (t) => {
    if (type !== 'agent') return
    stickRef.current = true
    send(t, quote, [])
    setQuote(null)
  }
  /* 点击 AI 给出的选项：把该选项文本作为用户选择发给 AI，按它继续完成 */
  const pickOption = (t) => {
    if (type !== 'agent' || busyAll) return
    stickRef.current = true
    send(t, undefined, [])
  }
  /* 归档到当前挂载的知识库：按类型自动归入对应文件夹并按标题命名 */
  const triggerArcWarn = (mkey, msg) => {
    setArcOpen('')
    setArcWarn(w => ({ ...w, [mkey]: String(msg) }))
    if (arcWarnTimers.current[mkey]) clearTimeout(arcWarnTimers.current[mkey])
    arcWarnTimers.current[mkey] = setTimeout(() => {
      setArcWarn(w => { const n = { ...w }; delete n[mkey]; return n })
      delete arcWarnTimers.current[mkey]
    }, 5000)
  }
  /* 归档顺序校验：按类型分别统计知识库现有集数（含卷文档实际段落） */
  const kbHaveByKind = async () => {
    const by = { script: new Set(), storyboard: new Set(), novel: new Set(), all: new Set() }
    if (!pickedKb) return by
    const add = (kind, v) => { if (!v) return; by.all.add(v); if (by[kind]) by[kind].add(v) }
    try {
      const r = await get('/api/kb/' + encodeURIComponent(pickedKb.id) + '/tree')
      const docs = (r && r.docs) || []
      for (const d of docs) {
        const nm = d.name || ''
        const kind = d.kind || ''
        const rm = nm.match(/第\s*(\d{1,3})\s*[-~—至到]\s*(\d{1,3})\s*[集话回章]/)
        if (rm) {
          try {
            const full = await get('/api/kb/docs/' + encodeURIComponent(d.id))
            const txt = String((full && full.content) || '')
            const re = /^##\s*第\s*(\d{1,3}|[一二三四五六七八九十百零两]{1,5})\s*[集话回章]/gm
            let mm
            while ((mm = re.exec(txt))) add(kind, epNum(mm[1]))
          } catch (e) {
            const a = parseInt(rm[1], 10), b = parseInt(rm[2], 10)
            if (a > 0 && b >= a && b - a <= 500) { for (let x = a; x <= b; x++) add(kind, x) }
          }
          continue
        }
        const n = episodeOfName(nm)
        if (n > 0) add(kind, n)
      }
    } catch (e) {}
    return by
  }
  const firstMissingBefore = (ep, have) => {
    for (let k = 1; k < ep; k++) if (!have.has(k)) return k
    return 0
  }
  const missingEpisodeFor = async (m, kindId) => {
    if (!pickedKb) return 0
    const body = splitOptions(m.content).body
    const ep = episodeOfText(body)
    if (!ep || ep <= 1) return 0
    const kd = kindId || detectArchiveKind(body)
    const by = await kbHaveByKind()
    const have = (kd === 'script' || kd === 'storyboard' || kd === 'novel') ? (by[kd] || new Set()) : by.all
    return firstMissingBefore(ep, have)
  }
  const archivedDocIds = (a) => {
    if (!a) return []
    if (Array.isArray(a.doc_ids)) return a.doc_ids.filter(Boolean)
    if (Array.isArray(a.docs)) return a.docs.map(x => x && (x.doc_id || x.id)).filter(Boolean)
    return a.doc_id ? [a.doc_id] : []
  }
  const getArchivedFor = (m, mkey) => {
    if (arcRemoved[mkey]) return null
    if (arcMap[mkey]) return arcMap[mkey]
    const body = splitOptions(m.content).body
    const parts = splitArchiveParts(body)
    const multi = parts.length > 1
    const metaArchs = (m.meta && Array.isArray(m.meta.archives) && m.meta.archives.length) ? m.meta.archives.filter(Boolean) : null
    const singleMetaArc = (m.meta && m.meta.archive) || null
    // 只要服务端已记录过归档，刷新/重新进入后就必须识别为已存入（不管这次切割出的段数是否一致）
    if (metaArchs && metaArchs.length) {
      if (multi || metaArchs.length > 1) {
        return { multi: true, kind_label: '全部内容', doc_name: metaArchs.map(a => a.doc_name).filter(Boolean).join('、'), doc_ids: metaArchs.map(a => a.doc_id).filter(Boolean), docs: metaArchs }
      }
      return metaArchs[0]
    }
    if (singleMetaArc) return singleMetaArc
    if (multi) {
      // 没有服务端归档记录，但内容是多段混合：未归档
      return null
    }
    return null
  }
  const clearArcRemoved = (mkey) => setArcRemoved(r => { if (!r[mkey]) return r; const n = { ...r }; delete n[mkey]; return n })
  const toggleArcPanel = async (m, mkey) => {
    if (arcOpen === mkey) { setArcOpen(''); return }
    const curArc = getArchivedFor(m, mkey)
    if (curArc) {
      const ids = archivedDocIds(curArc)
      if (ids.length) {
        try {
          const r = await get('/api/kb/' + encodeURIComponent(pickedKb.id) + '/tree')
          const haveIds = new Set(((r && r.docs) || []).map(x => x.id))
          if (!ids.some(id => haveIds.has(id))) setArcRemoved(x => ({ ...x, [mkey]: 1 }))
        } catch (e) {}
      }
    }
    const miss = curArc ? 0 : await missingEpisodeFor(m)
    if (miss) { triggerArcWarn(mkey, '请先存入第' + miss + '集'); return }
    setArcOpen(mkey)
  }
  const archiveMsg = async (m, k, mkey) => {
    if (!pickedKb || arcBusy) return
    const curArc = getArchivedFor(m, mkey)
    const body = splitOptions(m.content).body || ''
    const det = detectArchiveKind(body)
    const isUpdate = !!(curArc && curArc.kind === k.id)
    // 非剧本/分镜/小说/大纲 的普通回答不允许归档
    if (!det && !isUpdate) {
      triggerArcWarn(mkey, '该内容不支持归档')
      toast('该回复不是剧本、分镜、小说或大纲/设定，不能存入知识库')
      return
    }
    // 类型校验：内容实际类型与所选归档类型不符（或已按另一类型存入）则拦截
    if ((det && det !== k.id) || (curArc && curArc.kind && curArc.kind !== k.id)) {
      triggerArcWarn(mkey, '类型不符合')
      toast('类型不符合：该内容应为「' + ((ARCHIVE_KINDS.find(x => x.id === (curArc && curArc.kind)) || ARCHIVE_KINDS.find(x => x.id === det) || {}).label || '对应类型') + '」')
      return
    }
    const miss = isUpdate ? 0 : await missingEpisodeFor(m, k.id)
    if (miss) { triggerArcWarn(mkey, '请先存入第' + miss + '集'); return }
    if (isUpdate) {
      const okUpd = await uiConfirm('该内容已存入过知识库「' + pickedKb.name + '」' + (curArc.doc_name ? '：' + curArc.doc_name : '') + '。本次存入会更新原文件内容（自动保留历史版本），是否更新？', '是', '否')
      if (!okUpd) return
    }
    setArcBusy(mkey)
    try {
      const content = splitOptions(m.content).body || ''
      const r = await post('/api/chat/save-to-kb', {
        kb_id: pickedKb.id, mode: 'new', content, kind: k.id, auto: true, message_id: m.id || '',
      })
      if (r && r.ok) {
        const arc = r.archive || {
          kb_id: pickedKb.id, kb_name: pickedKb.name, doc_id: r.doc_id, doc_name: r.name,
          folder: r.folder || '', kind: k.id, kind_label: r.kind_label || k.label,
        }
        clearArcRemoved(mkey)
        setArcMap(a => ({ ...a, [mkey]: arc }))
        setArcOpen('')
        const overwrite = !!(r.replaced || r.updated)
        const ps = r.project_sync
        const psTxt = ps ? (' · 已同步项目' + (ps.shots ? '（' + ps.shots + ' 镜）' : (ps.script_title ? '（' + ps.script_title + '）' : ''))) : ''
        toast((isUpdate || overwrite ? '已更新' : '已归档到') + '「' + pickedKb.name + '」' + (arc.folder ? ' / ' + arc.folder : '') + '：' + (r.name || '') + (r.episode ? ' · 第' + r.episode + (r.kind === 'novel' ? '章' : '集') : '') + psTxt)
        if (pickers.refreshKbs) pickers.refreshKbs()
      } else toast('归档失败')
    } catch (e) { toast('归档失败：' + e.message) }
    finally { setArcBusy('') }
  }
  /* 一键存档：把混合回复拆成多个片段，按各自类型归档；支持部分失败后断点继续 */
  const archiveAllParts = async (m, parts, mkey) => {
    if (!pickedKb || arcBusy) return
    const valid = (parts || []).filter(p => p.kind && String(p.text || '').trim())
    if (!valid.length) { triggerArcWarn(mkey, '没有可归档内容'); return }
    const curArcAll = getArchivedFor(m, mkey)
    if (curArcAll && curArcAll.multi) {
      const okUpd = await uiConfirm('该回复已存入过知识库「' + pickedKb.name + '」' + (curArcAll.doc_name ? '：' + curArcAll.doc_name : '') + '。本次一键存档会更新原文件内容（自动保留历史版本），是否更新？', '是', '否')
      if (!okUpd) return
    }
    const sigOf = (p) => p.kind + '|' + (p.ep || 0) + '|' + String(p.text || '').length + '|' + String(p.text || '').slice(0, 32)
    const prev = arcPartial[mkey] || {}
    const ordered = valid.slice().sort((a, b) => (a.ep || 0) - (b.ep || 0))
    const todo = ordered.filter(p => !prev[sigOf(p)])
    if (!todo.length) return
    const by = await kbHaveByKind()
    const sim = { script: new Set(by.script), storyboard: new Set(by.storyboard), novel: new Set(by.novel) }
    for (const ptn of todo) {
      const ep = ptn.ep || 0
      const kd = ptn.kind
      const setFor = sim[kd] || by.all
      if (ep > 1) {
        const miss = firstMissingBefore(ep, setFor)
        if (miss) { triggerArcWarn(mkey, '请先存入第' + miss + '集'); toast('请先存入第' + miss + '集，再一键存档'); return }
      }
      if (ep) setFor.add(ep)
    }
    setArcBusy(mkey)
    const acc = { ...prev }
    const newlyDone = []
    try {
      for (const ptn of todo) {
        const r = await post('/api/chat/save-to-kb', { kb_id: pickedKb.id, mode: 'new', content: ptn.text, kind: ptn.kind, auto: true, message_id: m.id || '' })
        if (!r || !r.ok) throw new Error('归档失败')
        acc[sigOf(ptn)] = r
        newlyDone.push(r)
      }
      const allDone = Object.values(acc)
      const marker = {
        multi: true, kb_id: pickedKb.id, kb_name: pickedKb.name, kind: 'multi', kind_label: '全部内容',
        doc_name: allDone.map(x => x.name).filter(Boolean).join('、'),
        doc_ids: allDone.map(x => x.doc_id).filter(Boolean),
        docs: allDone.map(x => ({ doc_id: x.doc_id, name: x.name, kind: x.kind, kind_label: x.kind_label, folder: x.folder, episode: x.episode || 0 })),
      }
      clearArcRemoved(mkey)
      setArcPartial(p => { if (!p[mkey]) return p; const n = { ...p }; delete n[mkey]; return n })
      setArcMap(a => ({ ...a, [mkey]: marker }))
      setArcOpen('')
      const cnt = {}
      for (const r of allDone) { const lab = r.kind_label || '文档'; cnt[lab] = (cnt[lab] || 0) + 1 }
      const projN = allDone.filter(x => x.project_sync).length
      const updN = allDone.filter(x => x.replaced || x.updated).length
      toast((updN === allDone.length && updN > 0 ? '已更新已有存档 ' : '已一键存档 ') + allDone.length + ' 篇到「' + pickedKb.name + '」：' + Object.keys(cnt).map(k => k + ' ' + cnt[k]).join('、') + (projN ? '，已同步项目 ' + projN + ' 段' : ''))
      if (pickers.refreshKbs) pickers.refreshKbs()
    } catch (e) {
      setArcPartial(p => ({ ...p, [mkey]: acc }))
      const okN = Object.keys(acc).length, left = valid.length - okN
      toast('一键存档中断：已成功 ' + okN + ' 篇，剩余 ' + left + ' 篇可再次点击「一键存档」继续')
    } finally { setArcBusy('') }
  }
  /* 对话复用首页同款输入台：Agent 发到当前会话，其它模式提交生成任务并落到对话卡片 */
  const chatGen = () => {
    if (!home) return
    return home.gen({
      onAgent: async ({ text, images }) => {
        stickRef.current = true
        const q = quote
        setQuote(null)
        await send(text, q ? q.content : undefined, images || [])
      },
      onTask: async (job) => {
        stickRef.current = true
        await addTaskMsg({ project_id: pid, conversation_id: cid || undefined, kind: job.kind, prompt: job.prompt, task_id: job.task_id, ...(job.extra || {}) })
      },
    })
  }

  const lastMsg = msgs[msgs.length - 1]
  const turnList = []
  const turnOf = {}
  msgs.forEach((m, i) => {
    if (m.role === 'user') {
      const nx = msgs[i + 1]
      const title = String(m.content || '').replace(/\s+/g, ' ').trim().slice(0, 22) || '对话'
      const sub = nx && nx.role !== 'user' ? String(nx.content || '').replace(/\s+/g, ' ').trim().slice(0, 24) : ''
      turnOf[i] = turnList.length
      turnList.push({ i, title, sub })
    }
  })
  const headTs = lastMsg?.created_at || msgs[0]?.created_at || Date.now()
  const curConv = convs.find(c => c.id === cid)

  return (
    <div className="page chat-page jm-chat">
      {home && home.toast && <div className="toast">{home.toast}</div>}
      <aside className="conv-col">
        <div className="conv-head">
          <span>对话</span>
          <button className="conv-new" title="新建对话" onClick={newConv}>＋</button>
        </div>
        <div className="conv-list" onScroll={e => {
          const el = e.currentTarget
          if (convHasMore && !convLoadingMore && el.scrollTop + el.clientHeight >= el.scrollHeight - 40) loadMoreConvs()
        }}>
          {convs.map(c => (
            <div key={c.id} className={'conv-item' + (c.id === cid ? ' active' : '') + (c.pinned ? ' pinned' : '')} onClick={() => setCid(c.id)} title={c.title}>
              <span className="conv-ic"><IcChat /></span>
              <span className="conv-title">{c.title || '新对话'}</span>
              {c.pinned ? <span className="conv-pin" title="已置顶"><IcPin /></span> : null}
              <button className={'conv-more' + (menu && menu.id === c.id ? ' on' : '')} title="更多" onClick={e => openMenu(e, c)}>⋯</button>
            </div>
          ))}
          {!convs.length && <div className="conv-empty">还没有对话<br /><span>点击右上角 ＋ 开始</span></div>}
          {convHasMore && <button type="button" className="conv-load-more" disabled={convLoadingMore} onClick={loadMoreConvs}>{convLoadingMore ? '加载中…' : '加载更多会话'}</button>}
        </div>
      </aside>

      <section className="chat-main">
        <div className="chat-head">
          <div className="jm-date">{curConv ? (curConv.pinned ? '置顶对话' : '今天') : dayLabel(headTs)}</div>
        </div>

        <div className="msgs" ref={boxRef} onScroll={onMsgsScroll}>
          <div className="msgs-inner">
            {!!msgs.length && msgHasMore && (
              <div className="jm-load-older">
                <button type="button" disabled={msgLoadingMore} onClick={handleLoadOlder}>{msgLoadingMore ? '加载中…' : '加载更早消息'}</button>
              </div>
            )}
            {!msgs.length && (
              <div className="jm-empty">
                <div className="jm-empty-ic">✦</div>
                <div className="jm-empty-t">今天想创作什么？</div>
                <div className="jm-empty-s">输入想法、剧本或上传参考图，和 Agent 一起创作</div>
                <div className="jm-empty-chips">
                  {['写一个 3 分钟悬疑短剧大纲', '帮我分析当前项目剧本', '设计一个主角人物小传'].map(t => (
                    <button key={t} onClick={() => fillInput(t)}>{t}</button>
                  ))}
                </div>
              </div>
            )}
            {msgs.map((m, i) => {
              if (m.role === 'task') return <TaskCard key={m.id || i} m={m} pid={pid} onZoom={(url) => setZoom({ url, level: 1 })} onDelete={doDeleteTask} />
              if (m.role === 'user') return (
                <div key={i} className="msg user" data-turn={turnOf[i]}>
                  {m.meta && m.meta.quote ? <div className="msg-quote"><span>“</span>{String(m.meta.quote).slice(0, 160)}</div> : null}
                  <div className="msg-body">{m.content || (m._tmp && imgs.length ? '[图片]' : '')}</div>
                </div>
              )
              const mkey = m.id || ('i' + i)
              const reasoning = m._reasoning || (m.meta && m.meta.reasoning) || ''
              const tOpen = !!thinkOpen[mkey]
              const { body: bodyText, options } = splitOptions(m.content)
              const parts = splitArchiveParts(bodyText)
              const multiParts = parts.length > 1
              const archived = getArchivedFor(m, mkey)
              const recK = multiParts ? '' : detectArchiveKind(bodyText)
              const canArchive = multiParts || !!recK
              return (
                <div key={i} className="msg assistant">
                  <div className={'msg-col' + (m._stream && !m.content ? ' loading' : '')}>
                    <div className={'jm-done-row' + (tOpen ? ' open' : '') + (m._stream ? ' streaming' : '')} onClick={() => toggleThink(mkey)} title={tOpen ? '收起思考过程' : '展开思考过程'}>
                      {m._stream ? <span className="jm-done-spin" /> : <span className="jm-done-tick">✓</span>}
                      <span>{m._stream ? '生成中' : '已完成'}</span>
                      <span className="jm-done-caret">›</span>
                    </div>
                    {tOpen && (
                      <div className="jm-think">
                        <div className="jm-think-h"><span className="jm-think-bulb">◉</span>{m._stream ? '思考中' : '思考完成'}</div>
                        <div className="jm-think-body">{reasoning || '当前模型未返回详细推理过程，已直接生成回复。'}</div>
                        <button className="jm-think-close" onClick={() => toggleThink(mkey)}>收起</button>
                      </div>
                    )}
                    <div className="msg-body">
                      {m._stream && !m.content ? (
                        <div className="jm-thinking" role="status" aria-live="polite">
                          <span className="jm-think-orb"><i /></span>
                          <span className="jm-thinking-text">{reasoning ? '正在思考' : '正在生成'}</span>
                          <span className="jm-think-dots"><i /><i /><i /></span>
                        </div>
                      ) : (
                        <>
                          {renderRich(m._stream ? streamSafeText(m.content) : bodyText)}
                          {m._stream ? <span className="jm-stream-caret" /> : null}
                        </>
                      )}
                    </div>
                    {!(m._stream) && options.length > 0 && (
                      <div className="jm-options">
                        <div className="jm-options-h"><span>请选择一个方向</span><i /></div>
                        {options.map((o, k) => (
                          <button key={k} className="jm-option" disabled={busyAll} onClick={() => pickOption(o)} title="点击后按此选项继续">
                            <span className="jm-option-num">{k + 1}</span>
                            <span className="jm-option-tx">{o}</span>
                            <span className="jm-option-go">选择 →</span>
                          </button>
                        ))}
                      </div>
                    )}
                    {!(m._stream) && m.content && (
                      <div className="jm-actions">
                        {type === 'agent' && (
                          <button className="jm-act jm-regen" title="重新生成" disabled={busyAll} onClick={() => (i === msgs.length - 1 ? regen() : regen(m))}><IcRegen /><span>重新生成</span></button>
                        )}
                        {type === 'agent' && pickedKb && canArchive && String(bodyText || '').trim().length >= 20 && (
                          <button className={'jm-act jm-arc-toggle' + (arcOpen === mkey ? ' on' : '') + (archived ? ' done' : '') + (arcWarn[mkey] ? ' warn' : '')}
                            title={arcWarn[mkey] ? (arcWarn[mkey] + '，请按内容类型与顺序归档') : (archived ? ('已存入知识库' + (archived.doc_name ? '：' + archived.doc_name : '') + '（再次打开可更新）') : ('存入知识库「' + pickedKb.name + '」'))}
                            disabled={busyAll}
                            onClick={() => toggleArcPanel(m, mkey)}>
                            <span className="jm-arc-toggle-ic">{archived ? '🔄' : '📥'}</span><span>{arcWarn[mkey] ? arcWarn[mkey] : (archived ? '已存入知识库 · 更新' : '存入知识库')}</span>
                          </button>
                        )}
                        <button className={'jm-act' + (quote && quote.content === String(m.content || '').trim() ? ' on' : '')} title="引用" onClick={() => startQuote(m)}><IcQuote /></button>
                        <button className={'jm-act' + (likes[i] === 1 ? ' on' : '')} title="有帮助" onClick={() => setLikes(l => ({ ...l, [i]: l[i] === 1 ? 0 : 1 }))}><IcUp /></button>
                        <button className={'jm-act' + (likes[i] === -1 ? ' on' : '')} title="没帮助" onClick={() => setLikes(l => ({ ...l, [i]: l[i] === -1 ? 0 : -1 }))}><IcDown /></button>
                        <button className={'jm-act jm-more' + (msgMenu && msgMenu.key === (m.id || ('i' + i)) ? ' on' : '')} title="更多" onClick={e => openMsgMenu(e, m.id || ('i' + i))}>⋯</button>
                      </div>
                    )}
                    {arcOpen === mkey && !(m._stream) && pickedKb && canArchive && (
                      <div className={'jm-archive' + (archived ? ' is-archived' : '')}>
                        <div className="jm-archive-h">
                          <span className="jm-archive-title">{archived ? '🔄 已存入知识库 · 更新已有内容' : '📥 存入知识库'}「{pickedKb.name}」</span>
                          {archived
                            ? <span className="jm-archive-ok">✓ {archived.multi ? '已全部存入' : '已存入为' + (archived.kind_label || '')}{archived.doc_name ? '：' + archived.doc_name : ''} · 再次点击下方按钮将更新原内容（自动保存历史版本）</span>
                            : <span className="jm-archive-tip">{arcBusy === mkey ? '正在归档…' : (arcPartial[mkey] ? '已成功 ' + Object.keys(arcPartial[mkey]).length + ' 篇，再点「一键存档」继续剩余 ' + Math.max(0, parts.length - Object.keys(arcPartial[mkey]).length) + ' 篇' : '按类型归档 · 每 50 集自动合为一卷')}</span>}
                        </div>
                        <div className="jm-archive-opts">
                          {multiParts ? (
                            <>
                              <button className={'jm-arc-btn one' + (archived && archived.multi ? ' done upd' : '')}
                                disabled={busyAll || !!arcBusy}
                                onClick={() => archiveAllParts(m, parts, mkey)}
                                title={archived && archived.multi ? '这条回复已存入过知识库，点击将按段落更新已存内容（自动保存历史版本）' : ('本条回复包含 ' + parts.length + ' 种内容，点击按段落自动拆分归档（' + parts.map(p => ((ARCHIVE_KINDS.find(x => x.id === p.kind) || {}).label || p.kind) + (p.ep ? '·第' + p.ep + '集' : '')).join(' + ') + '）')}>
                                <span className="jm-arc-ic">{archived && archived.multi ? '🔄' : '⚡'}</span>
                                <span>{archived && archived.multi ? '更新已存内容' : '一键存档'}</span>
                                {archived && archived.multi ? <i>已存入</i> : null}
                              </button>
                              {ARCHIVE_KINDS.map(k => (
                                <button key={k.id} className="jm-arc-btn off" disabled title={archived && archived.multi ? '已存入知识库，请用「更新已存内容」按段落更新' : '本条回复包含多种内容，请用「一键存档」'}>
                                  <span className="jm-arc-ic">{k.icon}</span>
                                  <span>{k.label}</span>
                                </button>
                              ))}
                            </>
                          ) : (
                            ARCHIVE_KINDS.map(k => {
                              const wrong = !!recK && recK !== k.id
                              const mine = archived && archived.kind === k.id
                              const locked = (!!archived && !mine) || wrong
                              return (
                                <button key={k.id}
                                  className={'jm-arc-btn' + (mine ? ' done upd' : '') + ((recK === k.id && !archived) ? ' rec' : '') + ((wrong || (!!archived && !mine)) ? ' off' : '')}
                                  disabled={busyAll || !!arcBusy || locked}
                                  onClick={() => archiveMsg(m, k, mkey)}
                                  title={mine ? ('已存入知识库（' + (archived.doc_name || k.label) + '），点击将更新原内容并保存历史版本') : (wrong ? ('类型不符合：该内容应归档为「' + ((ARCHIVE_KINDS.find(x => x.id === recK) || {}).label || '') + '」') : (archived ? ('已存入为' + (archived.kind_label || '其他类型') + '，不能改存为其他类型') : ('归档为' + k.label)))}>
                                  <span className="jm-arc-ic">{k.icon}</span>
                                  <span>{mine ? '更新' + k.label : k.label}</span>
                                  {mine ? <i>已存入</i> : (recK === k.id && !archived ? <i>推荐</i> : null)}
                                </button>
                              )
                            })
                          )}
                          <button className="jm-arc-btn more" disabled={busyAll} onClick={() => openSaveKb(m)} title="自定义知识库/文件名/文件夹，或追加替换已有文档">更多归档…</button>
                        </div>
                      </div>
                    )}
                    {!(m._stream) && m.content && i === msgs.length - 1 && !busyAll && type === 'agent' && !options.length && (
                      sugLoading ? (
                        <div className="jm-sugg jm-sugg-load">正在根据对话生成后续建议…</div>
                      ) : (() => {
                        const sg = (m.suggestions && m.suggestions.length) ? m.suggestions : ((m.meta && m.meta.suggestions) || [])
                        const list = (sg && sg.length) ? sg : SUGGESTIONS
                        return (
                          <div className="jm-sugg">
                            {list.map(s => <button key={s} disabled={busyAll} onClick={() => sendNow(s)}>{s} →</button>)}
                          </div>
                        )
                      })()
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </div>

        {turnList.length >= 4 && (
          <div className="jm-nav">
            {turnList.map((t, k) => (
              <button key={k} className={'jm-nav-i' + (k === navActive ? ' active' : '')} title="" onClick={() => jumpToTurn(k)}>
                <i />
                <span className="jm-nav-tip"><b>{t.title}</b>{t.sub ? <em>{t.sub}</em> : null}</span>
              </button>
            ))}
          </div>
        )}
        {sb.show && <div className="jm-sb" style={{ top: sb.base + sb.top, height: sb.h }} />}

        {info && <div className="info-line jm-info">{info}</div>}
        {err && <div className="err-line jm-err">{err}</div>}

        <div className="jm-composer-wrap" ref={compWrapRef}>
          {showJump && msgs.length > 0 && (
            <button className="jm-jump" onClick={jumpBottom}>回到底部 <span className="jm-jump-ic">⌄</span></button>
          )}
          <div className="jm-home-composer">
            {quote && (
              <div className="jm-quote">
                <span className="jm-quote-ic">“</span>
                <span className="jm-quote-tx">{quote.content}</span>
                <button className="jm-quote-x" title="取消引用" onClick={() => setQuote(null)}>×</button>
              </div>
            )}
            {home && <HomePromptCard {...home} gen={chatGen} busy={busyAll} pickers={P.chatPickers} />}
          </div>
        </div>
      </section>

      {msgMenu && (() => {
        const idx = msgs.findIndex((x, k) => (x.id || ('i' + k)) === msgMenu.key)
        const m = idx >= 0 ? msgs[idx] : null
        if (!m) return null
        return (
          <div className="msg-menu" style={{ left: msgMenu.left, top: msgMenu.top }} onMouseDown={e => e.stopPropagation()}>
            <button className="conv-mi" onClick={() => { setMsgMenu(null); copyMsg(m) }}><IcCopy />复制</button>
            <button className="conv-mi danger" onClick={() => doRemoveMsg(m)}><IcTrash />删除</button>
          </div>
        )
      })()}

      {saveKb && (
        <SaveKbModal
          content={saveKb.content}
          title={saveKb.title}
          defaultKbId={P.chatPickers && P.chatPickers.kbId}
          onClose={() => setSaveKb(null)}
          onSaved={() => { if (P.chatPickers && P.chatPickers.refreshKbs) P.chatPickers.refreshKbs() }}
        />
      )}

      {menu && (() => {
        const c = convs.find(x => x.id === menu.id)
        if (!c) return null
        return (
          <div className="conv-menu" style={{ left: menu.left, top: menu.top }} onMouseDown={e => e.stopPropagation()}>
            <button className="conv-mi" onClick={() => doPin(c)}><IcPin />{c.pinned ? '取消置顶' : '置顶'}</button>
            <button className="conv-mi" onClick={() => doRename(c)}><IcEdit />重命名</button>
            <button className="conv-mi danger" onClick={() => doDelete(c)}><IcTrash />删除</button>
          </div>
        )
      })()}

      {zoom && (
        <div className={'jm-zoom' + (zoom.level === 2 ? ' full' : '')} onClick={() => setZoom(null)}>
          <button className="jm-zoom-x" title="关闭" onClick={e => { e.stopPropagation(); setZoom(null) }}>×</button>
          {zoom.level === 1 ? (
            <div className="jm-zoom-box" onClick={e => e.stopPropagation()}>
              <div className="jm-zoom-ops">
                <a className="jm-zoom-dl" href={zoom.url} download="生成图片.png" title="下载" onClick={e => e.stopPropagation()}><IcDownload /><span>下载</span></a>
                <button className="jm-zoom-dl" title="全屏查看" onClick={() => setZoom({ ...zoom, level: 2 })}>⤢</button>
              </div>
              <div className="jm-zoom-imgwrap" onClick={() => setZoom({ ...zoom, level: 2 })}>
                <img className="jm-zoom-img" src={zoom.url} alt="放大预览" />
                <span className="jm-zoom-plus" title="点击放大全屏">＋</span>
              </div>
            </div>
          ) : (
            <img className="jm-zoom-fullimg" src={zoom.url} alt="全屏预览" onClick={e => { e.stopPropagation(); setZoom(null) }} />
          )}
        </div>
      )}
    </div>
  )
}
