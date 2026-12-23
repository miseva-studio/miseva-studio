import React, { useEffect, useRef } from 'react'

// 首页右侧背景：轻量 Canvas 粒子连线特效（随深浅主题自动换色）
export default function ParticleBg() {
  const ref = useRef(null)

  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    let w = 0, h = 0, dpr = 1
    let raf = 0, running = true
    let particles = []

    const isLight = () => document.body.classList.contains('light')

    const palette = () => isLight()
      ? { dot: [37, 99, 235], line: [37, 99, 235], aDot: 0.28, aLine: 0.10 }
      : { dot: [126, 224, 255], line: [96, 165, 250], aDot: 0.55, aLine: 0.16 }

    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      w = Math.max(1, Math.floor(rect.width))
      h = Math.max(1, Math.floor(rect.height || 600))
      dpr = Math.min(window.devicePixelRatio || 1, 2)
      canvas.width = Math.floor(w * dpr)
      canvas.height = Math.floor(h * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      const target = Math.max(26, Math.min(84, Math.floor((w * h) / 16000)))
      if (particles.length !== target) {
        particles = Array.from({ length: target }, () => ({
          x: Math.random() * w,
          y: Math.random() * h,
          vx: (Math.random() - 0.5) * 0.28,
          vy: (Math.random() - 0.5) * 0.28,
          r: 0.8 + Math.random() * 1.7,
          ph: Math.random() * Math.PI * 2,
        }))
      }
    }

    const draw = (t) => {
      if (!running) return
      const p = palette()
      const dot = `rgba(${p.dot[0]},${p.dot[1]},${p.dot[2]},`
      const line = `rgba(${p.line[0]},${p.line[1]},${p.line[2]},`
      ctx.clearRect(0, 0, w, h)
      const linkDist = Math.min(150, Math.max(90, w / 12))
      for (let i = 0; i < particles.length; i++) {
        const a = particles[i]
        if (!reduce) {
          a.x += a.vx; a.y += a.vy
          if (a.x < -20) a.x = w + 20
          if (a.x > w + 20) a.x = -20
          if (a.y < -20) a.y = h + 20
          if (a.y > h + 20) a.y = -20
        }
        for (let j = i + 1; j < particles.length; j++) {
          const b = particles[j]
          const dx = a.x - b.x, dy = a.y - b.y
          const d2 = dx * dx + dy * dy
          if (d2 < linkDist * linkDist) {
            const alpha = p.aLine * (1 - Math.sqrt(d2) / linkDist)
            ctx.strokeStyle = line + alpha.toFixed(3) + ')'
            ctx.lineWidth = 0.8
            ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke()
          }
        }
      }
      for (let i = 0; i < particles.length; i++) {
        const a = particles[i]
        const tw = reduce ? 1 : 0.75 + 0.25 * Math.sin((t || 0) / 900 + a.ph)
        ctx.fillStyle = dot + (p.aDot * tw).toFixed(3) + ')'
        ctx.beginPath(); ctx.arc(a.x, a.y, a.r, 0, Math.PI * 2); ctx.fill()
      }
      if (!reduce) raf = requestAnimationFrame(draw)
    }

    const start = () => {
      cancelAnimationFrame(raf)
      resize()
      running = true
      draw(0)
    }

    resize()
    const ro = (window.ResizeObserver && ref.current) ? new ResizeObserver(() => { resize(); if (reduce) draw(0) }) : null
    if (ro) ro.observe(canvas)
    const onVis = () => {
      if (document.hidden) { running = false; cancelAnimationFrame(raf) }
      else if (!reduce) { running = true; raf = requestAnimationFrame(draw) }
    }
    const onResize = () => { resize(); if (reduce) draw(0) }
    window.addEventListener('resize', onResize)
    document.addEventListener('visibilitychange', onVis)
    const mo = new MutationObserver(() => { if (reduce) draw(0) })
    mo.observe(document.body, { attributes: true, attributeFilter: ['class'] })
    start()

    return () => {
      running = false
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', onResize)
      document.removeEventListener('visibilitychange', onVis)
      if (ro) ro.disconnect()
      mo.disconnect()
    }
  }, [])

  return <canvas ref={ref} className="particle-bg" aria-hidden="true" />
}
