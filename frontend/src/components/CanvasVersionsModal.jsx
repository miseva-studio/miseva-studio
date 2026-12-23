import React, { useEffect, useState } from 'react'
import { cvListSnapshots, cvCreateSnapshot, cvGetSnapshot, cvDeleteSnapshot } from '../canvasStore.js'

const fmt = (t) => {
  if (!t) return '—'
  const d = new Date(t * 1000)
  const p = (v) => String(v).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/* 画布版本快照：保存当前画布 / 列表 / 恢复 / 删除（最多保留 20 个） */
export default function CanvasVersionsModal({ canvasId, nodes, edges, onClose, onRestore }) {
  const [list, setList] = useState([])
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState('')

  const load = async () => {
    try { setList(await cvListSnapshots(canvasId) || []) } catch (e) { setMsg('加载失败：' + (e.message || e)) }
  }
  useEffect(() => { load() }, [canvasId])

  const save = async () => {
    setBusy('save'); setMsg('')
    try {
      await cvCreateSnapshot(canvasId, { nodes, edges })
      await load()
      setMsg('已保存当前画布快照')
    } catch (e) { setMsg('保存失败：' + (e.message || e)) }
    setBusy('')
  }
  const restore = async (s) => {
    setBusy('r' + s.id); setMsg('')
    try {
      const full = await cvGetSnapshot(s.id)
      onRestore(full.nodes || [], full.edges || [])
      onClose()
    } catch (e) { setMsg('恢复失败：' + (e.message || e)); setBusy('') }
  }
  const remove = async (s) => {
    setBusy('d' + s.id); setMsg('')
    try { await cvDeleteSnapshot(s.id); await load() } catch (e) { setMsg('删除失败：' + (e.message || e)) }
    setBusy('')
  }

  return (
    <div className="cxe-mask" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="cxe-editbox cxe-ver-box" onMouseDown={e => e.stopPropagation()}>
        <div className="row-between">
          <div className="cxe-edit-t">🗂 画布版本快照</div>
          <button className="cxe-pv-x" style={{ position: 'static' }} onClick={onClose}>✕</button>
        </div>
        <div className="cxe-edit-hint">把当前画布保存为快照（每个画布最多保留 20 个）；恢复会替换当前节点与连线，可用 Ctrl+Z 撤销。</div>
        <div className="cxe-ver-actions">
          <button className="btn small primary" disabled={busy === 'save'} onClick={save}>{busy === 'save' ? '保存中…' : '＋ 保存当前快照'}</button>
          <span className="hint">当前画布：{nodes.length} 个节点 · {edges.length} 条连线</span>
        </div>
        {msg && <div className="cxe-ver-msg">{msg}</div>}
        <div className="cxe-ver-list">
          {list.map(s => (
            <div className="cxe-ver-row" key={s.id}>
              <div className="cxe-ver-main">
                <b>{s.title || '未命名快照'}</b>
                <span>{fmt(s.created_at)} · {s.nodes_count} 个节点</span>
              </div>
              <button className="btn small" disabled={!!busy} onClick={() => restore(s)}>{busy === 'r' + s.id ? '恢复中…' : '恢复'}</button>
              <button className="btn small danger" disabled={!!busy} onClick={() => remove(s)}>删除</button>
            </div>
          ))}
          {!list.length && <div className="upd-empty">还没有快照，点「保存当前快照」记录一个版本。</div>}
        </div>
      </div>
    </div>
  )
}
