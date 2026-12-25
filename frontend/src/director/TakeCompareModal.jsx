import React, { useEffect, useMemo, useRef, useState } from 'react'
import { get, post } from '../api.js'
import { toast, uiConfirm } from '../ui.js'
import '../takeFrames.css'

/* 导演台 · 选片：同一段多版本视频 A/B 对比、备选、暂时不用、采用、再试 2 版、前后段连看、从素材库/电脑添加视频、整理搁置候选 */
const fmtBytes = (n) => {
  const v = Number(n) || 0
  if (v < 1024) return v + ' B'
  if (v < 1024 ** 2) return (v / 1024).toFixed(1) + ' KB'
  if (v < 1024 ** 3) return (v / 1024 ** 2).toFixed(1) + ' MB'
  return (v / 1024 ** 3).toFixed(2) + ' GB'
}
const STATUS = { pending: '排队中', running: '生成中', done: '已完成', failed: '失败' }
const isVideoAsset = (a) => a && (
  String(a.kind || '').toUpperCase() === 'VID' || String(a.kind || '').toLowerCase() === 'video' ||
  /\.(mp4|mov|mkv|webm)$/i.test(String(a.url || a.path || a.name || ''))
)
const fmtDur = (d) => {
  const n = Number(d) || 0
  return n > 0 ? (n.toFixed(2).replace(/0+$/, '').replace(/\.$/, '') + ' 秒') : ''
}

export default function TakeCompareModal({ shotId, title, prompt, params, pid, onClose, onChanged, onNextPending }) {
  const [items, setItems] = useState([])
  const [chosenId, setChosenId] = useState('')
  const [neighbors, setNeighbors] = useState(null)
  const [aId, setAId] = useState('')
  const [bId, setBId] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [plan, setPlan] = useState(null)       // {takeId, warnings}
  const [compareRows, setCompareRows] = useState(null)
  const [sync, setSync] = useState(false)
  const [listen, setListen] = useState('a')
  const [assetLib, setAssetLib] = useState([])
  const [pickAsset, setPickAsset] = useState('')
  const [impBusy, setImpBusy] = useState(false)
  const [contNote, setContNote] = useState('')
  const videoA = useRef(null)
  const videoB = useRef(null)
  const contRef = useRef(null)
  const fileRef = useRef(null)

  const load = async (keepSel = true) => {
    try {
      const r = await get(`/api/shots/${encodeURIComponent(shotId)}/takes`)
      const list = r.items || []
      setItems(list)
      setChosenId(r.chosen_id || '')
      setNeighbors(r.neighbors || null)
      const usable = list.filter(x => x.status === 'done' && x.url)
      setAId(prev => {
        if (keepSel && prev && list.some(x => x.id === prev)) return prev
        const ch = usable.find(x => x.chosen) || list.find(x => x.chosen)
        return (ch && ch.id) || (usable[0] && usable[0].id) || (list[0] && list[0].id) || ''
      })
      setBId(prev => {
        if (keepSel && prev && list.some(x => x.id === prev)) return prev
        const ch = usable.find(x => x.chosen) || usable[0]
        const other = usable.find(x => x.id !== (ch && ch.id))
        return (other && other.id) || (usable[0] && usable[0].id) || ''
      })
    } catch (e) { toast('读取版本失败：' + (e.message || e)) }
    setLoading(false)
  }
  useEffect(() => {
    setLoading(true); setPlan(null); setCompareRows(null); setContNote(''); setNeighbors(null); setListen('a')
    try { videoA.current && videoA.current.pause(); videoB.current && videoB.current.pause() } catch (e) {}
    load(false)
  }, [shotId])
  useEffect(() => {
    const pending = items.some(x => x.status !== 'done' && x.status !== 'failed')
    if (!pending) return
    const t = setInterval(() => { load(true); if (onChanged) onChanged() }, 2500)
    return () => clearInterval(t)
  }, [items])
  useEffect(() => () => {
    try {
      const v = contRef.current
      if (v) { v.pause(); v.removeAttribute('src'); v.load && v.load() }
    } catch (e) {}
  }, [shotId])

  const takeOf = (id) => items.find(x => x.id === id) || null
  const a = takeOf(aId), b = takeOf(bId)
  const playable = useMemo(() => items.filter(x => x.status === 'done' && x.url && !x.shelved), [items])
  const shelved = useMemo(() => items.filter(x => x.shelved && !x.chosen && !x.starred), [items])
  const label = (t) => [
    '第 ' + t.number + ' 版',
    t.chosen && '采用中', t.starred && '已备选', t.source === 'import' ? '导入' : (t.source === 'cloud' ? '云端' : '本机'),
    fmtDur(t.duration),
    t.status !== 'done' && STATUS[t.status] || '', t.error && ('失败：' + String(t.error).slice(0, 30)),
  ].filter(Boolean).join(' · ')

  const refresh = async () => { await load(true); if (onChanged) onChanged() }
  const doStar = async (t) => {
    setBusy('star'); try { await post(`/api/shots/${encodeURIComponent(shotId)}/takes/${t.id}/star`, { starred: !t.starred }); await refresh() }
    catch (e) { toast(e.message || '操作失败') } finally { setBusy('') }
  }
  const doShelve = async (t) => {
    setBusy('shelve'); try { await post(`/api/shots/${encodeURIComponent(shotId)}/takes/${t.id}/shelve`, { shelved: !t.shelved }); await refresh() }
    catch (e) { toast(e.message || '操作失败') } finally { setBusy('') }
  }
  const previewAdopt = async (t) => {
    setBusy('adopt')
    try {
      const r = await post(`/api/shots/${encodeURIComponent(shotId)}/takes/${t.id}/adopt`, { preview: true })
      setPlan({ takeId: t.id, warnings: r.warnings || [] })
    } catch (e) { toast(e.message || '无法采用') } finally { setBusy('') }
  }
  const confirmAdopt = async (t) => {
    setBusy('adopt')
    try {
      await post(`/api/shots/${encodeURIComponent(shotId)}/takes/${t.id}/adopt`, {})
      setPlan(null); toast('已采用第 ' + t.number + ' 版'); await refresh()
    } catch (e) { toast(e.message || '采用失败') } finally { setBusy('') }
  }
  const doCompare = async (t) => {
    if (!t) return
    setBusy('compare')
    try { const r = await post(`/api/shots/${encodeURIComponent(shotId)}/takes/compare`, { take_id: t.id }); setCompareRows(r.rows || []); setPlan(null) }
    catch (e) { toast(e.message || '对比失败') } finally { setBusy('') }
  }
  const doRetry = async (sameSeed, srcTake) => {
    if (!prompt || !prompt.trim()) return toast('请先生成或填写本段提示词')
    setBusy('retry')
    try {
      await post(`/api/shots/${encodeURIComponent(shotId)}/takes/generate`, {
        count: 2, prompt, params, same_seed: !!sameSeed, seed_from_take_id: srcTake ? srcTake.id : '',
      })
      toast(sameSeed ? '已沿用该版种子提交 2 版试拍' : '已提交 2 版试拍')
      await load(true); if (onChanged) onChanged()
    } catch (e) { toast('提交失败：' + (e.message || e)) } finally { setBusy('') }
  }
  const doCleanup = async () => {
    if (!shelved.length) return
    const ok = await uiConfirm(`清理 ${shelved.length} 个「暂时不用」的版本文件？清理后不可恢复。`, '清理')
    if (!ok) return
    setBusy('cleanup')
    try {
      const r = await post(`/api/shots/${encodeURIComponent(shotId)}/takes/cleanup`, {})
      toast(`已清理 ${r.removed || 0} 个版本，释放 ${fmtBytes(r.freed_bytes)}`)
      await refresh()
    } catch (e) { toast(e.message || '清理失败') } finally { setBusy('') }
  }

  /* ---------- 从素材库或电脑添加视频 ---------- */
  const loadAssets = async () => {
    if (!pid) { setAssetLib([]); return }
    try {
      const list = await get('/api/assets?project_id=' + encodeURIComponent(pid))
      const vids = (Array.isArray(list) ? list : []).filter(isVideoAsset)
      setAssetLib(vids)
      setPickAsset(prev => (prev && vids.some(x => x.id === prev)) ? prev : ((vids[0] && vids[0].id) || ''))
    } catch (e) { setAssetLib([]) }
  }
  const doImport = async (assetId) => {
    if (!assetId) return toast('请选择要添加的视频')
    setImpBusy(true)
    try {
      const r = await post(`/api/shots/${encodeURIComponent(shotId)}/takes/import`, { asset_id: assetId })
      toast(r && r.duplicated ? '该视频已在本段候选中' : '已添加为本段候选版本')
      await refresh()
    } catch (e) { toast('添加失败：' + (e.message || e)) } finally { setImpBusy(false) }
  }
  const doUpload = async (file) => {
    if (!file) return
    setImpBusy(true)
    try {
      const fd = new FormData()
      fd.append('file', file)
      fd.append('kind', 'VID')
      fd.append('project_id', pid || '')
      fd.append('name', file.name || '')
      const res = await fetch('/api/assets/upload', { method: 'POST', body: fd })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error((j && (j.detail || j.error)) || '上传失败')
      const aid = j && j.asset && j.asset.id
      if (!aid) throw new Error('上传后没有拿到素材记录')
      await doImport(aid)
      loadAssets()
    } catch (e) { toast('上传失败：' + (e.message || e)) } finally { setImpBusy(false) }
  }

  /* ---------- 前后段连看 ---------- */
  const playContinuity = () => {
    const v = contRef.current
    if (!v) return
    const cur = a || b
    if (!cur || !cur.url) return toast('先选择一条可播放的版本')
    const nb = neighbors || {}
    const pieces = []
    if (nb.prev && nb.prev.url) pieces.push({ url: nb.prev.url, phase: '上一段片尾 · ' + (nb.prev.title || ''), tail: true })
    pieces.push({ url: cur.url, phase: '所选第 ' + cur.number + ' 版' })
    if (nb.next && nb.next.url) pieces.push({ url: nb.next.url, phase: '下一段片头 · ' + (nb.next.title || ''), head: true })
    let idx = -1
    let endAt = 0
    const next = () => {
      idx += 1
      const pc = pieces[idx]
      if (!pc) { v.pause(); setContNote('连看结束'); return }
      setContNote(pc.phase)
      endAt = 0
      v.src = pc.url
      v.onloadedmetadata = () => {
        const d = v.duration
        if (pc.tail && Number.isFinite(d)) { try { v.currentTime = Math.max(0, d - 2) } catch (e) {} }
        if (pc.head && Number.isFinite(d)) endAt = Math.min(d, 2)
      }
      v.ontimeupdate = () => { if (endAt && v.currentTime >= endAt) { endAt = 0; next() } }
      v.onended = () => { if (idx < pieces.length) next() }
      v.onerror = () => setContNote('这条视频无法播放，请核对文件后再试看。')
      v.play().catch(() => setContNote(pc.phase + ' · 点击播放器继续'))
    }
    next()
  }

  /* ---------- 同步 / 听声 ---------- */
  const toggleSync = () => {
    setSync(v => {
      const nv = !v
      if (nv && videoA.current && videoB.current) {
        videoB.current.currentTime = videoA.current.currentTime
        videoB.current.play().catch(() => {})
        videoA.current.play().catch(() => {})
      }
      if (!nv && videoA.current && videoB.current) { videoA.current.pause(); videoB.current.pause() }
      return nv
    })
  }
  const onPlay = (which) => {
    if (!sync) return
    const src = which === 'a' ? videoA.current : videoB.current
    const dst = which === 'a' ? videoB.current : videoA.current
    if (src && dst) { dst.currentTime = src.currentTime; dst.play().catch(() => {}) }
  }
  const switchListen = () => {
    const from = listen === 'a' ? videoA.current : videoB.current
    const to = listen === 'a' ? videoB.current : videoA.current
    if (from && to) {
      try {
        const t = from.currentTime
        if (Number.isFinite(t) && Math.abs(to.currentTime - t) > 0.15) to.currentTime = t
        if (!from.paused) to.play().catch(() => {})
      } catch (e) {}
    }
    setListen(listen === 'a' ? 'b' : 'a')
  }

  const hasNeighbors = !!(neighbors && (neighbors.prev || neighbors.next))

  return (
    <div className="dd-mask take-mask" onClick={onClose}>
      <div className="dd-modal wide take-modal" onClick={e => e.stopPropagation()}>
        <div className="dd-modal-head">
          <b>{title || '本段'} · 选片</b>
          <button className="dd-modal-x" onClick={onClose}>×</button>
        </div>
        <div className="take-top">
          {onNextPending && <button className="dd-btn" onClick={onNextPending}>下一待批段</button>}
          <button className="dd-btn" disabled={busy === 'retry'} onClick={() => doRetry(false)}>再试 2 版</button>
          <span className="take-hint">同一段的可播放版本都在这里：左右对比，备选、采用或暂时不用。</span>
        </div>
        {loading && <div className="dd-pop-empty">正在读取本段视频…</div>}
        {!loading && !items.length && (
          <div className="take-empty">
            <div>本段还没有可播放的视频</div>
          </div>
        )}
        {items.length > 0 && (
          <>
            <div className="take-filmstrip">
              {items.map(t => (
                <button key={t.id} className={'take-film' + ((aId === t.id || bId === t.id) ? ' on' : '') + (t.chosen ? ' chosen' : '')}
                  title={label(t)} onClick={() => { if (!bId || t.id === aId) setAId(t.id); else setBId(t.id); }}>
                  {t.url ? <video src={t.url} muted preload="none"
                    poster={t.status === 'done' ? `/api/shots/${encodeURIComponent(shotId)}/thumb?take_id=${encodeURIComponent(t.id)}` : undefined} /> : <i>▶</i>}
                  <span>{label(t)}</span>
                </button>
              ))}
            </div>
            {playable.length > 0 && (
              <div className="take-cols">
                {[{ key: 'a', take: a, setId: setAId, id: aId, ref: videoA },
                  { key: 'b', take: b, setId: setBId, id: bId, ref: videoB }].map(side => {
                  const t = side.take
                  return (
                    <section className="take-side" key={side.key}>
                      <div className="take-side-head">
                        <select className="dd-inline-sel take-sel" value={side.id || ''} onChange={e => side.setId(e.target.value)} aria-label={side.key === 'a' ? '左侧版本' : '右侧版本'}>
                          {items.map(x => <option key={x.id} value={x.id} disabled={x.status !== 'done' || !x.url}>{label(x)}</option>)}
                        </select>
                      </div>
                      {t && t.url ? (
                        <video ref={side.ref} className="take-video" src={t.url} controls playsInline preload="none" muted={listen !== side.key}
                          onPlay={() => onPlay(side.key)} />
                      ) : (
                        <div className="take-video-ph">{t ? (STATUS[t.status] || '无视频') : '选择版本'}</div>
                      )}
                      {t && t.url && t.status === 'done' ? (() => {
                        const dur = Number(t.duration) || 0
                        const fracs = dur > 0.4 ? [0, 0.25, 0.5, 0.75, 1] : [0]
                        return (
                          <div className="take-frames" title="时间轴关键帧（点击跳转到对应播放位置）">
                            {fracs.map((f, i) => {
                              const sec = Math.round(dur * f * 100) / 100
                              return (
                                <button type="button" key={i} className="take-frame"
                                  onClick={() => { const v = side.ref.current; if (v) { try { v.currentTime = sec; if (v.play) v.play().catch(() => {}) } catch (e) {} } }}
                                  title={dur > 0 ? `跳到 ${sec}s（${Math.round(f * 100)}%）` : '跳到开头'}>
                                  <img src={`/api/shots/${encodeURIComponent(shotId)}/thumb?take_id=${encodeURIComponent(t.id)}&t=${sec}`} alt="" loading="lazy"
                                    onError={e => { try { e.currentTarget.style.display = 'none' } catch (x) {} }} />
                                  <span>{dur > 0 ? sec + 's' : '首帧'}</span>
                                </button>
                              )
                            })}
                          </div>
                        )
                      })() : null}
                      {t && (
                        <>
                          <div className="take-meta">
                            <span>{label(t)}</span>
                            {t.seed ? <span>种子 {t.seed}</span> : null}
                          </div>
                          <div className="take-ops">
                            <button className="dd-btn primary" disabled={busy === 'adopt' || t.chosen || t.status !== 'done'} onClick={() => previewAdopt(t)}>{t.chosen ? '当前采用' : '采用此版'}</button>
                            <button className="dd-btn" disabled={busy === 'star'} onClick={() => doStar(t)}>{t.starred ? '取消备选' : '备选'}</button>
                            <button className="dd-btn" disabled={busy === 'shelve' || t.chosen || t.starred} onClick={() => doShelve(t)}>{t.shelved ? '恢复' : '暂时不用'}</button>
                            <button className="dd-btn" disabled={busy === 'compare'} onClick={() => doCompare(t)}>现在与所选版的参数差异</button>
                            <button className="dd-btn" disabled={busy === 'retry'} onClick={() => doRetry(true, t)}>沿用种子再试</button>
                          </div>
                        </>
                      )}
                    </section>
                  )
                })}
              </div>
            )}
            <div className="take-tools">
              <button className={'dd-btn' + (sync ? ' active' : '')} onClick={toggleSync}>{sync ? '暂停两版' : '同步播放'}</button>
              <button className="dd-btn" onClick={switchListen}>{listen === 'a' ? '听右侧声' : '听左侧声'}</button>
              <span className="take-hint">左侧默认当前采用版/最新版，右侧选候选版。</span>
            </div>
            {plan && (
              <div className="take-plan">
                <div className="take-plan-t">采用「第 {plan.takeId ? (takeOf(plan.takeId) || {}).number : '?'} 版」前请核对：</div>
                {plan.warnings && plan.warnings.length
                  ? plan.warnings.map((w, i) => <div key={i} className="take-plan-w">· {w}</div>)
                  : <div className="take-plan-w">没有发现需要额外核对的问题。</div>}
                <div className="take-plan-ops">
                  <button className="dd-btn" onClick={() => setPlan(null)}>取消</button>
                  <button className="dd-btn primary" disabled={busy === 'adopt'} onClick={() => confirmAdopt(takeOf(plan.takeId))}>确认采用</button>
                </div>
              </div>
            )}
          </>
        )}

        {items.length > 0 && hasNeighbors && (
          <details className="take-more take-continue">
            <summary>前后段连看</summary>
            <div className="take-more-body">
              <div className="take-import-row">
                <button className="dd-btn" onClick={playContinuity}>播放衔接</button>
                <span className="take-hint">{contNote || '上一段片尾 2 秒 → 本段所选版本 → 下一段片头 2 秒'}</span>
              </div>
              <video ref={contRef} className="take-video take-cont-video" controls playsInline preload="none" />
            </div>
          </details>
        )}

        {compareRows && (
          <div className="take-compare">
            <div className="take-plan-t">现在与所选版的参数差异</div>
            <table className="take-table">
              <thead><tr><th>项目</th><th>现在</th><th>所选版</th></tr></thead>
              <tbody>
                {compareRows.map((r, i) => (
                  <tr key={i} className={r.state === 'changed' ? 'changed' : ''}>
                    <td>{r.label}{r.state === 'changed' ? ' · 有变化' : ''}</td>
                    <td>{r.current}</td>
                    <td>{r.previous}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="take-plan-ops"><button className="dd-btn" onClick={() => setCompareRows(null)}>收起</button></div>
          </div>
        )}

        <details className="take-more take-import" onToggle={e => { if (e.currentTarget.open) loadAssets() }}>
          <summary>从素材库或电脑添加视频</summary>
          <div className="take-more-body">
            <div className="take-import-row">
              <select className="dd-inline-sel take-sel" value={pickAsset} onChange={e => setPickAsset(e.target.value)} aria-label="素材库视频">
                {assetLib.length
                  ? assetLib.map(x => <option key={x.id} value={x.id}>{x.name || x.id}</option>)
                  : <option value="">素材库里还没有视频</option>}
              </select>
              <button className="dd-btn" disabled={impBusy || !pickAsset} onClick={() => doImport(pickAsset)}>从素材库添加</button>
            </div>
            <div className="take-import-row">
              <input ref={fileRef} type="file" accept="video/mp4,video/quicktime,video/x-matroska,video/webm,.mp4,.mov,.mkv,.webm" style={{ display: 'none' }}
                onChange={e => { const f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) doUpload(f) }} />
              <button className="dd-btn" disabled={impBusy} onClick={() => fileRef.current && fileRef.current.click()}>{impBusy ? '处理中…' : '从电脑选择视频上传'}</button>
              <span className="take-hint">MP4 / MOV / MKV / WebM，≤150MB；上传的视频会进入项目素材库，并作为本段候选版本</span>
            </div>
          </div>
        </details>

        <details className="take-more take-shelf">
          <summary>整理搁置候选{shelved.length ? `（${shelved.length}）` : ''}</summary>
          <div className="take-more-body">
            {shelved.length ? (
              <>
                {shelved.map(t => (
                  <div key={t.id} className="take-shelf-row">
                    <span>{label(t)}</span>
                    <button className="dd-btn" disabled={busy === 'shelve'} onClick={() => doShelve(t)}>恢复第 {t.number} 版</button>
                  </div>
                ))}
                <div className="take-shelf-row">
                  <span className="take-hint">清理会删除这些搁置版本的文件与素材记录，不可恢复</span>
                  <button className="dd-btn" disabled={busy === 'cleanup'} onClick={doCleanup}>清理释放空间（{shelved.length}）</button>
                </div>
              </>
            ) : (
              <div className="take-hint">没有搁置的候选版本；点「暂时不用」的版本会出现在这里，可恢复或清理。</div>
            )}
          </div>
        </details>
      </div>
    </div>
  )
}
