import { useEffect, useRef, useState } from 'react'
import { get, post } from '../api.js'
import { uiPrompt } from '../ui.js'
import { DEFAULT_SKILLS, TYPES, calcSize, secsFor, VIDEO_WFS } from '../homeConstants.js'
import { apiLlmProviders, isApiProvider } from '../providerUtil.js'

/* 首页：创作输入 / 类型与配置 / 参考图与主体 @ / 技能 / 提交生成 / 作品流数据 */
export default function useHome({ pid, settings, ensureProject, now }) {
  const [prompt, setPrompt] = useState('')
  const [assets, setAssets] = useState([])
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState('')
  const [tab, setTab] = useState('projects')
  const [q, setQ] = useState('')
  const [type, setTypeState] = useState(() => {
    const saved = localStorage.getItem('aistudio_home_type')
    return ['agent', 'image', 'video', 'music', 'audio'].includes(saved) ? saved : 'agent'
  })
  const setType = (v) => { setTypeState(v); localStorage.setItem('aistudio_home_type', v) }
  const [menuOpen, setMenuOpen] = useState(false)
  const [refs, setRefs] = useState([])
  const [imageCfg, setImageCfg] = useState({ model: 'local', aspect: '1:1', mp: 2 })
  const [videoCfg, setVideoCfg] = useState({ wf: 'pika-h3-flex-t2v', key: 'wf:pika-h3-flex-t2v', aspect: '16:9', seconds: 5 })
  const [musicCfg, setMusicCfg] = useState({ wf: 'cinecore-a02-acestep15', seconds: 30 })
  const [audioCfg, setAudioCfg] = useState({ wf: 'cinecore-a03-sa3-sfx', seconds: 10 })
  const [pop, setPop] = useState(null)
  const [imgCat, setImgCat] = useState('smart')
  const [vidCat, setVidCat] = useState('default')
  const [ctTab, setCtTab] = useState('image')
  const [skillQ, setSkillQ] = useState('')
  const [manageSkills, setManageSkills] = useState(false)
  const [customSkills, setCustomSkills] = useState(() => {
    try { return JSON.parse(localStorage.getItem('aistudio_custom_skills') || '[]') } catch (e) { return [] }
  })
  /* 首页 Agent 的技能 = 「专家SKILL」里各专家挂载的技能（来自后端 /api/skills） */
  const [expertSkills, setExpertSkills] = useState([])
  const [skillsBusy, setSkillsBusy] = useState(false)
  const [skillsErr, setSkillsErr] = useState('')
  const loadExpertSkills = async () => {
    setSkillsBusy(true); setSkillsErr('')
    try {
      const rows = await get('/api/skills')
      const list = (Array.isArray(rows) ? rows : []).map(s => {
        const name = s.name_cn || s.name_en || s.slug || '未命名技能'
        const desc = (s.brief_cn || s.descr || '').replace(/\s+/g, ' ').trim()
        return {
          id: s.id, ic: s.emoji || '🧩', name, desc,
          expert_id: s.expert_id || '', expert_name: s.expert_name || '',
          text: `使用技能「${name}」：`,
        }
      })
      setExpertSkills(list)
    } catch (e) { setSkillsErr('读取专家技能失败：' + (e.message || e)); setExpertSkills([]) }
    setSkillsBusy(false)
  }
  useEffect(() => { loadExpertSkills() }, [])
  const [providers, setProviders] = useState([])
  const [agentModel, setAgentModel] = useState(() => {
    try { return JSON.parse(localStorage.getItem('aistudio_agent_model') || 'null') } catch (e) { return null }
  })
  const [modelOpen, setModelOpen] = useState(false)
  const modelRef = useRef(null)
  const [scripts, setScripts] = useState([])
  const [atCat, setAtCat] = useState('全部')
  const [subjects, setSubjects] = useState(() => {
    try { return JSON.parse(localStorage.getItem('aistudio_subjects') || '[]') } catch (e) { return [] }
  })
  const [mentions, setMentions] = useState([])
  const [hoverM, setHoverM] = useState(null)
  const [editMention, setEditMention] = useState(null)
  const ctRef = useRef(null)
  const optsRef = useRef(null)
  const fileRef = useRef(null)

  useEffect(() => { get('/api/providers').then(setProviders).catch(() => {}) }, [])
  useEffect(() => {
    if (!pid) { setScripts([]); return }
    get(`/api/projects/${pid}/scripts`).then(setScripts).catch(() => setScripts([]))
  }, [pid])

  const insert = (text) => setPrompt(p => (p ? p.replace(/\s+$/, '') + ' ' + text : text))

  const saveCustom = (list) => { setCustomSkills(list); localStorage.setItem('aistudio_custom_skills', JSON.stringify(list)) }
  const addCustomSkill = async () => {
    const name = ((await uiPrompt('技能名称')) || '').trim()
    if (!name) return
    const desc = ((await uiPrompt('技能说明（可留空）')) || '').trim()
    const text = ((await uiPrompt('点击后插入输入框的指令文本', `帮我用「${name}」：`)) || '').trim()
    saveCustom([...customSkills, { ic: '🧩', name, desc, text: text || `帮我用「${name}」：`, official: false }])
  }

  const AT_CATS = ['全部', '角色', '场景', '道具', '产品', '风格', '其他']
  const allAt = [
    ...refs.map((r, i) => ({ id: 'ref' + i, name: '参考图' + (i + 1), cat: '角色', thumb: r.url || null, ic: r.url ? '🖼' : '📄' })),
    ...subjects.map(s => ({ ...s })),
    ...scripts.map(s => ({ id: 'sc' + s.id, name: s.title || '未命名剧本', cat: '其他', thumb: null, ic: '📝' })),
    ...assets.map(a => ({ id: 'as' + a.id, name: (a.prompt || a.name || '').trim().slice(0, 16), cat: a.kind === 'image' ? '场景' : '其他', thumb: a.kind === 'image' ? a.url : null, ic: a.kind === 'video' ? '🎬' : a.kind === 'audio' ? '🎵' : '🖼' })),
  ].filter(x => x.name)
  const atItems = allAt.filter(x => atCat === '全部' || x.cat === atCat).slice(0, 20)
  const createSubject = async () => {
    const name = ((await uiPrompt('主体名称（如：主角、天台场景）')) || '').trim()
    if (!name) return
    const cat = atCat !== '全部' ? atCat : '角色'
    const thumb = (refs.find(r => r.url) || {}).url || null
    const next = [...subjects, { id: 'u' + Date.now(), name, cat, thumb }]
    setSubjects(next); localStorage.setItem('aistudio_subjects', JSON.stringify(next))
  }

  const compressToUrl = (file) => new Promise((resolve) => {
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
      img.src = fr.result
    }
    fr.readAsDataURL(file)
  })

  const addMention = (it) => {
    if (!mentions.some(m => m.name === it.name)) {
      setMentions(prev => [...prev, { id: it.id || 'm' + Date.now(), name: it.name, cat: it.cat || '角色', thumb: it.thumb || null, ic: it.ic || '🖼' }])
    }
    setPop(null)
  }

  const flash = (m) => { setToast(m); setTimeout(() => setToast(''), 2500) }
  const nav = (v) => { location.hash = '#/' + v }

  const onPickFiles = async (files) => {
    const arr = Array.from(files || [])
    if (editMention) {
      const f = arr.find(x => x.type.startsWith('image/'))
      if (f) {
        const url = await compressToUrl(f)
        setMentions(prev => prev.map(m => m.id === editMention ? { ...m, thumb: url } : m))
      }
      setEditMention(null)
      return
    }
    addFiles(arr)
  }

  const addFiles = (files) => {
    const arr = Array.from(files || [])
    for (const f of arr) {
      if (f.type.startsWith('image/')) {
        const fr = new FileReader()
        fr.onload = () => {
          const img = new Image()
          img.onload = () => {
            const max = 1280
            let w = img.width, h = img.height
            if (Math.max(w, h) > max) { const k = max / Math.max(w, h); w = Math.round(w * k); h = Math.round(h * k) }
            const cv = document.createElement('canvas'); cv.width = w; cv.height = h
            cv.getContext('2d').drawImage(img, 0, 0, w, h)
            const url = cv.toDataURL('image/jpeg', 0.9)
            setRefs(prev => prev.length >= 3 ? prev : [...prev, { url, name: f.name }])
          }
          img.src = fr.result
        }
        fr.readAsDataURL(f)
      } else if (/\.(txt|md|markdown|json|csv|srt)$/i.test(f.name) || f.type.startsWith('text/')) {
        const fr = new FileReader()
        fr.onload = () => {
          const text = String(fr.result || '').slice(0, 8000)
          setRefs(prev => prev.length >= 3 ? prev : [...prev, { name: f.name, text }])
        }
        fr.readAsText(f)
      } else {
        flash('仅支持图片或文本文件（txt / md / srt / json / csv）')
      }
    }
  }

  const load = async () => {
    try {
      const list = await get('/api/assets' + (pid ? '?project_id=' + pid : ''))
      if (!list.length && pid) setAssets(await get('/api/assets'))
      else setAssets(list)
    } catch (e) {}
  }
  useEffect(() => { load() }, [pid])
  useEffect(() => {
    const t = setInterval(load, 4000)
    return () => clearInterval(t)
  }, [pid])

  useEffect(() => {
    const h = (e) => {
      if (ctRef.current && !ctRef.current.contains(e.target)) setMenuOpen(false)
      if (optsRef.current && !optsRef.current.contains(e.target)) setPop(null)
      if (modelRef.current && !modelRef.current.contains(e.target)) setModelOpen(false)
    }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [])

  const imgModel = settings?.active_image?.model || (settings?.comfyui?.enabled ? '本地 Qwen-Image' : '')
  const llmModel = settings?.active_llm?.model || ''
  const llmReady = !!settings?.active_llm?.provider_id
  const localReady = !!settings?.comfyui?.enabled
  const apiImgModel = settings?.active_image?.model || ''
  const comfyCfg = settings?.comfyui || {}
  // 本地图片模型（来自当前 ComfyUI 配置）
  const imgLocal = (() => {
    const wf = comfyCfg.mode === 'checkpoint' ? 'checkpoint' : 'qwen_image'
    const name = wf === 'checkpoint' ? (comfyCfg.checkpoint || '经典 Checkpoint') : 'Qwen-Image 2512'
    return [{ key: 'local', side: 'local', wf, name, desc: localReady ? 'ComfyUI · 免费' : 'ComfyUI 未开启', ok: localReady }]
  })()
  // 算力（API）图片模型：所有「图片」类型服务商的全部模型 + 当前默认图片模型
  const imgApi = (() => {
    const out = []
    providers.filter(p => p.kind === 'image' && (p.api_key || p.test_ok)).forEach(p => {
      const ms = (p.models && p.models.length) ? p.models : (p.model ? [p.model] : [])
      ms.forEach(m => out.push({ key: 'api:' + p.id + ':' + m, side: 'api', provider_id: p.id, model: m, name: m, desc: (p.name || 'API') + ' · 按量计费', ok: true }))
    })
    const ai = settings?.active_image || {}
    if (ai.provider_id && ai.model && !out.some(x => x.provider_id === ai.provider_id && x.model === ai.model)) {
      const prov = providers.find(p => p.id === ai.provider_id)
      out.unshift({ key: 'api:' + ai.provider_id + ':' + ai.model, side: 'api', provider_id: ai.provider_id, model: ai.model, name: ai.model, desc: (prov?.name || 'API') + ' · 按量计费', ok: true })
    }
    return out
  })()
  const imgAll = [...imgLocal, ...imgApi]
  // 视频模型：本地工作流 + 算力（云端视频接口）
  const videoLocal = (VIDEO_WFS || []).map(([id, name]) => ({ key: 'wf:' + id, side: 'local', wf: id, name }))
  const videoApi = (() => {
    const out = []
    providers.filter(p => p.kind === 'video' && (p.api_key || p.test_ok)).forEach(p => {
      const ms = (p.models && p.models.length) ? p.models : (p.model ? [p.model] : [])
      ms.forEach(m => out.push({ key: 'api:' + p.id + ':' + m, side: 'api', provider_id: p.id, model: m, name: m }))
    })
    const av = settings?.active_video || {}
    if (av.provider_id && av.model && !out.some(x => x.provider_id === av.provider_id && x.model === av.model)) {
      out.unshift({ key: 'api:' + av.provider_id + ':' + av.model, side: 'api', provider_id: av.provider_id, model: av.model, name: av.model })
    }
    return out
  })()
  const videoAll = [...videoLocal, ...videoApi]
  const llmOptions = []
  apiLlmProviders(providers).filter(p => (p.test_ok || p.api_key)).forEach(p => {
    (p.models || []).forEach(m => llmOptions.push({ provider_id: p.id, provider_name: p.name, model: m }))
  })
  const agentCfg = settings?.purposes?.agent || {}
  const agentProv = providers.find(p => p.id === agentCfg.provider_id)
  const curAgent = agentCfg.provider_id && agentCfg.model && isApiProvider(agentProv) ? { provider_id: agentCfg.provider_id, provider_name: agentProv?.name || '', model: agentCfg.model } : null
  const pickAgentModel = (o) => {
    setAgentModel(o)
    try { if (o) localStorage.setItem('aistudio_agent_model', JSON.stringify(o)); else localStorage.removeItem('aistudio_agent_model') } catch (e) {}
    setModelOpen(false)
  }

  const curType = TYPES.find(t => t.key === type) || TYPES[1]

  const pickImageModel = (m) => setImageCfg(c => ({ ...c, model: m || 'auto' }))
  const imgSel = (() => {
    const m = imageCfg.model || 'local'
    if (m === 'api') return imgApi[0] || null
    const hit = imgAll.find(x => x.key === m)
    if (hit) return hit
    // 默认到本机（本地）任意一个模型
    return imgLocal[0] || imgApi[0] || null
  })()
  const imgSelKey = imgSel ? imgSel.key : ''
  const imageModelLabel = imgSel ? imgSel.name : '未添加模型'
  const videoSel = (() => {
    const k = videoCfg.key || (videoCfg.wf ? 'wf:' + videoCfg.wf : '')
    return videoAll.find(x => x.key === k) || videoLocal[0] || videoApi[0] || null
  })()
  const videoSelKey = videoSel ? videoSel.key : ''
  const videoModelLabel = videoSel ? videoSel.name : '未添加模型'
  const pickVideoModel = (key) => {
    const m = videoAll.find(x => x.key === key)
    if (!m) return
    setVideoCfg(c => ({ ...c, key: m.key, wf: m.side === 'local' ? m.wf : c.wf, provider_id: m.side === 'api' ? m.provider_id : '', model: m.side === 'api' ? m.model : '' }))
  }

  /* opts.onAgent / opts.onTask：AI 对话页复用同一输入台时，把提交结果交给对话而非跳转首页 */
  const gen = async (opts) => {
    const text = prompt.trim()
    if (!text || busy) return
    const onAgent = opts && typeof opts.onAgent === 'function' ? opts.onAgent : null
    const onTask = opts && typeof opts.onTask === 'function' ? opts.onTask : null
    if (type === 'agent') {
      const imgRefs = refs.filter(r => r.url)
      const txtRefs = refs.filter(r => r.text)
      let draft = text
      if (txtRefs.length) draft += '\n\n' + txtRefs.map(r => `【附件：${r.name}】\n${r.text}`).join('\n\n')
      if (mentions.length) draft += '\n\n' + mentions.map(m => `@${m.name}（${m.cat}）`).join(' ')
      if (imgRefs.length) draft += `\n\n（附带了 ${imgRefs.length} 张参考图）`
      setPrompt(''); setRefs([]); setMentions([])
      if (onAgent) {
        setBusy(true)
        try { await onAgent({ text: draft, images: imgRefs.map(r => r.url) }) } catch (e) { flash('发送失败：' + e.message) }
        setBusy(false)
        return
      }
      localStorage.setItem('aistudio_chat_draft', draft)
      if (imgRefs.length) localStorage.setItem('aistudio_chat_images_pending', JSON.stringify(imgRefs.map(r => r.url)))
      else localStorage.removeItem('aistudio_chat_images_pending')
      try { window.__aistudioChatImages = null } catch (e) {}
      localStorage.removeItem('aistudio_chat_images')
      nav('chat'); return
    }
    if (type === 'image') {
      if (imgSel && imgSel.side === 'local' && !localReady) { flash('本地出图未开启，去「接口配置 → 图片生成与编辑」开启'); nav('settings'); return }
      if (!imgSel && !imgModel) { flash('还没有配置图片模型或本地 ComfyUI，去「接口配置」配置'); nav('settings'); return }
    }
    setBusy(true)
    try {
      const projectId = await ensureProject()
      let job = null
      if (type === 'image') {
        const payload = { project_id: projectId, prompt: text, aspect: imageCfg.aspect, mp: imageCfg.mp, size: calcSize(imageCfg.aspect, imageCfg.mp) }
        if (imgSel) {
          if (imgSel.side === 'local') payload.mode = 'local'
          else { payload.mode = 'api'; payload.provider_id = imgSel.provider_id; payload.model = imgSel.model }
        }
        const imgRefs = refs.filter(r => r.url).map(r => r.url)
        if (imgRefs.length) payload.images = imgRefs
        const r = await post('/api/images/generate', payload)
        job = { kind: 'image', task_id: r.task_id, prompt: text, extra: { aspect: imageCfg.aspect, mp: imageCfg.mp, model: imageModelLabel } }
        if (!onTask) flash(imgRefs.length ? '参考图生图任务已提交，完成后会出现在下方作品流' : '图片任务已提交，完成后会出现在下方作品流')
        setRefs([])
      } else if (type === 'video') {
        const imgRefs = refs.filter(r => r.url).map(r => r.url)
        if (videoSel && videoSel.side === 'api') {
          const p = { project_id: projectId, prompt: text, ratio: videoCfg.aspect, duration: Number(videoCfg.seconds), provider_id: videoSel.provider_id, model: videoSel.model }
          if (imgRefs.length) p.images = imgRefs
          const r = await post('/api/videos/generate', p)
          job = { kind: 'video', task_id: r.task_id, prompt: text, extra: { aspect: videoCfg.aspect, seconds: Number(videoCfg.seconds), model: videoModelLabel } }
          if (!onTask) flash(`云端视频任务已提交（${videoCfg.aspect} · ${videoCfg.seconds}s），可在顶栏任务里查看进度`)
        } else {
          const p = { project_id: projectId, prompt: text, aspect: videoCfg.aspect, seconds: Number(videoCfg.seconds) }
          if (imgRefs.length) p.images = imgRefs
          const r = await post(`/api/workflows/${videoCfg.wf}/run`, p)
          job = { kind: 'video', task_id: r.task_id, prompt: text, extra: { aspect: videoCfg.aspect, seconds: Number(videoCfg.seconds), model: videoModelLabel } }
          if (!onTask) flash(`视频任务已提交（${videoCfg.aspect} · ${videoCfg.seconds}s），可在顶栏任务里查看进度`)
        }
        setRefs([])
      } else if (type === 'music') {
        const imgRefs = refs.filter(r => r.url).map(r => r.url)
        const p = { project_id: projectId, prompt: text, seconds: Number(musicCfg.seconds) }
        if (imgRefs.length) p.images = imgRefs
        const r = await post(`/api/workflows/${musicCfg.wf}/run`, p)
        job = { kind: 'music', task_id: r.task_id, prompt: text, extra: { seconds: Number(musicCfg.seconds) } }
        if (!onTask) flash(`音乐/音频任务已提交（${musicCfg.seconds}s），可在顶栏任务里查看进度`)
        setRefs([])
      } else if (type === 'audio') {
        const imgRefs = refs.filter(r => r.url).map(r => r.url)
        const p = { project_id: projectId, prompt: text, seconds: Number(audioCfg.seconds) }
        if (imgRefs.length) p.images = imgRefs
        const r = await post(`/api/workflows/${audioCfg.wf}/run`, p)
        job = { kind: 'audio', task_id: r.task_id, prompt: text, extra: { seconds: Number(audioCfg.seconds) } }
        if (!onTask) flash(`音频任务已提交（${audioCfg.seconds}s），可在顶栏任务里查看进度`)
        setRefs([])
      }
      if (onTask && job) await onTask(job)
      setPrompt(''); now && now(); load()
    } catch (e) { flash('提交失败：' + e.message) }
    setBusy(false)
  }

  const pickType = (t) => {
    if (t.soon) { flash(`「${t.label}」需要补齐对应工作流节点，暂时还未开放`); return }
    setType(t.key); setMenuOpen(false); setPop(null)
  }

  const skills = [
    ['/ 一键生成分镜', () => nav('scripts')],
    ['/ 工作流库', () => nav('workflows')],
    ['/ AI 剧本对话', () => nav('chat')],
    ['/ 分镜批量出图', () => nav('storyboard')],
    ['/ 视频生成', () => nav('video')],
    ['/ 配乐与音效', () => nav('workflows?use=audio')],
    ['/ 素材库', () => nav('assets')],
  ]

  const studios = [
    ['🎬', '短剧工作室', '上传剧本 → 一键解析 → 剧本医生 → 分镜视频', 'scripts', 'new', 'scripts'],
    ['📁', '项目总控', '当前项目的剧本 / 分镜 / 素材 / 剪辑', 'project', '', 'storyboard'],
    ['🧬', '工作流库', '43 套影视工作流', 'workflows', 'hot', 'workflows'],
    ['🧩', '创作画布', '节点式自由创作', 'canvas', '', 'canvas'],
    ['💬', 'AI 对话', '多模型对话创作', 'chat', '', 'chat'],
    ['🖼', '图片工坊', 'API / 本地出图', 'images', '', 'images'],
  ]
  const goStudio = async (to) => {
    if (!pid && ['scripts', 'project', 'storyboard', 'storyboard?', 'assets'].some(k => to.startsWith(k))) {
      try { await ensureProject() } catch (e) {}
    }
    nav(to)
  }

  const filtered = assets.filter(a => {
    if (tab !== 'all' && (a.kind || 'image') !== tab) return false
    if (q.trim() && !(a.prompt || '').toLowerCase().includes(q.trim().toLowerCase())) return false
    return true
  })

  const allSkills = expertSkills
  const shownSkills = allSkills.filter(s => {
    const q = skillQ.trim().toLowerCase()
    if (!q) return true
    return [s.name, s.desc, s.expert_name].join(' ').toLowerCase().includes(q)
  })

  return {
    prompt, setPrompt, assets, setAssets, busy, toast, tab, setTab, q, setQ, type, setType, menuOpen, setMenuOpen,
    refs, setRefs, imageCfg, setImageCfg, videoCfg, setVideoCfg, musicCfg, setMusicCfg, audioCfg, setAudioCfg,
    pop, setPop, ctTab, setCtTab, imgCat, setImgCat, vidCat, setVidCat, skillQ, setSkillQ, manageSkills, setManageSkills, customSkills, providers,
    modelOpen, setModelOpen, modelRef, atCat, setAtCat, mentions, setMentions, hoverM, setHoverM, editMention,
    setEditMention, ctRef, optsRef, fileRef, insert, saveCustom, addCustomSkill, AT_CATS, atItems, createSubject,
    addMention, onPickFiles, flash, nav, imgModel, llmModel, llmReady, localReady, apiImgModel, llmOptions,
    curAgent, pickAgentModel, curType, pickImageModel, imageModelLabel, imgAll, imgLocal, imgApi, imgSelKey, videoLocal, videoApi, videoAll, videoSelKey, videoModelLabel, pickVideoModel, gen, pickType, skills, studios, goStudio,
    filtered, shownSkills, expertSkills, loadExpertSkills, skillsBusy, skillsErr,
  }
}
