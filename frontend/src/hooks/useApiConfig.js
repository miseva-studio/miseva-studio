import { useEffect, useState } from 'react'
import { get, post } from '../api.js'
import { isLocalProvider } from '../providerUtil.js'

/* 接口配置页的数据与状态：服务商 / 系统状态 / 工作流 / 各项设置副本 / 规则 / 自检 */
export default function useApiConfig({ settings, reloadSettings }) {
  const [access, setAccess] = useState({ enabled: false, password: '', authed: true })
  const [providers, setProviders] = useState([])
  const [sys, setSys] = useState(null)
  const [wfs, setWfs] = useState([])
  const [upd, setUpd] = useState(null)
  const [msg, setMsg] = useState('')
  const [writerTest, setWriterTest] = useState('')

  useEffect(() => { get('/api/access/status').then(r => setAccess(a => ({ ...a, enabled: !!(r && r.enabled), authed: !!(r && r.authed) }))).catch(() => {}) }, [])

  // 可编辑的本地配置副本
  const [comfy, setComfy] = useState(null)
  const [localUrl, setLocalUrl] = useState('')
  const [app, setApp] = useState({ name: '', version: '', update_manifest: '' })
  const [imgSel, setImgSel] = useState({ provider_id: '', model: '' })
  const [chatSel, setChatSel] = useState({ provider_id: '', model: '' })
  const [sbSel, setSbSel] = useState({ provider_id: '', model: '' })
  const [purposesSel, setPurposesSel] = useState({})
  const [agentSel, setAgentSel] = useState({ provider_id: '', model: '' })
  const [rulesSel, setRulesSel] = useState({ presets: [] })
  const [presetForm, setPresetForm] = useState({ id: '', name: '', desc: '', prompt: '', cat: '自定义' })
  const [selfCheck, setSelfCheck] = useState(null)
  const [localAi, setLocalAi] = useState(null)
  const [videoIf, setVideoIf] = useState('local')
  const [videoWf, setVideoWf] = useState('')
  const [videoInterp, setVideoInterp] = useState(() => { try { return localStorage.getItem('aistudio_video_interp') || 'off' } catch (e) { return 'off' } })
  const [videoInterpX, setVideoInterpX] = useState(() => { try { return localStorage.getItem('aistudio_video_interp_x') || '2' } catch (e) { return '2' } })
  const [videoBackup, setVideoBackup] = useState('')
  const [videoFailSwitch, setVideoFailSwitch] = useState(true)
  const [rulesQ, setRulesQ] = useState('')
  const [rulesCat, setRulesCat] = useState('')
  const [rulesOpen, setRulesOpen] = useState({})
  const [rulesOpenAll, setRulesOpenAll] = useState(false)
  const [presetQ, setPresetQ] = useState('')
  const [presetCat, setPresetCat] = useState('')
  const [checkQ, setCheckQ] = useState('')
  const [checkCat, setCheckCat] = useState('')
  const [presetView, setPresetView] = useState('home')
  const [presetCustomOpen, setPresetCustomOpen] = useState(false)
  const [showPresetForm, setShowPresetForm] = useState(false)
  const [presetTip, setPresetTip] = useState('')
  const [showCheckForm, setShowCheckForm] = useState(false)
  const [newCheck, setNewCheck] = useState({ code: '', title: '', desc: '', level: 'WARN', cat: '自定义', scope: 'prompt', condition: 'contains', terms: '' })

  const reloadProviders = async () => { try { setProviders(await get('/api/providers')) } catch (e) {} }
  const loadSys = async () => { try { setSys(await get('/api/system/status')) } catch (e) {} }

  useEffect(() => {
    reloadProviders(); loadSys()
    const loadLocalAi = async () => { try { setLocalAi(await get('/api/local-ai/status')) } catch (e) {} }
    loadLocalAi(); const lt = setInterval(loadLocalAi, 5000); window.__localAiTimer && clearInterval(window.__localAiTimer); window.__localAiTimer = lt
    get('/api/workflows').then(setWfs).catch(() => {})
    const t = setInterval(loadSys, 2500)
    const onVis = () => { if (!document.hidden) loadSys() }
    window.addEventListener('focus', loadSys)
    document.addEventListener('visibilitychange', onVis)
    return () => { clearInterval(t); clearInterval(lt); window.removeEventListener('focus', loadSys); document.removeEventListener('visibilitychange', onVis) }
  }, [])

  useEffect(() => {
    if (!settings) return
    setComfy({ ...(settings.comfyui || {}) })
    setLocalUrl(settings.comfyui?.url || 'http://127.0.0.1:6008')
    setApp({ ...(settings.app || {}) })
    setImgSel(settings.active_image || { provider_id: '', model: '' })
    setChatSel(settings.active_llm || { provider_id: '', model: '' })
    setSbSel(settings.purposes?.storyboard || { provider_id: '', model: '' })
    setPurposesSel(settings.purposes || {})
    setAgentSel(settings.purposes?.agent || { provider_id: '', model: '' })
    setRulesSel({ presets: [], ...(settings.rules || {}) })
    const v = settings.video || {}
    if (v.interp) setVideoInterp(v.interp)
    if (v.interp_x) setVideoInterpX(String(v.interp_x))
    if (v.iface) setVideoIf(v.iface)
    if (v.backup !== undefined) setVideoBackup(v.backup || '')
    if (v.fail_switch !== undefined) setVideoFailSwitch(!!v.fail_switch)
    if (v.wf) setVideoWf(v.wf)
  }, [settings])

  const saveRules = async (patchObj, text) => {
    const next = { presets: [], ...(rulesSel || {}), ...(patchObj || {}) }
    setRulesSel(next)
    await post('/api/settings/rules', next)
    await reloadSettings()
    if (text) { setMsg(text); setTimeout(() => setMsg(''), 2500) }
  }
  const runSelfCheck = async () => {
    try {
      const [st, s] = await Promise.all([get('/api/system/status'), get('/api/settings')])
      const pname = (id) => providers.find(p => p.id === id)?.name || '已配置'
      const ac = s.purposes?.agent || {}
      const al = s.active_llm || {}
      const ps = s.purposes?.script || {}
      const acP = providers.find(p => p.id === ac.provider_id)
      const acApi = !!(ac.provider_id && ac.model && acP && !isLocalProvider(acP))
      const items = [
        { t: 'AGENT 模式通用接口', ok: acApi, v: ac.provider_id ? `${pname(ac.provider_id)} · ${ac.model || ''}${acP && isLocalProvider(acP) ? '（本机 / 内网模型不可用于 AGENT，请改选公网 API 服务商）' : ''}` : '未配置（所有 Agent 不可用）' },
        { t: '默认写作接口', ok: !!al.provider_id, v: al.provider_id ? `${pname(al.provider_id)} · ${al.model || ''}` : '未配置' },
        { t: '剧本写作与拆段', ok: !!(ps.provider_id || al.provider_id), v: ps.provider_id ? `${pname(ps.provider_id)} · ${ps.model || ''}` : '跟随默认写作接口' },
        { t: '分集规则', ok: true, v: `按标题分集${rulesSel.split_headings !== false ? '开启' : '关闭'} · 去重${rulesSel.dedupe !== false ? '开启' : '关闭'}` },
        { t: '检查规则', ok: true, v: `重复阈值 ${Math.round((rulesSel.duplicate_threshold ?? 0.72) * 100)}% · 重复段落${rulesSel.check_repeated !== false ? '开启' : '关闭'}` },
        { t: '本地 ComfyUI', ok: !!st.comfy?.online, v: st.comfy?.online ? `在线 · v${st.comfy?.version || '—'}` : '离线' },
        { t: '模型服务商', ok: providers.length > 0, v: `${providers.length} 个` },
      ]
      setSelfCheck({ at: new Date().toLocaleTimeString(), items })
    } catch (e) {
      setSelfCheck({ at: new Date().toLocaleTimeString(), items: [{ t: '自检失败', ok: false, v: e.message || String(e) }] })
    }
  }

  const saveSetting = async (key, val, text) => {
    try {
      await post('/api/settings/' + key, val)
      await reloadSettings()
      if (text) { setMsg(text); setTimeout(() => setMsg(''), 2500) }
      return true
    } catch (e) {
      setMsg('保存失败：' + (e.message || e))
      try { await reloadSettings() } catch (_) {}
      return false
    }
  }

  const activeLlm = settings?.active_llm || {}
  const activeImg = settings?.active_image || {}
  const llmP = providers.find(p => p.id === activeLlm.provider_id)
  const imgP = providers.find(p => p.id === activeImg.provider_id)
  const comfyOn = !!sys?.comfy?.online
  const vWfs = wfs.filter(w => w.use === 'video')
  const aWfs = wfs.filter(w => w.use === 'audio')
  const vReady = vWfs.filter(w => w.runnable).length
  const aReady = aWfs.filter(w => w.runnable).length
  const writerOk = !!(llmP && activeLlm.model)
  const activeVideo = settings?.active_video || {}
  const videoProv = providers.find(p => p.id === activeVideo.provider_id)
  const vidApiOk = !!(videoProv && activeVideo.model)

  const abilities = [
    {
      name: '写作与分镜', tab: 'writer',
      def: writerOk ? `${llmP.name} · ${activeLlm.model}` : '未设默认',
      alt: purposesSel.script?.provider_id ? `${providers.find(p => p.id === purposesSel.script.provider_id)?.name || ''} · ${purposesSel.script.model || ''}（剧本写作与拆段）` : '—',
      ok: writerOk, badge: writerOk ? '就绪' : '未设默认', btn: writerOk ? '设置 →' : '去配置 →',
    },
    {
      name: 'AGENT 模式通用接口', tab: 'agent',
      def: (agentSel.provider_id && agentSel.model) ? `${providers.find(p => p.id === agentSel.provider_id)?.name || ''} · ${agentSel.model}` : '未设置',
      alt: '所有 Agent / 助手 / 剧本医生 / 短剧助手统一且只能调用此接口',
      ok: !!(agentSel.provider_id && agentSel.model), badge: (agentSel.provider_id && agentSel.model) ? '就绪' : '未设置', btn: '设置 →',
    },
    {
      name: '图片生成与编辑', tab: 'image',
      def: activeImg.model ? `API · ${imgP?.name || ''} ${activeImg.model}` : (comfyOn && comfy?.enabled ? '本地 ComfyUI · Qwen-Image 2512' : '未设默认'),
      alt: (activeImg.model && comfyOn && comfy?.enabled) ? '本地 ComfyUI（备用通道）' : '—',
      ok: (!!activeImg.model && !!imgP) || (comfyOn && !!comfy?.enabled),
      badge: (!!activeImg.model && !!imgP) || (comfyOn && !!comfy?.enabled) ? '就绪' : '未设默认',
      btn: ((!!activeImg.model && !!imgP) || (comfyOn && !!comfy?.enabled)) ? '设置 →' : '去配置 →',
    },
    {
      name: '视频生成', tab: 'video',
      def: `工作流库 · 可运行 ${vReady} / ${vWfs.length} 套` + (vidApiOk ? ` · 云端 ${videoProv.name} ${activeVideo.model}` : ''),
      alt: vidApiOk ? '云端官方视频接口（按量/积分）' : '—', ok: vReady > 0 || vidApiOk, badge: (vReady > 0 || vidApiOk) ? '就绪' : '待补节点', btn: '设置 →',
    },
    {
      name: '音频与配乐', tab: 'audio',
      def: `工作流库 · 可运行 ${aReady} / ${aWfs.length} 套`,
      alt: '—', ok: aReady > 0, badge: aReady > 0 ? '就绪' : '待补节点', btn: '设置 →',
    },
  ]
  const must = abilities.slice(0, 3)
  const mustOk = must.filter(x => x.ok).length
  const modelOpts = (pid) => providers.find(p => p.id === pid)?.models || []

  return {
    access, setAccess, providers, setProviders, reloadProviders, sys, loadSys, wfs, upd, setUpd, msg, setMsg,
    comfy, setComfy, localUrl, setLocalUrl, app, setApp, imgSel, setImgSel, chatSel, setChatSel, sbSel, setSbSel,
    purposesSel, setPurposesSel, agentSel, setAgentSel, rulesSel, setRulesSel, presetForm, setPresetForm,
    selfCheck, setSelfCheck, localAi, setLocalAi, videoIf, setVideoIf, videoWf, setVideoWf, videoInterp, setVideoInterp,
    videoInterpX, setVideoInterpX, videoBackup, setVideoBackup, videoFailSwitch, setVideoFailSwitch,
    rulesQ, setRulesQ, rulesCat, setRulesCat, rulesOpen, setRulesOpen, rulesOpenAll, setRulesOpenAll,
    presetQ, setPresetQ, presetCat, setPresetCat, presetView, setPresetView, presetCustomOpen, setPresetCustomOpen,
    showPresetForm, setShowPresetForm, presetTip, setPresetTip, checkQ, setCheckQ, checkCat, setCheckCat,
    showCheckForm, setShowCheckForm, newCheck, setNewCheck, writerTest, setWriterTest,
    saveRules, runSelfCheck, saveSetting,
    activeLlm, activeImg, llmP, imgP, comfyOn, vWfs, aWfs, vReady, aReady, writerOk, abilities, must, mustOk, modelOpts,
  }
}
