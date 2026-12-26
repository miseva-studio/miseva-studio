import React from 'react'

export default function StoryboardPanel({ shots, sbScript, setSbScript, scripts, epLabel, parseAssets, openCanvas, canvasLabel, setMode, assetMap, genShot }) {
    const list = shots.filter(s => !sbScript || s.script_id === sbScript)
    return (
      <>
        <div className="psys-head">
          <div>
            <h2 className="psys-title">分镜</h2>
            <div className="psys-sub">共 {list.length} 个分段分镜 · 剧本分段完成后每段自动生成一个分镜，可逐镜出画面</div>
          </div>
          <div className="psys-head-actions">
            <select className="psys-sel" value={sbScript} onChange={e => setSbScript(e.target.value)} title="选择剧集">
              {!scripts.length && <option value="">暂无剧本</option>}
              {scripts.map((s, i) => <option key={s.id} value={s.id}>{epLabel(i, s)}</option>)}
            </select>
            <button className="psys-ghost-btn" onClick={parseAssets}>解析剧本资产 →</button>
            <button className="psys-parse-btn" onClick={openCanvas} title="没发过画布会自动把整个项目发送到画布（项目 → 各集 → 各分段：素材连线 + 分镜），再打开项目画布">{canvasLabel || '在画布里编辑'} →</button>
          </div>
        </div>
        {!list.length ? (
          <div className="psys-card psys-empty">
            <div className="psys-empty-t">还没有分段分镜</div>
            <div className="psys-empty-d">{scripts.length ? '请先到「剧本分段」里完成分段，分段后每一段会自动生成本段的分镜。' : '请先在「剧本」里新建一集剧本。'}</div>
            <button className="psys-parse-btn" onClick={() => setMode('segments')}>去剧本分段 →</button>
          </div>
        ) : (
          <div className="psys-shots">
            {list.map(s => {
              const a = s.asset_id ? assetMap[s.asset_id] : null
              return (
                <div className="psys-shot" key={s.id}>
                  <div className="psys-shot-th">{a && a.url ? <img src={a.url} alt="" /> : '无画面'}</div>
                  <div className="psys-shot-main">
                    <div className="psys-shot-t">
                      #{String((s.idx || 0) + 1).padStart(2, '0')} {s.title || '镜头'}
                      <span className="psys-shot-meta">{[s.scene, s.shot_size, s.duration].filter(Boolean).join(' · ')}</span>
                    </div>
                    {s.description && <div className="psys-shot-desc">{s.description}</div>}
                    {s.dialogue && <div className="psys-shot-sub">台词：{s.dialogue}</div>}
                    {s.prompt && <div className="psys-shot-sub">提示词：{s.prompt}</div>}
                  </div>
                  <div className="psys-shot-ops">
                    <button className="psys-ac-btn" onClick={() => genShot(s)}>▶ 生成画面</button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </>
    )
  }
