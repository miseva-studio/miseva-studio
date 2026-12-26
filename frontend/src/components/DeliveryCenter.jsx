import React, { useCallback, useEffect, useState } from 'react'
import { get, post } from '../api.js'
import { toast } from '../ui.js'
import '../deliveryCenter.css'

/* 觅映 · 交付中心：交付体检 / 时间线 / 开工门禁（G1–G7）/ 剪辑工程导出（EDL / FCPXML / Premiere / 剪映草稿）
   与项目、段、已采用成片、关键帧、后期完全联动；只读体检不产生任何费用。 */
const GATE_COLORS = { ok: 'ok', warn: 'warn', bad: 'bad', manual: 'manual', wait: 'wait', skip: 'wait' }
const LEVEL_TXT = { ok: '通过', warn: '提醒', bad: '阻塞', manual: '人工确认', wait: '待出片' }
const FMT_TABS = [['audit', '交付体检'], ['readiness', '开工门禁'], ['timeline', '时间线'], ['export', '剪辑导出']]

const fmtDur = (v) => (v && Number(v) > 0 ? Number(v).toFixed(2) + 's' : '—')
const fmtStart = (frames, fps) => {
  const t = (Number(frames) || 0) / (Number(fps) || 24)
  const m = Math.floor(t / 60), s = t - m * 60
  return String(m).padStart(2, '0') + ':' + s.toFixed(2).padStart(5, '0')
}

export default function DeliveryCenter({ pid, scriptId, open, onClose, onChanged }) {
  const [tab, setTab] = useState('audit')
  const [busy, setBusy] = useState('')
  const [audit, setAudit] = useState(null)
  const [tl, setTl] = useState(null)
  const [ready, setReady] = useState(null)
  const [prod, setProd] = useState({ autoTail: false, consistency: false, costAck: false })
  const [err, setErr] = useState('')
  const [withMedia, setWithMedia] = useState(false)

  const sidQ = scriptId ? `?script_id=${encodeURIComponent(scriptId)}` : ''

  const loadAll = useCallback(async () => {
    if (!pid) return
    setErr('')
    try {
      const [a, r] = await Promise.all([
        get(`/api/projects/${pid}/delivery/audit${sidQ}`),
        get(`/api/projects/${pid}/readiness${sidQ}`),
      ])
      setAudit(a); setReady(r)
      setProd((r && r.production) || { autoTail: false, consistency: false, costAck: false })
    } catch (e) { setErr('加载失败：' + (e.message || e)) }
    try { setTl(await get(`/api/projects/${pid}/delivery/timeline${sidQ}`)) } catch (e) {}
  }, [pid, sidQ])

  useEffect(() => { if (open && pid) { loadAll() } }, [open, pid, loadAll])
  useEffect(() => {
    if (!open) return
    const h = (e) => { if (e.key === 'Escape') onClose && onClose() }
    document.addEventListener('keydown', h)
    return () => document.removeEventListener('keydown', h)
  }, [open, onClose])

  if (!open) return null

  const setProdField = async (key, val) => {
    setProd(p => ({ ...p, [key]: val }))
    try {
      const r = await post(`/api/projects/${pid}/production`, { [key]: val })
      setProd(r)
      toast(key === 'autoTail' ? (val ? '已开启自动接尾帧：采用成片后会自动为下一段接上尾帧' : '已关闭自动接尾帧') : '已保存')
    } catch (e) { toast('保存失败：' + (e.message || e)) }
  }

  const applyTailAll = async (force) => {
    if (busy) return
    setBusy('tail')
    try {
      const r = await post(`/api/projects/${pid}/tail-frame/apply`, { script_id: scriptId || '', force: !!force })
      toast(`自动接尾帧完成：已接 ${r.done_count} 段，跳过 ${r.skipped_count} 段${(r.errors || []).length ? `，失败 ${r.errors.length} 段` : ''}`)
      await loadAll()
      if (onChanged) onChanged()
    } catch (e) { toast('自动接尾帧失败：' + (e.message || e)) }
    setBusy('')
  }

  const doExport = async (fmt) => {
    if (busy) return
    setBusy('exp:' + fmt)
    try {
      const q = `format=${encodeURIComponent(fmt)}${scriptId ? '&script_id=' + encodeURIComponent(scriptId) : ''}${fmt === 'zip' && withMedia ? '&media=1' : ''}`
      const r = await fetch(`/api/projects/${pid}/delivery/export?${q}`, { cache: 'no-store' })
      if (!r.ok) {
        let msg = '导出失败（HTTP ' + r.status + '）'
        try { const j = await r.json(); if (j && j.detail) msg = j.detail } catch (e) {}
        throw new Error(msg)
      }
      const blob = await r.blob()
      const cd = r.headers.get('content-disposition') || ''
      let name = '觅映剪辑包.' + (fmt === 'premiere' ? 'xml' : fmt)
      const m = /filename\*=UTF-8''([^;]+)/i.exec(cd)
      if (m) { try { name = decodeURIComponent(m[1]) } catch (e) {} }
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a'); a.href = url; a.download = name; a.click()
      setTimeout(() => URL.revokeObjectURL(url), 1200)
      toast('已导出：' + name + '（' + Math.max(1, Math.round(blob.size / 1024)) + ' KB）')
    } catch (e) { toast(String(e.message || e)) }
    setBusy('')
  }

  const tone = (st) => (st === 'ok' ? 'ok' : st === 'warn' ? 'warn' : st === 'error' || st === 'bad' ? 'bad' : 'idle')

  return (
    <div className="dc-mask" onClick={onClose}>
      <div className="dc-modal" onClick={e => e.stopPropagation()}>
        <div className="dc-head">
          <div>
            <div className="dc-title">交付中心 <span className="dc-sub">{scriptId ? '' : '当前集 · 已采用成片为准'}</span></div>
            <div className="dc-hint">只读体检与剪辑导出 · 与已采用成片、关键帧、后期、项目数据实时联动</div>
          </div>
          <div className="dc-head-ops">
            <button className="btn small" disabled={!!busy} onClick={loadAll}>刷新</button>
            <button className="btn small" onClick={onClose}>关闭</button>
          </div>
        </div>

        <div className="dc-tabs">
          {FMT_TABS.map(([k, lb]) => (
            <button key={k} className={'dc-tab' + (tab === k ? ' on' : '')} onClick={() => setTab(k)}>{lb}</button>
          ))}
          <span className="dc-grow" />
          {audit && <span className={'dc-pill ' + (audit.errors ? 'bad' : audit.warnings ? 'warn' : 'ok')}>
            {audit.errors ? `体检：${audit.errors} 项错误` : audit.warnings ? `体检：${audit.warnings} 项提醒` : '体检：全部通过'}
          </span>}
        </div>

        {err && <div className="dc-err">{err}</div>}

        <div className="dc-body">
          {tab === 'audit' && (
            audit ? (
              <>
                <div className="dc-stats">
                  <span className="dc-stat">段落 <b>{audit.total}</b></span>
                  <span className="dc-stat ok">通过 <b>{(audit.rows || []).filter(r => !r.errors && !r.warnings).length}</b></span>
                  <span className="dc-stat warn">提醒 <b>{(audit.rows || []).filter(r => !r.errors && r.warnings).length}</b></span>
                  <span className="dc-stat bad">错误 <b>{(audit.rows || []).filter(r => r.errors).length}</b></span>
                  <span className="dc-stat">总时长 <b>{fmtDur(audit.total_duration)}</b></span>
                  {audit.main_size && <span className="dc-stat">主画幅 <b>{audit.main_size}</b></span>}
                </div>
                <div className="dc-list">
                  {(audit.rows || []).map((r, i) => (
                    <div key={r.shot_id || i} className={'dc-row st-' + tone(r.errors ? 'error' : r.warnings ? 'warn' : 'ok')}>
                      <span className="dc-dot">{r.errors ? '✕' : r.warnings ? '!' : '✓'}</span>
                      <div className="dc-row-main">
                        <div className="dc-row-t"><b>片段 {String(r.idx ?? i + 1).padStart(2, '0')}</b> {r.title || ''}
                          {r.take_number ? <span className="dc-tag">成片 · 第{r.take_number}版</span> : <span className="dc-tag bad">未采用成片</span>}
                          <span className={'dc-tag ' + (r.review === 'accepted' ? 'ok' : r.review === 'rework' ? 'bad' : 'warn')}>
                            {r.review === 'accepted' ? '已通过审核' : r.review === 'rework' ? '需返工' : '待审核'}
                          </span>
                        </div>
                        {r.facts && r.facts.width ? (
                          <div className="dc-row-facts">
                            <span>时长 <b>{fmtDur(r.facts.duration)}</b></span>
                            <span>分辨率 <b>{r.facts.width}×{r.facts.height}</b></span>
                            {r.facts.fps ? <span>帧率 <b>{Number(r.facts.fps).toFixed(2)}</b></span> : null}
                            <span className={r.facts.has_audio ? '' : 'warn'}>音轨 <b>{r.facts.has_audio ? '有' : '无'}</b></span>
                          </div>
                        ) : null}
                        {(r.issues || []).length ? (
                          <div className="dc-issues">
                            {(r.issues || []).map((x, j) => <span key={j} className={'dc-issue ' + (x.level === 'error' ? 'bad' : x.level === 'warn' ? 'warn' : 'info')}>{x.message}</span>)}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  ))}
                  {!(audit.rows || []).length && <div className="dc-empty">本集还没有分镜段，先在短剧工作室解析剧本 / 生成分镜</div>}
                </div>
              </>
            ) : <div className="dc-empty">正在体检…</div>
          )}

          {tab === 'readiness' && (
            ready ? (
              <>
                <div className="dc-prod">
                  <label className="dc-switch" title="开启后：采用某段成片时自动为同集下一段接上本段尾帧（写入资产卡图1 / 关键帧）">
                    <input type="checkbox" checked={!!prod.autoTail} onChange={e => setProdField('autoTail', e.target.checked)} />
                    <span>自动接尾帧</span>
                  </label>
                  <label className="dc-switch" title="人工确认项 G5：角色 / 场景一致性已核对">
                    <input type="checkbox" checked={!!prod.consistency} onChange={e => setProdField('consistency', e.target.checked)} />
                    <span>一致性已确认 <i>G5</i></span>
                  </label>
                  <label className="dc-switch" title="人工确认项 G6：云端出片计费已确认">
                    <input type="checkbox" checked={!!prod.costAck} onChange={e => setProdField('costAck', e.target.checked)} />
                    <span>计费已确认 <i>G6</i></span>
                  </label>
                  <span className="dc-grow" />
                  <button className="btn small" disabled={busy === 'tail'} onClick={() => applyTailAll(false)} title="按顺序为缺少首帧的段自动接上同集上一段已采用成片的尾帧（已有手动首帧的段不覆盖）">{busy === 'tail' ? '处理中…' : '整集自动接尾帧'}</button>
                  <button className="btn small" disabled={busy === 'tail'} onClick={() => applyTailAll(true)} title="强制用上一段尾帧覆盖本段首帧/图1（包括已手动设置的）">强制重接</button>
                </div>
                <div className="dc-stats">
                  <span className="dc-stat">段落 <b>{ready.total}</b></span>
                  <span className="dc-stat ok">可交付 <b>{ready.ready}</b></span>
                  <span className="dc-stat bad">被阻塞 <b>{ready.blocked}</b></span>
                  <span className="dc-stat">已通过门禁 <b>{ready.gate_counts?.ok ?? 0}</b></span>
                  <span className="dc-stat warn">提醒 <b>{ready.gate_counts?.warn ?? 0}</b></span>
                  <span className="dc-stat">人工项 <b>{ready.gate_counts?.manual ?? 0}</b></span>
                </div>
                <div className="dc-list">
                  {(ready.rows || []).map((r, i) => (
                    <div key={r.shot_id || i} className={'dc-gate-row st-' + (r.status === 'blocked' ? 'error' : r.status === 'ready' ? 'ok' : 'warn')}>
                      <div className="dc-gate-head">
                        <b>片段 {String(r.idx ?? i + 1).padStart(2, '0')}</b>
                        <span>{r.title || ''}</span>
                        <span className={'dc-tag ' + (r.status === 'blocked' ? 'bad' : r.status === 'ready' ? 'ok' : 'warn')}>
                          {r.status === 'blocked' ? '有阻塞' : r.status === 'ready' ? '已就绪' : '待补齐'}
                        </span>
                      </div>
                      <div className="dc-gates">
                        {(r.gates || []).map((g, j) => (
                          <span key={g.key || j} className={'dc-gate ' + (GATE_COLORS[g.status] || 'wait')} title={g.name + '：' + (g.note || '')}>
                            <i /> G{j + 1} {g.name}
                            <em>{g.note || LEVEL_TXT[g.status] || ''}</em>
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                  {!(ready.rows || []).length && <div className="dc-empty">本集还没有分镜段</div>}
                </div>
                <div className="dc-note">门禁说明：G1 提示词正文 · G2 帧位/参考图 · G3 时长 · G4 段缝承接 · G5 一致性（人工）· G6 计费确认（人工）· G7 成片校验。准备档只读检查，不产生任何费用。</div>
              </>
            ) : <div className="dc-empty">正在评估开工门禁…</div>
          )}

          {tab === 'timeline' && (
            tl ? (
              <>
                <div className="dc-stats">
                  <span className="dc-stat">段数 <b>{tl.clips.length}</b></span>
                  <span className="dc-stat">总时长 <b>{fmtDur(tl.total_duration)}</b></span>
                  <span className="dc-stat">总帧数 <b>{tl.total_frames}</b></span>
                  <span className="dc-stat">帧率 <b>{tl.fps}</b></span>
                  <span className="dc-stat">画幅 <b>{tl.width}×{tl.height}</b></span>
                </div>
                <div className="dc-list">
                  {tl.clips.map((c, i) => (
                    <div key={c.shot_id || i} className="dc-row tl">
                      <span className="dc-dot tl">{c.index}</span>
                      <div className="dc-row-main">
                        <div className="dc-row-t"><b>片段 {String(c.idx ?? i + 1).padStart(2, '0')}</b> {c.title || ''}
                          <span className="dc-tag">第{c.take_number}版</span>
                          {c.has_audio ? <span className="dc-tag ok">含音轨</span> : <span className="dc-tag warn">无音轨</span>}
                        </div>
                        <div className="dc-row-facts">
                          <span>入点 <b>{fmtStart(c.start_frame, tl.fps)}</b></span>
                          <span>出点 <b>{fmtStart(c.end_frame, tl.fps)}</b></span>
                          <span>时长 <b>{fmtDur(c.duration)}</b></span>
                          <span>帧 <b>{c.frames}</b></span>
                          <span>{c.width}×{c.height}</span>
                        </div>
                      </div>
                    </div>
                  ))}
                  {!tl.clips.length && <div className="dc-empty">还没有可排入时间线的成片：请先为各段采用成片</div>}
                </div>
                {(tl.skipped || []).length ? (
                  <div className="dc-skipped">
                    <b>未排入的段（{tl.skipped.length}）：</b>
                    {tl.skipped.map((s, i) => <span key={i} className="dc-skip">片段 {String(s.idx ?? '').padStart(2, '0')} {s.title || ''} · {s.reason}</span>)}
                  </div>
                ) : null}
              </>
            ) : <div className="dc-empty">正在读取时间线…</div>
          )}

          {tab === 'export' && (
            <>
              <div className="dc-export">
                <div className="dc-exp-card main">
                  <div className="dc-exp-t">完整剪辑包 ZIP</div>
                  <div className="dc-exp-d">包含 timeline.edl、timeline.fcpxml、Premiere.xml、剪映草稿、subtitles.srt、manifest.json 与使用说明；切点按整数帧累加，各工程完全一致。</div>
                  <label className="dc-switch">
                    <input type="checkbox" checked={withMedia} onChange={e => setWithMedia(e.target.checked)} />
                    <span>包含成片文件（media/ 内按 01_标题.mp4 命名；体积较大）</span>
                  </label>
                  <button className="btn primary" disabled={!!busy} onClick={() => doExport('zip')}>{busy === 'exp:zip' ? '打包中…' : '导出完整剪辑包 ZIP'}</button>
                </div>
                <div className="dc-exp-grid">
                  <button className="btn" disabled={!!busy} onClick={() => doExport('premiere')} title="Premiere Pro：文件 → 导入">Premiere XML（.xml）</button>
                  <button className="btn" disabled={!!busy} onClick={() => doExport('fcpxml')} title="达芬奇 / Final Cut Pro：导入时间线 XML">FCPXML 1.9</button>
                  <button className="btn" disabled={!!busy} onClick={() => doExport('edl')} title="通用 CMX3600 EDL 剪辑表">EDL（CMX3600）</button>
                  <button className="btn" disabled={!!busy} onClick={() => doExport('jianying')} title="剪映 / CapCut 草稿（实验格式）">剪映草稿（.zip）</button>
                  <button className="btn" disabled={!!busy} onClick={() => doExport('srt')} title="按成片时间线生成的字幕">字幕 SRT</button>
                </div>
                <div className="dc-note">
                  命中提示：成片来自各段「已采用成片」（第 N 版）；如与审核不一致请先回交付体检核对。本机 /opt/aistudio 的成片路径会写入工程，跨机器剪辑请勾选「包含成片文件」或导出后重新链接媒体。{tl ? ` 当前可导出 ${tl.clips.length} 段 · ${fmtDur(tl.total_duration)} · ${tl.fps}fps。` : ''}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
