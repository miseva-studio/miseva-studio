import React, { useEffect, useState } from 'react'
import { get, post, del } from '../api.js'
import { toast, uiConfirm } from '../ui.js'

/* 短剧工作室 · 旧段存档：破坏性段落操作前自动快照，可预览 / 恢复 / 删除 */
export default function SegmentArchives({ cur, pid, reload }) {
  const sid = cur?.id || ''
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState([])
  const [count, setCount] = useState(0)
  const [busy, setBusy] = useState('')
  const [pv, setPv] = useState('')

  const load = async () => {
    if (!sid || !pid) { setItems([]); setCount(0); return }
    try {
      const r = await get(`/api/projects/${encodeURIComponent(pid)}/segment-archives?script_id=${encodeURIComponent(sid)}`)
      const arr = (r && r.items) || []
      setItems(arr); setCount(arr.length)
    } catch (e) {}
  }
  useEffect(() => { load() }, [sid, pid])

  const saveNow = async () => {
    if (busy) return
    setBusy('save')
    try {
      await post(`/api/scripts/${encodeURIComponent(sid)}/segment-archives`, { note: '手动存档' })
      toast('已保存当前段落快照')
      await load()
    } catch (e) { toast('存档失败：' + (e.message || e)) }
    finally { setBusy('') }
  }
  const restore = async (it) => {
    if (busy) return
    const ok = await uiConfirm(`恢复存档「${it.title || '未命名'}」（${it.seg_count} 段）？当前段落、分镜与成片版本会先自动另存一份新存档，再用这份历史内容覆盖。`, '确认恢复')
    if (!ok) return
    setBusy('rst:' + it.id)
    try {
      const r = await post(`/api/segment-archives/${encodeURIComponent(it.id)}/restore`, {})
      toast(`已恢复 ${r.segments} 段、${r.shots} 个分镜`)
      setOpen(false); setPv('')
      if (reload) await reload()
      await load()
    } catch (e) { toast('恢复失败：' + (e.message || e)) }
    finally { setBusy('') }
  }
  const remove = async (it) => {
    if (busy) return
    const ok = await uiConfirm(`删除存档「${it.title || '未命名'}」？删除后不可恢复。`, '确认删除')
    if (!ok) return
    setBusy('del:' + it.id)
    try { await del(`/api/segment-archives/${encodeURIComponent(it.id)}`); toast('已删除存档'); await load() }
    catch (e) { toast('删除失败：' + (e.message || e)) }
    finally { setBusy('') }
  }

  if (!sid) return null
  return (
    <>
      <button className="sbx-btn" onClick={() => { setOpen(true); load() }} title="重新解析/删除/拆分/合并/重新分集前会自动保存旧段落，可在这里预览与恢复">旧段存档{count ? `（${count}）` : ''}</button>
      {open && (
        <div className="scr-notice-mask" onClick={() => setOpen(false)}>
          <div className="scr-notice ab-arch-modal" onClick={e => e.stopPropagation()}>
            <div className="scr-notice-t">旧段存档 · {cur?.title || '未命名'}</div>
            <div className="scr-notice-sub">重新解析剧本、删除/拆分/合并段落、重新分集前会自动保存旧段落快照（每集最多保留 20 份）；恢复会用存档覆盖当前段落，覆盖前当前段落也会先自动另存。</div>
            <div className="ab-arch-bar">
              <button className="sbx-btn" disabled={busy === 'save'} onClick={saveNow}>{busy === 'save' ? '保存中…' : '保存当前快照'}</button>
              <button className="sbx-btn" onClick={load}>刷新存档</button>
              <span className="ab-arch-count">共 {items.length} 份存档</span>
            </div>
            <div className="ab-arch-list">
              {!items.length && <div className="scr-empty">还没有旧段存档。可点「保存当前快照」手动存一份。</div>}
              {items.map(it => (
                <div key={it.id} className="ab-arch-item">
                  <div className="ab-arch-top">
                    <b>{it.title || '未命名'}</b>
                    <span className="ab-arch-badge">{it.action}</span>
                    <span className="ab-arch-meta">{new Date((it.created_at || 0) * 1000).toLocaleString()} · {it.seg_count} 段 · {it.shot_count} 镜{it.take_count ? ` · ${it.take_count} 个成片版本` : ''}</span>
                  </div>
                  {it.note && <div className="ab-arch-note">{it.note}</div>}
                  {pv === it.id && (
                    <div className="ab-arch-pv">
                      {(it.preview || []).map((p, i) => (
                        <div key={i} className="ab-arch-seg"><b>{String(p.idx || (i + 1)).padStart(2, '0')} · {p.title || '未命名'}</b><span>{p.content}</span></div>
                      ))}
                      {(it.seg_count || 0) > (it.preview || []).length && <div className="ab-arch-more">还有 {(it.seg_count || 0) - (it.preview || []).length} 段未预览…</div>}
                    </div>
                  )}
                  <div className="ab-arch-ops">
                    <button className="sbx-btn" onClick={() => setPv(pv === it.id ? '' : it.id)}>{pv === it.id ? '收起预览' : '展开预览'}</button>
                    <button className="sbx-btn primary" disabled={!!busy} onClick={() => restore(it)}>{busy === 'rst:' + it.id ? '恢复中…' : '恢复此存档'}</button>
                    <button className="sbx-btn danger" disabled={!!busy} onClick={() => remove(it)}>删除</button>
                  </div>
                </div>
              ))}
            </div>
            <div className="scr-notice-btns"><button className="sbx-btn" onClick={() => setOpen(false)}>关闭</button></div>
          </div>
        </div>
      )}
    </>
  )
}
