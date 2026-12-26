import React from 'react'

export default function HistoryPanel({ history, histOpen, setHistOpen, fmtFull, restoreHist, loadHistory, openCanvas, canvasLabel }) {
  return (
    <>
      <div className="psys-head">
        <div>
          <h2 className="psys-title">剧本修改历史</h2>
          <div className="psys-sub">保存剧本时自动留档，可恢复任意历史版本</div>
        </div>
        <div className="psys-head-actions">
          <button className="psys-ghost-btn" onClick={openCanvas} title="没发过画布会自动把整个项目发送到画布，再打开项目画布">{canvasLabel || '在画布里编辑'} →</button>
          <button className="psys-ghost-btn" onClick={loadHistory}>刷新</button>
        </div>
      </div>
      {!history.length ? (
        <div className="psys-card psys-empty">
          <div className="psys-empty-t">暂无修改历史</div>
          <div className="psys-empty-d">在剧本工作室或画布中修改并保存剧本后，旧版本会自动记录在这里。</div>
        </div>
      ) : (
        <div className="psys-shots">
          {history.map(h => {
            const open = histOpen === h.id
            return (
              <div className={'psys-hist' + (open ? ' full' : '')} key={h.id}>
                <div className="psys-hist-main">
                  <div className="psys-hist-t">{h.title || '未命名剧本'} <span className="psys-hist-time">{fmtFull(h.created_at)}</span></div>
                  <div className="psys-hist-pre">{h.content || '（空）'}</div>
                  <div className="psys-hist-ops">
                    <button className="psys-ac-btn" onClick={() => setHistOpen(open ? '' : h.id)}>{open ? '收起' : '查看全文'}</button>
                    <button className="psys-ac-btn" onClick={() => restoreHist(h)}>恢复此版本</button>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </>
  )
}
