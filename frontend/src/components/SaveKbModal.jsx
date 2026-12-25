import React, { useEffect, useState } from 'react'
import { get, post } from '../api.js'
import { toast } from '../ui.js'

/* 对话 → 项目库：把助手回复存入项目库（新建 / 追加 / 替换），支持选项目库、文件夹或已有文档 */
export default function SaveKbModal({ content, title, defaultKbId, onClose, onSaved }) {
  const [kbs, setKbs] = useState([])
  const [kbId, setKbId] = useState('')
  const [folders, setFolders] = useState([])
  const [docs, setDocs] = useState([])
  const [mode, setMode] = useState('new')
  const [name, setName] = useState(((title || '对话整理').replace(/[\\/:*?"<>|]/g, ' ').trim() || '对话整理') + '.md')
  const [folderId, setFolderId] = useState('')
  const [docId, setDocId] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    (async () => {
      try {
        const list = (await get('/api/kb')) || []
        setKbs(list)
        const prefer = list.find(k => k.id === defaultKbId) || list[0]
        if (prefer) setKbId(prefer.id)
      } catch (e) { toast('项目库加载失败') }
    })()
  }, [])

  useEffect(() => {
    if (!kbId) { setFolders([]); setDocs([]); return }
    let alive = true
    ;(async () => {
      try {
        const r = await get('/api/kb/' + encodeURIComponent(kbId) + '/tree')
        if (!alive) return
        setFolders((r && r.folders) || [])
        setDocs((r && r.docs) || [])
      } catch (e) { if (alive) { setFolders([]); setDocs([]) } }
    })()
    setDocId('')
    setFolderId('')
    return () => { alive = false }
  }, [kbId])

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  const curDoc = docs.find(d => d.id === docId) || null
  const canSave = !!kbId && !busy && !!String(content || '').trim() && (mode === 'new' ? !!name.trim() : !!docId)

  const submit = async () => {
    if (!canSave) return
    setBusy(true)
    try {
      const body = { kb_id: kbId, mode, content }
      if (mode === 'new') { body.name = name.trim(); body.folder_id = folderId }
      else { body.doc_id = docId }
      if (mode === 'append') {
        const tm = new Date().toLocaleString('zh-CN', { hour12: false })
        body.note = `> 来自对话补充 · ${tm}`
      }
      const r = await post('/api/chat/save-to-kb', body)
      if (r && r.ok) {
        const verb = mode === 'new' ? '已存入项目库：' : (mode === 'append' ? '已追加到文档：' : '已替换文档：')
        toast(verb + (r.name || '') + (r.synced_script ? '（项目剧本已同步更新）' : ''))
        if (onSaved) onSaved(r)
        onClose()
      } else toast('保存失败')
    } catch (e) { toast('保存失败：' + e.message) }
    finally { setBusy(false) }
  }

  return (
    <>
      <div className="skb-mask" onClick={() => { if (!busy) onClose() }} />
      <div className="skb-box" role="dialog" aria-label="存入项目库">
        <div className="skb-head">
          <span className="skb-title">📚 存入项目库</span>
          <button className="skb-x" title="关闭" onClick={() => { if (!busy) onClose() }}>×</button>
        </div>
        <div className="skb-body">
          <div className="skb-fld">
            <label>目标项目库</label>
            <select className="skb-sel" value={kbId} onChange={e => setKbId(e.target.value)}>
              {!kbs.length && <option value="">还没有项目库，请先去「项目库」创建</option>}
              {kbs.map(k => <option key={k.id} value={k.id}>{k.name}（{k.docs || 0} 个文档）</option>)}
            </select>
          </div>
          <div className="skb-modes">
            <button className={mode === 'new' ? 'on' : ''} onClick={() => setMode('new')}>新建文档</button>
            <button className={mode === 'append' ? 'on' : ''} onClick={() => setMode('append')}>追加到已有文档</button>
            <button className={mode === 'replace' ? 'on' : ''} onClick={() => setMode('replace')}>替换已有文档</button>
          </div>
          {mode === 'new' ? (
            <>
              <div className="skb-fld">
                <label>文件名</label>
                <input className="skb-in" value={name} placeholder="例如：第01集修改稿.md" onChange={e => setName(e.target.value)} />
              </div>
              <div className="skb-fld">
                <label>放入文件夹</label>
                <select className="skb-sel" value={folderId} onChange={e => setFolderId(e.target.value)}>
                  <option value="">根目录</option>
                  {folders.map(f => <option key={f.id} value={f.id}>{f.path}</option>)}
                </select>
              </div>
            </>
          ) : (
            <>
              <div className="skb-fld">
                <label>目标文档（{mode === 'append' ? '追加到末尾' : '用本次内容覆盖'}）</label>
                <select className="skb-sel" value={docId} onChange={e => setDocId(e.target.value)}>
                  <option value="">请选择文档…</option>
                  {docs.map(d => (
                    <option key={d.id} value={d.id}>{(d.folder_path ? d.folder_path + ' / ' : '') + d.name}</option>
                  ))}
                </select>
              </div>
              {mode === 'append' && <div className="skb-hint">会在所选文档末尾追加本次内容，并标注“来自对话补充”的时间来源；原文档不会丢失。</div>}
              {mode === 'replace' && (
                <div className="skb-hint">
                  会用本次内容覆盖所选文档，覆盖前的内容会保存为历史版本（可在项目库预览 → 历史版本里回滚）。
                  {curDoc && curDoc.script_id ? <b> 该文档由项目剧本同步而来，保存后会同步更新项目里的剧本。</b> : null}
                </div>
              )}
            </>
          )}
          <div className="skb-prev">
            <div className="skb-prev-h"><span>将写入的内容</span><span>{String(content || '').length} 字</span></div>
            <pre className="skb-prev-body">{String(content || '').slice(0, 1200)}{String(content || '').length > 1200 ? '\n…' : ''}</pre>
          </div>
        </div>
        <div className="skb-foot">
          <button className="skb-btn ghost" disabled={busy} onClick={onClose}>取消</button>
          <button className="skb-btn pink" disabled={!canSave} onClick={submit}>{busy ? '保存中…' : '存入项目库'}</button>
        </div>
      </div>
    </>
  )
}
