import React, { useEffect, useRef, useState } from 'react'

/* 画布 3D 预览：对选中图片做可拖拽 3D 旋转 / 缩放 / 自动旋转；可一键生成 21:9 全景图 */
export default function Canvas3DModal({ url, name, onClose, onPanorama }) {
  const [rot, setRot] = useState({ x: -8, y: 20 })
  const [zoom, setZoom] = useState(1)
  const [auto, setAuto] = useState(true)
  const dragRef = useRef(null)
  const stageRef = useRef(null)

  useEffect(() => {
    if (!auto) return
    let raf = 0, last = performance.now()
    const tick = (now) => {
      const dt = Math.min(48, now - last); last = now
      setRot(r => ({ x: r.x, y: r.y + dt * 0.018 }))
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [auto])

  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const onWheel = (e) => { e.preventDefault(); setZoom(z => Math.max(0.4, Math.min(2.4, z * (e.deltaY > 0 ? 0.92 : 1.08)))) }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const down = (e) => { if (e.button !== 0) return; setAuto(false); dragRef.current = { sx: e.clientX, sy: e.clientY, rx: rot.x, ry: rot.y } }
  const move = (e) => {
    const d = dragRef.current
    if (!d) return
    setRot({ x: Math.max(-80, Math.min(80, d.rx - (e.clientY - d.sy) * 0.35)), y: d.ry + (e.clientX - d.sx) * 0.45 })
  }
  const up = () => { dragRef.current = null }

  return (
    <div className="cxe-mask" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="cxe-3dbox" onMouseDown={e => e.stopPropagation()}>
        <div className="cxe-3d-head">
          <div>
            <div className="cxe-cinema-t">◈ 3D 预览</div>
            <div className="cxe-cinema-s">{name ? name + ' · ' : ''}拖拽旋转视角，滚轮缩放；可生成全景图继续扩图</div>
          </div>
          <button className="cxe-cinema-x" onClick={onClose} title="关闭">×</button>
        </div>
        <div className={'cxe-3d-stage' + (dragRef.current ? ' drag' : '')} ref={stageRef} onMouseDown={down} onMouseMove={move} onMouseUp={up} onMouseLeave={up}>
          <div className="cxe-3d-scene" style={{ transform: `rotateX(${rot.x.toFixed(1)}deg) rotateY(${rot.y.toFixed(1)}deg) scale(${zoom.toFixed(2)})` }}>
            <img className="cxe-3d-img" src={url} alt="" draggable={false} />
            <div className="cxe-3d-floor" />
          </div>
          <span className="cxe-3d-hint">↻ {Math.round(((rot.y % 360) + 360) % 360)}° · {Math.round(zoom * 100)}%</span>
        </div>
        <div className="cxe-3d-foot">
          <button className="cvs-back" onClick={() => setRot({ x: -8, y: 20 })}>重置视角</button>
          <button className="cvs-back" onClick={() => setZoom(z => Math.max(0.4, z * 0.9))}>－</button>
          <button className="cvs-back" onClick={() => setZoom(z => Math.min(2.4, z * 1.1))}>＋</button>
          <button className={'cvs-back' + (auto ? ' on' : '')} onClick={() => setAuto(v => !v)}>{auto ? '⏸ 自动旋转' : '▶ 自动旋转'}</button>
          <span className="cxe-gp-spacer" />
          {onPanorama && <button className="cvs-back" title="生成 21:9 全景图（扩图）" onClick={onPanorama}>⛰ 生成全景图</button>}
          <button className="cxe-cinema-ok" onClick={onClose}>完成</button>
        </div>
      </div>
    </div>
  )
}
