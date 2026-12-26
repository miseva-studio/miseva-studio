import React, { useEffect, useState } from 'react'
import { get } from '../api.js'
import VideoStudioWorkbench from '../components/VideoStudioWorkbench.jsx'

/* 视频工坊：列表 → 工作台（不跳转工作流库；设置项按每个工作流适配） */
export default function Video({ query, ensureProject, now, pid, settings }) {
  const [cat, setCat] = useState(null)
  const [err, setErr] = useState('')
  const [loading, setLoading] = useState(true)
  const [selId, setSelId] = useState('')

  const loadCat = async () => {
    setLoading(true); setErr('')
    try {
      const c = await get('/api/video-studio/catalog')
      setCat(c || { workflows: [] })
    } catch (e) { setErr(e.message || '加载失败') }
    setLoading(false)
  }
  useEffect(() => { loadCat() }, [])
  useEffect(() => {
    const qs = new URLSearchParams(query || '')
    const want = qs.get('select')
    if (want && cat && (cat.workflows || []).some(w => w.id === want)) setSelId(want)
  }, [query, cat])

  const wfs = cat?.workflows || []
  const sel = wfs.find(w => w.id === selId) || null
  if (sel) {
    return (
      <VideoStudioWorkbench
        key={sel.id}
        wf={sel}
        workflows={wfs}
        gpu={cat?.gpu}
        gpuPlan={cat?.gpuPlan}
        upscaleCap={cat?.upscale}
        onSwitch={(id) => setSelId(id)}
        onBack={() => setSelId('')}
        ensureProject={ensureProject}
        now={now}
        pid={pid}
        settings={settings}
      />
    )
  }

  const ready = wfs.filter(w => w.runnable).length
  return (
    <div className="page vs-list-page">
      <div className="row-between">
        <h2>视频工坊 <span className="count">{wfs.length} 套 · 可运行 {ready}</span></h2>
        <span className="hint">选择工作流进入本页工作台；设置项按工作流自动适配</span>
      </div>
      {err && <div className="err-line">{err}</div>}
      {loading && !wfs.length && <div className="empty-tip">正在加载视频工作流…</div>}
      <div className="wf-grid">
        {wfs.map(w => {
          const sl = w.slots || {}
          const req = w.required || {}
          return (
            <div className="wf-card vs-card" key={w.id} onClick={() => setSelId(w.id)}>
              <div className="wf-card-top">
                <span className="wf-use video">视频</span>
                <span className="vs-card-mode">{w.modeLabel || '视频工作流'}</span>
                {w.runnable ? <span className="wf-badge ok">可运行</span> : <span className="wf-badge bad">缺 {(w.missingNodes || []).length + (w.missingModels || []).length} 项依赖</span>}
                {req.images > 0 && <span className="wf-badge">需{req.images}图</span>}
                {req.videos > 0 && <span className="wf-badge">需{req.videos}视</span>}
                {req.audios > 0 && <span className="wf-badge">需{req.audios}音</span>}
                {w.durationMin ? <span className="wf-badge">{w.durationMin}–{w.durationMax}s</span> : null}
              </div>
              <div className="wf-name">{w.name}</div>
              {w.description && <div className="wf-desc">{w.description}</div>}
              <div className="vs-card-foot">
                {(sl.images || sl.audios || sl.videos) ? (
                  <span>参考槽位：图 {sl.images || 0} · 音 {sl.audios || 0} · 视 {sl.videos || 0}</span>
                ) : <span>文生视频 · 无需参考素材</span>}
                <span className="vs-card-go">进入工作台 →</span>
              </div>
            </div>
          )
        })}
        {!wfs.length && !loading && <div className="empty-tip">暂无视频工作流</div>}
      </div>
    </div>
  )
}
