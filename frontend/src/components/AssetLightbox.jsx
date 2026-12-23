import React, { useEffect, useRef, useState } from 'react'

/* 制作素材 · 图片放大查看（全屏灯箱：适应窗口 / 原始尺寸 / 缩放 / 拖动 / 双击 / 原图 / 提示词 / 全屏 / Esc） */
const clampS = (v) => Math.min(8, Math.max(0.03, v))

export default function AssetLightbox({ asset, onClose, onRegen }) {
  const url = asset?.url || ''
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [fit, setFit] = useState(1)
  const [scale, setScale] = useState(1)
  const [off, setOff] = useState({ x: 0, y: 0 })
  const [showPrompt, setShowPrompt] = useState(false)
  const [isFs, setIsFs] = useState(false)
  const stageRef = useRef(null)
  const dragRef = useRef(null)

  const calcFit = () => {
    const el = stageRef.current
    if (!el || !size.w || !size.h) return 1
    const cw = Math.max(40, el.clientWidth - 32)
    const ch = Math.max(40, el.clientHeight - 32)
    return Math.min(cw / size.w, ch / size.h) || 1
  }
  const applyFit = () => {
    const f = calcFit()
    setFit(f)
    setScale(f)
    setOff({ x: 0, y: 0 })
  }
  useEffect(() => { setSize({ w: 0, h: 0 }) }, [url])
  useEffect(() => {
    if (!size.w || !size.h) return
    const f = calcFit()
    setFit(f)
    setScale(f)
    setOff({ x: 0, y: 0 })
  }, [size.w, size.h])

  /* 滚轮缩放 */
  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const onWheel = (e) => {
      e.preventDefault()
      const f = e.deltaY < 0 ? 1.12 : 1 / 1.12
      setScale(s => clampS(s * f))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  /* 键盘 Esc / 全屏状态 */
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose && onClose() }
    const onFs = () => setIsFs(!!document.fullscreenElement)
    window.addEventListener('keydown', onKey)
    document.addEventListener('fullscreenchange', onFs)
    return () => { window.removeEventListener('keydown', onKey); document.removeEventListener('fullscreenchange', onFs) }
  }, [onClose])

  /* 窗口尺寸变化：仍在适应窗口状态时重新贴合 */
  useEffect(() => {
    const onResize = () => {
      setScale(s => {
        if (Math.abs(s - fit) < Math.max(0.004, fit * 0.012)) {
          const f = calcFit()
          setFit(f)
          setOff({ x: 0, y: 0 })
          return f
        }
        return s
      })
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [fit, size.w, size.h])

  const zoomBy = (factor) => setScale(s => clampS(s * factor))
  const isFit = Math.abs(scale - fit) < 0.008
  const zoomPct = Math.max(1, Math.round(scale * 100))

  const onImgLoad = (e) => {
    const img = e.target
    if (img && img.naturalWidth) setSize({ w: img.naturalWidth, h: img.naturalHeight })
  }
  const onDblClick = () => {
    if (isFit) { setScale(1); setOff({ x: 0, y: 0 }) }
    else { setScale(fit); setOff({ x: 0, y: 0 }) }
  }
  const onMouseDown = (e) => {
    if (e.button !== 0) return
    dragRef.current = { sx: e.clientX, sy: e.clientY, ox: off.x, oy: off.y }
    e.preventDefault()
  }
  const onMouseMove = (e) => {
    const d = dragRef.current
    if (!d) return
    setOff({ x: d.ox + (e.clientX - d.sx), y: d.oy + (e.clientY - d.sy) })
  }
  const onMouseUp = () => { dragRef.current = null }

  const toggleFs = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else if (stageRef.current && stageRef.current.parentElement) await stageRef.current.parentElement.requestFullscreen()
    } catch (e) {}
  }
  const openOriginal = () => { try { window.open(url, '_blank') } catch (e) {} }

  const prompt = (asset?.prompt || '').trim()
  const desc = ((asset?.meta || {}).desc || '').trim()

  return (
    <div className="afl-root" onMouseMove={onMouseMove} onMouseUp={onMouseUp} onMouseLeave={onMouseUp}>
      <div className="afl-bar">
        <div className="afl-title" title={asset?.name || ''}>{asset?.name || '图片预览'}</div>
        <div className="afl-tools">
          <button onClick={applyFit} title="缩放到适合窗口">适应窗口</button>
          <button onClick={() => { setScale(1); setOff({ x: 0, y: 0 }) }} title="按图片原始像素显示">100% 原始尺寸</button>
          <button className="afl-sq" onClick={() => zoomBy(1 / 1.12)} title="缩小">−</button>
          <button className="afl-sq" onClick={() => zoomBy(1.12)} title="放大">＋</button>
          <button onClick={openOriginal} title="在新标签页打开原图">打开原图</button>
          <button className={showPrompt ? 'on' : ''} onClick={() => setShowPrompt(v => !v)} title="显示/隐藏该资产的提示词">显示提示词</button>
          <button onClick={toggleFs} title="切换浏览器全屏">{isFs ? '退出全屏' : '全屏'}</button>
          <button onClick={onClose} title="关闭（Esc）">关闭</button>
          <span className="afl-meta">{size.w ? `${size.w} × ${size.h} · ${zoomPct}%` : `${zoomPct}%`}</span>
        </div>
      </div>
      <div
        className="afl-stage"
        ref={stageRef}
        onMouseDown={onMouseDown}
        onDoubleClick={onDblClick}
      >
        <img
          className="afl-img"
          src={url}
          alt={asset?.name || ''}
          draggable={false}
          onLoad={onImgLoad}
          style={{
            width: size.w ? size.w + 'px' : 'auto',
            height: size.h ? size.h + 'px' : 'auto',
            transform: `translate(-50%, -50%) translate(${off.x}px, ${off.y}px) scale(${scale})`,
            cursor: dragRef.current ? 'grabbing' : 'grab',
          }}
        />
      </div>
      {showPrompt && (
        <div className="afl-prompt" onMouseDown={e => e.stopPropagation()}>
          <div className="afl-prompt-t">提示词 · {asset?.name || ''}</div>
          {desc ? <div className="afl-prompt-d">{desc}</div> : null}
          <div className="afl-prompt-p">{prompt || '（暂无提示词）'}</div>
          <div className="afl-prompt-foot">
            <button onClick={() => { try { navigator.clipboard.writeText(prompt); } catch (e) {} }}>复制提示词</button>
            {onRegen ? <button className="accent" onClick={onRegen}>重新生成</button> : null}
            <button onClick={() => setShowPrompt(false)}>收起</button>
          </div>
        </div>
      )}
      <div className="afl-hint">滚轮缩放 · 拖动查看 · 双击切换原始尺寸 · Esc 关闭</div>
    </div>
  )
}
