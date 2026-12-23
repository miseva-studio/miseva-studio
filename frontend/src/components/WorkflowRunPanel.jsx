import React from 'react'

/* 工作流库 · 右侧运行面板 */
export default function WorkflowRunPanel(P) {
  const {
    aspect, busy, err, fileRef, images, latest, onFiles, prompt, run, seconds, sel, selAspects, setAspect, setImages,
    setPrompt, setSeconds,
  } = P
  return (
    <div className="panel wf-run-panel">
      {!sel ? <div className="empty-tip">从左侧选择一个工作流</div> : (
        <>
          <h2>{sel.name}</h2>
          <div className="hint">{sel.description || sel.id} · {sel.nodeCount} 节点{sel.source?.author ? ` · 来源 ${sel.source.author}` : ''}</div>
          {!sel.runnable && (
            <div className="banner warn" style={{ marginTop: 10 }}>
              此工作流暂不可直接运行：{sel.missingNodes.length ? `缺少自定义节点 ${sel.missingNodes.slice(0, 6).join('、')}${sel.missingNodes.length > 6 ? ` 等 ${sel.missingNodes.length} 个` : ''}` : ''}{sel.missingModels.length ? `；缺少模型 ${sel.missingModels.slice(0, 4).join('、')}` : ''}
            </div>
          )}

          <label>提示词 / 描述</label>
          <textarea rows={4} value={prompt} onChange={e => setPrompt(e.target.value)} placeholder="描述你想要的画面 / 视频 / 音乐…" />

          <div className="form-grid">
            {selAspects.length > 0 && (
              <div><label>画面比例</label>
                <select value={aspect} onChange={e => setAspect(e.target.value)}>
                  {selAspects.map(a => <option key={a} value={a}>{a}</option>)}
                </select>
              </div>
            )}
            {sel.durationMin ? (
              <div><label>时长（秒）：{seconds}</label>
                <input type="range" min={sel.durationMin} max={sel.durationMax || sel.durationMin} value={seconds} onChange={e => setSeconds(e.target.value)} />
              </div>
            ) : null}
          </div>

          {(sel.required?.images || 0) > 0 && (
            <>
              <label>参考图（至少 {sel.required.images} 张，已选 {images.length} 张）</label>
              <div className="wf-imgs">
                {images.map((src, i) => (
                  <div className="wf-img" key={i}><img src={src} /><button onClick={() => setImages(images.filter((_, x) => x !== i))}>×</button></div>
                ))}
                <button className="wf-img add" onClick={() => fileRef.current?.click()}>＋</button>
                <input ref={fileRef} type="file" accept="image/*" multiple style={{ display: 'none' }} onChange={onFiles} />
              </div>
            </>
          )}

          {err && <div className="err-line">{err}</div>}
          <div className="row-gap">
            <button className="btn primary" disabled={busy || !sel.runnable} onClick={run}>{busy ? '提交中…' : '▶ 运行工作流'}</button>
            <span className="hint">提交后在后台执行，可在下方查看结果</span>
          </div>

          {latest && (
            <div className="wf-result">
              <div className="row-between">
                <b>最近一次：{latest.status === 'running' ? '运行中…' : latest.status === 'done' ? '已完成' : latest.status === 'failed' ? '失败' : '排队中'}</b>
                <span className="hint">{latest.error ? latest.error.slice(0, 100) : ''}</span>
              </div>
              {latest.status === 'done' && (latest.result?.assets || []).map(a => (
                <div key={a.id} className="wf-out">
                  {a.kind === 'image' && <img src={a.url} />}
                  {a.kind === 'video' && <video src={a.url} controls />}
                  {a.kind === 'audio' && <audio src={a.url} controls />}
                  <a className="hint" href={a.url} target="_blank" rel="noreferrer">下载 {a.kind}</a>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}
