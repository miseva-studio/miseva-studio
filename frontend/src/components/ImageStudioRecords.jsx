import React from 'react'

/* 图片工坊 · 右侧生成记录 */
export default function ImageStudioRecords(P) {
  const { assets, latestErr, mode, running } = P
  return (
    <aside className="is-records">
      <div className="row-between"><b>生成记录</b><span className="hint">{running.length ? `${running.length} 个进行中` : '空闲'}</span></div>
      {latestErr && <div className="err-line" title={latestErr}>{latestErr.slice(0, 80)}</div>}
      <div className="is-rec-list">
        {running.map(t => (
          <div className="is-rec waiting" key={t.id}>
            <div className="is-rec-ph">生成中…</div>
            <div className="is-rec-tx">{(t.payload?.prompt || '').slice(0, 40)}</div>
          </div>
        ))}
        {assets.map(a => (
          <div className="is-rec" key={a.id}>
            <a href={a.url} target="_blank" rel="noreferrer"><img src={a.url} loading="lazy" /></a>
            <div className="is-rec-tx" title={a.prompt}>{a.prompt}</div>
          </div>
        ))}
        {!running.length && !assets.length && (
          <div className="is-rec-empty">
            <div className="is-rec-empty-ic">🖼</div>
            <div>还没有生成记录</div>
            <div className="hint">点生成后提交到{' '}{mode === 'local' ? '本机 ComfyUI' : 'API'}，完成后写入这里</div>
          </div>
        )}
      </div>
    </aside>
  )
}
