import React, { useEffect, useRef } from 'react'

// 新建画布 / 快捷开始卡片的流光特效：鼠标进入后，从中心向四周蔓延扭曲的不规则流光线条
export default function CanvasNewFx({ card }) {
  const ref = useRef(null)
  useEffect(() => {
    const cv = ref.current
    const host = cv && cv.parentElement
    if (!cv || !host) return
    const ctx = cv.getContext('2d')
    let w = 0, h = 0, dpr = 1, raf = 0, t = 0
    const st = { energy: 0, target: 0, mx: 0, my: 0, last: 0 }

    const resize = () => {
      const r = host.getBoundingClientRect()
      if (!r.width || !r.height) return
      dpr = Math.min(2, window.devicePixelRatio || 1)
      w = r.width
      h = r.height
      cv.width = Math.round(w * dpr)
      cv.height = Math.round(h * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    resize()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null
    if (ro) ro.observe(host)
    else window.addEventListener('resize', resize)

    const N = 26
    const rnd = (a, b) => a + Math.random() * (b - a)
    const strands = Array.from({ length: N }, (_, i) => ({
      a: (i / N) * Math.PI * 2 + rnd(-0.2, 0.2),
      sp: rnd(0.45, 1.05),
      len: rnd(0.55, 1.0),
      ph: rnd(0, 6.283),
      f1: rnd(2.6, 5.2),
      f2: rnd(6.5, 11.5),
      w: rnd(0.9, 2.1),
      c: i % 3,
    }))
    const COLORS = [
      [56, 189, 248],
      [129, 140, 248],
      [192, 132, 252],
    ]

    const draw = (now) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - (st.last || now)) / 1000))
      st.last = now
      t += dt
      st.energy += (st.target - st.energy) * Math.min(1, dt * 6)
      const e = st.energy
      ctx.clearRect(0, 0, w, h)
      if (st.target <= 0 && e < 0.015) {
        st.energy = 0
        raf = 0
        return
      }
      raf = requestAnimationFrame(draw)
      if (e < 0.015) return

      const cx = w / 2, cy = h / 2
      const r0 = card ? 6 : 30

      const cg = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) * (card ? 0.42 : 0.22))
      cg.addColorStop(0, `rgba(56,189,248,${(card ? 0.14 : 0.16) * e})`)
      cg.addColorStop(0.5, `rgba(129,140,248,${(card ? 0.06 : 0.07) * e})`)
      cg.addColorStop(1, 'rgba(0,0,0,0)')
      ctx.fillStyle = cg
      ctx.fillRect(0, 0, w, h)

      const mdx = st.mx - cx, mdy = st.my - cy
      const mAng = Math.atan2(mdy, mdx)
      const mDist = Math.hypot(mdx, mdy)

      ctx.lineCap = 'round'
      ctx.globalCompositeOperation = 'lighter'
      for (const s of strands) {
        const ca = Math.cos(s.a), sa = Math.sin(s.a)
        const ex = Math.abs(ca) > 1e-4 ? (w / 2) / Math.abs(ca) : 1e9
        const ey = Math.abs(sa) > 1e-4 ? (h / 2) / Math.abs(sa) : 1e9
        const maxR = Math.min(ex, ey) * s.len * (0.82 + 0.18 * e)
        const p = (t * 0.42 * s.sp + s.ph) % 1
        const head = Math.pow(p, 0.75)
        const tail = Math.max(0, head - 0.42)
        if (head <= 0.01) continue

        let pull = 0
        if (mDist > 1) {
          let d = mAng - s.a
          d = Math.atan2(Math.sin(d), Math.cos(d))
          pull = Math.cos(d) * 0.22 + Math.sin(d) * 0.06
        }
        const pt = (tt) => {
          const rr = r0 + (maxR - r0) * tt
          const ang = s.a
            + Math.sin(tt * s.f1 + t * 1.25 + s.ph) * 0.26 * tt
            + Math.sin(tt * s.f2 - t * 1.9 + s.ph * 2.1) * 0.11 * tt
            + pull * tt * Math.min(1, mDist / 260)
          return [cx + Math.cos(ang) * rr, cy + Math.sin(ang) * rr]
        }
        const col = COLORS[s.c]
        const steps = 26
        const [x0, y0] = pt(tail)
        ctx.beginPath()
        ctx.moveTo(x0, y0)
        for (let i = 1; i <= steps; i++) {
          const tt = tail + (head - tail) * (i / steps)
          const [x, y] = pt(tt)
          ctx.lineTo(x, y)
        }
        const [hx, hy] = pt(head)
        const g = ctx.createLinearGradient(x0, y0, hx, hy)
        g.addColorStop(0, `rgba(${col[0]},${col[1]},${col[2]},0)`)
        g.addColorStop(0.55, `rgba(${col[0]},${col[1]},${col[2]},${(0.5 * e).toFixed(3)})`)
        g.addColorStop(1, `rgba(255,255,255,${(0.9 * e).toFixed(3)})`)
        ctx.strokeStyle = g
        ctx.lineWidth = s.w
        ctx.shadowBlur = 10
        ctx.shadowColor = `rgba(${col[0]},${col[1]},${col[2]},${(0.9 * e).toFixed(3)})`
        ctx.stroke()
        ctx.beginPath()
        ctx.arc(hx, hy, s.w * 1.15, 0, Math.PI * 2)
        ctx.fillStyle = `rgba(224,244,255,${(0.85 * e).toFixed(3)})`
        ctx.shadowBlur = 14
        ctx.fill()
        ctx.shadowBlur = 0
      }
      ctx.globalCompositeOperation = 'source-over'
    }

    const kick = () => {
      if (!raf) {
        st.last = 0
        raf = requestAnimationFrame(draw)
      }
    }
    const onMove = (ev) => {
      const r = host.getBoundingClientRect()
      st.mx = ev.clientX - r.left
      st.my = ev.clientY - r.top
      st.target = 1
      kick()
    }
    const onEnter = () => { st.target = 1; kick() }
    const onLeave = () => { st.target = 0 }
    host.addEventListener('mouseenter', onEnter)
    host.addEventListener('mousemove', onMove)
    host.addEventListener('mouseleave', onLeave)
    return () => {
      if (raf) cancelAnimationFrame(raf)
      host.removeEventListener('mouseenter', onEnter)
      host.removeEventListener('mousemove', onMove)
      host.removeEventListener('mouseleave', onLeave)
      if (ro) ro.disconnect()
      else window.removeEventListener('resize', resize)
    }
  }, [])
  return <canvas ref={ref} className={'cvs-fx' + (card ? ' cxe-card-fx' : '')} aria-hidden="true" />
}
