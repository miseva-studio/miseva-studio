import React, { useEffect, useState } from 'react'
import { get } from '../api.js'
import '../maintenance.css'

/* 全局生成实时预览：ComfyUI 生成中（任何页面可见）悬浮显示 latent 预览图 + 进度。
   数据来自 /api/comfy/live（后端桥接 ComfyUI WebSocket）；无预览时只显示进度。 */
export default function ComfyLivePreview() {
  const [live, setLive] = useState(null)
  useEffect(() => {
    let alive = true
    let timer = null
    const tick = async () => {
      try {
        const d = await get('/api/comfy/live')
        if (!alive) return
        if (d && d.active) setLive(d)
        else setLive(prev => (prev ? null : prev))
      } catch (e) {}
    }
    tick()
    timer = setInterval(tick, 1200)
    return () => { alive = false; if (timer) clearInterval(timer) }
  }, [])
  if (!live || !live.active) return null
  const pct = live.progress_max > 0 ? Math.max(0, Math.min(100, Math.round((live.progress / live.progress_max) * 100))) : null
  return (
    <div className="cl-preview" title="ComfyUI 生成中实时预览（latent preview）与真实步数进度">
      {live.image ? <img src={live.image} alt="实时预览" /> : <div className="cl-empty">生成中…</div>}
      <div className="cl-bar">
        <span>实时预览</span>
        <b>{pct != null ? pct + '%' : '…'}</b>
      </div>
    </div>
  )
}
