import React from 'react'

/* 设置页 · 应用信息 */
export default function SettingsAppPanel(P) {
  const { app, checkUpdate, saveMsg, saveSetting, setApp, upd } = P
  return (
    <section className="panel">
      <h3>应用信息</h3>
      <div className="form-grid">
        <div><label>应用名称</label><input value={app.name} onChange={e => setApp({ ...app, name: e.target.value })} /></div>
        <div><label>当前版本</label><input value={app.version} disabled /></div>
        <div className="span2"><label>更新清单地址 (manifest URL)</label><input value={app.update_manifest} onChange={e => setApp({ ...app, update_manifest: e.target.value })} placeholder="https://你的存储/update-manifest.json（阶段二启用一键更新）" /></div>
      </div>
      <div className="row-gap">
        <button className="btn primary" onClick={() => saveSetting('app', app, '应用信息')}>保存</button>
        <button className="btn" onClick={checkUpdate}>检查更新</button>
        {upd && <span className="hint">{upd.has_update ? `发现新版本 ${upd.latest}：${upd.notes || ''}` : '已是最新版本'}</span>}
      </div>
      {saveMsg && <div className="hint">{saveMsg}</div>}
    </section>
  )
}
