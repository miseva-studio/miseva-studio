import { useEffect, useRef, useState } from 'react'
import { get } from '../api.js'
import { Arrow, FEATURES, compress } from '../canvasConstants.jsx'
import { apiLlmProviders, isApiProvider } from '../providerUtil.js'

/* 画布首页（未打开画布时）：输入框 / 参考图 / 模型菜单 / 画布列表 */
export default function useCanvasHome({ settings, pid, canvases, active, setActive, newCanvas, delCanvas, renameCanvas }) {
  const [assets, setAssets] = useState([])
  const [providers, setProviders] = useState([])
  const [agentModel, setAgentModel] = useState(() => { try { return JSON.parse(localStorage.getItem('aistudio_agent_model') || 'null') } catch (e) { return null } })
  const [subjects] = useState(() => { try { return JSON.parse(localStorage.getItem('aistudio_subjects') || '[]') } catch (e) { return [] } })
  const [expanded, setExpanded] = useState(false)
  const [text, setText] = useState('')
  const [refs, setRefs] = useState([])
  const [menu, setMenu] = useState(null)
  const [ratio, setRatio] = useState('16:9')
  /* 画布 Agent 技能 = 「专家SKILL」里各专家挂载的技能（/api/skills） */
  const [expertSkills, setExpertSkills] = useState([])
  const [skillsBusy, setSkillsBusy] = useState(false)
  const [skillsErr, setSkillsErr] = useState('')
  const loadCanvasSkills = async () => {
    setSkillsBusy(true); setSkillsErr('')
    try {
      const rows = await get('/api/skills')
      const list = (Array.isArray(rows) ? rows : []).map(s => {
        const name = s.name_cn || s.name_en || s.slug || '未命名技能'
        const desc = (s.brief_cn || s.descr || '').replace(/\s+/g, ' ').trim()
        return { id: s.id, ic: s.emoji || '🧩', name, desc, expert_id: s.expert_id || '', expert_name: s.expert_name || '', text: `使用技能「${name}」：` }
      })
      setExpertSkills(list)
    } catch (e) { setSkillsErr('读取专家技能失败：' + (e.message || e)); setExpertSkills([]) }
    setSkillsBusy(false)
  }
  useEffect(() => { loadCanvasSkills() }, [])
  const wrapRef = useRef(null)
  const fileRef = useRef(null)
  const taRef = useRef(null)

  useEffect(() => { get('/api/providers').then(setProviders).catch(() => {}) }, [])
  useEffect(() => {
    /* 画布作品：只展示真实已生成的文件（图片 / 视频 / 音频）；排除短剧工作室「制作素材」里未出图的资产清单占位项 */
    get('/api/assets').then(a => {
      const list = (Array.isArray(a) ? a : []).filter(x => {
        if (!x || !x.path || x.exists === false) return false
        const k = String(x.kind || '').toLowerCase()
        return k === 'image' || k === 'video' || k === 'audio'
      })
      setAssets(list.slice(0, 12))
    }).catch(() => {})
  }, [pid])
  useEffect(() => {
    const h = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) {
        setMenu(null)
        if (!text.trim() && !refs.length) setExpanded(false)
      }
    }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [text, refs])

  const llmOptions = []
  apiLlmProviders(providers).filter(p => (p.test_ok || p.api_key)).forEach(p => {
    (p.models || []).forEach(m => llmOptions.push({ provider_id: p.id, provider_name: p.name, model: m }))
  })
  const agentCfg = settings?.purposes?.agent || {}
  const agentProv = providers.find(p => p.id === agentCfg.provider_id)
  const curAgent = agentCfg.provider_id && agentCfg.model && isApiProvider(agentProv) ? { provider_id: agentCfg.provider_id, provider_name: agentProv?.name || '', model: agentCfg.model } : null
  const pickModel = (o) => {
    setAgentModel(o)
    try { if (o) localStorage.setItem('aistudio_agent_model', JSON.stringify(o)); else localStorage.removeItem('aistudio_agent_model') } catch (e) {}
    setMenu(null)
  }

  const onPick = async (files) => {
    const arr = Array.from(files || []).filter(f => f.type.startsWith('image/'))
    for (const f of arr) {
      const url = await compress(f)
      setRefs(prev => prev.length >= 3 ? prev : [...prev, { url, name: f.name }])
    }
  }
  const insertText = (s) => {
    setText(t => (t ? t.replace(/\s+$/, '') + ' ' : '') + s)
    setMenu(null)
    setTimeout(() => taRef.current?.focus(), 20)
  }
  const send = () => {
    const t = text.trim()
    if (!t && !refs.length) return
    let draft = t
    if (ratio && ratio !== '16:9') draft += (draft ? '\n\n' : '') + `（画幅比例：${ratio}）`
    if (refs.length) {
      window.__aistudioChatImages = refs.map(r => r.url)
      draft += (draft ? '\n\n' : '') + `（附带了 ${refs.length} 张参考图）`
    } else {
      window.__aistudioChatImages = null
    }
    localStorage.setItem('aistudio_chat_draft', draft)
    location.hash = '#/chat'
  }

  return { Arrow, FEATURES, expertSkills, loadCanvasSkills, skillsBusy, skillsErr, assets, canvases, curAgent, delCanvas, renameCanvas, expanded, fileRef, insertText, menu, newCanvas, onPick, ratio, refs, send, setActive, setExpanded, setMenu, setRatio, setRefs, setText, subjects, taRef, text, wrapRef }
}
