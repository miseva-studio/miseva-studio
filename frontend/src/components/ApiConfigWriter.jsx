import React from 'react'
import { post } from '../api.js'
import ProviderManager, { PURPOSES, isLocalProvider } from './ProviderManager.jsx'

/* 接口配置 · 03 写作与分镜：默认写作接口 / 按用途单独指定 / 写作服务商 */
export default function ApiConfigWriter(P) {
  const {
    activeLlm, chatSel, setChatSel, llmP, modelOpts, providers, purposesSel, reloadProviders, reloadSettings, saveSetting,
    setPurposesSel, setSub, settings, writerOk, writerTest, setWriterTest, setMsg,
  } = P
  /* 本机 / API 用途标签，避免写作与分镜里选错模型类型 */
  const pTag = (p) => (!p ? '' : (isLocalProvider(p) ? '本机' : 'API'))
  const pOpt = (p) => p ? `${p.name}（${pTag(p)}）` : ''
  return (
    <>
      <div className="ac-section">
        <div className="ac-default">
          <div>
            <div className="hint">默认写作接口（对话与写作默认）</div>
            <div className="ac-def-name">{writerOk ? `${llmP.name} · ${activeLlm.model}` : '未设置写作接口'}</div>
            <div className="ac-tags">
              <span className={'ac-tag' + (isLocalProvider(llmP) ? ' local' : '')}>{isLocalProvider(llmP) ? '本机能力' : 'API 付费接口'}</span>
              <span>{llmP ? `base ${llmP.base_url}` : '请先在下方选择服务商并保存'}</span>
              <span>{llmP ? `model ${activeLlm.model}` : ''}</span>
            </div>
            <div className="ac-tags">
              {llmP ? (() => {
                const cfgOk = !!(llmP.api_key && (llmP.models || []).length)
                const t = llmP.test_ok || 'unknown'
                return (
                  <>
                    <span className={'ac-dot ' + (cfgOk ? 'ac-dot-good' : 'ac-dot-bad')} title={'配置状态：' + (cfgOk ? '正常' : '缺密钥或模型')} />
                    <span className={'ac-status ' + (cfgOk ? 'ok' : 'bad')}>{cfgOk ? '接口配置正常' : '接口配置不完整'}</span>
                    <span className={'ac-dot ' + (t === 'ok' ? 'ac-dot-good' : t === 'fail' ? 'ac-dot-bad' : '')} title={t === 'ok' ? '连接检测通过' : t === 'fail' ? '连接检测失败' : '未检测连接'} />
                    <span className={'ac-status ' + (t === 'ok' ? 'ok' : t === 'fail' ? 'bad' : 'warn')}>{t === 'ok' ? '连接正常' : t === 'fail' ? '连接失败' : '未检测连接'}</span>
                  </>
                )
              })() : <span className="ac-status bad">● 未配置接口</span>}
            </div>
            <div className="ac-writer-select">
              <label>选择默认写作接口（服务商 · 模型）</label>
              <div className="row-gap" style={{ marginTop: 0 }}>
                <select value={chatSel.provider_id} onChange={e => {
                  const p = providers.find(x => x.id === e.target.value)
                  const v = { provider_id: e.target.value, model: p?.models?.[0] || '' }
                  setChatSel(v); saveSetting('active_llm', v, '对话模型已更新')
                }}>
                  <option value="">未选择</option>
                  {providers.filter(p => p.kind !== 'image').map(p => <option key={p.id} value={p.id}>{pOpt(p)}</option>)}
                </select>
                <select value={chatSel.model} onChange={e => {
                  const v = { ...chatSel, model: e.target.value }; setChatSel(v); saveSetting('active_llm', v, '对话模型已更新')
                }}>
                  {modelOpts(chatSel.provider_id).map(m => <option key={m}>{m}</option>)}
                </select>
              </div>
            </div>
          </div>
          <div className="row-gap" style={{ marginTop: 0 }}>
            {writerOk && <button className="btn" disabled={writerTest === 'busy'} onClick={async () => {
              setWriterTest('busy')
              const r = await post(`/api/providers/${llmP.id}/chat-test`, {})
              setWriterTest(r.ok ? `测试通过：返回「${r.reply}」${r.latency_ms}ms` : `失败：${r.detail}`)
            }}>{writerTest === 'busy' ? '测试中…' : '测试连接'}</button>}
            <button className="btn" onClick={() => setSub('providers')}>去改密钥 →</button>
          </div>
        </div>
        {writerTest && writerTest !== 'busy' && <div className="ac-msg">{writerTest}</div>}
      </div>

      <div className="ac-section">
        <h3>按用途单独指定 <span className="hint">默认跟随本页接口；需要时单独改（本机 / API 均可，AGENT 模式仅 API）。</span></h3>
        <div className="ac-purposes">
          {PURPOSES.map(([key, label]) => {
            // 与默认写作接口相同的用途项（旧数据里“跟随默认”被存成了默认接口 id）按「跟随默认」展示；
            // 每个用途只用一个下拉：选项即「服务商 · 模型」组合，选一项同时提交 provider_id + model
            const rawSel = purposesSel[key] || {}
            const sameAsDefault = !rawSel.provider_id || (rawSel.provider_id === chatSel.provider_id && (!rawSel.model || rawSel.model === activeLlm.model))
            const sel = sameAsDefault ? {} : rawSel
            const followLabel = `跟随默认 · ${llmP ? llmP.name + (activeLlm.model ? ' · ' + activeLlm.model : '') : '默认写作接口'}`
            const selP = sel.provider_id ? providers.find(p => p.id === sel.provider_id) : null
            const effP = selP || llmP
            const opts = providers.filter(p => p.kind !== 'image')
              .flatMap(p => (p.models || []).map(m => ({ pid: p.id, model: m, label: `${p.name}（${pTag(p)}） · ${m}` })))
              .filter(o => !(o.pid === chatSel.provider_id && o.model === activeLlm.model))
            const curVal = sel.provider_id ? `${sel.provider_id}|${sel.model || ''}` : ''
            const known = opts.some(o => `${o.pid}|${o.model}` === curVal)
            const savePurpose = (v) => {
              const next = { ...(purposesSel || {}), [key]: v }
              setPurposesSel(next)
              saveSetting('purposes', next, v.provider_id ? `${label}：已单独指定` : `${label}：跟随默认（已恢复）`)
            }
            return (
              <div className="ac-purpose" key={key}>
                <label>{label} {effP && <span className={'ac-tag' + (isLocalProvider(effP) ? ' local' : '')}>{selP ? (isLocalProvider(selP) ? '本机模型' : 'API 模型') : ('跟随默认 · ' + pTag(effP))}</span>}</label>
                <select title={curVal ? (selP ? `${selP.name} · ${sel.model}` : '') : followLabel} value={curVal} onChange={e => {
                  const v = e.target.value
                  const hit = opts.find(o => `${o.pid}|${o.model}` === v)
                  if (!hit) savePurpose({ provider_id: '', model: '' })
                  else savePurpose({ provider_id: hit.pid, model: hit.model })
                }}>
                  <option value="">{followLabel}</option>
                  {opts.map(o => <option key={o.pid + '|' + o.model} value={o.pid + '|' + o.model}>{o.label}</option>)}
                  {sel.provider_id && !known && <option value={curVal}>{`已失效 · ${sel.model || '未知模型'}（服务商已移除）`}</option>}
                </select>
              </div>
            )
          })}
        </div>
      </div>

      <div className="ac-section">
        <h3>写作服务商</h3>
        <ProviderManager providers={providers} reloadProviders={reloadProviders} settings={settings} reloadSettings={reloadSettings} mode="llm" />
      </div>
    </>
  )
}
