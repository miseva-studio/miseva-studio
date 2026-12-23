import React from 'react'

/* 设置页 · 当前生效模型 */
export default function SettingsActiveModelsPanel(P) {
  const { activeImg, activeLLM, imgProviders, llmProviders, modelOptions, saveSetting, setActiveImg, setActiveLLM } = P
  return (
    <section className="panel">
      <h3>当前生效模型</h3>
      <div className="form-grid">
        <div>
          <label>对话 / 分镜模型</label>
          <div className="row-gap">
            <select value={activeLLM.provider_id} onChange={e => {
              const p = llmProviders.find(x => x.id === e.target.value)
              setActiveLLM({ provider_id: e.target.value, model: p?.models?.[0] || '' })
            }}>
              <option value="">未选择</option>
              {llmProviders.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <select value={activeLLM.model} onChange={e => setActiveLLM({ ...activeLLM, model: e.target.value })}>
              {modelOptions(llmProviders, activeLLM.provider_id).map(m => <option key={m}>{m}</option>)}
            </select>
          </div>
        </div>
        <div>
          <label>图片模型</label>
          <div className="row-gap">
            <select value={activeImg.provider_id} onChange={e => {
              const p = imgProviders.find(x => x.id === e.target.value)
              setActiveImg({ provider_id: e.target.value, model: p?.models?.[0] || '' })
            }}>
              <option value="">未选择</option>
              {imgProviders.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <select value={activeImg.model} onChange={e => setActiveImg({ ...activeImg, model: e.target.value })}>
              {modelOptions(imgProviders, activeImg.provider_id).map(m => <option key={m}>{m}</option>)}
            </select>
          </div>
        </div>
      </div>
      <button className="btn primary" onClick={async () => {
        await saveSetting('active_llm', activeLLM, '对话模型')
        await saveSetting('active_image', activeImg, '图片模型')
      }}>保存模型选择</button>
    </section>
  )
}
