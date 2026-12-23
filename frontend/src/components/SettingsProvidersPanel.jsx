import React from 'react'
import { EMPTY } from '../settingsConstants.js'

/* 设置页 · 模型供应商 */
export default function SettingsProvidersPanel(P) {
  const { edit, form, providers, remove, saveProvider, setForm, test, testMsg } = P
  return (
    <section className="panel">
      <h3>模型供应商</h3>
      <div className="hint">支持所有 OpenAI 兼容接口（DeepSeek、通义千问、豆包/火山方舟、Kimi、智谱、Gemini 兼容端点、OpenRouter、自建 one-api 等）。Base URL 填到 /v1 这一级即可。</div>
      <div className="prov-list">
        {providers.map(p => (
          <div className="prov-item" key={p.id}>
            <div>
              <b>{p.name}</b> <span className="chip">{p.kind}</span>
              <div className="hint">{p.base_url} · 模型：{(p.models || []).join(', ') || '未填'}</div>
            </div>
            <div className="prov-actions">
              <button className="btn small" onClick={() => test(p.id)}>测试</button>
              <button className="btn small" onClick={() => edit(p)}>编辑</button>
              <button className="btn small danger" onClick={() => remove(p.id)}>删除</button>
            </div>
          </div>
        ))}
        {!providers.length && <div className="empty-tip">还没有供应商</div>}
      </div>
      {testMsg && <div className="hint">{testMsg}</div>}
      <div className="form-grid">
        <div><label>名称</label><input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="如 DeepSeek" /></div>
        <div><label>类型</label><select value={form.kind} onChange={e => setForm({ ...form, kind: e.target.value })}><option value="llm">对话大模型 (llm)</option><option value="image">图片模型 (image)</option></select></div>
        <div><label>Base URL</label><input value={form.base_url} onChange={e => setForm({ ...form, base_url: e.target.value })} placeholder="https://api.deepseek.com/v1" /></div>
        <div><label>API Key</label><input type="password" value={form.api_key} onChange={e => setForm({ ...form, api_key: e.target.value })} placeholder={form.id ? '留空表示不修改' : 'sk-...'} /></div>
        <div className="span2"><label>模型列表（逗号分隔）</label><input value={form.models} onChange={e => setForm({ ...form, models: e.target.value })} placeholder="deepseek-chat, deepseek-reasoner" /></div>
      </div>
      <div className="row-gap">
        <button className="btn primary" onClick={saveProvider}>{form.id ? '保存修改' : '添加供应商'}</button>
        {form.id && <button className="btn" onClick={() => setForm(EMPTY)}>取消编辑</button>}
      </div>
    </section>
  )
}
