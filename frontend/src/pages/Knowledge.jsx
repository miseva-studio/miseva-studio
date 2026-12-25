import React, { useEffect, useRef, useState } from 'react'
import { get, post, patch, del } from '../api.js'
import { uiPrompt, uiConfirm, toast } from '../ui.js'

const ACCEPT = '.md,.txt,.rst,.html,.htm,.json,.yaml,.yml,.csv,.tsv,.xls,.xlsx,.xlsm,.pdf,.doc,.wps,.docx,.pptx'
const fmtSize = (n) => {
  const v = Number(n) || 0
  if (v < 1024) return v + ' B'
  if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB'
  return (v / 1024 / 1024).toFixed(1) + ' MB'
}
const fmtTime = (ts) => {
  if (!ts) return ''
  const ms = ts < 1e12 ? ts * 1000 : ts
  const d = new Date(ms)
  const p = (x) => String(x).padStart(2, '0')
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}
const extOf = (name) => ((name || '').split('.').pop() || '').toUpperCase()
const srcLabel = (s) => {
  if (s === 'project') return '项目同步'
  if (s === 'chat') return '来自对话'
  if (s === 'chat-append') return '对话追加'
  if (s === 'chat-replace') return '对话替换'
  if (s === 'before-rollback') return '回滚前'
  if (s === 'edit') return '编辑'
  if (s === 'sync') return '同步'
  return s ? '保存' : ''
}

const IcStack = () => <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3l9 5-9 5-9-5 9-5z" /><path d="M3 13l9 5 9-5" /></svg>
const IcFolder = () => <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" /></svg>
const IcDoc = () => <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4" /></svg>
const IcEye = () => <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg>
const IcDl = () => <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 4v11" /><path d="M7 11l5 5 5-5" /><path d="M5 20h14" /></svg>
const IcEdit = () => <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 20h4l10-10-4-4L4 16v4z" /><path d="M13.5 6.5l4 4" /></svg>
const IcRefresh = () => <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 12a8 8 0 1 1-2.3-5.6" /><path d="M20 4v5h-5" /></svg>
const IcTrash = () => <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 7h16" /><path d="M9 7V4h6v3" /><path d="M6 7l1 13h10l1-13" /></svg>

export default function Knowledge() {
  const [bases, setBases] = useState([])
  const [activeId, setActiveId] = useState('')
  const [crumbs, setCrumbs] = useState([])       // [{id,name}]
  const [folders, setFolders] = useState([])
  const [docs, setDocs] = useState([])
  const [view, setView] = useState('card')
  const [menuId, setMenuId] = useState('')
  const [docMenuId, setDocMenuId] = useState('')
  const [drawer, setDrawer] = useState(null)     // {id,name,content,mode} | 新建: {mode:'create',name,ext,content,fmtOpen}
  const [newOpen, setNewOpen] = useState(false)
  const [preview, setPreview] = useState(null)   // {id,name,content}
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [projects, setProjects] = useState([])
  const [linkKb, setLinkKb] = useState(null)
  const [linkPid, setLinkPid] = useState('')
  const [delKb, setDelKb] = useState(null)
  const [delKbName, setDelKbName] = useState('')
  const fileRef = useRef(null)
  const setTimer = useRef(null)
  const enterSet = () => { if (setTimer.current) clearTimeout(setTimer.current) }
  const leaveSet = () => {
    if (setTimer.current) clearTimeout(setTimer.current)
    setTimer.current = setTimeout(() => setSettingsOpen(false), 180)
  }
  const active = bases.find(b => b.id === activeId) || null
  const folderId = crumbs.length ? crumbs[crumbs.length - 1].id : ''

  const kbFromHash = () => {
    try {
      const qs = (location.hash.split('?')[1] || '')
      const m = qs.match(/(?:^|&)kb=([^&]+)/)
      return m ? decodeURIComponent(m[1].replace(/\+/g, ' ')) : ''
    } catch (e) { return '' }
  }
  const loadBases = async (keep) => {
    try {
      const list = await get('/api/kb')
      setBases(list || [])
      const want = keep || kbFromHash()
      const hit = want && (list || []).some(b => b && b.id === want) ? want : ''
      const id = hit || activeId || ((list || [])[0] || {}).id || ''
      setActiveId(id)
      if (!keep) setCrumbs([])
      return id
    } catch (e) { return '' }
  }
  const loadItems = async (kid, fid) => {
    if (!kid) { setFolders([]); setDocs([]); return }
    try {
      const r = await get(`/api/kb/${encodeURIComponent(kid)}/items?folder_id=${encodeURIComponent(fid || '')}`)
      setFolders(r.folders || []); setDocs(r.docs || [])
    } catch (e) { setFolders([]); setDocs([]) }
  }
  const loadProjects = async () => {
    try { setProjects((await get('/api/projects')) || []) } catch (e) { setProjects([]) }
  }
  useEffect(() => { loadBases(); loadProjects() }, [])
  useEffect(() => { if (activeId) { setCrumbs([]); loadItems(activeId, '') } }, [activeId])
  useEffect(() => {
    if (!newOpen) return
    const close = (e) => { if (!(e.target.closest && e.target.closest('.kb-fmt'))) setDrawer(d => (d && d.mode === 'create' && d.fmtOpen ? { ...d, fmtOpen: false } : d)) }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [newOpen])
  useEffect(() => {
    const close = (e) => { if (!(e.target.closest && e.target.closest('.kb-more, .kb-kmenu'))) { setMenuId(''); setDocMenuId('') } }
    if (menuId || docMenuId) document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [menuId, docMenuId])
  useEffect(() => {
    if (!settingsOpen) return
    const close = (e) => { if (!(e.target.closest && e.target.closest('.kb-setting-wrap'))) setSettingsOpen(false) }
    const esc = (e) => { if (e.key === 'Escape') setSettingsOpen(false) }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc) }
  }, [settingsOpen])

  const refresh = async () => { await loadBases(activeId); await loadItems(activeId, folderId) }

  const createKb = async () => {
    const name = ((await uiPrompt('项目库名称', '新项目库')) || '').trim()
    if (!name) return
    try {
      const k = await post('/api/kb', { name })
      await loadBases(k.id)
      setActiveId(k.id); setCrumbs([])
      toast('已创建项目库')
    } catch (e) { toast('创建失败：' + e.message) }
  }
  /* 从聊天页「项目库」下拉空态跳转过来：#/knowledge?new=1 直接弹出创建项目库 */
  useEffect(() => {
    const qs = location.hash.split('?')[1] || ''
    if (/(?:^|&)new=1(?:&|$)/.test(qs)) {
      try { history.replaceState(null, '', '#/knowledge') } catch (e) {}
      setTimeout(() => { createKb() }, 150)
    }
  }, [])
  const renameKb = async (b) => {
    setMenuId('')
    const name = ((await uiPrompt('重命名项目库', b.name || '')) || '').trim()
    if (!name || name === b.name) return
    await patch('/api/kb/' + encodeURIComponent(b.id), { name }); loadBases(activeId)
  }
  const syncProjectKb = async (b) => {
    setMenuId('')
    try {
      await post('/api/projects/' + encodeURIComponent(b.project_id) + '/kb-sync', {})
      toast('已同步项目内容到项目库')
      await loadBases(activeId)
      if (activeId === b.id) await loadItems(activeId, folderId)
    } catch (e) { toast('同步失败：' + e.message) }
  }
  const openLinkKb = (b) => {
    setMenuId('')
    setLinkKb(b)
    setLinkPid((projects[0] || {}).id || '')
    loadProjects()
  }
  const doBindKb = async () => {
    if (!linkKb || !linkPid) return
    setBusy(true)
    try {
      const r = await post('/api/kb/' + encodeURIComponent(linkKb.id) + '/bind', { project_id: linkPid, sync: true })
      toast('已关联项目' + (r && r.project_name ? '「' + r.project_name + '」' : '') + '并同步项目内容')
      const kid0 = linkKb.id
      setLinkKb(null)
      await loadBases(activeId)
      if (activeId === kid0) await loadItems(activeId, folderId)
    } catch (e) { toast('关联失败：' + e.message) }
    finally { setBusy(false) }
  }
  const unbindKb = async (b) => {
    setMenuId('')
    const ok = await uiConfirm(`确定解除项目库「${b.name}」与项目的关联吗？解除后不再自动同步，文档保留在项目库。`, '解除关联')
    if (!ok) return
    try {
      await post('/api/kb/' + encodeURIComponent(b.id) + '/unbind', {})
      toast('已解除项目关联')
      await loadBases(activeId)
    } catch (e) { toast('解除失败：' + e.message) }
  }
  const removeKb = (b) => {
    setMenuId('')
    setDelKb(b)
    setDelKbName('')
  }
  const confirmDelKb = async () => {
    if (!delKb || busy) return
    if (delKbName.trim() !== (delKb.name || '').trim()) return
    setBusy(true)
    let r = null
    try {
      r = await del('/api/kb/' + encodeURIComponent(delKb.id) + '?confirm_name=' + encodeURIComponent(delKb.name))
    } catch (e) { toast('删除失败：' + e.message); setBusy(false); return }
    const killedProj = (r && r.deleted_project_ids) || []
    try {
      if ((localStorage.getItem('aistudio_chat_kb') || '') === delKb.id) localStorage.removeItem('aistudio_chat_kb')
      const curPid = localStorage.getItem('aistudio_pid') || ''
      if (curPid && killedProj.includes(curPid)) localStorage.removeItem('aistudio_pid')
    } catch (e) {}
    const wasName = delKb.name
    const hadProj = !!delKb.project_id
    setDelKb(null)
    let list = []
    try { list = (await get('/api/kb')) || [] } catch (e) { list = [] }
    setBases(list)
    const id = list[0] ? list[0].id : ''
    setActiveId(id)
    setCrumbs([])
    if (id) loadItems(id, '')
    else { setFolders([]); setDocs([]) }
    loadProjects()
    try { window.dispatchEvent(new Event('aistudio:state')) } catch (e) {}
    setBusy(false)
    toast(`已彻底删除项目库「${wasName}」` + (hadProj ? '及关联项目' : ''))
  }

  const enterFolder = (f) => { setCrumbs(c => [...c, { id: f.id, name: f.name }]); loadItems(activeId, f.id) }
  const gotoCrumb = (idx) => {
    if (idx < 0) { setCrumbs([]); loadItems(activeId, ''); return }
    const c = crumbs.slice(0, idx + 1); setCrumbs(c); loadItems(activeId, c[c.length - 1].id)
  }
  const newFolder = async () => {
    if (!activeId) return toast('请先创建项目库')
    const name = ((await uiPrompt('文件夹名称', '新建文件夹')) || '').trim()
    if (!name) return
    await post(`/api/kb/${encodeURIComponent(activeId)}/folders`, { name, parent_id: folderId }); loadItems(activeId, folderId)
  }
  const renameFolder = async (f) => {
    const name = ((await uiPrompt('重命名文件夹', f.name || '')) || '').trim()
    if (!name || name === f.name) return
    await patch('/api/kb/folders/' + encodeURIComponent(f.id), { name }); loadItems(activeId, folderId)
  }
  const removeFolder = async (f) => {
    const ok = await uiConfirm(`确定删除文件夹「${f.name}」吗？其中的文档及历史版本将彻底删除，不可恢复。`, '删除')
    if (!ok) return
    await del('/api/kb/folders/' + encodeURIComponent(f.id)); loadItems(activeId, folderId)
  }
  const newFile = () => {
    if (!activeId) return toast('请先创建项目库')
    setNewOpen(true)
    setDrawer({ mode: 'create', name: '', ext: 'md', content: '', fmtOpen: false })
  }
  const closeDrawer = () => { setNewOpen(false); setDrawer(null) }
  const saveNew = async () => {
    if (!drawer || drawer.mode !== 'create') return
    let name = (drawer.name || '').trim()
    if (!name) return toast('请输入文件名')
    if (!String(drawer.content || '').trim()) return toast('内容为空，不能保存')   // fix-F7
    const ext = drawer.ext === 'txt' ? 'txt' : 'md'
    if (!/\.[a-z0-9]+$/i.test(name)) name += '.' + ext
    try {
      await post(`/api/kb/${encodeURIComponent(activeId)}/docs`, { name, content: drawer.content || '', folder_id: folderId })
      closeDrawer(); await loadItems(activeId, folderId); loadBases(activeId)
      toast('已创建')
    } catch (e) { toast('创建失败：' + e.message) }
  }
  const onPickFiles = async (e) => {
    const files = [...(e.target.files || [])]
    e.target.value = ''
    if (!files.length) return
    if (!activeId) return toast('请先创建项目库')
    setBusy(true)
    for (const f of files) {
      try {
        const data = await new Promise((resolve, reject) => {
          const fr = new FileReader()
          fr.onload = () => resolve(String(fr.result || ''))
          fr.onerror = () => reject(new Error('读取失败'))
          fr.readAsDataURL(f)
        })
        await post(`/api/kb/${encodeURIComponent(activeId)}/docs/upload`, { name: f.name, data, folder_id: folderId })
      } catch (err) { toast(`${f.name} 上传失败：${err.message}`) }
    }
    await loadItems(activeId, folderId); loadBases(activeId)
    setBusy(false)
    toast(`已上传 ${files.length} 个文档`)
  }
  const onDrop = (e) => {
    e.preventDefault()
    const files = [...(e.dataTransfer.files || [])]
    if (files.length) onPickFiles({ target: { files, value: '' } })
  }
  const openDoc = async (d, mode) => {
    try {
      const full = await get('/api/kb/docs/' + encodeURIComponent(d.id))
      if (mode === 'preview') setPreview({ id: full.id, name: full.name, content: full.content || '' })
      else setDrawer({ id: full.id, name: full.name, content: full.content || '', mode })
    } catch (e) { toast('打开失败') }
  }
  const saveDoc = async () => {
    if (!drawer) return
    if (!String(drawer.content || '').trim()) return toast('内容为空，不能保存')   // fix-F7
    try {
      await patch('/api/kb/docs/' + encodeURIComponent(drawer.id), { content: drawer.content, name: drawer.name })
      setDrawer(null); await loadItems(activeId, folderId); loadBases(activeId)
      toast('已保存')
    } catch (e) { toast('保存失败：' + e.message) }
  }
  const reloadPreview = async (docId) => {
    try {
      const full = await get('/api/kb/docs/' + encodeURIComponent(docId))
      setPreview({ id: full.id, name: full.name, content: full.content || '' })
      loadItems(activeId, folderId)
      loadBases(activeId)
    } catch (e) {}
  }
  const reindexDoc = async (d) => {
    await post(`/api/kb/docs/${encodeURIComponent(d.id)}/reindex`, {})
    await loadItems(activeId, folderId)
    toast('已重新索引')
  }
  const removeDoc = async (d) => {
    const ok = await uiConfirm(`确定删除文档「${d.name}」吗？文档及其历史版本将彻底删除，不可恢复。`, '删除')
    if (!ok) return
    await del('/api/kb/docs/' + encodeURIComponent(d.id))
    await loadItems(activeId, folderId); loadBases(activeId)
  }
  const downloadDoc = (d) => {
    const a = document.createElement('a')
    a.href = '/api/kb/docs/' + encodeURIComponent(d.id) + '/download'
    a.download = d.name || 'doc.txt'
    document.body.appendChild(a); a.click(); a.remove()
  }

  const total = docs.length + folders.length
  const docCount = active ? active.docs : 0

  return (
    <div className="kb-page">
      <div className="kb-head">
        <div>
          <h1>项目库</h1>
          <p>上传文档建立索引，在对话中检索引用，也可共享给同实例用户</p>
        </div>
        <div className="kb-setting-wrap" onMouseEnter={enterSet} onMouseLeave={leaveSet}>
          <button className="kb-btn kb-btn-ghost" onClick={() => setSettingsOpen(v => !v)}>⚙ 项目库设置</button>
          {settingsOpen && (
            <div className="kb-settings" onClick={e => e.stopPropagation()}>
              <div className="kb-settings-t">项目库设置</div>
              {active ? (
                <>
                  <div className="kb-settings-row">{active.name}</div>
                  <button className="kb-btn kb-btn-ghost" onClick={() => { setSettingsOpen(false); renameKb(active) }}>重命名项目库</button>
                </>
              ) : <div className="kb-settings-row">还没有项目库</div>}
            </div>
          )}
        </div>
      </div>

      <div className="kb-card">
        <aside className="kb-side">
            <div className="kb-side-head">
              <span>项目库</span>
              <button className="kb-refresh" title="刷新" onClick={refresh}><IcRefresh /></button>
            </div>
            <button className="kb-create" onClick={createKb}>＋ 创建项目库</button>
            <div className="kb-bases">
              {bases.map(b => (
                <div key={b.id} className={'kb-base' + (b.id === activeId ? ' active' : '')} onClick={() => { setActiveId(b.id); setMenuId('') }}>
                  <div className="kb-base-top">
                    <span className="kb-base-ic"><IcStack /></span>
                    <span className="kb-base-name" title={b.name}>{b.name}</span>
                    <button className={'kb-more' + (menuId === b.id ? ' on' : '')} onClick={e => { e.stopPropagation(); setMenuId(menuId === b.id ? '' : b.id) }}>⋯</button>
                  </div>
                  <div className="kb-base-desc">{b.description || '暂无描述'}</div>
                  <div className="kb-base-meta">
                    <span>创建者：{b.creator || '我'}</span>
                    <span>{b.docs || 0} 个文档</span>
                    {b.project_id ? <span className="kb-base-badge kb-badge-proj">项目联动</span> : null}
                  </div>
                  {menuId === b.id && (
                    <div className="kb-kmenu" onClick={e => e.stopPropagation()}>
                      <button onClick={() => renameKb(b)}>重命名</button>
                      {b.project_id ? (
                        <>
                          <button onClick={() => syncProjectKb(b)}>同步项目内容</button>
                          <button onClick={() => unbindKb(b)}>解除项目关联</button>
                        </>
                      ) : (
                        <button onClick={() => openLinkKb(b)}>关联项目…</button>
                      )}
                      <button className="danger" onClick={() => removeKb(b)}>删除</button>
                    </div>
                  )}
                </div>
              ))}
              {!bases.length && <div className="kb-empty-side">还没有项目库<br />点击上方「创建项目库」开始</div>}
            </div>
        </aside>

        <section className="kb-main" onDragOver={e => e.preventDefault()} onDrop={onDrop}>
          <div className="kb-topbar">
            <div className="kb-crumbs">
              <span className="kb-crumb-ic"><IcFolder /></span>
              {active ? (
                <>
                  <a className="kb-crumb" onClick={() => gotoCrumb(-1)}>{active.name}</a>
                  {crumbs.map((c, i) => (
                    <React.Fragment key={c.id}>
                      <span className="kb-sep">/</span>
                      <a className="kb-crumb" onClick={() => gotoCrumb(i)}>{c.name}</a>
                    </React.Fragment>
                  ))}
                </>
              ) : <span className="kb-crumb muted">请选择或创建项目库</span>}
            </div>
            <div className="kb-actions">
              <div className="kb-viewtoggle">
                <button className={view === 'card' ? 'on' : ''} onClick={() => setView('card')}>▦ 卡片</button>
                <button className={view === 'table' ? 'on' : ''} onClick={() => setView('table')}>☰ 表格</button>
              </div>
              <button className="kb-btn kb-btn-ghost" onClick={newFolder}>▢ 新建文件夹</button>
              <button className="kb-btn kb-btn-ghost" onClick={newFile}>▤ 新建文件</button>
              <button className="kb-btn kb-btn-pink" disabled={busy} onClick={() => fileRef.current?.click()}>↑ 上传文档</button>
              <input ref={fileRef} type="file" multiple accept={ACCEPT} style={{ display: 'none' }} onChange={onPickFiles} />
            </div>
          </div>
          <div className="kb-subbar">
            <span>{total} / 100 个文档</span>
            <span className="kb-hint">支持文本（md / txt / rst / html / json / yaml 等）、表格（csv / tsv / xls / xlsx / xlsm）、pdf / doc / wps / docx / pptx，单文件不超过 100 MB。可直接拖到本页上传。</span>
          </div>

          <div className="kb-list">
            {!active && <div className="kb-empty">先创建或选择一个项目库</div>}
            {active && !total && <div className="kb-empty">这个{crumbFolder(crumbs) ? '文件夹' : '项目库'}还是空的，点右上「上传文档」或「新建文件」开始</div>}

            {active && view === 'card' && (
              <div className="kb-grid">
                {folders.map(f => (
                  <div key={f.id} className="kb-item kb-folder" onClick={() => enterFolder(f)}>
                    <span className="kb-item-ic folder"><IcFolder /></span>
                    <div className="kb-item-body">
                      <div className="kb-item-name" title={f.name}>{f.name}</div>
                      <div className="kb-item-sub">文件夹</div>
                    </div>
                    <button className={'kb-more kb-card-more' + (docMenuId === f.id ? ' on' : '')} title="更多操作" onClick={e => { e.stopPropagation(); setDocMenuId(docMenuId === f.id ? '' : f.id) }}>⋯</button>
                    {docMenuId === f.id && (
                      <div className="kb-kmenu kb-card-menu" onClick={e => e.stopPropagation()}>
                        <button onClick={() => { setDocMenuId(''); renameFolder(f) }}>重命名</button>
                        <button className="danger" onClick={() => { setDocMenuId(''); removeFolder(f) }}>删除</button>
                      </div>
                    )}
                  </div>
                ))}
                {docs.map(d => (
                  <div key={d.id} className="kb-item kb-doc" onClick={() => openDoc(d, 'preview')}>
                    <span className="kb-item-ic doc"><IcDoc /></span>
                    <div className="kb-item-body">
                      <div className="kb-item-name" title={d.name}>{d.name}</div>
                      <div className="kb-item-sub">
                        <span className="kb-ext">{extOf(d.name) || '文件'}</span>
                        <span>{fmtSize(d.size)} · {d.chunks} 个分块</span>
                        {d.source ? <span className={'kb-src src-' + (d.source || '')}>{srcLabel(d.source)}</span> : null}
                      </div>
                      <div className="kb-item-foot">
                        <span className="kb-status">{d.status || '就绪'}</span>
                        <span className="kb-time">{fmtTime(d.updated_at || d.created_at)}</span>
                      </div>
                    </div>
                    <button className={'kb-more kb-card-more' + (docMenuId === d.id ? ' on' : '')} title="更多操作" onClick={e => { e.stopPropagation(); setDocMenuId(docMenuId === d.id ? '' : d.id) }}>⋯</button>
                    {docMenuId === d.id && (
                      <div className="kb-kmenu kb-card-menu" onClick={e => e.stopPropagation()}>
                        <button onClick={() => { setDocMenuId(''); openDoc(d, 'preview') }}>预览</button>
                        <button onClick={() => { setDocMenuId(''); downloadDoc(d) }}>下载</button>
                        <button onClick={() => { setDocMenuId(''); openDoc(d, 'edit') }}>编辑</button>
                        <button onClick={() => { setDocMenuId(''); reindexDoc(d) }}>重新索引</button>
                        <button className="danger" onClick={() => { setDocMenuId(''); removeDoc(d) }}>删除</button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {active && view === 'table' && (
              <table className="kb-table">
                <thead><tr><th>名称</th><th>类型</th><th>大小 / 分块</th><th>状态</th><th>更新时间</th><th>操作</th></tr></thead>
                <tbody>
                  {folders.map(f => (
                    <tr key={f.id}>
                      <td><a onClick={() => enterFolder(f)}><span className="kb-tic folder"><IcFolder /></span>{f.name}</a></td>
                      <td>文件夹</td><td>—</td><td>—</td><td>{fmtTime(f.created_at)}</td>
                      <td className="kb-tops" onClick={e => e.stopPropagation()}>
                        <button title="重命名" onClick={() => renameFolder(f)}><IcEdit /></button>
                        <button title="删除" className="danger" onClick={() => removeFolder(f)}><IcTrash /></button>
                      </td>
                    </tr>
                  ))}
                  {docs.map(d => (
                    <tr key={d.id}>
                      <td><span className="kb-tic doc"><IcDoc /></span>{d.name} <span className="kb-ext">{extOf(d.name)}</span>{d.source ? <span className="kb-src">{srcLabel(d.source)}</span> : null}</td>
                      <td>文档</td><td>{fmtSize(d.size)} · {d.chunks} 个分块</td><td><span className="kb-status">{d.status || '就绪'}</span></td>
                      <td>{fmtTime(d.updated_at || d.created_at)}</td>
                      <td className="kb-tops" onClick={e => e.stopPropagation()}>
                        <button title="预览" onClick={() => openDoc(d, 'preview')}><IcEye /></button>
                        <button title="下载" onClick={() => downloadDoc(d)}><IcDl /></button>
                        <button title="编辑" onClick={() => openDoc(d, 'edit')}><IcEdit /></button>
                        <button title="重新索引" onClick={() => reindexDoc(d)}><IcRefresh /></button>
                        <button title="删除" className="danger" onClick={() => removeDoc(d)}><IcTrash /></button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      </div>

      {preview && <PreviewModal doc={preview} onClose={() => setPreview(null)} onDownload={() => downloadDoc(preview)} onReload={reloadPreview} />}

      {linkKb && (
        <>
          <div className="kb-mask" onClick={() => { if (!busy) setLinkKb(null) }} />
          <div className="kb-link-box" role="dialog" aria-label="关联项目">
            <div className="kb-link-h"><span>关联项目库「{linkKb.name}」到项目</span><button className="kb-link-x" onClick={() => { if (!busy) setLinkKb(null) }}>×</button></div>
            <div className="kb-link-body">
              {projects.length ? (
                <>
                  <select className="kb-link-sel" value={linkPid} onChange={e => setLinkPid(e.target.value)}>
                    {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                  <div className="kb-link-tip">关联后：项目 ↔ 项目库恢复自动同步，并立即把项目现有剧本 / 分镜 / 素材同步进本项目库；一个项目只能关联一个项目库。</div>
                </>
              ) : <div className="kb-link-tip">还没有项目，请先去「项目」新建。</div>}
            </div>
            <div className="kb-link-foot">
              <button className="kb-link-cancel" disabled={busy} onClick={() => setLinkKb(null)}>取消</button>
              <button className="kb-link-ok" disabled={busy || !linkPid} onClick={doBindKb}>{busy ? '关联中…' : '关联并同步'}</button>
            </div>
          </div>
        </>
      )}

      {delKb && (
        <div className="delproj-mask" onClick={() => { if (!busy) setDelKb(null) }}>
          <div className="delproj-modal" onClick={e => e.stopPropagation()}>
            <div className="delproj-title">删除项目库</div>
            <div className="delproj-desc">
              即将彻底删除项目库「<b>{delKb.name}</b>」：文件夹、文档及历史版本，以及该项目库的全部会话记录与消息将一并清除
              {delKb.project_id ? <>；同时联动删除关联项目「<b>{(projects.find(p => p.id === delKb.project_id) || {}).name || '关联项目'}</b>」及其剧本 / 分镜 / 素材文件 / 画布 / 任务与会话</> : null}
              。删除后不可恢复，请输入完整项目库名称以确认：
            </div>
            <input className="delproj-input" autoFocus value={delKbName} onChange={e => setDelKbName(e.target.value)} placeholder={delKb.name}
              onKeyDown={e => { if (e.key === 'Enter' && delKbName.trim() === (delKb.name || '').trim()) confirmDelKb() }} />
            <div className="delproj-actions">
              <button className="btn small" disabled={busy} onClick={() => setDelKb(null)}>取消</button>
              <button className="delproj-danger" disabled={busy || delKbName.trim() !== (delKb.name || '').trim()} onClick={confirmDelKb}>{busy ? '删除中…' : '确认删除'}</button>
            </div>
          </div>
        </div>
      )}

      {drawer && drawer.mode === 'create' && (
        <>
          <div className="kb-mask" onClick={closeDrawer} />
          <div className="kb-drawer kb-drawer-new">
            <div className="kb-new-head">
              <span className="kb-drawer-x" onClick={closeDrawer}>×</span>
              <span className="kb-drawer-t kb-new-title">新建文件</span>
            </div>
            <div className="kb-new-body">
              <div className="kb-new-row">
                <div className="kb-new-field grow">
                  <label className="kb-new-label">文件名</label>
                  <input className="kb-new-input" autoFocus placeholder="文件名" value={drawer.name} onChange={e => setDrawer(d => ({ ...d, name: e.target.value }))} />
                </div>
                <div className="kb-new-field kb-fmt">
                  <label className="kb-new-label">格式</label>
                  <button type="button" className={'kb-new-select' + (drawer.fmtOpen ? ' open' : '')} onClick={() => setDrawer(d => ({ ...d, fmtOpen: !d.fmtOpen }))}>
                    <span>{drawer.ext === 'txt' ? 'Text (.txt)' : 'Markdown (.md)'}</span>
                    <span className="kb-new-caret">⌄</span>
                  </button>
                  {drawer.fmtOpen && (
                    <div className="kb-new-opts">
                      <button type="button" className={drawer.ext === 'md' ? 'on' : ''} onClick={() => setDrawer(d => ({ ...d, ext: 'md', fmtOpen: false }))}>Markdown (.md)</button>
                      <button type="button" className={drawer.ext === 'txt' ? 'on' : ''} onClick={() => setDrawer(d => ({ ...d, ext: 'txt', fmtOpen: false }))}>Text (.txt)</button>
                    </div>
                  )}
                </div>
              </div>
              <div className="kb-new-editor">
                <div className="kb-new-editor-bar">内容</div>
                <textarea className="kb-new-textarea" placeholder="在此编写文档内容..." value={drawer.content} onChange={e => setDrawer(d => ({ ...d, content: e.target.value }))} />
              </div>
            </div>
            <div className="kb-drawer-foot">
              <button className="kb-btn kb-btn-ghost" onClick={closeDrawer}>取消</button>
              <button className="kb-btn kb-btn-pink" onClick={saveNew}>保存</button>
            </div>
          </div>
        </>
      )}

      {drawer && drawer.mode !== 'create' && (
        <>
          <div className="kb-mask" onClick={() => setDrawer(null)} />
          <div className="kb-drawer">
            <div className="kb-drawer-head">
              <span className="kb-drawer-x" onClick={() => setDrawer(null)}>×</span>
              <div>
                <div className="kb-drawer-t">{drawer.mode === 'preview' ? '预览' : '编辑'}</div>
                <div className="kb-drawer-name">{drawer.name}</div>
              </div>
            </div>
            <div className="kb-drawer-body">
              <div className="kb-drawer-bar">
                <span>内容</span>
                <div className="kb-drawer-modes">
                  <button className={drawer.mode === 'edit' ? 'on' : ''} onClick={() => setDrawer(d => ({ ...d, mode: 'edit' }))}>✎ 编辑</button>
                  <button className={drawer.mode === 'preview' ? 'on' : ''} onClick={() => { const d = { ...drawer }; setDrawer(null); setPreview(d) }}>◉ 预览</button>
                </div>
              </div>
              {drawer.mode === 'edit'
                ? <textarea className="kb-drawer-edit" value={drawer.content} onChange={e => setDrawer(d => ({ ...d, content: e.target.value }))} placeholder="在这里输入文档内容…" />
                : <div className="kb-drawer-preview">{drawer.content || <span className="muted">（空文档）</span>}</div>}
            </div>
            <div className="kb-drawer-foot">
              <button className="kb-btn kb-btn-ghost" onClick={() => setDrawer(null)}>取消</button>
              <button className="kb-btn kb-btn-pink" onClick={saveDoc}>保存</button>
            </div>
          </div>
        </>
      )}
    </div>
  )
}

function crumbFolder(crumbs) { return crumbs.length > 0 }

/* 预览弹框（区别于编辑抽屉）：左标题大纲 + 右正文，支持原文/切片、翻页、全屏、下载 */
function PreviewModal({ doc, onClose, onDownload, onReload }) {
  const [tab, setTab] = useState('raw')
  const [page, setPage] = useState(0)
  const [full, setFull] = useState(false)
  const [q, setQ] = useState('')
  const [activeHead, setActiveHead] = useState(0)
  const [hist, setHist] = useState(false)
  const [vers, setVers] = useState([])
  const [histBusy, setHistBusy] = useState(false)
  const [verView, setVerView] = useState(null)
  const mainRef = useRef(null)
  const lines = String(doc.content || '').replace(/\r/g, '').split('\n')
  const heads = []
  const parsed = lines.map((ln, i) => {
    const t = ln.trim()
    const m = t.match(/^(#{1,4})\s*(.+)$/)
    if (m) { heads.push({ line: i, text: m[2].trim() }); return { type: 'h', level: m[1].length, text: m[2].trim(), h: heads.length - 1 } }
    if (/^第[0-9一二三四五六七八九十百千]+[集章回节]/.test(t)) { heads.push({ line: i, text: t }); return { type: 'h', level: 2, text: t, h: heads.length - 1 } }
    if (!t) return { type: 'gap' }
    return { type: 'p', text: ln }
  })
  // 按标题切段：原文模式一次只渲染当前选中的那一段，不整篇加载
  const sections = (() => {
    const out = []
    let cur = { head: -1, start: 0, end: parsed.length }
    parsed.forEach((p, i) => {
      if (p.type === 'h') {
        cur.end = i
        if (i > cur.start || cur.head >= 0) out.push(cur)
        cur = { head: p.h, start: i, end: parsed.length }
      }
    })
    out.push(cur)
    return out.filter(s => s.end > s.start)
  })()
  const pages = (() => {
    const out = []
    let cur = []
    let size = 0
    parsed.forEach((p, i) => {
      if (p.type === 'h') {
        if (cur.length) out.push(cur)
        cur = [i]
        size = (p.text || '').length
        return
      }
      cur.push(i)
      size += (p.text || '').length
      if (size > 1500) { out.push(cur); cur = []; size = 0 }
    })
    if (cur.length) out.push(cur)
    return out
  })()
  useEffect(() => {
    const h = (e) => {
      if (e.key !== 'Escape') return
      if (verView) { setVerView(null); return }
      if (hist) { setHist(false); return }
      onClose()
    }
    document.addEventListener('keydown', h)
    return () => document.removeEventListener('keydown', h)
  }, [onClose, hist, verView])
  const curPage = Math.min(page, Math.max(0, pages.length - 1))
  const curHead = heads.length ? Math.min(Math.max(activeHead, 0), heads.length - 1) : -1
  const curSec = curHead >= 0
    ? (sections.find(s => s.head === curHead) || null)
    : { head: -1, start: 0, end: parsed.length }
  const showLines = tab === 'raw'
    ? (curSec ? parsed.slice(curSec.start, curSec.end).map((_, k) => curSec.start + k) : [])
    : (pages[curPage] || [])
  const shownHeads = heads
    .map((h, idx) => ({ h, idx }))
    .filter(({ h }) => !q.trim() || h.text.toLowerCase().includes(q.trim().toLowerCase()))
  const headPage = (idx) => {
    const line = heads[idx] && heads[idx].line
    if (line == null) return -1
    return pages.findIndex(pg => pg.some(i => i === line))
  }
  const goPage = (n) => {
    const next = Math.min(Math.max(0, n), Math.max(0, pages.length - 1))
    setPage(next)
    const list = pages[next] || []
    const first = list.find(i => parsed[i].type === 'h')
    if (first != null) setActiveHead(parsed[first].h)
  }
  const switchTab = (t) => {
    setTab(t)
    if (t === 'slice') {
      const pi = headPage(curHead)
      setPage(pi >= 0 ? pi : 0)
    } else if (mainRef.current) {
      mainRef.current.scrollTop = 0
    }
  }
  const jumpHead = (idx) => {
    if (tab === 'raw') {
      setActiveHead(idx)
      if (mainRef.current) mainRef.current.scrollTop = 0
    } else {
      setActiveHead(idx)
      const pi = headPage(idx)
      if (pi >= 0) setPage(pi)
    }
  }
  const loadVers = async () => {
    try { setVers((await get('/api/kb/docs/' + encodeURIComponent(doc.id) + '/versions')) || []) }
    catch (e) { setVers([]) }
  }
  const openHist = async () => {
    if (hist) { setHist(false); setVerView(null); return }
    setHist(true); setVerView(null); setHistBusy(true)
    await loadVers()
    setHistBusy(false)
  }
  const viewVer = async (v) => {
    try { setVerView(await get('/api/kb/docs/' + encodeURIComponent(doc.id) + '/versions/' + encodeURIComponent(v.id))) }
    catch (e) { toast('版本加载失败') }
  }
  const rollbackTo = async (v) => {
    const ok = await uiConfirm(`确定把文档恢复到 ${fmtTime(v.created_at)} 的版本吗？当前内容会先保存为新的历史版本，可再次回滚。`, '恢复此版本')
    if (!ok) return
    setHistBusy(true)
    try {
      const r = await post('/api/kb/docs/' + encodeURIComponent(doc.id) + '/rollback', { version_id: v.id })
      toast('已恢复到该版本' + (r && r.synced_script ? '，项目剧本已同步更新' : ''))
      setVerView(null)
      if (onReload) await onReload(doc.id)
      await loadVers()
    } catch (e) { toast('回滚失败：' + e.message) }
    finally { setHistBusy(false) }
  }
  return (
    <>
      <div className="kb-pv-mask" onClick={onClose} />
      <div className={'kb-pv-box' + (full ? ' full' : '')}>
        <div className="kb-pv-head">
          <div className="kb-pv-name" title={doc.name}>{doc.name}</div>
          <div className="kb-pv-tools">
            <div className="kb-pv-seg">
              <button className={tab === 'raw' ? 'on' : ''} onClick={() => switchTab('raw')}>原文</button>
              <button className={tab === 'slice' ? 'on' : ''} onClick={() => switchTab('slice')}>切片</button>
            </div>
            {tab === 'slice' && pages.length > 1 && (
              <div className="kb-pv-page">
                <button title="上一页" disabled={curPage <= 0} onClick={() => goPage(curPage - 1)}>‹</button>
                <span>{curPage + 1} / {pages.length}</span>
                <button title="下一页" disabled={curPage >= pages.length - 1} onClick={() => goPage(curPage + 1)}>›</button>
              </div>
            )}
            <button className={'kb-pv-icon kb-pv-histbtn' + (hist ? ' on' : '')} title="历史版本（可回滚）" onClick={openHist}>历史</button>
            <button className="kb-pv-icon" title={full ? '退出全屏' : '全屏预览'} onClick={() => setFull(v => !v)}>⤢</button>
            <button className="kb-pv-icon" title="关闭" onClick={onClose}>×</button>
          </div>
        </div>
        <div className="kb-pv-body">
          <aside className="kb-pv-side">
            <div className="kb-pv-side-h">☰ 共 {heads.length} 个标题</div>
            <div className="kb-pv-side-search"><input placeholder="搜索标题…" value={q} onChange={e => setQ(e.target.value)} /></div>
            <div className="kb-pv-olist">
              {shownHeads.map(({ h, idx }) => (
                <div key={idx} className={'kb-pv-oi' + (idx === curHead ? ' on' : '')} title={h.text} onClick={() => jumpHead(idx)}>{h.text}</div>
              ))}
              {!heads.length && <div className="kb-pv-onone">无标题大纲</div>}
              {heads.length > 0 && !shownHeads.length && <div className="kb-pv-onone">无匹配标题</div>}
            </div>
          </aside>
          <div className="kb-pv-main" ref={mainRef}>
            {showLines.map(i => {
              const p = parsed[i]
              if (p.type === 'gap') return <div key={i} className="kb-pv-gap" />
              if (p.type === 'h') return <div key={i} data-h={i} className={'kb-pv-h lv' + Math.min(3, p.level)}>{p.text}</div>
              return <div key={i} className="kb-pv-p">{p.text}</div>
            })}
            {!doc.content && <div className="kb-pv-empty">（空文档）</div>}
          </div>
          {hist && (
            <aside className="kb-hist">
              <div className="kb-hist-head">
                <span>历史版本</span>
                <button className="kb-hist-x" title="关闭历史" onClick={() => { setHist(false); setVerView(null) }}>×</button>
              </div>
              {verView ? (
                <div className="kb-hist-vwrap">
                  <div className="kb-hist-vmeta">
                    <span>{fmtTime(verView.created_at)} · {fmtSize(new Blob([verView.content || '']).size)}</span>
                    <button className="kb-hist-link" onClick={() => setVerView(null)}>返回列表</button>
                  </div>
                  <pre className="kb-hist-content">{verView.content || '（空）'}</pre>
                </div>
              ) : (
                <div className="kb-hist-list">
                  {histBusy && <div className="kb-hist-empty">加载中…</div>}
                  {!histBusy && !vers.length && <div className="kb-hist-empty">暂无历史版本。文档内容在编辑、对话写入、自动同步或回滚前会自动保存旧版本（每个文档最多保留 20 条）。</div>}
                  {vers.map(v => (
                    <div key={v.id} className="kb-hist-item">
                      <div className="kb-hist-t">{fmtTime(v.created_at)}</div>
                      <div className="kb-hist-sub">{srcLabel(v.source) || '保存'} · {fmtSize(v.size)}</div>
                      <div className="kb-hist-pv">{v.preview || '（空）'}</div>
                      <div className="kb-hist-ops">
                        <button onClick={() => viewVer(v)}>查看</button>
                        <button className="pink" disabled={histBusy} onClick={() => rollbackTo(v)}>恢复此版本</button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </aside>
          )}
        </div>
        <div className="kb-pv-foot">
          <button className="kb-pv-dl" onClick={onDownload}><IcDl /> 下载</button>
        </div>
      </div>
    </>
  )
}
