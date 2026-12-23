import React, { useState } from 'react'
import { cropImageToDataUrl } from '../canvasTools.js'

const RATIOS = [
  { k: 'free', t: '自由' },
  { k: '1:1', t: '1:1' },
  { k: '4:3', t: '4:3' },
  { k: '3:4', t: '3:4' },
  { k: '16:9', t: '16:9' },
  { k: '9:16', t: '9:16' },
]

/* 裁剪与旋转（纯客户端 canvas 处理，应用后上传并生成新节点，原图保留） */
export default function CanvasCropModal({ url, onClose, onApply }) {
  const [ratio, setRatio] = useState('free')
  const [rotate, setRotate] = useState(0)
  const [flip, setFlip] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const apply = async () => {
    setBusy(true); setErr('')
    try {
      const r = await cropImageToDataUrl(url, { ratio, rotate, flip })
      await onApply(r.data, r)
    } catch (e) { setErr(e.message || String(e)) }
    setBusy(false)
  }
  return (
    <div className="cxe-mask" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="cxe-crop-box" onMouseDown={e => e.stopPropagation()}>
        <div className="cxe-cinema-head">
          <div>
            <div className="cxe-cinema-t">◫ 裁剪与旋转</div>
            <div className="cxe-cinema-s">旋转 / 镜像 / 按比例居中裁剪，应用后生成新节点，原图保留</div>
          </div>
          <button className="cxe-cinema-x" onClick={onClose} title="关闭">×</button>
        </div>
        <div className="cxe-crop-preview">
          <img src={url} alt="" style={{ transform: `rotate(${rotate}deg) scaleX(${flip ? -1 : 1})` }} />
        </div>
        <div className="cxe-crop-row">
          <span className="cxe-crop-lb">比例</span>
          {RATIOS.map(r => <button key={r.k} className={'cxe-cinema-chip' + (ratio === r.k ? ' on' : '')} onClick={() => setRatio(r.k)}>{r.t}</button>)}
        </div>
        <div className="cxe-crop-row">
          <span className="cxe-crop-lb">操作</span>
          <button className="cxe-cinema-chip" onClick={() => setRotate(r => (r + 90) % 360)}>↻ 旋转 90°</button>
          <button className={'cxe-cinema-chip' + (flip ? ' on' : '')} onClick={() => setFlip(f => !f)}>⇄ 水平镜像</button>
          <span className="cxe-crop-cur">当前：{rotate}°{flip ? ' · 已镜像' : ''}</span>
        </div>
        {err && <div className="cxe-crop-err">{err}</div>}
        <div className="cxe-cinema-foot">
          <div className="cxe-gp-spacer" />
          <button className="cvs-back" onClick={onClose}>取消</button>
          <button className="cxe-cinema-ok" disabled={busy} onClick={apply}>{busy ? '处理中…' : '应用并生成新节点'}</button>
        </div>
      </div>
    </div>
  )
}
