import React, { useRef, useState } from 'react'

const MAX_SIDE = 1024

/* 画布局部重绘：在图片上涂抹蒙版 → 输入修改描述 → 提交 inpaint（后端 Qwen 重绘 + 按蒙版羽化合成） */
export default function CanvasMaskModal({ node, onCancel, onSubmit }) {
  const imgRef = useRef(null)
  const maskRef = useRef(null)
  const drawingRef = useRef(false)
  const lastRef = useRef(null)
  const [brush, setBrush] = useState(34)
  const [erase, setErase] = useState(false)
  const [prompt, setPrompt] = useState('')
  const [tip, setTip] = useState('')

  const setupCanvas = () => {
    const img = imgRef.current, cv = maskRef.current
    if (!img || !cv) return
    const nw = img.naturalWidth || 512, nh = img.naturalHeight || 512
    const k = Math.min(1, MAX_SIDE / Math.max(nw, nh))
    cv.width = Math.max(64, Math.round(nw * k))
    cv.height = Math.max(64, Math.round(nh * k))
    cv.getContext('2d').clearRect(0, 0, cv.width, cv.height)
  }

  const drawAt = (e) => {
    const cv = maskRef.current
    if (!cv) return
    const ctx = cv.getContext('2d')
    const rect = cv.getBoundingClientRect()
    const scale = cv.width / rect.width
    const x = (e.clientX - rect.left) * scale, y = (e.clientY - rect.top) * scale
    const r = Math.max(1.5, brush * scale / 2)
    ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = r * 2
    if (erase) {
      ctx.globalCompositeOperation = 'destination-out'
      ctx.strokeStyle = 'rgba(0,0,0,1)'; ctx.fillStyle = 'rgba(0,0,0,1)'
    } else {
      ctx.globalCompositeOperation = 'source-over'
      ctx.strokeStyle = 'rgba(255,70,70,0.95)'; ctx.fillStyle = 'rgba(255,70,70,0.95)'
    }
    const last = lastRef.current
    if (last) { ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(x, y); ctx.stroke() }
    else { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill() }
    lastRef.current = { x, y }
  }
  const endStroke = () => { drawingRef.current = false; lastRef.current = null }
  const clearMask = () => {
    const cv = maskRef.current
    if (cv) cv.getContext('2d').clearRect(0, 0, cv.width, cv.height)
    setTip('')
  }
  const submit = () => {
    const cv = maskRef.current
    if (!cv) return
    const src = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height)
    const tmp = document.createElement('canvas'); tmp.width = cv.width; tmp.height = cv.height
    const tctx = tmp.getContext('2d')
    const out = tctx.createImageData(cv.width, cv.height)
    let any = false
    for (let i = 0; i < src.data.length; i += 4) {
      const g = src.data[i + 3] > 40 ? 255 : 0
      if (g) any = true
      out.data[i] = g; out.data[i + 1] = g; out.data[i + 2] = g; out.data[i + 3] = 255
    }
    if (!any) { setTip('请先在图片上涂抹要重绘的区域'); return }
    if (!prompt.trim()) { setTip('请填写想改成什么（例如：把这里换成一把剑）'); return }
    tctx.putImageData(out, 0, 0)
    onSubmit(prompt.trim(), tmp.toDataURL('image/png'))
  }

  return (
    <div className="cxe-mask" onMouseDown={e => { if (e.target === e.currentTarget) onCancel() }}>
      <div className="cxe-editbox cxe-mask-box" onMouseDown={e => e.stopPropagation()}>
        <div className="row-between">
          <div className="cxe-edit-t">✎ 局部重绘（涂抹要修改的区域）</div>
          <button className="cxe-pv-x" style={{ position: 'static' }} onClick={onCancel}>✕</button>
        </div>
        <div className="cxe-edit-hint">用鼠标在图片上涂抹红色蒙版；红色覆盖的区域会被按描述重绘，其余像素保持不变（提交后由 Qwen-Image 重绘并按蒙版羽化合成）。</div>
        <div className="cxe-mask-wrap">
          <img ref={imgRef} src={node.url} alt="" onLoad={setupCanvas} draggable={false} />
          <canvas ref={maskRef} className="cxe-mask-canvas"
            onPointerDown={e => { e.preventDefault(); try { e.currentTarget.setPointerCapture(e.pointerId) } catch (err) {} drawingRef.current = true; lastRef.current = null; drawAt(e) }}
            onPointerMove={e => { if (drawingRef.current) drawAt(e) }}
            onPointerUp={endStroke} onPointerCancel={endStroke} onPointerLeave={endStroke} />
        </div>
        <div className="cxe-mask-tools">
          <label>笔刷 <input type="range" min="8" max="120" value={brush} onChange={e => setBrush(Number(e.target.value))} /> <span>{brush}px</span></label>
          <button className={'cvs-back' + (erase ? ' on' : '')} onClick={() => setErase(v => !v)} title="在蒙版上擦除">🧽 橡皮 {erase ? '开' : '关'}</button>
          <button className="cvs-back" onClick={clearMask}>清空蒙版</button>
        </div>
        <textarea autoFocus placeholder="描述要重绘成什么，例如：把这里换成一把发光的古剑、去掉路人、给衣服加上花纹…" value={prompt}
          onChange={e => setPrompt(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit() }} />
        {tip && <div className="cxe-ver-msg err">{tip}</div>}
        <div className="cxe-edit-row">
          <button className="cvs-back" onClick={onCancel}>取消</button>
          <button className="btn primary" onClick={submit}>开始局部重绘</button>
        </div>
      </div>
    </div>
  )
}
