import React from 'react'
import ProviderManager from './ProviderManager.jsx'
import { isApiProvider, isLocalProvider, apiLlmProviders } from '../providerUtil.js'

/* 接口配置 · 02 AGENT 模式通用接口（只能使用 API 模型，不得使用本机模型） */
export default function ApiConfigAgent(P) {
  const { agentSel, setAgentSel, modelOpts, msg, providers, reloadProviders, reloadSettings, saveSetting, setMsg, setSub, settings } = P
  const curProv = (providers || []).find(p => p.id === agentSel.provider_id)
  const valid = !!(agentSel.provider_id && agentSel.model && isApiProvider(curProv))
  const apiProvs = apiLlmProviders(providers)
  const legacyLocal = !!(agentSel.provider_id && curProv && isLocalProvider(curProv))
  return (
    <>
      {settings?.agent_notice?.name && (
        <div className="ac-section">
          <div style={{ border: '1px solid rgba(245,158,11,.45)', background: 'rgba(245,158,11,.08)', color: '#ffd9a3', borderRadius: 10, padding: '9px 11px', fontSize: 12.5, lineHeight: 1.6 }}>
            ⚠ 启动自检：历史 AGENT 配置「{settings.agent_notice.name}」不是可用的公网 API 模型（本机 / 内网 / 非文本接口），已自动清理。请重新选择 API 服务商并保存。
          </div>
        </div>
      )}
      <div className="ac-section">
        <div className="ac-default">
          <div>
            <div className="hint">AGENT 模式通用接口（全局唯一）</div>
            <div className="ac-def-name">
              {valid
                ? `${curProv?.name || '未知服务商'} · ${agentSel.model}`
                : '未设置 AGENT 模式通用接口'}
            </div>
            <div className="ac-tags">
              <span className={'ac-status ' + (valid ? 'ok' : 'bad')}>{valid ? '● 已配置' : '● 未配置（所有 Agent 不可用）'}</span>
              <span>作用范围：首页 Agent、AI 对话、创作画布、项目系统短剧助手、短剧工作室剧本医生、分镜视频助手</span>
              <span>仅支持公网 API 模型（不能使用本机 / 内网模型）</span>
            </div>
            {legacyLocal && <div className="hint" style={{ color: '#f59e0b', marginTop: 6 }}>当前保存的是本机 / 内网模型「{curProv.name}」，AGENT 模式已禁用本机 / 内网模型，请改选公网 API 服务商。</div>}}
          </div>
          <div className="row-gap" style={{ marginTop: 0 }}>
            <button className="btn" onClick={() => { reloadProviders(); setMsg('服务商列表已刷新') }}>刷新服务商</button>
            <button className="btn" onClick={() => setSub('providers')}>管理服务商与密钥 →</button>
          </div>
        </div>
      </div>

      <div className="ac-section">
        <h3>选择 AGENT 模式通用接口</h3>
        <div className="ac-form-grid">
          <div>
            <label>服务商</label>
            <div className="row-gap" style={{ marginTop: 0 }}>
              <select value={agentSel.provider_id || ''} onChange={e => {
                const p = providers.find(x => x.id === e.target.value)
                const v = { provider_id: e.target.value, model: p?.models?.[0] || '' }
                setAgentSel(v); saveSetting('purposes', { ...(settings?.purposes || {}), agent: v }, v.provider_id ? 'AGENT 模式通用接口已更新' : 'AGENT 模式通用接口已清空（Agent 将不可用）')
              }}>
                <option value="">未设置（Agent 不可用）</option>
                {apiProvs.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>
          </div>
          <div>
            <label>模型</label>
            <div className="row-gap" style={{ marginTop: 0 }}>
              <select value={agentSel.model || ''} disabled={!agentSel.provider_id} onChange={e => {
                const v = { ...agentSel, model: e.target.value }; setAgentSel(v)
                saveSetting('purposes', { ...(settings?.purposes || {}), agent: v }, 'AGENT 模式通用接口已更新')
              }}>
                {!agentSel.provider_id && <option value="">先选择服务商</option>}
                {modelOpts(agentSel.provider_id).map(m => <option key={m}>{m}</option>)}
              </select>
            </div>
          </div>
        </div>
        <div className="hint" style={{ marginTop: 10 }}>
          所有 Agent 模式（首页 Agent、AI 对话、创作画布、短剧助手、剧本医生、分镜助手）只能调用此处设置的接口，且只能使用公网 API 模型（本机 / localhost / 内网地址不可用于 AGENT）；未设置时这些功能不可用。需要新接口请先到「模型服务商与密钥」添加 API 服务商。<br />
          分镜拆解（一键解析剧本）不属于 Agent 模式，仍使用「写作与分镜 → 分镜拆解」设置。
        </div>
        {msg && <div className="ac-msg">{msg}</div>}
      </div>

      <div className="ac-section">
        <h3>AGENT 服务商</h3>
        <ProviderManager providers={providers} reloadProviders={reloadProviders} settings={settings} reloadSettings={reloadSettings} mode="agent" />
      </div>
    </>
  )
}
