import React, { useEffect, useRef, useState } from 'react'

const USE_META = {
  image: { label: '图片', ic: '🖼', accent: '#38bdf8', accent2: '#6366f1', sub: '本机 ComfyUI · 图片生成 / 编辑' },
  video: { label: '视频', ic: '▶', accent: '#a855f7', accent2: '#ec4899', sub: '本机 ComfyUI · 视频生成' },
  audio: { label: '音频', ic: '♪', accent: '#10b981', accent2: '#0ea5e9', sub: '本机 ComfyUI · 配乐 / 音效' },
}

const shapeStyle = (a) => {
  const p = String(a || '').split(':').map(x => parseFloat(x))
  const w = p[0], h = p[1]
  if (!w || !h) return { width: 24, height: 24 }
  const max = 26, k = max / Math.max(w, h)
  return { width: Math.max(10, Math.round(w * k)), height: Math.max(10, Math.round(h * k)) }
}
const statusText = (s) => s === 'running' ? '运行中' : s === 'done' ? '已完成' : s === 'failed' ? '失败' : '排队中'

/* 工作流库 · 右侧详情与运行面板 */
export default function WorkflowRunPanel(P) {
  const {
    aspect, busy, err, fileRef, images, latest, onFiles, prompt, run, seconds, sel, selAspects, setAspect, setImages,
    setPrompt, setSeconds,
  } = P
  const [drag, setDrag] = useState(false)
  const rootRef = useRef(null)
  const selId = sel && sel.id
  useEffect(() => {
    const el = rootRef.current
    const sc = el && (el.closest && el.closest('.wf-run-panel') || el)
    if (sc && sc.scrollTo) sc.scrollTo({ top: 0 })
    else if (sc) sc.scrollTop = 0
  }, [selId])

  if (!sel) {
    return (
      <div className="panel wf-run-panel wfr-wrap" ref={rootRef}>
        <div className="wfr-empty">
          <div className="wfr-empty-ic">✦</div>
          <div className="wfr-empty-t">从左侧选择一个工作流</div>
          <div className="wfr-empty-d">支持图片 / 视频 / 音频工作流；选中后可设置提示词、画幅、时长与参考图，并一键在本机 ComfyUI 运行。</div>
        </div>
      </div>
    )
  }

  const meta = USE_META[sel.use] || USE_META.image
  const needImgs = (sel.required && sel.required.images) || 0
  const maxImgs = Math.max(1, needImgs || 1) + 5
  const aspects = selAspects || Object.keys(sel.aspects || {})
  const aspectLabels = sel.aspects || {}
  const durMax = sel.durationMax || sel.durationMin || 0
  const sourceTxt = sel.source && (sel.source.author || sel.source.repo || sel.source.name || sel.source.url || '')

  const pushFiles = (files) => {
    const fs = Array.from(files || []).filter(f => (f.type || '').startsWith('image/')).slice(0, 6)
    if (!fs.length) return
    Promise.all(fs.map(f => new Promise(res => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(f) })))
      .then(arr => setImages(prev => [...(prev || []), ...arr].slice(0, maxImgs)))
  }
  const dropInput = (e) => {
    e.preventDefault(); e.stopPropagation()
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
      pushFiles(e.dataTransfer.files)
    }
  }

  return (
    <div className="panel wf-run-panel wfr-wrap" ref={rootRef} style={{ '--wacc': meta.accent, '--wacc2': meta.accent2 }}>
      {/* 1. 头部视觉卡 */}
      <div className={'wfr-hero ' + (sel.use || 'image')}>
        <div className="wfr-hero-glow a" />
        <div className="wfr-hero-glow b" />
        <div className="wfr-hero-main">
          <div className="wfr-hero-tags">
            <span className={'wfr-use ' + (sel.use || 'image')}>{meta.ic} {meta.label}工作流</span>
            {sel.runnable
              ? <span className="wfr-pill ok">● 可运行</span>
              : <span className="wfr-pill bad">● 缺 {(sel.missingNodes || []).length + (sel.missingModels || []).length} 项依赖</span>}
            {needImgs > 0 && <span className="wfr-pill">需 {needImgs} 张参考图</span>}
            {sel.durationMin ? <span className="wfr-pill">{sel.durationMin}{durMax && durMax !== sel.durationMin ? '–' + durMax : ''} 秒</span> : null}
          </div>
          <h2 className="wfr-title">{sel.name}</h2>
          <div className="wfr-desc">{sel.description || meta.sub}</div>
          <div className="wfr-meta">
            <span className="wfr-meta-chip"><b>{sel.nodeCount || 0}</b> 节点</span>
            {aspects.length > 0 && <span className="wfr-meta-chip"><b>{aspects.length}</b> 种画幅</span>}
            {sel.durationMin ? <span className="wfr-meta-chip"><b>{durMax || sel.durationMin}</b>s 上限</span> : null}
            {sourceTxt ? <span className="wfr-meta-chip">来源 <b>{String(sourceTxt).slice(0, 28)}</b></span> : null}
            <span className="wfr-meta-id" title={sel.id}>{sel.id}</span>
          </div>
        </div>
        <div className="wfr-art" aria-hidden="true">
          <div className="wfr-art-ring" />
          <div className="wfr-art-ring r2" />
          <div className="wfr-art-ic">{meta.ic}</div>
          <div className="wfr-art-lb">{meta.sub}</div>
        </div>
      </div>

      {!sel.runnable && (
        <div className="wfr-warn">
          <span className="wfr-warn-ic">!</span>
          <div>
            <b>此工作流暂不可直接运行</b>
            <div>
              {(sel.missingNodes || []).length ? `缺少自定义节点 ${sel.missingNodes.slice(0, 6).join('、')}${sel.missingNodes.length > 6 ? ` 等 ${sel.missingNodes.length} 个` : ''}` : ''}
              {(sel.missingModels || []).length ? `；缺少模型 ${sel.missingModels.slice(0, 4).join('、')}` : ''}
            </div>
          </div>
        </div>
      )}

      {/* 2. 参数设置 */}
      <div className="wfr-sec">
        <div className="wfr-sec-head">
          <span className="wfr-sec-no">01</span>
          <b>参数设置</b>
          <span className="wfr-sec-sub">提示词与生成参数</span>
        </div>

        <div className="wfr-field">
          <div className="wfr-label-row">
            <label>提示词 / 描述</label>
            <span className="wfr-cc">{prompt.length} 字</span>
          </div>
          <div className="wfr-prompt-wrap">
            <textarea rows={5} value={prompt} onChange={e => setPrompt(e.target.value)}
              placeholder={sel.use === 'video' ? '描述你想要的视频画面，例如：雨夜天台，黑衣剑客执剑而立，镜头缓慢推进…' : sel.use === 'audio' ? '描述你想要的音乐 / 音效，例如：cinematic orchestral, rain ambience…' : '描述你想要的画面主体、构图、光线、风格与画质…'} />
            {prompt && <button className="wfr-clear" title="清空提示词" onClick={() => setPrompt('')}>×</button>}
          </div>
        </div>

        {(aspects.length > 0 || sel.durationMin) && (
          <div className="wfr-grid">
            {aspects.length > 0 && (
              <div className="wfr-card">
                <div className="wfr-card-t">画面比例 <em>当前 {aspect || aspects[0]}</em></div>
                <div className="wfr-aspects">
                  {aspects.map(a => (
                    <button key={a} type="button" className={'wfr-aspect' + (aspect === a ? ' on' : '')} onClick={() => setAspect(a)} title={aspectLabels[a] || a}>
                      <span className="wfr-ratio"><i style={shapeStyle(a)} /></span>
                      <b>{a}</b>
                    </button>
                  ))}
                </div>
              </div>
            )}
            {sel.durationMin ? (
              <div className="wfr-card">
                <div className="wfr-card-t">时长 <em>{seconds}s · {sel.durationMin}–{durMax}s</em></div>
                <div className="wfr-dur-row">
                  <span className="wfr-dur-end">{sel.durationMin}s</span>
                  <input type="range" min={sel.durationMin} max={durMax} step="1" value={seconds} onChange={e => setSeconds(e.target.value)} />
                  <span className="wfr-dur-end">{durMax}s</span>
                </div>
                <div className="wfr-dur-val"><b>{seconds}</b> 秒</div>
              </div>
            ) : null}
          </div>
        )}

        {needImgs > 0 && (
          <div className="wfr-field">
            <div className="wfr-label-row">
              <label>参考图</label>
              <span className={'wfr-req' + (images.length >= needImgs ? ' ok' : '')}>至少 {needImgs} 张 · 已选 {images.length} 张</span>
            </div>
            <div className={'wfr-drop' + (drag ? ' drag' : '') + (images.length >= needImgs ? ' ready' : '')}
              onClick={() => { if (images.length < maxImgs) fileRef.current && fileRef.current.click() }}
              onDragOver={e => { e.preventDefault(); setDrag(true) }}
              onDragLeave={() => setDrag(false)}
              onDrop={dropInput}
              title={images.length >= maxImgs ? '已达参考图数量上限' : '点击或拖拽图片到此处上传'}>
              {images.map((src, i) => (
                <div className="wfr-thumb" key={i} onClick={e => e.stopPropagation()}>
                  <img src={src} alt={`参考图${i + 1}`} />
                  <span className="wfr-thumb-no">{i + 1}</span>
                  <button type="button" title="移除参考图" onClick={() => setImages(images.filter((_, x) => x !== i))}>×</button>
                </div>
              ))}
              {images.length < maxImgs && (
                <div className="wfr-add">
                  <span className="wfr-add-ic">＋</span>
                  <span>上传参考图</span>
                  <em>或拖拽到这里</em>
                </div>
              )}
              <input ref={fileRef} type="file" accept="image/*" multiple style={{ display: 'none' }} onChange={onFiles} />
            </div>
          </div>
        )}

        {err && <div className="wfr-err">{err}</div>}

        <div className="wfr-run-row">
          <button className="wfr-run" disabled={busy || !sel.runnable} onClick={run}>
            {busy ? <><span className="wfr-spin" /> 提交中…</> : <><span className="wfr-run-ic">▶</span> 运行工作流</>}
          </button>
          <span className="wfr-run-hint">提交后在后台执行，可在下方查看结果；同时显示在任务中心</span>
        </div>
      </div>

      {/* 3. 运行结果 */}
      <div className="wfr-sec">
        <div className="wfr-sec-head">
          <span className="wfr-sec-no">02</span>
          <b>运行结果</b>
          {latest && <span className={'wfr-status ' + latest.status}><i />{statusText(latest.status)}</span>}
        </div>
        {!latest && (
          <div className="wfr-res-empty">
            <div className="wfr-res-ic">{meta.ic}</div>
            <div>
              <b>还没有运行记录</b>
              <span>填写提示词后点击「运行工作流」，生成结果会实时显示在这里</span>
            </div>
          </div>
        )}
        {latest && (latest.status === 'running' || latest.status === 'pending') && (
          <div className="wfr-running">
            <span className="wfr-spin" />
            <div><b>{latest.status === 'running' ? '正在生成中…' : '排队等待中…'}</b><span>已提交到本机 ComfyUI，完成后自动显示结果</span></div>
          </div>
        )}
        {latest && latest.status === 'failed' && (
          <div className="wfr-failed">
            <b>运行失败</b>
            <span>{(latest.error || '未知错误').slice(0, 300)}</span>
          </div>
        )}
        {latest && latest.status === 'done' && (
          <div className="wfr-outs">
            {(latest.result && latest.result.assets || []).map(a => (
              <div key={a.id} className="wfr-out">
                <div className="wfr-out-stage">
                  {a.kind === 'image' && <img src={a.url} alt={a.name || ''} />}
                  {a.kind === 'video' && <video src={a.url} controls />}
                  {a.kind === 'audio' && <audio src={a.url} controls />}
                </div>
                <div className="wfr-out-bar">
                  <span className="wfr-out-kind">{a.kind === 'image' ? '图片' : a.kind === 'video' ? '视频' : a.kind === 'audio' ? '音频' : a.kind || '结果'}</span>
                  <a className="wfr-out-dl" href={a.url} download target="_blank" rel="noreferrer">下载 →</a>
                </div>
              </div>
            ))}
            {(!latest.result || !(latest.result.assets || []).length) && <div className="wfr-res-empty"><div><b>已完成</b><span>本次运行没有返回可预览的文件</span></div></div>}
          </div>
        )}
      </div>
    </div>
  )
}
