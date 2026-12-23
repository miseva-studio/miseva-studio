import React from 'react'

/* 接口配置 · 06 音频与配乐（工作流可用情况） */
export default function ApiConfigAudio(P) {
  const { aWfs } = P
  return (
    <div className="ac-section">
      <div className="ac-default">
        <div>
          <div className="hint">音频工作流</div>
          <div className="ac-def-name">可运行 {aWfs.filter(w => w.runnable).length} / {aWfs.length} 套</div>
        </div>
        <button className="btn primary" onClick={() => { location.hash = '#/workflows?use=audio' }}>打开工作流库 →</button>
      </div>
      <table className="ac-table" style={{ marginTop: 12 }}>
        <thead><tr><th>工作流</th><th style={{ width: 160 }}>状态</th><th style={{ width: 180 }}>说明</th></tr></thead>
        <tbody>
          {aWfs.map(w => (
            <tr key={w.id}>
              <td><b>{w.name}</b></td>
              <td><span className={'ac-status ' + (w.runnable ? 'ok' : 'warn')}>{w.runnable ? '● 就绪' : `⚠ 缺 ${w.missingNodes.length + w.missingModels.length} 项`}</span></td>
              <td className="hint">{w.runnable ? `${w.nodeCount} 节点` : (w.missingNodes.length ? `缺节点 ${w.missingNodes.length}` : '') + (w.missingModels.length ? ` 缺模型 ${w.missingModels.length}` : '')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
