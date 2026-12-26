import React, { useEffect, useState } from 'react'
import { post } from '../api.js'
import CanvasEditor from '../components/CanvasEditor.jsx'
import CanvasHome from '../components/CanvasHome.jsx'
import useCanvasHome from '../hooks/useCanvasHome.js'
import useCanvasEditor from '../hooks/useCanvasEditor.js'
import { cvSyncFromServer, cvFetchOne, cvDelete, cvRename } from '../canvasStore.js'

export default function Canvas({ settings, pid, ensureProject, query }) {
  const [canvases, setCanvases] = useState(() => { try { return JSON.parse(localStorage.getItem('aistudio_canvases') || '[]') } catch (e) { return [] } })
  const [active, setActive] = useState(null)

  const saveCanvases = (list) => {
    setCanvases(list)
    try { localStorage.setItem('aistudio_canvases', JSON.stringify(list)) } catch (e) {}
  }
  const newCanvas = () => {
    // 新建画布先作为内存草稿：空白画布不写入列表、不落库；添加首个节点后才保存
    const c = { id: 'c' + Date.now() + Math.floor(Math.random() * 1000), title: '未命名画布', at: Date.now(), project_id: pid || '', draft: true }
    setActive(c)
  }
  const collectUsedUploads = () => {
    const keep = []
    let list = []
    try { list = JSON.parse(localStorage.getItem('aistudio_canvases') || '[]') } catch (e) {}
    ;(Array.isArray(list) ? list : []).forEach(c => {
      try {
        const ns = JSON.parse(localStorage.getItem('aistudio_canvas_nodes_' + c.id) || '[]')
        ;(Array.isArray(ns) ? ns : []).forEach(n => {
          if (n.url) keep.push(n.url); if (n.thumb) keep.push(n.thumb)
          if (n.scene && Array.isArray(n.scene.objects)) n.scene.objects.forEach(o => {
            if (!o) return
            if (o.modelUrl) keep.push(o.modelUrl)
            if (o.image && /^\/media\//.test(o.image)) keep.push(o.image)
          })
        })
      } catch (e) {}
    })
    return keep
  }
  // fix-F4: 画布首页「我的画布」列表用的重命名
  const renameCanvas = (id, title) => {
    const t = (title || '').trim() || '未命名画布'
    saveCanvases(canvases.map(c => c.id === id ? { ...c, title: t, at: Date.now() } : c))
    cvRename(id, t)
  }
  const delCanvas = async (e, id) => {
    e.stopPropagation()
    const next = canvases.filter(x => x.id !== id)
    saveCanvases(next)
    cvDelete(id)
    if (active && active.id === id) setActive(null)
    try { await post('/api/uploads/cleanup', { keep: collectUsedUploads() }) } catch (err) {}
  }

  // 进入画布页：拉取服务端画布列表，并把旧的本地画布迁移到服务端
  useEffect(() => {
    let live = true
    cvSyncFromServer().then(l => { if (live && Array.isArray(l)) setCanvases(l) }).catch(() => {})
    return () => { live = false }
  }, [])

  useEffect(() => {
    const openId = query ? new URLSearchParams(query).get('open') : ''
    if (!openId) {
      // fix-F3: 从编辑器内点侧栏「画布」（hash 回到 #/canvas、不再带 ?open=）时退出编辑器，回到画布首页
      setActive(a => (a ? null : a))
      return
    }
    let list = []
    try { const l = JSON.parse(localStorage.getItem('aistudio_canvases') || '[]'); list = Array.isArray(l) ? l : [] } catch (e) {}
    const c = list.find(x => x.id === openId)
    if (c) { setCanvases(list); setActive(c); return }
    cvFetchOne(openId).then(r => {
      if (!r || !r.id) return
      let l2 = []
      try { const l = JSON.parse(localStorage.getItem('aistudio_canvases') || '[]'); l2 = Array.isArray(l) ? l : [] } catch (e) {}
      setCanvases(l2)
      setActive(l2.find(x => x.id === openId) || { id: openId, title: r.title || '未命名画布', at: Date.now(), project_id: r.project_id || '', sourceType: r.source_type || '', sourceId: r.source_id || '' })
    }).catch(() => {})
  }, [query])

  const homeP = useCanvasHome({ settings, pid, canvases, active, setActive, newCanvas, delCanvas, renameCanvas })
  const editorP = useCanvasEditor({ pid, ensureProject, active, setActive, canvases, saveCanvases, setExpanded: homeP.setExpanded, taRef: homeP.taRef, collectUsedUploads })

  if (active) return <CanvasEditor {...editorP} />

  return <CanvasHome {...homeP} />
}
