import React from 'react'
import { get } from '../api.js'

/* 接口配置 · 13 应用与更新 */
export default function ApiConfigApp(P) {
  const { app, msg, setUpd, upd } = P
  return (
    <div className="ac-section">
      <h3>应用信息</h3>
      <div className="ac-form-grid">
        <div><label>应用名称（已锁定）</label><input value={app.name || ''} readOnly disabled /></div>
        <div><label>当前版本</label><input value={app.version || ''} readOnly disabled /></div>
        <div className="full"><label>更新清单地址（已锁定）</label><input value={app.update_manifest || ''} readOnly disabled placeholder="未配置更新源" /></div>
      </div>
      <div className="ac-lock-tip">应用名称、版本与更新源由镜像内置固定，不允许修改。</div>
      <div className="row-gap">
        <button className="btn" onClick={async () => setUpd(await get('/api/update/check'))}>检查更新</button>
        {upd && <span className="ac-msg">{upd.has_update ? `发现新版本 ${upd.latest}：${upd.notes || ''}` : (upd.error ? (/^未配置/.test(upd.error) ? upd.error : '检查失败：' + upd.error) : '已是最新版本')}</span>}
      </div>
      {msg && <div className="ac-msg">{msg}</div>}
    </div>
  )
}
