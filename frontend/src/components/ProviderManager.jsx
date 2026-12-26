import React, { useMemo, useState } from 'react'
import { get, post, del } from '../api.js'
import { uiConfirm, uiPrompt, uiAlert } from '../ui.js'
import { isLocalProvider, isApiProvider } from '../providerUtil.js'

export { isLocalProvider, isApiProvider } from '../providerUtil.js'

export const PRESETS = [
  { key: 'autodl', name: 'AutoDL', base_url: 'https://www.autodl.art/api/v1', model: 'MiniMax-M2.5', models: ['MiniMax-M2.5', 'GLM-5.1', 'GLM-5', 'DeepSeek-V3.2', 'DeepSeek-R1-0528', 'Qwen3.5-397B-A17B', 'Kimi-K2.5', 'gpt-5.5', 'gpt-5.4', 'claude-sonnet-4-6', 'claude-opus-4-6'], hint: 'AutoDL 大模型广场：OpenAI 兼容端点 https://www.autodl.art/api/v1（/chat/completions），令牌在 autodl.art「令牌管理」创建。Claude 也可选下方 Anthropic 原生预设；Gemini 选 Gemini 协议预设；gpt-5.3-codex 选 Responses 协议预设。' },
  { key: 'autodl-claude', name: 'AutoDL · Claude（Anthropic 协议）', base_url: 'https://www.autodl.art/api/v1/anthropic', model: 'claude-sonnet-4-6', models: ['claude-sonnet-4-6', 'claude-opus-4-6'], hint: 'AutoDL Anthropic 原生端点：自动走 /v1/messages（x-api-key + anthropic-version，支持流式与思考内容）。claude-*-cc 仅限 Claude Code 使用，通用场景请用不带 cc 的 claude-sonnet-4-6 / claude-opus-4-6。' },
  { key: 'autodl-gemini', name: 'AutoDL · Gemini（Gemini 协议）', base_url: 'https://www.autodl.art/api/v1/gemini', model: 'gemini-3.1-pro-preview', models: ['gemini-3.1-pro-preview'], hint: 'AutoDL Gemini 原生端点：自动走 /v1beta/models/{model}:generateContent 与 :streamGenerateContent（x-goog-api-key）。如需 OpenAI 兼容形式可改用下方 Google Gemini 预设。' },
  { key: 'autodl-responses', name: 'AutoDL · Responses（gpt-5.3-codex 等）', base_url: 'https://www.autodl.art/api/v1/responses', model: 'gpt-5.3-codex', models: ['gpt-5.3-codex', 'gpt-5.4', 'gpt-5.5'], hint: 'OpenAI Responses 协议端点（POST {base}/responses，自动解析 response.output_text.delta）。gpt-5.3-codex 必须用此协议；gpt-5.4 / gpt-5.5 也可用普通 OpenAI 预设。' },
  { key: 'deepseek', name: 'DeepSeek', base_url: 'https://api.deepseek.com/v1' },
  { key: 'qwen', name: '通义千问', base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
  { key: 'zhipu', name: '智谱 GLM', base_url: 'https://open.bigmodel.cn/api/paas/v4' },
  { key: 'kimi', name: 'Kimi', base_url: 'https://api.moonshot.cn/v1' },
  { key: 'siliconflow', name: '硅基流动', base_url: 'https://api.siliconflow.cn/v1' },
  { key: 'ark', name: '火山方舟', base_url: 'https://ark.cn-beijing.volces.com/api/v3' },
  { key: 'minimax', name: 'MiniMax', base_url: 'https://api.minimaxi.com/v1' },
  { key: 'openai', name: 'OpenAI', base_url: 'https://api.openai.com/v1' },
  { key: 'gemini', name: 'Google Gemini', base_url: 'https://generativelanguage.googleapis.com/v1beta/openai' },
  { key: 'anthropic', name: 'Anthropic 官方 Claude', base_url: 'https://api.anthropic.com', model: 'claude-sonnet-4-6', models: ['claude-sonnet-4-6', 'claude-opus-4-6'], hint: 'Anthropic 官方端点：自动走 /v1/messages（x-api-key + anthropic-version）。也可填自定义中转地址，只要 base_url 包含 /anthropic。' },
  { key: 'openai-responses', name: 'OpenAI · Responses 协议', base_url: 'https://api.openai.com/v1/responses', model: 'gpt-5.3-codex', models: ['gpt-5.3-codex', 'gpt-5.4', 'gpt-5.5'], hint: 'OpenAI Responses 协议端点（/v1/responses）；模型名含 gpt-5.3-codex 时也会自动走 Responses。' },
  { key: 'openrouter', name: 'OpenRouter', base_url: 'https://openrouter.ai/api/v1' },
  { key: 'ark-seedance', name: '火山方舟 · Seedance 视频', base_url: 'https://ark.cn-beijing.volces.com/api/v3', kind: 'video', model: 'doubao-seedance-2-6-261215', models: ['doubao-seedance-2-6-261215', 'doubao-seedance-2-5-260628', 'doubao-seedance-2-5-flash-261115'], hint: '官方渠道 · 豆包 Seedance 2.6 / 2.5 / 2.5-flash：文生视频、首帧/首尾帧、全模态参考（图片/视频/音频）、视频编辑、视频延长、有声/无声、4–30 秒、多比例与分辨率。API Key 在火山方舟控制台创建。' },
  { key: 'bailian-happywan', name: '阿里云百炼 · HappyWan', base_url: 'https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com', kind: 'video', model: 'happywan-prime', models: ['happywan-prime', 'happywan', 'happywan-prime-us'], hint: '官方渠道 · 阿里云百炼 HappyWan / Prime：文生视频、首帧/尾帧/首尾帧、参考图/视频/音频、视频编辑、视频延长、有声、2–45 秒；请把 {WorkspaceId} 替换为百炼业务空间 ID（仅支持业务空间专属域名，如新加坡区域用 ap-southeast-1）。' },
  { key: 'credit-video', name: '自定义视频接口', base_url: '', kind: 'video', hint: '其他积分 / 中转视频接口（预留：后续按对应平台协议适配）。' },
  { key: 'autodl-comfyui', name: 'AutoDL · ComfyUI API（云端工作流）', base_url: 'https://autodl.art/api/v1/comfyui', kind: 'video', model: 'minimax_h3_lightx2v_no_pic', models: ['minimax_h3_lightx2v_no_pic'], hint: 'AutoDL 云端 ComfyUI 工作流 API：模型栏填工作流 ID（如 minimax_h3_lightx2v_no_pic），令牌在 autodl.art「令牌管理」分组选 ComfyUI 创建。提交后异步轮询，结果 URL 24 小时内有效；入参按工作流而定（prompt / duration / resolution）。' },
  { key: 'ark-seedream', name: '火山方舟 · 即梦 Seedream 5.5', base_url: 'https://ark.cn-beijing.volces.com/api/v3', kind: 'image', model: 'doubao-seedream-5-5-261028', models: ['doubao-seedream-5-5-261028'], hint: '官方渠道 · 即梦（Doubao-Seedream）5.5：文生图、单图/多图参考生图与图像编辑，支持多轮编辑一致性、原生 RGBA；API Key 在火山方舟控制台创建；也可点「拉取可用模型」选 5.0 系列等其他 Seedream 模型。参考图会自动走 /images/generations 的 image 参数。' },
  { key: 'bailian-qwen-image', name: '阿里云百炼 · 通义千问图像 Qwen-Image', base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', kind: 'image', model: 'qwen-image-3.0-pro', models: ['qwen-image-3.0-pro', 'qwen-image-3.0', 'qwen-image-2.1-pro', 'qwen-image-2.1-turbo'], hint: '官方渠道 · 通义千问图像（Qwen-Image）：3.0 Pro / 3.0、2.1 Pro / 2.1 Turbo，OpenAI 兼容图像接口（/images/generations）；API Key 在阿里云百炼控制台创建（与通义千问共用）。' },
  { key: 'openai-image', name: 'OpenAI · GPT-Image', base_url: 'https://api.openai.com/v1', kind: 'image', model: 'gpt-image-2', models: ['gpt-image-2', 'gpt-image-1'], hint: '官方渠道 · OpenAI GPT-Image：文生图 /images/generations、参考图编辑 /images/edits；API Key 在 platform.openai.com 创建。模型名以账号可用为准，可点「拉取可用模型」。' },
  { key: 'autodl-image', name: 'AutoDL 大模型 · 热门生图', base_url: 'https://www.autodl.art/api/v1', kind: 'image', model: 'Qwen-Image', models: ['Qwen-Image', 'Z-Image-Turbo', 'gpt-image-2', 'gpt-image-2.5-sunburst', 'gpt-image-2.5-flare', 'gemini-2.5-flash-image', 'gemini-3.1-flash-image-preview', 'nano-banana-2'], hint: 'AutoDL 大模型广场生图 API（与参考实例同源）：Qwen-Image、Z-Image-Turbo、gpt-image-2 / 2.5 sunburst/flare、gemini flash image、nano-banana-2 等；令牌用 AutoDL「大模型 › 令牌管理」的 Key，端点统一为 /api/v1/images/generations。' },
  { key: 'siliconflow-image', name: '硅基流动 · 图片生成', base_url: 'https://api.siliconflow.cn/v1', kind: 'image', model: 'Qwen/Qwen-Image', models: ['Qwen/Qwen-Image', 'black-forest-labs/FLUX.1-schnell', 'Kwai-Kolors/Kolors'], hint: '硅基流动 OpenAI 兼容图片接口：Qwen-Image、FLUX.1-schnell、Kolors 等；模型名以「拉取可用模型」为准。' },
  { key: 'zhipu-image', name: '智谱 · CogView', base_url: 'https://open.bigmodel.cn/api/paas/v4', kind: 'image', model: 'cogview-4-250304', models: ['cogview-4-250304', 'cogview-4-flash-250304'], hint: '智谱 CogView 4 图片生成接口（/images/generations）；模型名以控制台 / 拉取列表为准。' },
  { key: 'openai-asr', name: 'OpenAI 兼容 · 语音转文字（Whisper）', base_url: 'https://api.openai.com/v1', kind: 'audio', model: 'whisper-1', models: ['whisper-1', 'gpt-4o-transcribe', 'whisper-large-v3'], hint: '语音转文字接口（POST /audio/transcriptions，OpenAI 兼容）：用于后期工作台的「语音转写字幕（ASR）」。保存后自动作为 ASR 接口；也可用硅基流动等兼容端点（模型如 FunAudioLLM/SenseVoiceSmall / whisper-1）。' },
  { key: 'custom-image', name: '自定义图片接口', base_url: '', kind: 'image', hint: '其他 OpenAI 兼容图片接口（即梦 / 可灵 / 海螺中转、自建网关等）：填接口地址、Key 和模型后保存。' },
  { key: 'custom', name: '自定义', base_url: '' },
]

const kindOf = (p) => (p && p.kind) || 'llm'
const isPlaceholder = (key) => key === 'custom' || key === 'credit-video' || key === 'custom-image'
const KIND_TAG = { video: '视频', image: '图片', audio: '音频' }
const EMPTY_FORM = { id: '', name: '', kind: 'llm', base_url: '', api_key: '', model: '', models: [], thinking: '' }

export const PURPOSES = [
  ['script', '剧本写作与拆段'],
  ['vprompt', '视频提示词生成'],
  ['optimize', '提示词优化与修正'],
  ['translate', '中文对照与翻译'],
  ['asset_list', '素材清单分析'],
  ['bible', '故事档案抽取'],
  ['vision', '资产识图（看图写描述）'],
]

export default function ProviderManager({ providers, reloadProviders, settings, reloadSettings, mode = 'llm' }) {
  const [form, setForm] = useState(EMPTY_FORM)
  const [fetched, setFetched] = useState([])
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState('')

  const rows = useMemo(() => {
    // AGENT 模式只展示对话模型（非 llm 的预设 / 已保存服务商不列出）
    const out = PRESETS.filter(p => mode !== 'agent' || (p.kind || 'llm') === 'llm').map(p => {
      const pk = p.kind || 'llm'
      const saved = providers.find(x => (x.kind || 'llm') === pk && (((p.base_url && !p.base_url.includes('{')) && x.base_url === p.base_url) || (!isPlaceholder(p.key) && x.name === p.name)))
      return { ...p, saved }
    })
    for (const p of providers) {
      // AGENT 模式只能使用 API 模型：列表中过滤本机服务商与非对话模型（图片 / 视频 / 音频）
      if (mode === 'agent' && (isLocalProvider(p) || (p.kind || 'llm') !== 'llm')) continue
      if (!PRESETS.some(x => (x.kind || 'llm') === (p.kind || 'llm') && (((x.base_url && !x.base_url.includes('{')) && p.base_url === x.base_url) || (!isPlaceholder(x.key) && p.name === x.name)))) {
        out.push({ key: 'saved-' + p.id, name: p.name, base_url: p.base_url, kind: p.kind || 'llm', saved: p })
      }
    }
    const want = mode === 'video' ? 'video' : mode === 'image' ? 'image' : 'llm'
    return out.slice().sort((a, b) => ((a.kind || 'llm') === want ? 0 : 1) - ((b.kind || 'llm') === want ? 0 : 1))
  }, [providers, mode])

  const curPreset = PRESETS.find(p => (p.kind || 'llm') === (form.kind || 'llm') && (((p.base_url && !p.base_url.includes('{')) && p.base_url === form.base_url) || (!isPlaceholder(p.key) && p.name === (form.name || '').trim())))

  const activeLlm = settings?.active_llm || {}
  const activeImg = settings?.active_image || {}

  const pick = (row) => {
    setMsg(''); setFetched([])
    if (row.saved) {
      const p = row.saved
      setForm({ id: p.id, name: p.name, kind: p.kind || 'llm', base_url: p.base_url, api_key: '', model: (p.models || [])[0] || '', models: p.models || [], thinking: p.thinking || '' })
    } else {
      setForm({ ...EMPTY_FORM, kind: row.kind || 'llm', name: isPlaceholder(row.key) ? '' : row.name, base_url: row.base_url || '', model: row.model || '', models: row.models || [] })
    }
  }

  const save = async (makeActive) => {
    if (!form.base_url) { setMsg('请填写接口地址'); return }
    if ((form.base_url || '').includes('{WorkspaceId}')) { setMsg('请把接口地址里的 {WorkspaceId} 替换为阿里云百炼业务空间 ID'); return }
    if ((mode === 'agent' || makeActive === 'agent') && !isApiProvider(form)) { setMsg('AGENT 模式只能使用 API 模型，不能使用本机模型或内网地址，请填写公网 API 接口地址'); return }
    const name = form.name.trim() || form.base_url
    const models = Array.from(new Set([form.model, ...(form.models || [])].map(s => (s || '').trim()).filter(Boolean)))
    setBusy('save')
    try {
      const r = await post('/api/providers', { ...form, name, models })
      const pid = r.id || form.id
      await reloadProviders()
      if (makeActive === 'llm') await post('/api/settings/active_llm', { provider_id: pid, model: models[0] || '' })
      if (makeActive === 'image') await post('/api/settings/active_image', { provider_id: pid, model: models[0] || '' })
      if (makeActive === 'video') await post('/api/settings/active_video', { provider_id: pid, model: models[0] || '' })
      if (makeActive === 'agent') await post('/api/settings/purposes', { ...(settings?.purposes || {}), agent: { provider_id: pid, model: models[0] || '' } })
      await reloadSettings()
      setForm(f => ({ ...f, id: pid, name, models, api_key: '' }))
      const activeName = makeActive === 'llm' ? '写作' : makeActive === 'agent' ? ' AGENT 模式通用' : makeActive === 'video' ? '视频' : '图片'
      const baseMsg = makeActive ? `已保存并设为当前${activeName}接口（${name}${models[0] ? ' · ' + models[0] : ''}）` : '已保存'
      let testText = ''
      if (models.length && (form.kind || 'llm') === 'llm') {
        setMsg(baseMsg + '，正在自动检测连接…')
        try {
          const t = await post(`/api/providers/${pid}/chat-test`, {})
          await reloadProviders()
          testText = t.ok ? ` · 自动检测通过（${t.latency_ms}ms）` : ` · 自动检测失败：${t.detail}`
        } catch (e) { testText = ' · 自动检测失败：' + e.message }
      } else if (models.length) {
        testText = ' · 可点「检测密钥」验证'
      }
      setMsg(baseMsg + testText)
    } catch (e) { setMsg('保存失败：' + e.message) }
    setBusy('')
  }

  const testKey = async () => {
    if (!form.id) { setMsg('先保存接口之后再检测'); return }
    setBusy('key'); setMsg('检测中…')
    try {
      const r = await post(`/api/providers/${form.id}/test`, {})
      await reloadProviders()
      setMsg(r.ok ? `密钥可用（HTTP ${r.status}）` : `检测失败：${r.detail}`)
    } catch (e) { setMsg('检测失败：' + e.message) }
    setBusy('')
  }

  const testReal = async () => {
    if (!form.id) { setMsg('先保存接口之后再测试'); return }
    setBusy('real'); setMsg('真实测试：正在发送一条对话请求…')
    try {
      const r = await post(`/api/providers/${form.id}/chat-test`, {})
      await reloadProviders()
      setMsg(r.ok ? `真实测试通过：${r.model} 返回「${r.reply}」耗时 ${r.latency_ms}ms` : `真实测试失败：${r.detail}`)
    } catch (e) { setMsg('真实测试失败：' + e.message) }
    setBusy('')
  }

  const fetchModels = async () => {
    if (!form.base_url) { setMsg('先填写接口地址'); return }
    setBusy('fetch'); setMsg('拉取可用模型…')
    try {
      const r = await post('/api/providers/fetch-models', { base_url: form.base_url, api_key: form.api_key, id: form.id })
      if (r.ok) { setFetched(r.models || []); setMsg(`拉取到 ${r.models.length} 个模型，点下面的模型名填入`) }
      else setMsg('拉取失败：' + r.detail)
    } catch (e) { setMsg('拉取失败：' + e.message) }
    setBusy('')
  }

  const remove = async () => {
    if (!form.id || !(await uiConfirm('删除这个接口？'))) return
    await del('/api/providers/' + form.id)
    await reloadProviders(); setForm(EMPTY_FORM); setMsg('已删除')
  }

  return (
    <div className="ac-split">
      <div className="ac-slist">
        <div className="ac-slist-head">服务商 <button className="mini-btn" onClick={() => { setForm(EMPTY_FORM); setMsg(''); setFetched([]) }}>＋ 新增接口</button></div>
        {rows.map(row => {
          const p = row.saved
          const cfgOk = !!(p && p.api_key && (p.models || []).length)
          const cfgTip = !p ? '未配置接口' : (!p.api_key ? '未保存 API Key' : (!(p.models || []).length ? '未填写模型' : '配置正常（密钥与模型已保存）'))
          const testState = !p || !p.test_ok ? 'unknown' : p.test_ok
          const testTip = testState === 'ok' ? '连接检测通过' : testState === 'fail' ? '连接检测失败' : '未检测连接'
          const testCls = testState === 'ok' ? ' ac-dot-good' : testState === 'fail' ? ' ac-dot-bad' : ''
          return (
            <div key={row.key} className={'ac-srow' + (form.id && p && form.id === p.id ? ' active' : '')} onClick={() => pick(row)} title={row.base_url || '自定义接口'}>
              <span className="ac-srow-name">{row.name}</span>
              {p ? <span className={'ac-tag' + (isLocalProvider(p) ? ' local' : '')}>{KIND_TAG[kindOf(p)] || (isLocalProvider(p) ? '本机能力' : 'API 付费')}</span> : <span className="ac-tag muted">未配置</span>}
              <span className="ac-row-dots">
                <i className={'ac-dot ' + (cfgOk ? 'ac-dot-good' : 'ac-dot-bad')} title={'配置状态：' + cfgTip} />
                <i className={'ac-dot' + testCls} title={'连接状态：' + testTip} />
              </span>
            </div>
          )
        })}
      </div>
      <div className="ac-formbox">
        <h3 className="ac-form-title">{form.id ? `配置 ${form.name}` : '新增接口'}</h3>
        <div className="ac-fld">
          <label>接口地址</label>
          <input value={form.base_url} onChange={e => setForm({ ...form, base_url: e.target.value })} placeholder="https://api.deepseek.com/v1" />
        </div>
        <div className="ac-form-grid">
          <div className="ac-fld">
            <label>模型</label>
            <div className="ac-inline">
              <input value={form.model} onChange={e => setForm({ ...form, model: e.target.value })} placeholder="deepseek-chat" />
              <button className="btn" disabled={busy === 'fetch'} onClick={fetchModels}>{busy === 'fetch' ? '拉取中…' : '拉取可用模型'}</button>
            </div>
            {fetched.length > 0 && (
              <div className="ac-pill-row">
                {fetched.slice(0, 30).map(m => (
                  <span key={m} className="ac-pill" onClick={() => setForm(f => ({ ...f, model: m, models: Array.from(new Set([...(f.models || []), m])) }))}>{m}</span>
                ))}
              </div>
            )}
            {(form.models || []).filter(m => !fetched.includes(m)).length > 0 && (
              <div className="ac-pill-row">
                {(form.models || []).filter(m => !fetched.includes(m)).map(m => (
                  <span key={m} className={'ac-pill' + (form.model === m ? ' on' : '')} onClick={() => setForm(f => ({ ...f, model: m }))}>{m}</span>
                ))}
              </div>
            )}
          </div>
          <div className="ac-fld">
            <label>思考参数</label>
            <select value={form.thinking || ''} onChange={e => setForm({ ...form, thinking: e.target.value })}>
              <option value="">默认（不额外传参数）</option>
              <option value="off">关闭（推荐：写作任务要直出）</option>
              <option value="on">开启思考（更慢、更深入）</option>
            </select>
          </div>
          <div className="ac-fld">
            <label>名称</label>
            <input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="如 DeepSeek" />
          </div>
          <div className="ac-fld">
            <label>类型</label>
            <select value={form.kind} onChange={e => setForm({ ...form, kind: e.target.value })} disabled={mode === 'agent'}>
              <option value="llm">对话模型</option>{mode !== 'agent' && <><option value="image">图片模型</option><option value="video">视频模型（含积分接口）</option><option value="audio">音频模型</option></>}
            </select>
          </div>
          <div className="ac-fld full">
            <label>API Key {form.id && <span className="hint">（已保存，留空表示不修改）</span>}</label>
            <input type="password" value={form.api_key} onChange={e => setForm({ ...form, api_key: e.target.value })} placeholder="粘贴 API Key" />
          </div>
        </div>
        <div className="ac-actions">
          <button className="btn primary" disabled={busy === 'save'} onClick={() => save(mode === 'image' ? 'image' : mode === 'agent' ? 'agent' : mode === 'video' ? 'video' : 'llm')}>{mode === 'image' ? '保存并设为图片接口' : mode === 'agent' ? '保存并设为 AGENT 接口' : mode === 'video' ? '保存并设为视频接口' : '保存并设为写作接口'}</button>
          <button className="btn" disabled={busy === 'save'} onClick={() => save()}>仅保存</button>
          <button className="btn" disabled={busy === 'key'} onClick={testKey}>{busy === 'key' ? '检测中…' : '检测密钥（免费）'}</button>
          {(form.kind || 'llm') === 'llm' && <button className="btn" disabled={busy === 'real'} onClick={testReal}>{busy === 'real' ? '测试中…' : '真实测试'}</button>}
          {form.id && <button className="btn danger" onClick={remove}>删除</button>}
        </div>
        {msg && <div className="ac-msg">{msg}</div>}
        {curPreset?.hint && <div className="hint" style={{ marginTop: 8 }}>{curPreset.hint}</div>}
        <div className="hint" style={{ marginTop: 8 }}>选服务商或填写地址，粘贴 API Key 后保存。Base URL 填到 /v1 或 /api/v3 这一级；对话/图片/视频/音频类型要选对；视频接口保存后可在「视频生成」里设为当前云端视频接口。</div>

        {(() => {
          const bk = settings?.backup_llm || {}
          const saveBk = async (v) => { await post('/api/settings/backup_llm', v); await reloadSettings() }
          const bp = providers.find(x => x.id === bk.provider_id)
          return (
            <div className="ac-backup">
              <label>备用接口</label>
              <div className="ac-inline ac-backup-row">
                <select value={bk.provider_id || ''} onChange={e => saveBk({ ...bk, provider_id: e.target.value, model: '' })}>
                  <option value="">（不指定）</option>
                  {providers.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
                {bk.provider_id && (
                  <select value={bk.model || ''} onChange={e => saveBk({ ...bk, model: e.target.value })}>
                    <option value="">默认模型（{bp?.models?.[0] || '未填'}）</option>
                    {(bp?.models || []).map(m => <option key={m}>{m}</option>)}
                  </select>
                )}
                <label className="ac-check">
                  <input type="checkbox" checked={!!bk.enabled} onChange={e => saveBk({ ...bk, enabled: e.target.checked })} /> 失败时使用备用接口
                </label>
              </div>
              <div className="hint" style={{ marginTop: 6 }}>主接口报错（超时 / 密钥失效 / 限流）时自动切到备用接口，对话与分镜拆解都生效。</div>
            </div>
          )
        })()}
      </div>
    </div>
  )
}
