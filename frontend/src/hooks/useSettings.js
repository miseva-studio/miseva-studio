import { useEffect, useState } from 'react'
import { get, post, del } from '../api.js'
import { uiConfirm, uiAlert } from '../ui.js'
import { COMFY_DEFAULT, EMPTY } from '../settingsConstants.js'

/* 设置页（旧版独立设置）：供应商 / 当前生效模型 / 本地 ComfyUI / 应用信息 */
export default function useSettings({ settings, reloadSettings }) {
  const [providers, setProviders] = useState([])
  const [form, setForm] = useState(EMPTY)
  const [testMsg, setTestMsg] = useState('')
  const [saveMsg, setSaveMsg] = useState('')
  const [comfy, setComfy] = useState(COMFY_DEFAULT)
  const [activeLLM, setActiveLLM] = useState({ provider_id: '', model: '' })
  const [activeImg, setActiveImg] = useState({ provider_id: '', model: '' })
  const [app, setApp] = useState({ name: '', version: '', update_manifest: '' })
  const [upd, setUpd] = useState(null)

  const loadProviders = async () => setProviders(await get('/api/providers'))
  useEffect(() => { loadProviders() }, [])
  useEffect(() => {
    if (!settings) return
    setComfy({ ...COMFY_DEFAULT, ...(settings.comfyui || {}) })
    setActiveLLM(settings.active_llm || { provider_id: '', model: '' })
    setActiveImg(settings.active_image || { provider_id: '', model: '' })
    setApp(settings.app || app)
  }, [settings])

  const saveProvider = async () => {
    if (!form.name || !form.base_url) return uiAlert('请填写名称和 Base URL')
    await post('/api/providers', form)
    setForm(EMPTY); setTestMsg(''); loadProviders()
  }
  const edit = (p) => setForm({ ...p, models: (p.models || []).join(', '), api_key: '' })
  const test = async (id) => {
    setTestMsg('测试中…')
    const r = await post(`/api/providers/${id}/test`, {})
    setTestMsg(r.ok ? `连通（HTTP ${r.status}）` : `失败：${r.detail}`)
  }
  const remove = async (id) => { if (await uiConfirm('删除该供应商？')) { await del('/api/providers/' + id); loadProviders() } }

  const saveSetting = async (key, val, label) => {
    await post('/api/settings/' + key, val); await reloadSettings(); setSaveMsg(label + ' 已保存')
    setTimeout(() => setSaveMsg(''), 2000)
  }
  const checkUpdate = async () => setUpd(await get('/api/update/check'))

  const llmProviders = providers.filter(p => p.kind === 'llm')
  const imgProviders = providers.filter(p => p.kind === 'image' || p.kind === 'llm')
  const modelOptions = (list, pid) => (list.find(p => p.id === pid)?.models) || []

  return {
    providers, form, setForm, testMsg, saveMsg, comfy, setComfy, activeLLM, setActiveLLM, activeImg, setActiveImg,
    app, setApp, upd, saveProvider, edit, test, remove, saveSetting, checkUpdate, llmProviders, imgProviders, modelOptions,
  }
}
