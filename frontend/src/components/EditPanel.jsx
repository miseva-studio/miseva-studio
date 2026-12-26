import React from 'react'

export default function EditPanel(P) {
  const { assets, catOf, kindLabel, openCanvas, canvasLabel } = P
    const media = assets.filter(a => ['video', 'audio'].includes(catOf(a)))
    return (
      <>
        <div className="psys-head">
          <div>
            <h2 className="psys-title">剪辑</h2>
            <div className="psys-sub">项目视频 / 音频素材 {media.length} 项 · 在画布里编辑：分镜画面 / 成片 / 音频节点与时间线编排</div>
          </div>
          <div className="psys-head-actions">
            <button className="psys-ghost-btn" onClick={() => { location.hash = '#/video' }}>视频工坊</button>
            <button className="psys-ghost-btn" onClick={() => { location.hash = '#/scripts?tab=deliver' }}>短剧工作室 · 审片交付 →</button>
            <button className="psys-parse-btn" onClick={openCanvas} title="没发过画布会自动把整个项目发送到画布，再打开项目画布">{canvasLabel || '在画布里编辑'} →</button>
          </div>
        </div>
        {!media.length ? (
          <div className="psys-card psys-empty">
            <div className="psys-empty-t">还没有可剪辑的素材</div>
            <div className="psys-empty-d">在「视频工坊」生成视频，或在素材库登记视频/音频素材后，可在画布里编辑（时间线编排 / 生成配音配乐）。</div>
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
                  <button className="psys-ac-btn" onClick={openCanvas}>＋ {canvasLabel || '在画布里编辑'}</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </>
    )
  }
