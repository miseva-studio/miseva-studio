import React from 'react'

export default function EditPanel(P) {
  const { addAssetsToCanvas, assets, catOf, kindLabel, openCanvas, sendEditToCanvas } = P
    const media = assets.filter(a => ['video', 'audio'].includes(catOf(a)))
    return (
      <>
        <div className="psys-head">
          <div>
            <h2 className="psys-title">剪辑</h2>
            <div className="psys-sub">项目视频 / 音频素材 {media.length} 项 · 发送到画布后生成时间线节点</div>
          </div>
          <div className="psys-head-actions">
            <button className="psys-ghost-btn" onClick={() => { location.hash = '#/video' }}>视频工坊</button>
            <button className="psys-ghost-btn" onClick={() => { location.hash = '#/scripts?tab=deliver' }}>短剧工作室 · 审片交付 →</button>
            <button className="psys-ghost-btn" onClick={openCanvas}>打开项目画布</button>
            <button className="psys-parse-btn" onClick={sendEditToCanvas}>发送到画布 →</button>
          </div>
        </div>
        {!media.length ? (
          <div className="psys-card psys-empty">
            <div className="psys-empty-t">还没有可剪辑的素材</div>
            <div className="psys-empty-d">在「视频工坊」生成视频，或在素材库登记视频/音频素材后，可发送到画布时间线继续编排。</div>
            <button className="psys-parse-btn" onClick={() => { location.hash = '#/assets' }}>去素材库登记 →</button>
          </div>
        ) : (
          <div className="psys-shots">
            {media.map(a => (
              <div className="psys-shot" key={a.id}>
                <div className="psys-shot-th">{catOf(a) === 'video' ? '▶' : '♪'}</div>
                <div className="psys-shot-main">
                  <div className="psys-shot-t">{a.name || '未命名素材'} <span className="psys-shot-meta">{kindLabel(a)}</span></div>
                  <div className="psys-shot-sub">{a.path || ''}</div>
                </div>
                <div className="psys-shot-ops">
                  <button className="psys-ac-btn" onClick={() => addAssetsToCanvas([a])}>＋ 发送到画布</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </>
    )
  }
