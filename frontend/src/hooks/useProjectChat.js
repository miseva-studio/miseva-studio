import { useEffect, useRef, useState } from 'react'
import { get, streamChat } from '../api.js'
import { apiLlmProviders, isLocalProvider } from '../providerUtil.js'

/* 右侧短剧助手：对话 / 附件（图片·文档） / 模型切换 / 素材库选择 */
export default function useProjectChat({ pid, settings, assets, catOf, kindLabel }) {
  const [cid, setCid] = useState('')
  const [msgs, setMsgs] = useState([])
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [err, setErr] = useState('')
  const boxRef = useRef(null)
  const taRef = useRef(null)
  const [refs, setRefs] = useState([])
  const [pickOpen, setPickOpen] = useState('')
  const imgRef = useRef(null)
  const docRef = useRef(null)
  const localRef = useRef(null)
  const [provs, setProvs] = useState([])
  const [selModel, setSelModel] = useState(() => {
    try {
      const o = JSON.parse(localStorage.getItem('aistudio_psys_model') || 'null')
      if (o && isLocalProvider(o)) { localStorage.removeItem('aistudio_psys_model'); return null }
      return o
    } catch (e) { return null }
  })
  const [libOpen, setLibOpen] = useState(false)
  const [libScope, setLibScope] = useState('lib')
  const [libTab, setLibTab] = useState('image')
  const [libQ, setLibQ] = useState('')
  const [libSel, setLibSel] = useState([])
  const [libAssets, setLibAssets] = useState([])
  const [libLoading, setLibLoading] = useState(false)
  const pidRef = useRef(pid)
  pidRef.current = pid

  useEffect(() => { boxRef.current?.scrollTo(0, boxRef.current.scrollHeight) }, [msgs])

  const resetChat = () => { setCid(''); setMsgs([]); setInput(''); setErr(''); setSending(false) }
  const newChat = () => { setCid(''); setMsgs([]); setErr(''); setInput(''); setRefs([]); setPickOpen('') }
  const pickCard = (card) => { setInput(card.p); setTimeout(() => { try { taRef.current && taRef.current.focus() } catch (e) {} }, 30) }
  const removeRef = (i) => setRefs(prev => prev.filter((_, x) => x !== i))

  const compressImg = (file) => new Promise((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => {
      const img = new Image()
      img.onload = () => {
        const max = 1280
        let w = img.width, h = img.height
        if (Math.max(w, h) > max) { const k = max / Math.max(w, h); w = Math.round(w * k); h = Math.round(h * k) }
        const cv = document.createElement('canvas'); cv.width = w; cv.height = h
        cv.getContext('2d').drawImage(img, 0, 0, w, h)
        resolve(cv.toDataURL('image/jpeg', 0.9))
      }
      img.onerror = () => reject(new Error('图片读取失败'))
      img.src = fr.result
    }
    fr.onerror = () => reject(new Error('图片读取失败'))
    fr.readAsDataURL(file)
  })

  const addImgFiles = async (files) => {
    const arr = Array.from(files || []).filter(f => (f.type || '').startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name || ''))
    if (!arr.length) return
    setErr('')
    for (const f of arr) {
      try {
        const url = await compressImg(f)
        let full = false
        setRefs(prev => { if (prev.filter(r => r.kind === 'img').length >= 6) { full = true; return prev } return [...prev, { kind: 'img', name: f.name || '图片', url }] })
        if (full) { setErr('最多附带 6 张图片'); break }
      } catch (e) { setErr('图片添加失败：' + (e.message || e)) }
    }
  }

  const addDocFiles = async (files) => {
    const arr = Array.from(files || [])
    if (!arr.length) return
    setErr('')
    for (const f of arr) {
      const name = f.name || '文档'
      const lower = name.toLowerCase()
      try {
        let text = ''
        if (/\.docx$/i.test(lower)) {
          const fd = new FormData(); fd.append('file', f)
          const r = await fetch('/api/uploads/script', { method: 'POST', body: fd })
          const j = await r.json().catch(() => ({}))
          if (!r.ok) throw new Error(j.detail || '解析失败')
          text = j.content || ''
        } else if (/\.(txt|md|markdown|json|csv|srt|fountain)$/i.test(lower) || (f.type || '').startsWith('text/')) {
          text = await f.text()
        } else {
          setErr('仅支持图片或文档（TXT / MD / DOCX / JSON / CSV / SRT）'); continue
        }
        text = String(text || '').trim()
        if (!text) { setErr('「' + name + '」内容为空'); continue }
        text = text.slice(0, 16000)
        let full = false
        setRefs(prev => { if (prev.filter(r => r.kind === 'doc').length >= 4) { full = true; return prev } return [...prev, { kind: 'doc', name, text }] })
        if (full) { setErr('最多附带 4 个文档'); break }
      } catch (e) { setErr('「' + name + '」添加失败：' + (e.message || e)) }
    }
  }

  const onPickLocal = (files) => {
    const arr = Array.from(files || [])
    const imgs = arr.filter(f => (f.type || '').startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name || ''))
    const docs = arr.filter(f => !imgs.includes(f))
    if (imgs.length) addImgFiles(imgs)
    if (docs.length) addDocFiles(docs)
  }

  const send = async () => {
    const text = input.trim()
    if ((!text && !refs.length) || sending) return
    const forPid = pid
    const atts = refs
    const imgs = atts.filter(r => r.kind === 'img').map(r => r.url)
    const docs = atts.filter(r => r.kind === 'doc')
    let full = text
    if (docs.length) full += (full ? '\n\n' : '') + docs.map(r => `【附件文档：${r.name}】\n${r.text}`).join('\n\n')
    if (!full) full = '请看一下附件内容。'
    if (imgs.length) full += `\n\n（附带了 ${imgs.length} 张图片）`
    setErr(''); setInput(''); setRefs([]); setPickOpen(''); setSending(true)
    setMsgs(m => [...m, { role: 'user', content: text || '（已发送附件）', atts }, { role: 'assistant', content: '', _stream: true }])
    try {
      const mOverride = selModel ? { provider_id: selModel.provider_id, model: selModel.model } : {}
      await streamChat({ project_id: forPid, conversation_id: cid || undefined, content: full, images: imgs.length ? imgs : undefined, ...mOverride }, (ev, d) => {
        if (pidRef.current !== forPid) return
        if (ev === 'start' && d.conversation_id && !cid) setCid(d.conversation_id)
        if (ev === 'delta') setMsgs(m => { const c = [...m]; const last = c[c.length - 1]; c[c.length - 1] = { ...last, content: (last.content || '') + d.text }; return c })
        if (ev === 'error') setErr(d.message || '生成失败')
      })
    } catch (e) { if (pidRef.current === forPid) setErr(e.message || '发送失败') }
    if (pidRef.current === forPid) setSending(false)
  }

  const loadLib = async (scope) => {
    const forPid = pid
    setLibLoading(true)
    try {
      const list = await get(scope === 'short' ? ('/api/assets?project_id=' + forPid) : '/api/assets') || []
      if (pidRef.current !== forPid) return
      setLibAssets(Array.isArray(list) ? list : [])
    } catch (e) { if (pidRef.current === forPid) setLibAssets([]) }
    if (pidRef.current === forPid) setLibLoading(false)
  }
  const openLib = async () => {
    setPickOpen(''); setLibOpen(true); setLibSel([]); setLibQ(''); setLibTab('image'); setLibScope('lib')
    await loadLib('lib')
  }
  const switchLibScope = async (sc) => { setLibScope(sc); setLibSel([]); await loadLib(sc) }
  const libKind = (a) => {
    const c = a.category || catOf(a)
    if (c === 'other' || c === 'doc' || c === 'DOC') return 'doc'
    return c
  }
  const toggleLib = (id) => setLibSel(sel => sel.includes(id) ? sel.filter(x => x !== id) : [...sel, id])
  const confirmLib = () => {
    const picked = libAssets.filter(a => libSel.includes(a.id))
    if (!picked.length) return
    const names = picked.map(a => '@' + (a.name || '素材')).join(' ')
    setInput(v => (v && !/\s$/.test(v) ? v + ' ' : v) + names + ' ')
    setLibOpen(false); setLibSel([])
    setTimeout(() => { try { taRef.current && taRef.current.focus() } catch (e) {} }, 30)
  }
  const libShown = libAssets.filter(a => {
    const k = libKind(a)
    if (libTab === 'doc' ? k !== 'doc' : k !== libTab) return false
    const q = libQ.trim().toLowerCase()
    if (q && !(((a.name || '') + ' ' + kindLabel(a)).toLowerCase().includes(q))) return false
    return true
  })

  const modelName = selModel?.model || (settings?.purposes?.agent?.provider_id ? (settings.purposes.agent.model || '已配置 AGENT 接口') : '未配置 AGENT 接口')
  const openModelMenu = async () => {
    if (pickOpen === 'model') { setPickOpen(''); return }
    const forPid = pid
    setPickOpen('model')
    try {
      const r = await get('/api/providers') || []
      if (pidRef.current !== forPid) return
      const list = apiLlmProviders(r)
      setProvs(list)
      // AGENT 只能使用 API 模型：清掉旧缓存里的本机模型选择
      const cur = selModel
      if (cur && cur.provider_id && !list.some(p => p.id === cur.provider_id)) {
        setSelModel(null)
        try { localStorage.removeItem('aistudio_psys_model') } catch (e) {}
      }
    } catch (e) { if (pidRef.current === forPid) setProvs([]) }
  }
  const pickModel = (p, m) => {
    const v = p && m ? { provider_id: p.id, provider_name: p.name, model: m, base_url: p.base_url || '' } : null
    setSelModel(v)
    try { if (v) localStorage.setItem('aistudio_psys_model', JSON.stringify(v)); else localStorage.removeItem('aistudio_psys_model') } catch (e) {}
    setPickOpen('')
    taRef.current && taRef.current.focus()
  }

  return {
    resetChat, newChat, pickCard, removeRef, addImgFiles, addDocFiles, onPickLocal, send,
    openLib, switchLibScope, toggleLib, confirmLib, openModelMenu, pickModel,
    assets, boxRef, docRef, err, imgRef, input, localRef, modelName, msgs, pickOpen, provs, refs, selModel, sending,
    setInput, setPickOpen, settings, taRef,
    libOpen, setLibOpen, libScope, libTab, setLibTab, libQ, setLibQ, libSel, setLibSel, libLoading, libShown, libKind,
  }
}
