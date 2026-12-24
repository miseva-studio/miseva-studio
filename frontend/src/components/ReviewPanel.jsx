import React, { useEffect, useMemo, useRef, useState } from 'react'
import { get, post } from '../api.js'
import { toast } from '../ui.js'

/* 审片闭环：成片复看 + 逐秒问题标注（画面/字幕/声音）+ 通过/需返工 + 新版待复核 + 对白核对 + 黑帧/静音扫描。 */
const enc = encodeURIComponent
const KIND_LABEL = { visual: '画面', subtitle: '字幕', sound: '声音' }
const MODAL_KINDS = [['visual', '画面'], ['subtitle', '字幕'], ['sound', '声音']]
const fmtT = (t) => {
  const x = Math.max(0, Math.floor(Number(t) || 0))
  return String(Math.floor(x / 60)).padStart(2, '0') + ':' + String(x % 60).padStart(2, '0')
}

export default function ReviewPanel({ shots = [], startIndex = 0, startRework = false, pid = '', pad2, onClose, onChanged }) {
  const list = shots || []
  const [idx, setIdx] = useState(Math.max(0, Math.min(list.length - 1, startIndex || 0)))
  const shot = list[idx] || null
  const sid = (shot && shot.id) || ''
  const [sum, setSum] = useState(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState('')
  const [kind, setKind] = useState('visual')
  const [noteText, setNoteText] = useState('')
  const [curTime, setCurTime] = useState(0)
  const [reworkOpen, setReworkOpen] = useState(!!startRework)
  const [reworkText, setReworkText] = useState('')
  const [dlgOpen, setDlgOpen] = useState(false)
  const [dl, setDl] = useState(null)
  const [dlgBusy, setDlgBusy] = useState(false)
  const [scanBusy, setScanBusy] = useState(false)
  const [scanRes, setScanRes] = useState(null)
  const videoRef = useRef(null)
  const spkFocus = useRef(false)

  const load = async (id) => {
    if (!id) return
    setLoading(true)
    try {
      const r = await get(`/api/shots/${enc(id)}/review`)
      setSum(r || null)
      setScanRes((r && r.scan) || null)
    } catch (e) { setSum(null); toast('读取审片信息失败：' + (e.message || e)) } finally { setLoading(false) }
  }

  useEffect(() => {
    load(sid)
    setNoteText(''); setCurTime(0); setReworkOpen(!!startRework && idx === (startIndex || 0)); setReworkText('')
    setDlgOpen(false); setDl(null); setKind('visual')
    try { if (videoRef.current) videoRef.current.pause() } catch (e) {}
  }, [sid])

  useEffect(() => () => { try { if (videoRef.current) videoRef.current.pause() } catch (e) {} }, [])

  const chosen = (sum && sum.chosen) || null
  const videoUrl = (chosen && chosen.url) || ''
  const notes = (sum && sum.notes) || []
  const state = (sum && sum.state) || 'pending'
  const newPending = !!(sum && sum.new_version_pending)
  const noteCount = notes.length

  const seek = (t) => {
    const v = videoRef.current
    if (!v) return
    try { v.currentTime = Math.max(0, Number(t) || 0); const p = v.play(); if (p && p.catch) p.catch(() => {}) } catch (e) {}
  }

  const addNote = async () => {
    if (!sid || busy) return
    const txt = String(noteText || '').trim()
    if (!txt) { toast('请先写下这个时间点的问题'); return }
    setBusy('note')
    try {
      const r = await post(`/api/shots/${enc(sid)}/review/notes`, { action: 'add', at: curTime, kind, text: txt })
      setSum(s => ({ ...(s || {}), notes: r.notes || [] }))
      setNoteText('')
      toast('已记录问题 · ' + fmtT(curTime) + ' · ' + (KIND_LABEL[kind] || kind))
      if (onChanged) onChanged()
    } catch (e) { toast('记录失败：' + (e.message || e)) } finally { setBusy('') }
  }
  const delNote = async (nid) => {
    if (!sid || busy) return
    setBusy('note')
    try {
      const r = await post(`/api/shots/${enc(sid)}/review/notes`, { action: 'delete', id: nid })
      setSum(s => ({ ...(s || {}), notes: r.notes || [] }))
      if (onChanged) onChanged()
    } catch (e) { toast('删除失败：' + (e.message || e)) } finally { setBusy('') }
  }

  const markSeen = async () => {
    if (!sid || busy) return
    setBusy('seen')
    try {
      const r = await post(`/api/shots/${enc(sid)}/review/seen`, {})
      setSum(r || null)
      toast('已核对当前采用版（' + (r && r.chosen && r.chosen.number ? '第' + r.chosen.number + '版' : '当前版') + '）')
      if (onChanged) onChanged()
    } catch (e) { toast('操作失败：' + (e.message || e)) } finally { setBusy('') }
  }

  const decide = async (d) => {
    if (!sid || busy) return
    if (d === 'rework') {
      if (!reworkOpen) {
        setReworkOpen(true); setReworkText((sum && sum.rework_reason) || '')
        if (!notes.length) toast('请写下要改的问题，或先在上方记录问题标注')
        return
      }
      const reason = String(reworkText || '').trim()
      if (!reason && !notes.length) { toast('请先写下要改的问题'); return }
      setBusy('decide')
      try {
        const r = await post(`/api/shots/${enc(sid)}/review/decision`, { decision: 'rework', reason: reason || notes.map(n => fmtT(n.at) + ' ' + n.text).join('；') })
        setSum(r || null); setReworkOpen(false)
        toast('已退回返工' + (reason ? '（已记录返工原因）' : ''))
        if (onChanged) onChanged()
      } catch (e) { toast('操作失败：' + (e.message || e)) } finally { setBusy('') }
      return
    }
    setBusy('decide')
    try {
      const r = await post(`/api/shots/${enc(sid)}/review/decision`, { decision: d })
      setSum(r || null); setReworkOpen(false)
      toast(d === 'accepted' ? '已通过本段审核' : '已恢复为待审核')
      if (onChanged) onChanged()
      if (d === 'accepted' && idx < list.length - 1) {
        const ni = idx + 1
        setIdx(ni)
        if (reworkOpen) setReworkOpen(false)
      }
    } catch (e) { toast('操作失败：' + (e.message || e)) } finally { setBusy('') }
  }

  /* ---------- 对白核对 ---------- */
  const loadDialogue = async () => {
    if (!sid || dlgBusy) return
    setDlgBusy(true)
    try {
      const r = await get(`/api/shots/${enc(sid)}/dialogue`)
      setDl(r || null); setDlgOpen(true)
    } catch (e) { toast('读取对白失败：' + (e.message || e)) } finally { setDlgBusy(false) }
  }
  const liveLine = (i, patch) => {
    setDl(prev => prev ? { ...prev, lines: (prev.lines || []).map(l => l.idx === i ? { ...l, ...patch } : l) } : prev)
  }
  const saveLine = async (i, patch) => {
    if (!sid) return
    try {
      const r = await post(`/api/shots/${enc(sid)}/dialogue`, { meta: { [String(i)]: patch } })
      setDl(prev => {
        if (!prev) return r
        // 保留正在输入的说话人焦点（避免保存时把未提交的输入覆盖掉）
        const lines = (r.lines || []).map(l => (spkFocus.current && l.idx === i && prev.lines && prev.lines.find(x => x.idx === i)) ? { ...l, speaker: prev.lines.find(x => x.idx === i).speaker } : l)
        return { ...r, lines }
      })
    } catch (e) { toast('保存对白设置失败：' + (e.message || e)) }
  }

  const runScan = async () => {
    if (!sid || scanBusy) return
    setScanBusy(true)
    try {
      const r = await post(`/api/shots/${enc(sid)}/review/scan`, {})
      if (r && r.ok) { setScanRes(r); setSum(s => ({ ...(s || {}), scan: r })); toast('扫描完成：黑画面 ' + ((r.black || []).length) + ' 处 · 近静音 ' + ((r.silence || []).length) + ' 处') }
      else { toast((r && r.error) || '扫描失败') }
    } catch (e) { toast('扫描失败：' + (e.message || e)) } finally { setScanBusy(false) }
  }

  const stateChip = state === 'accepted' ? <span className="rv-chip ok">✓ 已通过</span> : state === 'rework' ? <span className="rv-chip bad">需返工</span> : <span className="rv-chip warn">待审核</span>

  if (!shot) return null

  return (
    <div className="rv-mask" onClick={onClose}>
      <div className="rv-modal" onClick={e => e.stopPropagation()}>
        <div className="rv-head">
          <b>审片 · 片段 {pad2 ? pad2(shot.idx || idx + 1) : (idx + 1)} · {shot.title || '未命名'}</b>
          <span className="rv-meta">{shot.duration || '—'} · {list.length} 段中的第 {idx + 1} 段</span>
          <span style={{ flex: 1 }} />
          <button className="rv-x" onClick={onClose}>×</button>
        </div>

        <div className="rv-body">
          <div className="rv-player">
            {videoUrl ? (
              <video ref={videoRef} src={videoUrl} controls preload="metadata" playsInline
                onTimeUpdate={e => setCurTime(e.currentTarget.currentTime || 0)}
                onLoadedMetadata={e => { try { e.currentTarget.currentTime = 0 } catch (err) {} }} />
            ) : (
              <div className="rv-noplayer">
                <b>本段还没有采用成片</b>
                <span>请先到导演台生成视频并在「选片」里采用一版，再回来审片。</span>
              </div>
            )}
          </div>

          <div className="rv-statusrow">
            {stateChip}
            {chosen ? <span className="rv-chip">{`当前采用 第${chosen.number || '?'}版`}</span> : <span className="rv-chip warn">未采用成片</span>}
            {sum && sum.reviewed_number ? <span className="rv-chip">已核对 第{sum.reviewed_number}版</span> : null}
            {noteCount ? <span className="rv-chip">问题标注 {noteCount}</span> : null}
            {newPending ? <span className="rv-chip bad">新版待复核</span> : null}
            <span style={{ flex: 1 }} />
            {newPending ? <button className="rv-btn primary" disabled={!!busy} onClick={markSeen}>复看并核对当前采用版</button> : null}
            <button className="rv-btn" disabled={!videoUrl} onClick={() => seek(0)}>从头播放</button>
          </div>

          {newPending ? (
            <div className="rv-banner">
              审核通过的是<strong>第 {sum.reviewed_number || '?'} 版</strong>，现在采用成片已换成<strong>第 {chosen.number || '?'} 版</strong>：请先复看新版并「复看并核对当前采用版」，再决定是否仍然通过。
            </div>
          ) : null}
          {state === 'rework' && sum && sum.rework_reason ? (
            <div className="rv-banner bad">返工原因：{sum.rework_reason}</div>
          ) : null}

          {/* 逐秒问题标注 */}
          <div className="rv-sec">
            <div className="rv-sec-h"><b>问题标注</b><span className="rv-hint">播放到问题处暂停，点「在 {fmtT(curTime)} 记问题」；点标注可跳回那一秒。</span></div>
            <div className="rv-noteform">
              <div className="rv-kinds" role="group" aria-label="问题类型">
                {MODAL_KINDS.map(([k, lb]) => <button key={k} className={'rv-kind' + (kind === k ? ' on' : '')} onClick={() => setKind(k)}>{lb}</button>)}
              </div>
              <input className="rv-input" value={noteText} maxLength={200} placeholder="这个时间点的问题（例如：人物左眼穿帮 / 字幕错字 / 口型对不上 / 背景音乐盖住台词）"
                onChange={e => setNoteText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') addNote() }} />
              <button className="rv-btn primary" disabled={busy === 'note' || !String(noteText || '').trim() || !chosen} onClick={addNote}>在 {fmtT(curTime)} 记问题</button>
            </div>
            {notes.length ? (
              <div className="rv-notes">
                {notes.map(n => (
                  <div className="rv-note" key={n.id}>
                    <button className="rv-at" onClick={() => seek(n.at)} title="跳到这一秒播放">{fmtT(n.at)}</button>
                    <span className={'rv-nkind k-' + n.kind}>{KIND_LABEL[n.kind] || n.kind}</span>
                    <span className="rv-ntext">{n.text}</span>
                    <button className="rv-del" disabled={busy === 'note'} onClick={() => delNote(n.id)} title="删除这条标注">删</button>
                  </div>
                ))}
              </div>
            ) : <div className="rv-empty">还没有问题标注</div>}
          </div>

          {/* 对白核对 */}
          <div className="rv-sec">
            <div className="rv-sec-h">
              <b>对白核对</b>
              <span className="rv-hint">核对说话人、声音类别与估算时长；只改核对标记，不改原台词与剧本。</span>
              <span style={{ flex: 1 }} />
              {!dlgOpen ? <button className="rv-btn" disabled={dlgBusy} onClick={loadDialogue}>{dlgBusy ? '读取中…' : '核对对白'}</button>
                : <button className="rv-btn" onClick={() => { setDlgOpen(false) }}>收起</button>}
            </div>
            {dlgOpen && dl && (
              <div className="rv-dlg">
                {!(dl.lines || []).length && <div className="rv-empty">本段没有识别到台词（分镜台词为空，且剧本里没有「说话人：台词」行）</div>}
                {(dl.lines || []).map(ln => (
                  <div className="rv-dlg-row" key={ln.idx}>
                    <input className="rv-dlg-spk" value={ln.speaker || ''} maxLength={24} title="说话人（可改显示名）"
                      onFocus={() => { spkFocus.current = true }} onBlur={e => { spkFocus.current = false; saveLine(ln.idx, { speaker: e.target.value }) }}
                      onChange={e => liveLine(ln.idx, { speaker: e.target.value })} />
                    <select className="rv-dlg-kind" value={ln.kind} onChange={e => saveLine(ln.idx, { kind: e.target.value })} title="声音类别">
                      {(dl.kinds || []).map(k => <option key={k.key} value={k.key}>{k.label}</option>)}
                    </select>
                    <label className="rv-dlg-speak" title="取消勾选表示这句不出声（只作表演/字幕）">
                      <input type="checkbox" checked={!!ln.speak} onChange={e => saveLine(ln.idx, { speak: e.target.checked })} /> 出声
                    </label>
                    <div className="rv-dlg-main">
                      <div className="rv-dlg-txt">{ln.text}</div>
                      <div className="rv-dlg-meta">「{ln.speaker || '未指定'}」· {ln.chars} 字 · 约 {ln.est}s
                        {ln.overflow ? <span className="rv-dlg-warn">　超时长：按本段剩余时长建议精简至 ≤ {ln.suggest_max} 字</span> : null}
                      </div>
                    </div>
                  </div>
                ))}
                {(dl.lines || []).length > 0 && (
                  <div className="rv-dlg-foot">
                    本段时长 {dl.duration || '—'}s · 出声台词估算 <b>{dl.total_est}s</b>
                    {dl.overflow ? <span className="rv-dlg-warn">（超出 {dl.over_by}s，可能导致台词被截短或画面赶）</span> : <span className="rv-dlg-ok">（时长内）</span>}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 黑画面 / 近静音扫描 */}
          <div className="rv-sec">
            <div className="rv-sec-h">
              <b>成片自检</b>
              <span className="rv-hint">扫描当前采用成片的黑画面与近静音（ffmpeg，本机处理，约几秒）。</span>
              <span style={{ flex: 1 }} />
              <button className="rv-btn" disabled={scanBusy || !chosen} onClick={runScan}>{scanBusy ? '扫描中…' : (scanRes ? '重新扫描' : '扫描黑画面 / 近静音')}</button>
            </div>
            {scanRes && (
              <div className="rv-scan">
                {(scanRes.black || []).length ? (scanRes.black || []).map((b, i) => (
                  <div className="rv-scan-row" key={'b' + i}>
                    <span className="rv-scan-tag bad">黑画面</span>
                    <button className="rv-at" onClick={() => seek(b.start)}>{fmtT(b.start)} → {fmtT(b.end)}</button>
                    <span className="rv-hint">持续 {b.duration}s（剧情需要可忽略）</span>
                  </div>
                )) : <div className="rv-scan-ok">✓ 未发现持续 ≥0.4s 的黑画面</div>}
                {(scanRes.silence || []).length ? (scanRes.silence || []).map((b, i) => (
                  <div className="rv-scan-row" key={'s' + i}>
                    <span className="rv-scan-tag warn">近静音</span>
                    <button className="rv-at" onClick={() => seek(b.start)}>{fmtT(b.start)} → {fmtT(b.end)}</button>
                    <span className="rv-hint">约 {b.duration}s（-38dB 以下）</span>
                  </div>
                )) : <div className="rv-scan-ok">✓ 未发现持续 ≥1.2s 的近静音</div>}
              </div>
            )}
          </div>

          {reworkOpen && (
            <div className="rv-reworkbox">
              <div className="rv-sec-h"><b>退回返工</b><span className="rv-hint">写下要改的问题（会显示在段卡片上）；修改后在导演台重新出片再来审。</span></div>
              <textarea className="rv-area" rows={2} value={reworkText} maxLength={300} placeholder="例如：第 3 秒人物左手穿模；第 6 秒字幕错字；结尾镜头要再拉远一点" onChange={e => setReworkText(e.target.value)} />
            </div>
          )}
        </div>

        <div className="rv-foot">
          <button className="rv-btn" disabled={idx <= 0 || !!busy} onClick={() => { setIdx(idx - 1); setReworkOpen(false) }}>← 上一段</button>
          <button className="rv-btn" disabled={idx >= list.length - 1 || !!busy} onClick={() => { setIdx(idx + 1); setReworkOpen(false) }}>下一段 →</button>
          <span style={{ flex: 1 }} />
          {state !== 'pending' ? <button className="rv-btn" disabled={!!busy} onClick={() => decide('pending')} title="撤回通过/返工，恢复为待审核">恢复待审核</button> : null}
          {state !== 'rework' ? <button className="rv-btn danger" disabled={!!busy} onClick={() => decide('rework')}>{reworkOpen ? '确认退回返工' : '需返工'}</button> : null}
          {reworkOpen && state === 'rework' ? <button className="rv-btn" disabled={!!busy} onClick={() => decide('pending')}>取消返工</button> : null}
          <button className="rv-btn primary" disabled={!!busy || !chosen || state === 'accepted'} onClick={() => decide('accepted')} title={!chosen ? '还没有采用成片' : (idx < list.length - 1 ? '通过本段并跳到下一段' : '通过本段')}>
            {idx < list.length - 1 ? '通过并看下一段' : '通过本段'}
          </button>
        </div>
      </div>
    </div>
  )
}
