import { useEffect, useRef, useState } from 'react'
import { get, post, patch, del, streamChat } from '../api.js'

/* AI 对话：会话列表（置顶/重命名/删除） / 当前会话消息 / 发送流式消息 / 重新生成 / 草稿与待发图片接力 */
export default function useChat({ pid, settings, expertId, kbId }) {
  const [convs, setConvs] = useState([])
  const [cid, setCidState] = useState(localStorage.getItem('aistudio_cid') || '')
  const [msgs, setMsgs] = useState([])
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [err, setErr] = useState('')
  const [info, setInfo] = useState('')
  const [imgs, setImgs] = useState([])
  const [sugLoading, setSugLoading] = useState(false)
  const boxRef = useRef(null)
  const sendingRef = useRef(false)
  const cidRef = useRef(localStorage.getItem('aistudio_cid') || '')

  const setCid = (id) => {
    cidRef.current = id || ''
    setCidState(id || '')
    if (id) localStorage.setItem('aistudio_cid', id)
    else localStorage.removeItem('aistudio_cid')
  }

  const kbRef = useRef(kbId || '')
  const CONV_PAGE = 30
  const MSG_PAGE = 50
  const [convHasMore, setConvHasMore] = useState(false)
  const [convLoadingMore, setConvLoadingMore] = useState(false)
  const convCursorRef = useRef(null)
  const [msgHasMore, setMsgHasMore] = useState(false)
  const [msgLoadingMore, setMsgLoadingMore] = useState(false)
  const msgLoadingRef = useRef(false)
  const fetchConvs = async (kb, cursor, lim) => {
    if (!pid) return { items: [], has_more: false, next_cursor: null, total: 0 }
    const q = `kb_id=${encodeURIComponent(kb || '')}&limit=${lim || CONV_PAGE}` + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '')
    const r = await get(`/api/projects/${pid}/conversations?${q}`)
    if (Array.isArray(r)) return { items: r, has_more: false, next_cursor: null, total: r.length }
    return { items: Array.isArray(r && r.items) ? r.items : [], has_more: !!(r && r.has_more), next_cursor: (r && r.next_cursor) || null, total: (r && r.total) || 0 }
  }
  const loadConvs = async () => {
    if (!pid) return
    try {
      const lim = Math.min(200, Math.max(CONV_PAGE, convs.length || CONV_PAGE))
      const r = await fetchConvs(kbId || '', null, lim)
      setConvs(r.items)
      convCursorRef.current = r.next_cursor || null
      setConvHasMore(!!r.has_more)
    } catch (e) {}
  }
  const loadMoreConvs = async () => {
    if (!pid || convLoadingMore || !convHasMore) return
    setConvLoadingMore(true)
    try {
      const r = await fetchConvs(kbId || '', convCursorRef.current, CONV_PAGE)
      setConvs(prev => {
        const seen = new Set(prev.map(c => c.id))
        const add = r.items.filter(c => !seen.has(c.id))
        return add.length ? [...prev, ...add] : prev
      })
      convCursorRef.current = r.next_cursor || null
      setConvHasMore(!!r.has_more)
    } catch (e) {}
    setConvLoadingMore(false)
  }
  const firstLoadRef = useRef(true)
  useEffect(() => {
    let alive = true
    const kb = kbId || ''
    const kbChanged = firstLoadRef.current || kbRef.current !== kb
    kbRef.current = kb
    firstLoadRef.current = false
    ;(async () => {
      if (!pid) return
      try {
        const r = await fetchConvs(kb, null, CONV_PAGE)
        if (!alive) return
        setConvs(r.items)
        convCursorRef.current = r.next_cursor || null
        setConvHasMore(!!r.has_more)
        if (kbChanged) {
          // 首次进入 / 切换知识库：对话栏切到该知识库的对话，并自动进入最近一条
          const top = r.items[0]
          if (top) setCid(top.id)
          else { setCid(''); setMsgs([]); setMsgHasMore(false) }
        } else if (cidRef.current && !r.items.some(c => c.id === cidRef.current)) {
          setCid(''); setMsgs([]); setMsgHasMore(false)
        }
      } catch (e) {}
    })()
    return () => { alive = false }
  }, [pid, kbId])
  const firstCidRef = useRef(true)
  useEffect(() => {
    let alive = true
    if (!cid) { if (!firstCidRef.current) setMsgs([]); firstCidRef.current = false; setMsgHasMore(false); return }
    firstCidRef.current = false
    if (sendingRef.current) return
    setMsgs([])
    setMsgHasMore(false)
    msgLoadingRef.current = false
    setMsgLoadingMore(false)
    get(`/api/conversations/${cid}/messages?limit=${MSG_PAGE}`).then(r => {
      if (!alive) return
      const list = Array.isArray(r) ? r : (r && r.items) || []
      const more = !Array.isArray(r) && !!(r && r.has_more)
      setMsgs(list)
      setMsgHasMore(more)
      const last = [...(list || [])].reverse().find(m => m.role === 'assistant' && m.content)
      const cached = last && last.meta && Array.isArray(last.meta.suggestions) ? last.meta.suggestions : null
      if (last && !(cached && cached.length)) fetchSuggest(cid)
    }).catch(() => {})
    return () => { alive = false }
  }, [cid])
  /* 向上翻看更早的历史消息（每页 50 条） */
  const loadOlderMsgs = async () => {
    if (!cid || msgLoadingRef.current || !msgHasMore) return
    const first = msgs.find(m => m._rid != null)
    if (!first) { setMsgHasMore(false); return }
    msgLoadingRef.current = true
    setMsgLoadingMore(true)
    try {
      const r = await get(`/api/conversations/${cid}/messages?limit=${MSG_PAGE}&before=${first._rid}`)
      const items = Array.isArray(r) ? r : (r && r.items) || []
      setMsgs(prev => {
        const seen = new Set(prev.map(x => x._rid != null ? x._rid : x.id))
        const add = items.filter(x => !seen.has(x._rid != null ? x._rid : x.id))
        return add.length ? [...add, ...prev] : prev
      })
      setMsgHasMore(Array.isArray(r) ? false : !!(r && r.has_more))
    } catch (e) {}
    msgLoadingRef.current = false
    setMsgLoadingMore(false)
  }

  const newConv = async () => {
    const c = await post(`/api/projects/${pid}/conversations`, { kb_id: kbId || '' })
    await loadConvs(); setCid(c.id); setMsgs([]); setMsgHasMore(false); setErr(''); setInfo('')
  }
  const removeConv = async (c) => {
    await del('/api/conversations/' + c.id)
    if (cid === c.id) { setCid(''); setMsgs([]); setMsgHasMore(false) }
    await loadConvs()
  }
  const renameConv = async (c, title) => {
    const t = (title || '').trim()
    if (!t) return
    await patch('/api/conversations/' + encodeURIComponent(c.id), { title: t })
    await loadConvs()
  }
  const togglePinConv = async (c) => {
    await patch('/api/conversations/' + encodeURIComponent(c.id), { pinned: c.pinned ? 0 : 1 })
    await loadConvs()
  }

  const agentOv = () => {
    try { const o = JSON.parse(localStorage.getItem('aistudio_agent_model') || 'null'); return o && o.provider_id ? { provider_id: o.provider_id, model: o.model } : {} } catch (e) { return {} }
  }

  /* 对话页的「专家 / 知识库」选择：随请求一起发给后端 */
  const pickRef = useRef({ expertId: expertId || '', kbId: kbId || '' })
  pickRef.current = { expertId: expertId || '', kbId: kbId || '' }
  const pickOv = () => {
    const o = {}
    if (pickRef.current.expertId) o.expert_id = pickRef.current.expertId
    if (pickRef.current.kbId) o.kb_id = pickRef.current.kbId
    return o
  }

  /* 根据当前对话自动生成 3 条后续推荐（后端缓存到助手消息 meta） */
  const fetchSuggest = async (convId) => {
    if (!convId) return
    setSugLoading(true)
    try {
      const r = await post('/api/chat/suggest', { conversation_id: convId, ...agentOv() })
      const list = (r && Array.isArray(r.suggestions)) ? r.suggestions.filter(Boolean).slice(0, 3) : []
      if (list.length) {
        setMsgs(m => {
          let idx = -1
          for (let i = m.length - 1; i >= 0; i--) { if (m[i].role === 'assistant' && m[i].content) { idx = i; break } }
          if (idx < 0) return m
          const c = [...m]
          c[idx] = { ...c[idx], suggestions: list, meta: { ...(c[idx].meta || {}), suggestions: list } }
          return c
        })
      }
    } catch (e) {}
    setSugLoading(false)
  }

  const finishStream = (ev, d) => {
    if (ev === 'start' && d.conversation_id) {
      cidRef.current = d.conversation_id
      setCidState(d.conversation_id)
      try { localStorage.setItem('aistudio_cid', d.conversation_id) } catch (e) {}
    }
    if (ev === 'delta') setMsgs(m => { const c = [...m]; const last = c[c.length - 1]; if (!last || last.role !== 'assistant') return m; c[c.length - 1] = { ...last, content: last.content + d.text }; return c })
    if (ev === 'reasoning') setMsgs(m => { const c = [...m]; const last = c[c.length - 1]; if (!last || last.role !== 'assistant') return m; c[c.length - 1] = { ...last, _reasoning: (last._reasoning || '') + (d.text || '') }; return c })
    if (ev === 'error') setErr(d.message)
    if (ev === 'info') setInfo(d.message)
  }

  const send = async (textArg, quoteArg, imagesArg) => {
    const fromArg = typeof textArg === 'string'
    const text = (fromArg ? textArg : input).trim()
    if (!text || sending) return
    setErr(''); setInfo(''); if (!fromArg) setInput(''); setSending(true)
    const sendImgs = Array.isArray(imagesArg) ? imagesArg : imgs
    const quote = (quoteArg && quoteArg.content ? String(quoteArg.content) : '').trim()
    setImgs([])
    setMsgs(m => [...m, { role: 'user', content: text, _tmp: true, meta: quote ? { quote } : undefined }, { role: 'assistant', content: '', _reasoning: '', _stream: true }])
    sendingRef.current = true
    try {
      await streamChat({ project_id: pid, conversation_id: cid || undefined, content: text, quote: quote || undefined, images: sendImgs.length ? sendImgs : undefined, ...agentOv(), ...pickOv() }, finishStream)
    } catch (e) { setErr(e.message) }
    sendingRef.current = false
    setMsgs(m => m.map(x => x._stream ? { ...x, _stream: false } : x))
    setSending(false)
    loadConvs()
    if (cidRef.current) fetchSuggest(cidRef.current)
  }

  /* 重新生成最后一条回复：保留到最后一个用户消息，清掉其后的助手回复再请求 */
  const regen = async (target) => {
    if (sending || !cid) return
    const list = msgs
    // 指定某条助手消息重新生成：保留到它前面的用户消息，之后的回复全部重来
    let cut = list.length - 1
    let fromId = ''
    if (target && target.role === 'assistant') {
      const ti = list.findIndex(x => x === target || (target.id && x.id === target.id))
      if (ti >= 0) { cut = ti; fromId = target.id || '' }
    }
    let u = -1
    for (let i = cut; i >= 0; i--) { if (list[i].role === 'user') { u = i; break } }
    if (u < 0) return
    const userMsg = list[u]
    setErr(''); setInfo(''); setSending(true)
    setMsgs([...list.slice(0, u + 1), { role: 'assistant', content: '', _reasoning: '', _stream: true }])
    sendingRef.current = true
    try {
      await streamChat({ project_id: pid, conversation_id: cid, content: userMsg.content || '重新生成', regenerate: true, from_message_id: fromId || undefined, ...agentOv(), ...pickOv() }, finishStream)
    } catch (e) { setErr(e.message) }
    sendingRef.current = false
    setMsgs(m => m.map(x => x._stream ? { ...x, _stream: false } : x))
    setSending(false)
    loadConvs()
    if (cidRef.current) fetchSuggest(cidRef.current)
  }

  /* 删除单条消息（不影响整个会话）；本地临时消息先回源查 id */
  const removeMsg = async (m) => {
    let id = m.id
    let list = null
    if (!id && cid) {
      list = await get(`/api/conversations/${cid}/messages`)
      const cand = [...(list || [])].reverse().find(x => x.role === m.role && (x.content || '') === (m.content || ''))
      if (cand) id = cand.id
    }
    if (!id) return false
    await del('/api/messages/' + encodeURIComponent(id))
    if (list) setMsgs(list.filter(x => x.id !== id))
    else setMsgs(m0 => m0.filter(x => x.id !== m.id))
    return true
  }

  /* 生成任务卡片消息（图片/视频/音乐/音频模式） */
  const addTaskMsg = async (payload) => {
    const r = await post('/api/chat/task', { ...payload, kb_id: pickRef.current.kbId || '' })
    if (r && r.conversation_id) {
      if (!cid) setCid(r.conversation_id)
      else setMsgs(await get('/api/conversations/' + r.conversation_id + '/messages'))
    }
    await loadConvs()
    return r
  }

  return { convs, cid, setCid, msgs, input, setInput, sending, sugLoading, fetchSuggest, err, info, imgs, setImgs, boxRef, newConv, removeConv, renameConv, togglePinConv, send, regen, removeMsg, addTaskMsg, settings, convHasMore, convLoadingMore, loadMoreConvs, msgHasMore, msgLoadingMore, loadOlderMsgs }
}
