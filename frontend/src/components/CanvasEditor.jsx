import React, { useEffect, useRef, useState } from 'react'
import { Arrow, OUTPAINT_ASPECTS } from '../canvasConstants.jsx'
import { get, post, streamChat } from '../api.js'
import { cvRename } from '../canvasStore.js'
import CanvasMaskModal from './CanvasMaskModal.jsx'
import CanvasVersionsModal from './CanvasVersionsModal.jsx'
import CanvasCompareModal from './CanvasCompareModal.jsx'
import CanvasGenPanel from './CanvasGenPanel.jsx'
import CanvasCinemaModal from './CanvasCinemaModal.jsx'
import CanvasCropModal from './CanvasCropModal.jsx'
import CanvasSubjectModal from './CanvasSubjectModal.jsx'
import { TOOL_PRESETS, MARKETING_PRESETS } from '../hooks/useCanvasGen.js'
import { PRESET_LIST, MORE_TOOLS } from '../canvasTools.js'

export default function CanvasEditor(P) {
  const {
    Arrow: ArrowIcon, CTX_NODES, SEC_TOOLS, STARTERS, TOOLS, active, addAllShotsToCanvas, addNode, addScriptToCanvas,
    addShotToCanvas, alignSel, canvases, clearJob, cloneNode, ctx, ctxAdd, ctxSub, delNode, deleteSelected, distributeSel,
    downloadNode, draft, duplicateSelected, edges, editFor, editPrompt, fitView, flashTip, genBusy, histRef, impAssets,
    impOpen, impScripts, impShots, impTab, jobs, layerSelected, marquee, nodeSize, nodes, onNodeMouseDown, onStageCtx,
    onStageDblClick, onStageMouseDown, onUploadNode, opAspect, opFor, opPrompt, openAssetPick, openEdit, openImport,
    openOpDialog, pan, pasteClip, pid, pendingPosRef, pickAssets, pickOpen, pickPosRef, pickSubjectNode, preview, redo,
    resetView, runEdit, runFromNode, runMediaGen, runOp, runOpDialog, runScriptGen, runShotGen, saveCanvases, sel, selNode,
    selectAll, setActive, setCtx, setCtxSub, setEdges, setEditFor, setEditPrompt, setImpOpen, setImpTab, setNodes, setOpAspect,
    setOpFor, setOpPrompt, setPickOpen, setPreview, setSel, setSelNode, setShowGrid, showGrid, stageRef, startFrom, startLink, toast,
    toolAction, undo, uploadRef, zoom, zoomBy, zoomShow, compareOpen, setCompareOpen, versionsOpen, setVersionsOpen, maskFor,
    setMaskFor, restoreSnapshot, exportCanvasJSON, importCanvasJSON, runConcat, gen, setGen, activateTool, generate, closeGen, addMenu, setAddMenu, addConnectedNode, gridSplit, multiSize, nodeCtx, setNodeCtx, startConnect, dragging,
  } = P
  const A = ArrowIcon || Arrow
  const selNodeObj = nodes.find(n => n.id === selNode)
  /* 画布编辑页固定主题：不随主菜单配色切换 */
  useEffect(() => {
    document.body.classList.add('cvs-fixed-theme')
    return () => { document.body.classList.remove('cvs-fixed-theme') }
  }, [])
  const [menu, setMenu] = useState('')          // 节点工具条下拉：preset | more | marketing
  const [topMore, setTopMore] = useState(false) // 顶部 ⋯ 菜单
  const [moreMenu, setMoreMenu] = useState(false) // 左侧「更多」菜单
  const [aiOpen, setAiOpen] = useState(false)
  const [aiMsgs, setAiMsgs] = useState([])
  const [aiInput, setAiInput] = useState('')
  const [aiBusy, setAiBusy] = useState(false)
  const aiEndRef = useRef(null)
  useEffect(() => { if (aiEndRef.current) aiEndRef.current.scrollIntoView({ block: 'end' }) }, [aiMsgs])
  const sendAi = async () => {
    const text = aiInput.trim()
    if (!text || aiBusy) return
    setAiInput('')
    setAiBusy(true)
    setAiMsgs(m => [...m, { role: 'user', content: text }, { role: 'assistant', content: '', _stream: true }])
    try {
      await streamChat({ project_id: pid, content: text }, (ev, d) => {
        if (ev === 'delta') {
          setAiMsgs(m => { const c = [...m]; const last = c[c.length - 1]; c[c.length - 1] = { ...last, content: (last.content || '') + (d.text || '') }; return c })
        } else if (ev === 'error') {
          setAiMsgs(m => { const c = [...m]; const last = c[c.length - 1]; c[c.length - 1] = { ...last, content: (last.content || '') + '\n' + (d.message || '调用失败') }; return c })
        }
      })
    } catch (e) {
      setAiMsgs(m => { const c = [...m]; const last = c[c.length - 1]; c[c.length - 1] = { ...last, content: (last.content || '') + '\n' + (e.message || '发送失败') }; return c })
    }
    setAiMsgs(m => { const c = [...m]; const last = c[c.length - 1]; if (last && last._stream) c[c.length - 1] = { ...last, _stream: false }; return c })
    setAiBusy(false)
  }
  const [hoverId, setHoverId] = useState(null)  // 悬停节点：显示左右 ⊕
  const hoverTimer = useRef(null)
  const keepHover = (id) => { if (hoverTimer.current) { clearTimeout(hoverTimer.current); hoverTimer.current = null } setHoverId(id) }
  const leaveHover = () => { if (hoverTimer.current) clearTimeout(hoverTimer.current); hoverTimer.current = setTimeout(() => { setHoverId(null); hoverTimer.current = null }, 280) }
  const [cinemaFor, setCinemaFor] = useState(null)
  const [cropFor, setCropFor] = useState(null)
  const [nameEdit, setNameEdit] = useState(null) // 双击标题重命名
  const [textEdit, setTextEdit] = useState(null) // 文本节点双击编辑
  const [expandFor, setExpandFor] = useState(null) // 文本节点全屏编辑
  const [subjModal, setSubjModal] = useState(null)  // 主体弹窗：{ mode, node }
  const [subjMenu, setSubjMenu] = useState(null)    // 主体·添加素材二级菜单：{ nodeId, x, y }
  const [subjRename, setSubjRename] = useState(null)
  const [fullscreen, setFullscreen] = useState(false) // 画布全屏（默认关闭，点按钮才全屏）
  const downloadText = (n) => {
    try {
      const blob = new Blob([n.text || ''], { type: 'text/plain;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a'); a.href = url; a.download = (n.name || 'text') + '.txt'; a.click()
      setTimeout(() => URL.revokeObjectURL(url), 800)
    } catch (e) { flashTip('下载失败：' + e.message) }
  }
  /* ---------- 主体节点：导入主体 / 生成新角色 / 添加素材 ---------- */
  const subjectList = () => {
    let arr = []
    try { arr = JSON.parse(localStorage.getItem('aistudio_subjects') || '[]') } catch (e) {}
    const list = (Array.isArray(arr) ? arr : []).filter(s => s && (s.thumb || s.name)).map((s, i) => ({ id: s.id || ('ls' + i), name: s.name || '主体', thumb: s.thumb || '', desc: s.desc || '', kind: s.kind || '角色' }))
    const imgs = nodes.filter(n => n.type === 'image' && n.url).map(n => ({ id: n.id, name: n.name || '画布图片', thumb: n.url, desc: '', kind: '其他' }))
    return [...list, ...imgs]
  }
  const applySubjectPick = (it) => {
    const n = subjModal && subjModal.node
    setSubjModal(null); setSubjMenu(null)
    if (!n || !it) return
    setNodes(ns => ns.map(x => x.id === n.id ? { ...x, name: it.name || x.name, thumb: it.thumb || x.thumb, desc: it.desc || x.desc, subjectId: it.id } : x))
    flashTip('已设置主体素材' + (it.name ? '：' + it.name : ''))
  }
  const generateSubjectChar = async (prompt, ref) => {
    const n = subjModal && subjModal.node
    if (!n) return
    const body = { project_id: pid, prompt: prompt || '角色设定图：全身正面，统一光照，纯色干净背景，高清细节' }
    if (ref) body.images = [ref]
    body.aspect = '1:1'; body.mp = 1
    const r = await post('/api/images/generate', body)
    const tid = r.task_id
    let url = ''
    for (let i = 0; i < 200; i++) {
      await new Promise(ok => setTimeout(ok, 1500))
      try {
        const ts = await get('/api/tasks')
        const tk = (ts || []).find(x => x.id === tid)
        if (!tk) continue
        if (tk.status === 'failed') throw new Error(tk.error || '生成失败')
        if (tk.status === 'done') {
          const res = tk.result || {}
          try {
            const as = await get('/api/assets' + (pid ? '?project_id=' + pid : ''))
            const a = (as || []).find(x => x.id === res.asset_id)
            if (a && a.url) url = a.url
          } catch (e) {}
          if (!url && res.path) url = '/media/' + res.path
          break
        }
      } catch (e) { if (String(e && e.message || '').includes('生成')) throw e }
    }
    if (!url) throw new Error('未获取到生成结果')
    setNodes(ns => ns.map(x => x.id === n.id ? { ...x, thumb: url, url } : x))
    setSubjModal(null)
    flashTip('新角色已生成，已设为该主体素材')
  }
  const uploadSubjectLocal = (n) => {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*'
    inp.onchange = () => {
      const f = inp.files && inp.files[0]; if (!f) return
      const fr = new FileReader()
      fr.onload = async () => {
        const data = String(fr.result || '')
        let url = data
        try { const r = await post('/api/uploads/image', { data, name: f.name }); if (r && r.url) url = r.url } catch (e) {}
        setNodes(ns => ns.map(x => x.id === n.id ? { ...x, thumb: url } : x))
        flashTip('已添加本地素材')
      }
      fr.readAsDataURL(f)
    }
    inp.click()
  }
  /* 主体节点被删除后：Cinema / 裁剪弹层与节点菜单一并关闭 */
  useEffect(() => {
    const has = (id) => (nodes || []).some(n => n.id === id)
    if (cinemaFor && !has(cinemaFor.id)) setCinemaFor(null)
    if (cropFor && !has(cropFor.id)) setCropFor(null)
    if (!selNodeObj) setMenu('')
  }, [nodes, selNodeObj])

  const tagMap = { text: '文本', image: '图片', video: '视频', audio: '音频', subject: '主体', script: '剧本', shot: '分镜' }
  const tagIcon = { text: 'T', image: '▧', video: '▶', audio: '♪', subject: '◎', script: '✎', shot: '▤' }
  const nodeBody = (n) => {
    if (n.type === 'subject') return (
      <div className="cxe-subj">
        <div className="cxe-subj-nrow">
          <span className="cxe-subj-at">@ {n.name || '主体'}</span>
          <button className="cxe-subj-edit" title="重命名主体" onMouseDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); setSubjRename(n.id) }}>✎</button>
        </div>
        {subjRename === n.id && (
          <input className="cxe-subj-ninput" autoFocus value={n.name || ''} placeholder="主体名称"
            onChange={e => setNodes(ns => ns.map(x => x.id === n.id ? { ...x, name: e.target.value } : x))}
            onBlur={() => setSubjRename(null)}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); setSubjRename(null) } }}
            onMouseDown={e => e.stopPropagation()} />
        )}
        <input className="cxe-subj-desc" value={n.desc || ''} placeholder="添加描述…"
          onChange={e => setNodes(ns => ns.map(x => x.id === n.id ? { ...x, desc: e.target.value } : x))}
          onMouseDown={e => e.stopPropagation()} />
        <div className="cxe-subj-panel">
          {n.thumb && <img className="cxe-subj-img" src={n.thumb} alt="" draggable={false} onClick={e => { e.stopPropagation(); setPreview(n.thumb) }} />}
          <div className="cxe-subj-acts">
            <button className="cxe-subj-act" onMouseDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); setSubjModal({ mode: 'gen', node: n }) }}><i>✦</i>生成新角色</button>
            <button className="cxe-subj-act" onMouseDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); setSubjModal({ mode: 'import', node: n }) }}><i>▣</i>导入主体</button>
            <button className="cxe-subj-act" onMouseDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); setSubjMenu({ nodeId: n.id, x: e.clientX, y: e.clientY }) }}><i>＋</i>添加素材</button>
          </div>
        </div>
      </div>
    )
    if (n.type === 'text') {
      if (textEdit === n.id) return (
        <textarea className="cxe-node-text" autoFocus placeholder="输入文本…" value={n.text || ''}
          onMouseDown={e => e.stopPropagation()}
          onChange={e => setNodes(ns => ns.map(x => x.id === n.id ? { ...x, text: e.target.value } : x))}
          onBlur={() => setTextEdit(null)}
          onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); setTextEdit(null) } }} />
      )
      return (
        <div className="cxe-node-textview" onDoubleClick={e => { e.stopPropagation(); setTextEdit(n.id) }}>
          {(n.text || '').trim() ? <span className="txt">{n.text}</span> : <span className="cxe-ph-s">双击编辑文本</span>}
        </div>
      )
    }
    if (n.type === 'image') return n.url ? <img className="cxe-node-img" src={n.url} alt="" draggable={false} /> : (
      <div className="cxe-node-ph cxe-empty-node">
        <svg className="cxe-ph-svg" viewBox="0 0 24 24" width="48" height="48" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="16" rx="3" />
          <circle cx="8.5" cy="9.5" r="1.6" />
          <path d="M4 17.5l5-4.2 3.5 2.6L16 12.5l4 4" />
        </svg>
      </div>
    )
    if (n.type === 'subject') return null
    if (n.type === 'audio') return n.url
      ? <audio className="cxe-node-audio" src={n.url} controls preload="metadata" />
      : <div className="cxe-node-ph">♪ 音频节点<span>连接文本节点后点「生成配乐 / 音效」</span></div>
    if (n.type === 'video') return n.url
      ? <video className="cxe-node-video" src={n.url} controls playsInline preload="metadata" />
      : <div className="cxe-node-ph">▶ 视频节点<span>连接文本 / 图片后点「生成视频」</span></div>
    if (n.type === 'script') return (
      <div className="cxe-node-script">
        <div className="cxe-nsc-t">{n.title || '剧本'}</div>
        <div className="cxe-nsc-x">{n.text || '（空剧本）'}</div>
      </div>
    )
    if (n.type === 'shot') return (
      <div className="cxe-node-shot">
        {n.thumb ? <img src={n.thumb} alt="" draggable={false} /> : <div className="cxe-node-shot-ph">镜头 {String(n.idx || 0).padStart(2, '0')}</div>}
        <div className="cxe-sh-meta">镜头 {String(n.idx || 0).padStart(2, '0')}{n.shotSize ? ' · ' + n.shotSize : ''}{n.scene ? ' · ' + n.scene : ''}</div>
        <div className="cxe-sh-t">{n.title || '未命名镜头'}</div>
        <div className="cxe-sh-d">{n.description || n.prompt || ''}</div>
      </div>
    )
    return <div className="cxe-node-ph">暂未接入的节点类型</div>
  }

  const jobOf = (id) => jobs && jobs[id]
  const stop = (e, fn) => (e) => { e.stopPropagation(); fn() }
  const runMoreTool = (n, v) => {
    if (!v) return
    const t = MORE_TOOLS.find(x => x.k === v)
    if (v === 'angles') activateTool(n, 'angles')
    else if (v === 'layers') activateTool(n, 'layers')
    else if (v === 'erase' || v === 'inpaint') setMaskFor(n)
    else if (v === 'crop') setCropFor(n)
    else if (v === 'grid') gridSplit(n, 3, 3)
    else if (v === 'multi') multiSize(n)
    else if (t && t.p) activateTool(n, 'edit', { prompt: t.p, label: t.label + ' · 智能改图' })
    else if (v === 'video') runMediaGen(n, 'video')
    else if (v === 'music') runMediaGen(n, 'music')
    else if (v === 'sfx') runMediaGen(n, 'sfx')
  }
  const applyCinema = (val) => {
    const n = cinemaFor
    setCinemaFor(null)
    if (!n) return
    setNodes(ns => ns.map(x => x.id === n.id ? { ...x, cinema: val } : x))
    setGen(g => ({ ...g, cinema: val }))
    flashTip('已应用 Cinema Kit 参数，点 ↑ 生成时自动拼入提示词')
  }
  const applyCrop = async (data) => {
    const n = cropFor
    setCropFor(null)
    if (!n) return
    let url = data
    try { const r = await post('/api/uploads/image', { data, name: 'crop.png' }); if (r && r.url) url = r.url } catch (e) {}
    const sz = nodeSize(n)
    const nid = 'n' + Date.now() + Math.floor(Math.random() * 1000)
    setNodes(ns => [...ns, { id: nid, type: 'image', x: Math.round(n.x + sz.w + 72), y: Math.round(n.y), url, name: (n.name || '图片') + ' · 裁剪' }])
    setEdges(es => [...es, { id: 'e_' + n.id + '_' + nid, from: n.id, to: nid }])
    setSelNode(nid)
    flashTip('裁剪完成，已生成新节点')
  }

  return (
    <div className={'page cxe' + (fullscreen ? ' fullscreen' : '')}>
      <input ref={uploadRef} type="file" accept="image/*" multiple style={{ display: 'none' }} onChange={e => { onUploadNode(e.target.files); e.target.value = '' }} />
      <div className="cxe-topi">
        <div className="cxe-topi-l">
          <button className="cxe-topi-back" title="返回画布首页" onClick={() => { setActive(null); if (location.hash !== '#/canvas') location.hash = '#/canvas' }}>←</button>
          <input className="cxe-topi-title" value={active.title}
            onChange={e => {
              const t = e.target.value
              setActive({ ...active, title: t })
              if (active.draft) return
              cvRename(active.id, t)
              saveCanvases(canvases.map(c => c.id === active.id ? { ...c, title: t } : c))
            }} />
          <span className="cxe-topi-meta">{nodes.length} 节点{sel.length > 1 ? ` · 已选 ${sel.length}` : ''} · 已自动保存</span>
        </div>
        <div className="cxe-topi-r">
          <button className="cxe-topi-btn" onClick={openImport} title="从短剧工作室 / 分镜台导入剧本与分镜">导入剧本 / 分镜</button>
          <div className="cxe-topi-more-wrap" onMouseLeave={() => setTopMore(false)}>
            <button className={'cxe-topi-btn icon' + (topMore ? ' on' : '')} title="更多操作" onClick={() => setTopMore(v => !v)}>⋯</button>
            {topMore && (
              <div className="cxe-topi-menu" onMouseDown={e => e.stopPropagation()}>
                <button onClick={() => { setTopMore(false); fitView() }}>适应视图</button>
                <button onClick={() => { setTopMore(false); setVersionsOpen(true) }}>版本快照</button>
                <button onClick={() => { setTopMore(false); setCompareOpen(true) }}>并排对比</button>
                <button onClick={() => {
                  setTopMore(false)
                  const concatJob = jobs && jobs.__concat__
                  if (concatJob && concatJob.state === 'running') return
                  const vids = nodes.filter(n => n.type === 'video' && n.url).sort((a, b) => (a.x - b.x) || (a.y - b.y))
                  const pickedV = vids.filter(n => sel.includes(n.id))
                  const use = pickedV.length >= 2 ? pickedV : vids
                  if (use.length < 2) { flashTip('至少需要 2 个有画面的视频节点（按从左到右顺序拼接）'); return }
                  runConcat(use.map(n => n.url))
                }}>拼接导出视频</button>
                <div className="sep" />
                <button onClick={() => { setTopMore(false); exportCanvasJSON() }}>导出 JSON</button>
                <button onClick={() => { setTopMore(false); importCanvasJSON() }}>导入 JSON</button>
                <button onClick={() => { setTopMore(false); setFullscreen(v => !v) }}>{fullscreen ? '退出全屏' : '全屏画布'}</button>
              </div>
            )}
          </div>
        </div>
      </div>
      <div className={'cxe-stage' + (showGrid ? '' : ' nogrid')} ref={stageRef} onDoubleClick={onStageDblClick} onContextMenu={onStageCtx}
        onMouseDown={onStageMouseDown}>
        <div className="cxe-grid" />
        <div className="cxe-nodes" style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}>
          <svg className="cxe-links" aria-hidden="true">
            {edges.map(e => {
              const fn = nodes.find(n => n.id === e.from), tn = nodes.find(n => n.id === e.to)
              if (!fn || !tn) return null
              const fs = nodeSize(fn), ts = nodeSize(tn)
              const x1 = fn.x + fs.w, y1 = fn.y + fs.h / 2
              const x2 = tn.x, y2 = tn.y + ts.h / 2
              const dx = Math.max(70, Math.abs(x2 - x1) * 0.45)
              const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
              const mx = (x1 + x2) / 2, my = (y1 + y2) / 2
              const hot = sel.includes(e.from) || sel.includes(e.to)
              return (
                <g key={e.id} className={'cxe-linkg' + (hot ? ' active' : '')}>
                  <path className="cxe-link-hit" d={d} />
                  <path className="cxe-link" d={d} />
                  {hot && <path className="cxe-link-flow" d={d} />}
                  <g className="cxe-cutbtn" transform={`translate(${mx}, ${my})`} onMouseDown={ev => ev.stopPropagation()} onClick={(ev) => { ev.stopPropagation(); setEdges(es => es.filter(x => x.id !== e.id)); flashTip('已剪断连线（节点保留）') }}>
                    <circle r="15" />
                    <text textAnchor="middle" dy="4.5">✂</text>
                  </g>
                </g>
              )
            })}
            {draft && (() => {
              const dx = Math.max(46, Math.abs(draft.x2 - draft.x1) * 0.45)
              const d = `M ${draft.x1} ${draft.y1} C ${draft.x1 + dx} ${draft.y1}, ${draft.x2 - dx} ${draft.y2}, ${draft.x2} ${draft.y2}`
              return (
                <g className="cxe-draftg">
                  <path className="cxe-link draft" d={d} />
                  <circle className="cxe-draftdot" cx={draft.x2} cy={draft.y2} r="5" />
                </g>
              )
            })()}
          </svg>
          {nodes.map(n => {
            const selOne = selNode === n.id
            const selected = sel.includes(n.id)
            const isImg = n.type === 'image' && !!n.url
            const job = jobOf(n.id)
            return (
              <React.Fragment key={n.id}>
                <div data-id={n.id} className={'cxe-node cxe-n-' + n.type + (selected ? ' sel' : '') + (sel.length > 1 && selected ? ' msel' : '') + (n.locked ? ' locked' : '')}
                  style={{ left: n.x, top: n.y, background: n.bg || undefined }} onMouseDown={(e) => onNodeMouseDown(e, n)}
                  onMouseEnter={() => keepHover(n.id)} onMouseLeave={leaveHover}
                  onContextMenu={e => { e.preventDefault(); e.stopPropagation() }}>
                  {n.locked && <div className="cxe-lockdot" title="已锁定" />}
                  <div className="cxe-node-head">
                    <span className="cxe-node-tag">{tagIcon[n.type] || '◇'}</span>
                    {nameEdit === n.id ? (
                      <input className="cxe-node-name-in" autoFocus value={n.name || ''} placeholder="输入名称…" title="回车保存，Esc 取消"
                        onFocus={e => e.target.select()}
                        onChange={e => setNodes(ns => ns.map(x => x.id === n.id ? { ...x, name: e.target.value } : x))}
                        onBlur={() => setNameEdit(null)}
                        onKeyDown={e => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); setNameEdit(null) } }}
                        onMouseDown={e => e.stopPropagation()} />
                    ) : (
                      <span className={'cxe-node-name' + (n.name ? '' : ' ph')} title="双击重命名节点"
                        onDoubleClick={e => { e.stopPropagation(); setNameEdit(n.id) }}>{n.name || '未命名'}</span>
                    )}
                    <button className="cxe-node-x" title="删除节点" onClick={stop(null, () => delNode(n.id))}>×</button>
                  </div>
                  {nodeBody(n)}
                  {job && (
                    <div className={'cxe-job ' + job.state} onClick={(e) => { e.stopPropagation(); if (job.state === 'error') clearJob(n.id) }}
                      title={job.error || job.label}>
                      {job.state === 'running'
                        ? <><span className="cxe-spin" /> {job.label} {job.progress ? Math.round(job.progress) + '%' : '…'}</>
                        : <>{job.label}失败：{String(job.error || '').slice(0, 36)} ✕</>}
                    </div>
                  )}
                  <span className="cxe-port in" title="输入端口" />
                  <span className="cxe-port out" title="按住拖到另一个节点，建立连线" onMouseDown={e => startLink(e, n)} />
                </div>
                {selOne && !dragging && !(n.type === 'image' && !n.url) && (
                  <div className="cxe-selbar" style={{ left: n.x + nodeSize(n).w / 2, top: n.y - 104, transform: 'translateX(-50%)' }} onMouseDown={e => e.stopPropagation()}>
                    {isImg ? (
                      <>
                        <button className="cxe-sb main" title="基于这张图按描述修改（下方生成器切为改图模式）" onClick={() => { setMenu(''); activateTool(n, 'edit') }}>✦ 智能改图</button>
                        <button className="cxe-sb" title="21:9 超宽全景扩展" onClick={() => { setMenu(''); activateTool(n, 'panorama') }}>⛰ 全景</button>
                        <button className="cxe-sb" title="按画幅向外扩展并补全场景" onClick={() => { setMenu(''); activateTool(n, 'outpaint') }}>◫ 扩图</button>
                        <button className="cxe-sb" title="4x-UltraSharp 超清放大" onClick={() => { setMenu(''); activateTool(n, 'upscale') }}>⤢ 超清</button>
                        <button className="cxe-sb" title="BiRefNet 抠图去背景" onClick={() => { setMenu(''); activateTool(n, 'cutout') }}>✂ 抠图</button>
                        <div className="cxe-sb-menuwrap" onMouseLeave={() => setMenu('')}>
                          <button className={'cxe-sb' + (menu === 'preset' ? ' on' : '')} onClick={() => setMenu(menu === 'preset' ? '' : 'preset')}>⊞ 预设 ▾</button>
                          {menu === 'preset' && (
                            <div className="cxe-sb-drop">
                              <div className="cxe-sbd-t">预设</div>
                              {PRESET_LIST.map(p => (
                                <button key={p.k} className="cxe-sbd-i" onClick={() => { setMenu(''); activateTool(n, 'edit', { prompt: p.p, label: '预设 · ' + p.label }) }}>
                                  <i>{p.ic}</i><span><b>{p.label}</b><em>{p.p.slice(0, 26)}…</em></span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                        <div className="cxe-sb-menuwrap" onMouseLeave={() => setMenu('')}>
                          <button className={'cxe-sb' + (menu === 'more' || menu === 'marketing' ? ' on' : '')} onClick={() => setMenu(menu === 'more' ? '' : 'more')}>⋯ 更多工具 ▾</button>
                          {menu === 'more' && (
                            <div className="cxe-sb-drop wide">
                              <div className="cxe-sbd-t">更多工具</div>
                              <div className="cxe-sbd-grid">
                                {MORE_TOOLS.map(t => (
                                  <button key={t.k} className="cxe-sbd-more" title={t.desc} onClick={() => { if (t.k === 'marketing') { setMenu('marketing'); return } setMenu(''); runMoreTool(n, t.k) }}>
                                    <i>{t.ic}</i><span><b>{t.label}</b><em>{t.desc}</em></span>
                                  </button>
                                ))}
                              </div>
                              <div className="cxe-sbd-foot">
                                <button onClick={() => { setMenu(''); runMediaGen(n, 'video') }}>🎬 生成视频</button>
                                <button onClick={() => { setMenu(''); runMediaGen(n, 'music') }}>♪ 配乐</button>
                                <button onClick={() => { setMenu(''); runMediaGen(n, 'sfx') }}>🔊 音效</button>
                              </div>
                            </div>
                          )}
                          {menu === 'marketing' && (
                            <div className="cxe-sb-drop">
                              <div className="cxe-sbd-t">营销预设</div>
                              <button className="cxe-sbd-back" onClick={() => setMenu('more')}>← 返回更多工具</button>
                              {MARKETING_PRESETS.map(p => (
                                <button key={p.label} className="cxe-sbd-i" onClick={() => { setMenu(''); activateTool(n, 'edit', { prompt: p.p, label: '营销 · ' + p.label }) }}>
                                  <i>⌂</i><span><b>{p.label}</b><em>{p.p.slice(0, 24)}…</em></span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                        <button className={'cxe-sb' + (n.cinema ? ' on' : '')} title="Cinema Kit：相机（机型/镜头/焦段/光圈）+ 配色 + 风格" onClick={() => { setMenu(''); setCinemaFor(n) }}>🎥 Cinema</button>
                        <span className="cxe-sbsep" />
                        <button className="cxe-sb ic" title="全屏预览" onClick={() => setPreview(n.url)}>⛶</button>
                        <button className="cxe-sb ic" title="下载图片" onClick={() => downloadNode(n)}>⬇</button>
                        <button className="cxe-sb ic" title="复制节点" onClick={() => cloneNode(n)}>⧉</button>
                        <button className="cxe-sb ic" title="并排对比" onClick={() => setCompareOpen(true)}>⇄</button>
                        <button className="cxe-sb ic danger" title="删除节点" onClick={() => delNode(n.id)}>✕</button>
                      </>
                    ) : n.type === 'video' ? (
                      <>
                        {!n.url && <button className="cxe-sb main2" onClick={() => runMediaGen(n, 'video')}>▶ 生成视频</button>}
                        {n.url && <span className="cxe-sb-tag">视频 {n.name || ''}</span>}
                        <button className="cxe-sb ic" title="复制节点" onClick={() => cloneNode(n)}>⧉</button>
                        {n.url && <button className="cxe-sb ic" title="下载" onClick={() => downloadNode(n)}>⬇</button>}
                        <button className="cxe-sb ic danger" title="删除节点" onClick={() => delNode(n.id)}>✕</button>
                      </>
                    ) : n.type === 'audio' ? (
                      <>
                        {!n.url && <button className="cxe-sb main2" onClick={() => runMediaGen(n, 'music')}>♪ 配乐</button>}
                        {!n.url && <button className="cxe-sb" onClick={() => runMediaGen(n, 'sfx')}>🔊 音效</button>}
                        {n.url && <span className="cxe-sb-tag">音频 {n.name || ''}</span>}
                        <button className="cxe-sb ic" title="复制节点" onClick={() => cloneNode(n)}>⧉</button>
                        {n.url && <button className="cxe-sb ic" title="下载" onClick={() => downloadNode(n)}>⬇</button>}
                        <button className="cxe-sb ic danger" title="删除节点" onClick={() => delNode(n.id)}>✕</button>
                      </>
                    ) : n.type === 'text' ? (
                      <>
                        <select className="cxe-sb-sel" value="" title="节点背景色" onChange={e => { const v = e.target.value; setNodes(ns => ns.map(x => x.id === n.id ? { ...x, bg: v || undefined } : x)); e.target.value = '' }}>
                          <option value="">◧ 背景色 ▾</option>
                          <option value="#1f2127">深灰</option>
                          <option value="#232a3f">蓝灰</option>
                          <option value="#23302b">墨绿</option>
                          <option value="#33282a">暖棕</option>
                          <option value="#2c2440">暗紫</option>
                        </select>
                        <button className="cxe-sb ic" title="展开全屏编辑" onClick={() => setExpandFor(n)}>⤢</button>
                        <button className="cxe-sb ic" title="下载文本" onClick={() => downloadText(n)}>⬇</button>
                        <span className="cxe-sbsep" />
                        <button className="cxe-sb main2" title="用这条提示词生成图片（有上游图片则作为参考）" onClick={() => runFromNode(n)}>▶ 生成图片</button>
                        <button className="cxe-sb ic" title="用这条提示词生成视频" onClick={() => runMediaGen(n, 'video')}>🎬</button>
                        <button className="cxe-sb ic" title="生成配乐（ACE-Step 1.5）" onClick={() => runMediaGen(n, 'music')}>♪</button>
                        <button className="cxe-sb ic" title="生成音效 / 环境音（Stable Audio 3）" onClick={() => runMediaGen(n, 'sfx')}>🔊</button>
                        <span className="cxe-sbsep" />
                        <button className="cxe-sb ic danger" title="删除节点" onClick={() => delNode(n.id)}>✕</button>
                      </>
                    ) : (
                      <>
                        <span className="cxe-sb-tag">{tagMap[n.type] || '节点'}节点</span>
                        {n.type === 'script' && <button className="cxe-sb main2" title="调用大模型把剧本拆成分镜，并排入画布" onClick={() => runScriptGen(n)}>✂ 一键生成分镜</button>}
                        {n.type === 'script' && <button className="cxe-sb" title="打开短剧工作室" onClick={() => { location.hash = '#/scripts' }}>↗ 剧本</button>}
                        {n.type === 'shot' && <button className="cxe-sb main2" title="生成该镜头的画面，同步回分镜台，并在画布上生成图片节点" onClick={() => runShotGen(n)}>▶ 生成画面</button>}
                        {n.type === 'shot' && <button className="cxe-sb" title="用镜头首帧生成视频" onClick={() => runMediaGen(n, 'video')}>🎬 视频</button>}
                        {n.type === 'shot' && <button className="cxe-sb" title="打开分镜台" onClick={() => { location.hash = '#/storyboard' }}>↗ 分镜台</button>}
                        <button className="cxe-sb ic" title="复制节点" onClick={() => cloneNode(n)}>⧉</button>
                        <button className="cxe-sb ic danger" title="删除节点" onClick={() => delNode(n.id)}>✕</button>
                      </>
                    )}
                  </div>
                )}
                {(() => {
                  const sz = nodeSize(n)
                  const show = !dragging && (selOne || hoverId === n.id || (draft && draft.fromId === n.id))
                  return (
                    <>
                      <button className={'cxe-addbtn before' + (show ? ' show' : '')} style={{ left: n.x - 48, top: n.y + sz.h / 2 - 16 }}
                        title="单击选节点类型；按住拖出连线到另一个节点，或拖到空白处新建相连节点（上游）"
                        onMouseEnter={() => keepHover(n.id)} onMouseLeave={leaveHover}
                        onMouseDown={e => startConnect(e, n, 'before')}><span>+</span></button>
                      <button className={'cxe-addbtn after' + (show ? ' show' : '')} style={{ left: n.x + sz.w + 12, top: n.y + sz.h / 2 - 16 }}
                        title="单击选节点类型；按住拖出连线到另一个节点，或拖到空白处新建相连节点（下游）"
                        onMouseEnter={() => keepHover(n.id)} onMouseLeave={leaveHover}
                        onMouseDown={e => startConnect(e, n, 'after')}><span>+</span></button>
                    </>
                  )
                })()}
              </React.Fragment>
            )
          })}
          {addMenu && (() => {
            const m = addMenu
            const sn = nodes.find(x => x.id === m.nodeId)
            if (!sn) return null
            const sz = nodeSize(sn)
            const left = m.dropX != null ? (m.side === 'after' ? m.dropX + 14 : m.dropX - 190) : (m.side === 'after' ? sn.x + sz.w + 62 : sn.x - 198 - 62)
            const top = m.dropY != null ? m.dropY - 64 : sn.y + sz.h / 2 - 64
            return (
              <div className={'cxe-addmenu ' + m.side} style={{ left, top }} onMouseDown={e => e.stopPropagation()} onMouseLeave={() => setAddMenu(null)}>
                <div className="cxe-am-t">{m.side === 'before' ? '在上游添加' : '在下游添加'}{m.dropX != null ? '（新建在落点）' : ''}</div>
                {[['image', '▧', '图片'], ['video', '▶', '视频'], ['audio', '♪', '音频'], ['text', 'T', '文本']].map(([k, ic, lb]) => (
                  <button key={k} className="cxe-am-i" onClick={() => addConnectedNode(m.nodeId, m.side, k)}><i>{ic}</i>{lb}</button>
                ))}
              </div>
            )
          })()}
        </div>

          {nodeCtx && (() => {
            const nc = nodeCtx
            const n = nodes.find(x => x.id === nc.nodeId)
            if (!n) return null
            const close = () => setNodeCtx(null)
            const isImg = n.type === 'image' && !!n.url
            const hasUrl = !!n.url
            const item = (ic, label, fn, opt) => (
              <button key={label} className={'cxe-ncm-i' + (opt && opt.danger ? ' danger' : '')} disabled={opt && opt.disabled}
                onClick={() => { close(); fn() }}>
                <i>{ic}</i><span>{label}</span>{opt && opt.kbd && <em>{opt.kbd}</em>}
              </button>
            )
            return (
              <div className="cxe-node-menu" style={{ left: Math.min(nc.sx, window.innerWidth - 236), top: Math.min(nc.sy, window.innerHeight - 460) }}
                onMouseDown={e => e.stopPropagation()} onContextMenu={e => e.preventDefault()}>
                <div className="cxe-ncm-h"><b>{tagMap[n.type] || '节点'}</b><span>{n.name || '未命名'}</span></div>
                {n.type === 'image' && (
                  <>
                    {isImg && item('✦', '智能改图', () => activateTool(n, 'edit'), { kbd: 'AI' })}
                    {item('◎', '在下方生成 / 编辑提示词', () => setSel([n.id]))}
                    <div className="cxe-ncm-sep" />
                  </>
                )}
                {item('⊕', '在左侧添加相连节点', () => setAddMenu({ nodeId: n.id, side: 'before' }))}
                {item('⊕', '在右侧添加相连节点', () => setAddMenu({ nodeId: n.id, side: 'after' }))}
                <div className="cxe-ncm-sep" />
                {item('⧉', '复制节点', () => cloneNode(n), { kbd: 'Ctrl+D' })}
                {hasUrl && item('⛶', '全屏预览', () => setPreview(n.url))}
                {hasUrl && item('↓', '下载', () => downloadNode(n))}
                {n.type === 'image' && item('⇄', '并排对比', () => { setSel([n.id]); setCompareOpen(true) })}
                {item('▤', '版本快照', () => setVersionsOpen(true))}
                {item('⬆', '置顶', () => { setSel([n.id]); layerSelected(true) })}
                {item('⬇', '置底', () => { setSel([n.id]); layerSelected(false) })}
                <div className="cxe-ncm-sep" />
                {item('✕', '删除节点', () => delNode(n.id), { danger: true, kbd: 'Del' })}
              </div>
            )
          })()}

        {marquee && <div className="cxe-marquee" style={{ left: marquee.x1, top: marquee.y1, width: marquee.x2 - marquee.x1, height: marquee.y2 - marquee.y1 }} />}

        {sel.length >= 2 && (
          <div className="cxe-aligntool" onMouseDown={e => e.stopPropagation()}>
            <span className="cxe-at-t">已选 {sel.length} 个</span>
            <button title="左对齐" onClick={() => alignSel('left')}>⇤</button>
            <button title="水平居中" onClick={() => alignSel('hcenter')}>↔</button>
            <button title="右对齐" onClick={() => alignSel('right')}>⇥</button>
            <button title="顶对齐" onClick={() => alignSel('top')}>⤒</button>
            <button title="垂直居中" onClick={() => alignSel('vcenter')}>↕</button>
            <button title="底对齐" onClick={() => alignSel('bottom')}>⤓</button>
            <span className="cxe-at-sep" />
            <button title="水平等距分布（≥3）" onClick={() => distributeSel('h')}>⇹</button>
            <button title="垂直等距分布（≥3）" onClick={() => distributeSel('v')}>⇳</button>
            <span className="cxe-at-sep" />
            <button title="置顶（图层最前）" onClick={() => layerSelected(true)}>◰</button>
            <button title="置底（图层最后）" onClick={() => layerSelected(false)}>◱</button>
            <button title="复制所选 (Ctrl+C)" onClick={() => P.copySelected && P.copySelected()}>⧉</button>
            <button title="副本 (Ctrl+D)" onClick={duplicateSelected}>＋</button>
            <button className="danger" title="删除所选 (Delete)" onClick={deleteSelected}>✕</button>
            <button title="取消选择 (Esc)" onClick={() => P.setSel && P.setSel([])}>取消</button>
          </div>
        )}

        {!nodes.length && (
          <div className="cxe-empty">
            <div className="cxe-hint"><span>双击画布</span><i>✦</i><span>创建节点</span></div>
            <div className="cxe-start">
              {STARTERS.map(s => (
                <div key={s.k} className="cxe-start-card" onClick={() => startFrom(s.k)}>
                  <div className="cxe-start-ic" style={{ background: s.g }}>{s.ic}</div>
                  <div className="cxe-start-t">{s.t}</div>
                  <div className="cxe-start-s">{s.s}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="cxe-rail">
          <div className="cxe-rail-icons">
            {TOOLS.map(t => <button key={t.k} className={'cxe-ric' + ((t.k === 'image' || t.k === 'video' || t.k === 'audio' || t.k === 'text') && selNodeObj && selNodeObj.type === t.k ? ' on' : '') + (t.k === 'inspire' && moreMenu ? ' on' : '')} title={t.label} aria-label={t.label} onClick={() => { if (t.k === 'inspire') { setMoreMenu(v => !v); return } if (t.k === 'timeline' || t.k === '3d') { flashTip('该功能暂不可用'); return } toolAction(t.k) }}>{t.ic}</button>)}
            <div className="cxe-rail-sp" />
            {SEC_TOOLS.map(t => <button key={t.k} className="cxe-ric" title={t.label} aria-label={t.label} onClick={() => toolAction(t.k)}>{t.ic}</button>)}
          </div>
          {moreMenu && (
            <div className="cxe-more-menu" onMouseDown={e => e.stopPropagation()} onMouseLeave={() => setMoreMenu(false)}>
              <button onClick={() => { setMoreMenu(false); if (selNodeObj) setCinemaFor(selNodeObj); else flashTip('请先选中一个图片节点') }}>相机</button>
              <button onClick={() => { setMoreMenu(false); if (selNodeObj) setCinemaFor(selNodeObj); else flashTip('请先选中一个图片节点') }}>配色</button>
              <button onClick={() => { setMoreMenu(false); if (selNodeObj) setCinemaFor(selNodeObj); else flashTip('请先选中一个图片节点') }}>风格</button>
              <button onClick={() => { setMoreMenu(false); flashTip('该功能暂不可用') }}>运镜</button>
              <div className="sep" />
              <button onClick={() => { setMoreMenu(false); flashTip('该功能暂不可用') }}>表格</button>
              <button onClick={() => { setMoreMenu(false); flashTip('在图生图节点工具条中使用「图层分离」') }}>图层编辑</button>
              <button onClick={() => { setMoreMenu(false); toolAction('text') }}>便签</button>
              <button onClick={() => { setMoreMenu(false); flashTip('该功能暂不可用') }}>评论</button>
            </div>
          )}
        </div>

        <div className="cxe-zoom">
          <button title="适应视图" onClick={fitView}>⤢</button>
          <button className={showGrid ? 'on' : ''} title="网格背景" onClick={() => setShowGrid(v => !v)}>▦</button>
          <span className="cxe-zsep" />
          <button title="缩小" onClick={() => zoomBy(1 / 1.12)}>－</button>
          <button className="cxe-zval" title="点击重置视图" onClick={resetView}>{Math.round(zoom * 100)}%</button>
          <button title="放大" onClick={() => zoomBy(1.12)}>＋</button>
        </div>
        {zoomShow && (
          <div className="cxe-zoomdock" onMouseDown={e => e.stopPropagation()}>
            <button title="放大" onClick={() => zoomBy(1.15)}>＋</button>
            <div className="cxe-zd-val" onClick={resetView} title="点击重置视图">{Math.round(zoom * 100)}%</div>
            <button title="缩小" onClick={() => zoomBy(1 / 1.15)}>－</button>
            <div className="cxe-zd-sep" />
            <button title="适应视图" onClick={fitView}>⤢</button>
            <button title="重置视图（回到原点）" onClick={resetView}>⟲</button>
          </div>
        )}
        {!dragging && (() => {
          const gn = nodes.find(x => x.id === gen.nodeId)
          if (!gn || !['image', 'video', 'audio', 'text'].includes(gn.type)) return null
          /* 生成面板跟随选中节点：默认在节点正下方居中，超出视口时自动翻转/夹紧（不会像即梦那样被屏幕裁掉） */
          const el = stageRef.current
          const sw = el ? el.clientWidth : 1200, sh = el ? el.clientHeight : 700
          const sz = nodeSize(gn)
          const pw = Math.min(900, sw - 64)
          const ph = 270
          let px = (gn.x + sz.w / 2) * zoom + pan.x
          let py = (gn.y + sz.h + 22) * zoom + pan.y
          px = Math.max(pw / 2 + 12, Math.min(sw - pw / 2 - 12, px))
          if (py + ph > sh - 10) {
            const above = (gn.y * zoom + pan.y) - ph - 22
            py = above > 12 ? above : Math.max(12, sh - ph - 10)
          }
          return <CanvasGenPanel node={gn} gen={gen} setGen={setGen} nodes={nodes} edges={edges} job={jobOf(gn.id)} onGenerate={generate} onClose={closeGen} onAddRef={() => toolAction('upload')} pos={{ left: Math.round(px), top: Math.round(py) }} />
        })()}
        <button className={'cxe-ai-btn' + (aiOpen ? ' on' : '')} onClick={() => setAiOpen(v => !v)} title="与 AI 对话">
          <span className="cxe-ai-ic">✦</span> 与 AI 对话
        </button>
        {aiOpen && (
          <div className="cxe-ai-panel" onMouseDown={e => e.stopPropagation()}>
            <div className="cxe-ai-head"><b>与 AI 对话</b><button onClick={() => setAiOpen(false)} title="关闭">×</button></div>
            <div className="cxe-ai-msgs">
              {!aiMsgs.length && <div className="cxe-ai-empty">和 AI 聊聊画布里的素材、提示词与创作方向</div>}
              {aiMsgs.map((m, i) => (<div key={i} className={'cxe-ai-msg ' + m.role}><span className="cxe-ai-role">{m.role === 'user' ? '我' : 'AI'}</span><div className="cxe-ai-tx">{m.content || (m._stream ? '思考中…' : '')}</div></div>))}
              <div ref={aiEndRef} />
            </div>
            <div className="cxe-ai-input">
              <textarea value={aiInput} onChange={e => setAiInput(e.target.value)} placeholder="输入你想问的，例如：帮我写一段雨夜天台的画面提示词…" onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendAi() } }} />
              <button disabled={aiBusy || !aiInput.trim()} onClick={sendAi}>{aiBusy ? '…' : '↑'}</button>
            </div>
          </div>
        )}
        {toast && <div className="cxe-toast">{toast}</div>}
      </div>
      {ctx && (
        <div className={'cxe-ctx' + (ctx.sx > window.innerWidth - 470 ? ' leftsub' : '')}
          style={{ left: Math.min(ctx.sx, window.innerWidth - 240), top: Math.min(ctx.sy, window.innerHeight - 380) }}
          onMouseDown={e => e.stopPropagation()} onMouseLeave={() => setCtxSub(null)} onContextMenu={e => e.preventDefault()}>
          <div className={'cxe-ctx-item has-sub' + (ctxSub === 'new' ? ' open' : '')}
            onMouseEnter={() => setCtxSub('new')} onClick={() => setCtxSub(ctxSub === 'new' ? null : 'new')}>
            <span className="cxe-ctx-ic">＋</span>新建节点<span className="cxe-ctx-caret">▸</span>
            {ctxSub === 'new' && (
              <div className="cxe-sub" onMouseDown={e => e.stopPropagation()}>
                <div className="cxe-sub-t">添加节点</div>
                {CTX_NODES.map(it => (
                  <div key={it.k} className="cxe-ctx-item" onClick={e => { e.stopPropagation(); ctxAdd(it.k) }}>
                    <span className="cxe-ctx-ic">{it.ic}</span>{it.label}
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="cxe-ctx-item" onClick={openImport}><span className="cxe-ctx-ic">⇩</span>导入剧本 / 分镜</div>
          <div className="cxe-ctx-item" onClick={openAssetPick}><span className="cxe-ctx-ic">▦</span>从资产库选择</div>
          <div className="cxe-ctx-item" onClick={() => { pendingPosRef.current = { x: ctx.cx, y: ctx.cy }; uploadRef.current?.click(); setCtx(null); setCtxSub(null) }}><span className="cxe-ctx-ic">⇪</span>本地上传</div>
          <div className="cxe-ctx-sep" />
          <div className="cxe-ctx-item" onClick={() => { setCtx(null); location.hash = '#/workflows' }}><span className="cxe-ctx-ic">▤</span>工作流模板</div>
          <div className="cxe-ctx-item" onClick={() => { pickSubjectNode({ x: ctx.cx, y: ctx.cy }); setCtx(null); setCtxSub(null) }}><span className="cxe-ctx-ic">◎</span>角色造型室</div>
          <div className="cxe-ctx-sep" />
          <div className="cxe-ctx-item" onClick={() => { setCtx(null); selectAll() }}><span className="cxe-ctx-ic">▣</span>全选<span className="cxe-ctx-k">Ctrl+A</span></div>
          <div className="cxe-ctx-item" onClick={pasteClip}><span className="cxe-ctx-ic">⧉</span>粘贴文本<span className="cxe-ctx-k">Ctrl+V</span></div>
          <div className={'cxe-ctx-item' + (histRef.current.future.length ? '' : ' disabled')} onClick={() => { setCtx(null); redo() }}><span className="cxe-ctx-ic">↷</span>重做<span className="cxe-ctx-k">Ctrl+Shift+Z</span></div>
          <div className={'cxe-ctx-item' + (histRef.current.past.length ? '' : ' disabled')} onClick={() => { setCtx(null); undo() }}><span className="cxe-ctx-ic">↶</span>撤销<span className="cxe-ctx-k">Ctrl+Z</span></div>
        </div>
      )}
      {impOpen && (
        <div className="cxe-mask" onMouseDown={e => { if (e.target === e.currentTarget) setImpOpen(false) }}>
          <div className="cxe-assetbox imp">
            <div className="row-between">
              <div className="cxe-edit-t">导入剧本 / 分镜到画布</div>
              <button className="cxe-pv-x" style={{ position: 'static' }} onClick={() => setImpOpen(false)}>✕</button>
            </div>
            <div className="cxe-imp-tabs">
              <button className={'cvs-back' + (impTab === 'shot' ? ' on' : '')} onClick={() => setImpTab('shot')}>分镜（{impShots.length}）</button>
              <button className={'cvs-back' + (impTab === 'script' ? ' on' : '')} onClick={() => setImpTab('script')}>剧本（{impScripts.length}）</button>
              {impTab === 'shot' && impShots.length > 0 && <button className="cvs-back" onClick={addAllShotsToCanvas}>＋ 全部导入</button>}
            </div>
            {impTab === 'script' && (
              impScripts.length ? impScripts.map(s => (
                <div key={s.id} className="cxe-imp-row">
                  <div className="cxe-imp-main"><div className="cxe-imp-t">{s.title || '未命名剧本'}</div><div className="cxe-imp-s">{(s.content || '').slice(0, 60)}</div></div>
                  <button className="cvs-back" onClick={() => addScriptToCanvas(s, false)}>＋ 剧本节点</button>
                  <button className="cvs-back" onClick={() => addScriptToCanvas(s, true)}>＋ 含分镜</button>
                </div>
              )) : <div className="upd-empty">还没有剧本，去「短剧工作室」写一个吧。</div>
            )}
            {impTab === 'shot' && (
              impShots.length ? impShots.map(s => {
                const thumb = s.asset_id && impAssets[s.asset_id] ? impAssets[s.asset_id] : ''
                return (
                  <div key={s.id} className="cxe-imp-row">
                    {thumb ? <img className="cxe-imp-thumb" src={thumb} alt="" /> : <div className="cxe-imp-thumb ph">镜头<br />{String(s.idx || 0).padStart(2, '0')}</div>}
                    <div className="cxe-imp-main"><div className="cxe-imp-t">镜头 {String(s.idx || 0).padStart(2, '0')} · {s.title || '未命名'}</div><div className="cxe-imp-s">{(s.description || s.prompt || '').slice(0, 60)}</div></div>
                    <button className="cvs-back" onClick={() => addShotToCanvas(s)}>＋ 添加</button>
                  </div>
                )
              }) : <div className="upd-empty">还没有分镜，去「短剧工作室」一键生成分镜。</div>
            )}
          </div>
        </div>
      )}
      {pickOpen && (
        <div className="cxe-mask" onMouseDown={e => { if (e.target === e.currentTarget) setPickOpen(false) }}>
          <div className="cxe-assetbox">
            <div className="cxe-edit-t">从资产库选择</div>
            {pickAssets.length ? (
              <div className="cxe-agrid">
                {pickAssets.map(a => (
                  <div key={a.id} className="cxe-aitem" title={a.prompt || a.name || ''}
                    onClick={() => {
                      const p = pickPosRef.current
                      addNode('image', p ? Math.round(p.x) : null, p ? Math.round(p.y) : null, { url: a.url, name: a.prompt || a.name || '资产' })
                      setPickOpen(false)
                    }}>
                    <img src={a.url} loading="lazy" />
                  </div>
                ))}
              </div>
            ) : <div className="upd-empty">资产库里还没有图片，先去生成几张吧。</div>}
            <div className="cxe-edit-row"><button className="cvs-back" onClick={() => setPickOpen(false)}>关闭</button></div>
          </div>
        </div>
      )}
      {maskFor && (
        <CanvasMaskModal node={maskFor} onCancel={() => setMaskFor(null)}
          onSubmit={(prompt, mask) => { const n = maskFor; setMaskFor(null); runOp(n, 'inpaint', { prompt, mask }) }} />
      )}
      {versionsOpen && (
        <CanvasVersionsModal canvasId={active.id} nodes={nodes} edges={edges} onClose={() => setVersionsOpen(false)} onRestore={restoreSnapshot} />
      )}
      {compareOpen && <CanvasCompareModal nodes={nodes} sel={sel} onClose={() => setCompareOpen(false)} />}
      {cinemaFor && <CanvasCinemaModal value={cinemaFor.cinema || (gen.nodeId === cinemaFor.id ? gen.cinema : null)} onClose={() => setCinemaFor(null)} onApply={applyCinema} />}
      {cropFor && <CanvasCropModal url={cropFor.url} onClose={() => setCropFor(null)} onApply={applyCrop} />}
      {subjMenu && (() => {
        const m = subjMenu
        const n = nodes.find(x => x.id === m.nodeId)
        if (!n) return null
        const close = () => setSubjMenu(null)
        return (
          <div className="cxe-submenu" style={{ left: Math.min(m.x, window.innerWidth - 220), top: Math.min(m.y, window.innerHeight - 180) }}
            onMouseDown={e => e.stopPropagation()}>
            <button onClick={() => { close(); setSubjModal({ mode: 'canvas', node: n }) }}><i>✦</i>从画布选择</button>
            <button onClick={() => { close(); setSubjModal({ mode: 'assets', node: n }) }}><i>▤</i>从资产库选择</button>
            <button onClick={() => { close(); uploadSubjectLocal(n) }}><i>⇪</i>本地添加</button>
          </div>
        )
      })()}
      {subjModal && (
        <CanvasSubjectModal
          mode={subjModal.mode}
          node={nodes.find(x => x.id === subjModal.node.id) || subjModal.node}
          items={subjModal.mode === 'import' ? subjectList() : []}
          canvasNodes={nodes}
          onPick={applySubjectPick}
          onGenerate={generateSubjectChar}
          onClose={() => setSubjModal(null)} />
      )}
      {expandFor && (() => {
        const en = nodes.find(x => x.id === expandFor.id)
        if (!en) return null
        return (
          <div className="cxe-mask" onMouseDown={e => { if (e.target === e.currentTarget) setExpandFor(null) }}>
            <div className="cxe-expandbox" onMouseDown={e => e.stopPropagation()}>
              <div className="cxe-cinema-head">
                <div>
                  <div className="cxe-cinema-t">T {en.name || '文本'}</div>
                  <div className="cxe-cinema-s">全屏编辑文本，修改实时同步到节点</div>
                </div>
                <button className="cxe-cinema-x" onClick={() => setExpandFor(null)} title="关闭">×</button>
              </div>
              <textarea className="cxe-expandta" autoFocus value={en.text || ''} placeholder="输入文本…"
                onChange={e => { const v = e.target.value; setNodes(ns => ns.map(x => x.id === en.id ? { ...x, text: v } : x)) }} />
              <div className="cxe-cinema-foot">
                <button className="cvs-back" onClick={() => downloadText(en)}>下载文本</button>
                <div className="cxe-gp-spacer" />
                <button className="cxe-cinema-ok" onClick={() => setExpandFor(null)}>完成</button>
              </div>
            </div>
          </div>
        )
      })()}
      {preview && (
        <div className="cxe-mask preview" onMouseDown={() => setPreview('')}>
          <img src={preview} alt="" />
          <button className="cxe-pv-x" onClick={() => setPreview('')}>✕</button>
        </div>
      )}
    </div>
  )
}
