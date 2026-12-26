import { get, post, del, req } from './api.js'

/* 画布存储：localStorage 本地缓存 + 服务端 /api/canvases 持久化（自动同步、幂等迁移） */
const CV_KEY = 'aistudio_canvases'
const _saveTimers = {}
const _pending = {}   // cid -> {nodes, edges}  尚未同步到服务端的改动

function _readList() {
  try { const l = JSON.parse(localStorage.getItem(CV_KEY) || '[]'); return Array.isArray(l) ? l : [] } catch (e) { return [] }
}

export function cvList() { return _readList() }
export function cvSaveList(l) {
  try { localStorage.setItem(CV_KEY, JSON.stringify(l || [])) } catch (e) {}
}
export function cvNodes(id) {
  try { const l = JSON.parse(localStorage.getItem('aistudio_canvas_nodes_' + id) || '[]'); return Array.isArray(l) ? l : [] } catch (e) { return [] }
}
export function cvEdges(id) {
  try { const l = JSON.parse(localStorage.getItem('aistudio_canvas_edges_' + id) || '[]'); return Array.isArray(l) ? l : [] } catch (e) { return [] }
}

function _touchLocal(id) { try { localStorage.setItem('aistudio_canvas_at_' + id, String(Date.now())) } catch (e) {} }
function _localAt(id) { try { return Number(localStorage.getItem('aistudio_canvas_at_' + id) || 0) } catch (e) { return 0 } }

function _queueRemote(id, nodes, edges) {
  _pending[id] = { nodes, edges }
  clearTimeout(_saveTimers[id])
  _saveTimers[id] = setTimeout(async () => {
    const p = _pending[id]
    if (!p) return
    delete _pending[id]
    const meta = _readList().find(c => c.id === id) || {}
    try {
      await req('/api/canvases/' + encodeURIComponent(id), {
        method: 'PUT',
        body: JSON.stringify({ title: meta.title || '未命名画布', project_id: meta.project_id || '', source_type: meta.sourceType || '', source_id: meta.sourceId || '', nodes: p.nodes, edges: p.edges }),
      })
    } catch (e) {}
  }, 700)
}

export function cvSave(id, nodes, edges) {
  const blank = !(nodes && nodes.length) && !(edges && edges.length)
  try {
    localStorage.setItem('aistudio_canvas_nodes_' + id, JSON.stringify(nodes || []))
    localStorage.setItem('aistudio_canvas_edges_' + id, JSON.stringify(edges || []))
  } catch (e) {}
  // 空白画布不保存：清掉待同步任务，不写入服务端
  if (blank) {
    clearTimeout(_saveTimers[id])
    delete _pending[id]
    return
  }
  _touchLocal(id)
  _queueRemote(id, nodes || [], edges || [])
}

export function cvRename(id, title) {
  const list = _readList()
  const i = list.findIndex(c => c.id === id)
  if (i >= 0) {
    const n = [...list]
    n[i] = { ...n[i], title: title || '未命名画布', at: Date.now() }
    cvSaveList(n)
  }
  _touchLocal(id)
  try {
    req('/api/canvases/' + encodeURIComponent(id), { method: 'PUT', body: JSON.stringify({ title: title || '未命名画布' }) }).catch(() => {})
  } catch (e) {}
}

export function cvDelete(id) {
  const next = _readList().filter(c => c.id !== id)
  cvSaveList(next)
  try {
    localStorage.removeItem('aistudio_canvas_nodes_' + id)
    localStorage.removeItem('aistudio_canvas_edges_' + id)
    localStorage.removeItem('aistudio_canvas_at_' + id)
  } catch (e) {}
  try { del('/api/canvases/' + encodeURIComponent(id)).catch(() => {}) } catch (e) {}
}

export function cvFindBySource(sourceType, sourceId) {
  return _readList().find(c => c.sourceType === sourceType && c.sourceId === sourceId)
}

export function cvCreate(title, sourceType, sourceId) {
  const c = { id: 'c' + Date.now() + Math.floor(Math.random() * 1000), title: title || '未命名画布', at: Date.now(), sourceType: sourceType || '', sourceId: sourceId || '' }
  cvSaveList([c, ..._readList()].slice(0, 30))
  try {
    post('/api/canvases', { id: c.id, title: c.title, source_type: sourceType || '', source_id: sourceId || '', nodes: [], edges: [] }).catch(() => {})
  } catch (e) {}
  return c
}

export function cvOpen(id) {
  location.hash = '#/canvas?open=' + encodeURIComponent(id)
}

/* 项目层级画布 id（固定 id，便于目录节点互相引用） */
export const cvRootId = (pid) => 'cv_root_' + pid          // 项目画布：项目目录 + 旁白/大纲/人物简介
export const cvTreeId = (pid) => 'cv_tree_' + pid          // 项目内容：项目引用 + 全部集数目录
export const cvEpId = (scriptId) => 'cv_ep_' + scriptId    // 单集画布：剧本 + 各分段目录
export const cvSegId = (segId) => 'cv_seg_' + segId    // 分段画布：本段正文 + 该段素材 + 分镜（素材→分镜连线）

/* 确保本地画布列表里有该画布记录（标题 / 来源 / 所属项目），已存在则更新元信息 */
export function cvEnsure(id, title, sourceType, sourceId, projectId) {
  const list = _readList()
  const i = list.findIndex(c => c.id === id)
  if (i >= 0) {
    const n = [...list]
    n[i] = { ...n[i], title: title || n[i].title, at: Date.now(), sourceType: sourceType || n[i].sourceType || '', sourceId: sourceId || n[i].sourceId || '', project_id: projectId || n[i].project_id || '' }
    cvSaveList(n)
    return n[i]
  }
  const rec = { id, title: title || '未命名画布', at: Date.now(), sourceType: sourceType || '', sourceId: sourceId || '', project_id: projectId || '' }
  cvSaveList([rec, ...list])
  return rec
}

function _fromServerList(list) {
  return (list || []).map(c => ({
    id: c.id, title: c.title || '未命名画布', at: (c.updated_at || c.created_at || 0) * 1000,
    nodesCount: (typeof c.nodes_count === 'number' ? c.nodes_count : undefined),
    sourceType: c.source_type || '', sourceId: c.source_id || '', project_id: c.project_id || '',
    updatedAt: c.updated_at || 0,
  }))
}

/* 进入画布页时调用：以服务端画布列表为准，并清掉本地缓存里服务端已不存在的画布（如已删除的测试画布）；空白画布（无节点）一律不保留 */
export async function cvSyncFromServer() {
  try {
    const server = await get('/api/canvases?light=1')
    const list = Array.isArray(server) ? server : []
    // fix-20261221: 不再自动删除服务端上的空画布（旧逻辑每进一次画布页就把 nodes_count=0 的画布 DEL 掉，无提示）
    const merged = _fromServerList(list.filter(c => !(c && c.nodes_count === 0)))
    const sids = new Set(merged.map(c => c.id))
    const localAll = _readList()
    try {
      localAll.forEach(c => {
        if (sids.has(c.id)) return
        /* 本地刚创建、还没同步到服务端（待同步）或刚保存过的画布：不能当成「服务端已删除」而丢掉 */
        if (_pending[c.id] || (Date.now() - _localAt(c.id) < 60000)) return
        localStorage.removeItem('aistudio_canvas_nodes_' + c.id)
        localStorage.removeItem('aistudio_canvas_edges_' + c.id)
        localStorage.removeItem('aistudio_canvas_at_' + c.id)
      })
    } catch (e) {}
    const keepLocal = localAll.filter(c => !sids.has(c.id) && (_pending[c.id] || (Date.now() - _localAt(c.id) < 60000)))
    cvSaveList([...keepLocal, ...merged])
    return [...keepLocal, ...merged]
  } catch (e) {
    return _readList()
  }
}

/* 打开画布时拉取最新数据；仅当服务端更新（或本地没有内容）才覆盖本地缓存，避免覆盖尚未同步的本地改动 */
export async function cvFetchOne(id) {
  if (!id || _pending[id]) return null
  try {
    const r = await get('/api/canvases/' + encodeURIComponent(id))
    if (!r || !r.id) return null
    const local = cvNodes(id)
    const localAt = _localAt(id)
    const serverAt = (r.updated_at || 0) * 1000
    if (!local.length || serverAt >= localAt) {
      try {
        localStorage.setItem('aistudio_canvas_nodes_' + id, JSON.stringify(r.nodes || []))
        localStorage.setItem('aistudio_canvas_edges_' + id, JSON.stringify(r.edges || []))
        _touchLocal(id)
      } catch (e) {}
    }
    const list = _readList()
    const i = list.findIndex(c => c.id === id)
    if (i >= 0) {
      const n = [...list]
      n[i] = { ...n[i], title: r.title || n[i].title, at: serverAt || n[i].at, updatedAt: r.updated_at || 0, sourceType: r.source_type || n[i].sourceType || '', sourceId: r.source_id || n[i].sourceId || '', project_id: r.project_id || n[i].project_id || '' }
      cvSaveList(n)
    } else {
      /* 本地没有该画布记录（例如硬件清缓存后直接打开链接）：补一条完整元信息，便于面包屑 / 来源识别 */
      cvSaveList([{ id, title: r.title || '未命名画布', at: serverAt || Date.now(), updatedAt: r.updated_at || 0, sourceType: r.source_type || '', sourceId: r.source_id || '', project_id: r.project_id || '' }, ...list])
    }
    return r
  } catch (e) { return null }
}

/* 兼容其它页面（项目系统 / 短剧工作室 / 分镜台）的同步调用 */
export function cvScriptNode(script, x, y) {
  return {
    id: 'ns_' + script.id, type: 'script', x: Math.round(x), y: Math.round(y),
    scriptId: script.id, title: script.title || '未命名剧本', text: String(script.content || '').slice(0, 4000),
    source: 'studio', planLocked: true,
  }
}
export function cvShotNode(s, x, y, thumb) {
  return {
    id: 'nh_' + s.id, type: 'shot', x: Math.round(x), y: Math.round(y),
    shotId: s.id, idx: s.idx, title: s.title || '', scene: s.scene || '', shotSize: s.shot_size || '',
    prompt: s.prompt || '', description: s.description || '', dialogue: s.dialogue || '',
    assetId: s.asset_id || '', thumb: thumb || '',
    source: 'studio', planLocked: true,
  }
}
export function cvMergeNodes(oldNodes, newNodes) {
  const out = [...oldNodes]
  newNodes.forEach(nn => {
    const i = out.findIndex(x => x.id === nn.id)
    if (i >= 0) out[i] = { ...out[i], ...nn, x: out[i].x, y: out[i].y }
    else out.push(nn)
  })
  return out
}

/* 画布版本快照 */
export const cvListSnapshots = (cid) => get('/api/canvases/' + encodeURIComponent(cid) + '/snapshots')
export const cvCreateSnapshot = (cid, payload) => post('/api/canvases/' + encodeURIComponent(cid) + '/snapshots', payload || {})
export const cvGetSnapshot = (sid) => get('/api/canvas-snapshots/' + encodeURIComponent(sid))
export const cvDeleteSnapshot = (sid) => del('/api/canvas-snapshots/' + encodeURIComponent(sid))
