import React from 'react'

export default function AssetsPanel(P) {
  const { addAssetsToCanvas, assets, catOf, kindLabel, loadAssets } = P
  return (
    <>
      <div className="psys-head">
        <div>
          <h2 className="psys-title">制作资产库</h2>
          <div className="psys-sub">本项目素材 {assets.length} 项 · 可发送到画布参与生成</div>
        </div>
        <div className="psys-head-actions">
          <button className="psys-ghost-btn" onClick={loadAssets}>刷新</button>
          <button className="psys-ghost-btn" onClick={() => { location.hash = '#/assets' }}>打开素材库</button>
          <button className="psys-parse-btn" onClick={() => addAssetsToCanvas(assets)}>发送到画布 →</button>
        </div>
      </div>
      {!assets.length ? (
        <div className="psys-card psys-empty">
          <div className="psys-empty-t">本项目还没有素材</div>
          <div className="psys-empty-d">可在素材库登记角色、场景、道具、音色与视频，或从图片/分镜生成后自动入库。</div>
          <button className="psys-parse-btn" onClick={() => { location.hash = '#/assets' }}>去素材库登记 →</button>
        </div>
      ) : (
        <div className="psys-grid">
          {assets.map(a => {
            const cat = catOf(a)
            return (
              <div className="psys-ac" key={a.id}>
                <div className="psys-ac-th">
                  {cat === 'image' && a.url ? <img src={a.url} loading="lazy" alt="" /> : null}
                  {cat === 'video' ? <span>▶</span> : null}
                  {cat === 'audio' ? <span>♪</span> : null}
                </div>
                <div className="psys-ac-b">
                  <div className="psys-ac-n" title={a.name}>{a.name || '未命名素材'}</div>
                  <div className="psys-ac-k">{kindLabel(a)}</div>
                  <button className="psys-ac-btn" onClick={() => addAssetsToCanvas([a])}>＋ 发送到画布</button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </>
  )
}
