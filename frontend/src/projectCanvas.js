import { get } from './api.js'
import { cvList, cvDelete, cvEnsure, cvNodes, cvEdges, cvSave, cvOpen, cvMergeNodes, cvRootId, cvTreeId, cvEpId, cvSegId } from './canvasStore.js'

/* 项目 → 画布（四层目录结构，连线按真实引用建立，可反复同步且不留残渣）：
 *
 *  ① 项目画布（cv_root_<pid>）：项目目录节点（可点进入）
 *        ├─ 旁白 · 世界观（世界观 / 世界规则 / 场景地点 / 关键事件）
 *        ├─ 剧本大纲（梗概 / 主线 / 备注）
 *        └─ 人物简介（人物小传 / 故事档案人物）
 *  ② 项目内容（cv_tree_<pid>）：项目引用节点（只读引用，不再进入）
 *        └─ 各集目录节点（可点进入单集画布）
 *  ③ 单集画布（cv_ep_<脚本id>）：剧本节点 → 本集各「分段目录」节点（可点进入分段画布）
 *  ④ 分段画布（cv_seg_<分段id>）：本段正文节点 + 该段素材（角色 / 场景 / 道具 / 图片 / 音频 / 视频）
 *        + 该段分镜节点；素材 → 分镜连线（槽位绑定的素材、本段提到的人物 / 场景、分镜已出画面素材）
 *
 * 连线生效方式：
 *  - 分镜节点「生成画面」：上游图片 / 角色节点作为参考图传入 /api/shots/{id}/generate（images），
 *    上游文本节点 / 角色名拼进提示词；
 *  - 图片 / 视频 / 音频节点：上游图片 / 角色节点作为参考图，上游文本 / 角色名拼进提示词（getInputs）。
 *
 * 同步与残留设计：
 *  - 自动节点统一标 auto:true（id 前缀 pf_/pt_/pr_/ef_/ns_/sf_/sg_/nh_/na_）；
 *  - 每次发送 / 同步都是「合并 + 清理」：已有自动节点保留用户摆好的位置、更新内容；新增的补上；
 *    源数据里已不存在的自动节点（删掉的集 / 分段 / 分镜 / 素材）连同它的连线一并清掉；
 *  - 用户手动加的节点与它们之间的连线不受影响；
 *  - 已删除的集 / 分段对应的画布（cv_ep_* / cv_seg_*）会被删掉，不在画布首页留死画布；
 *  - 剧本保存、重新解析、分段、删集等操作后会静默调用 refreshProjectCanvases（仅当项目已发过画布）；
 *  - 画布编辑器顶部「⟳ 同步项目」可随时手动同步（也会刷新当前打开的画布）。
 */

const join = (...xs) => xs.filter(x => x && String(x).trim()).join('\n\n').trim()
const stripEp = (t) => String(t || '').replace(/^第\s*[0-9一二三四五六七八九十百千]+\s*[集话章]\s*[·\-—_.:：、\s]*/, '').trim() || '未命名'
const words = (s) => String(s || '').replace(/\s/g, '').length
const asArr = (v) => (Array.isArray(v) ? v : [])
const parseJ = (v, d) => { try { const x = typeof v === 'string' ? JSON.parse(v || '{}') : (v || {}); return x && typeof x === 'object' ? x : d } catch (e) { return d } }

/* 自动生成节点 id 前缀（同步清理时只清理这些前缀里「源数据已不存在」的节点） */
const AUTO_RE = /^(pf_|pt_|pr_|ef_|ns_|sf_|sg_|nh_|na_|sf_hint_)/
const isAutoNode = (n) => !!(n && (n.auto || AUTO_RE.test(String(n.id || ''))))

async function loadBundle(pid) {
  const safe = (p) => p.catch(() => null)
  const [projects, scripts, segments, shots, assets, outline, bible] = await Promise.all([
    safe(get('/api/projects')),
    safe(get('/api/projects/' + encodeURIComponent(pid) + '/scripts')),
    safe(get('/api/projects/' + encodeURIComponent(pid) + '/segments')),
    safe(get('/api/projects/' + encodeURIComponent(pid) + '/shots')),
    safe(get('/api/assets?project_id=' + encodeURIComponent(pid))),
    safe(get('/api/projects/' + encodeURIComponent(pid) + '/outline')),
    safe(get('/api/projects/' + encodeURIComponent(pid) + '/bible')),
  ])
  const proj = asArr(projects).find(p => p && p.id === pid) || {}
  return {
    project: proj,
    scripts: asArr(scripts).filter(s => s && s.id && !String(s.id).startsWith('draft-')),
    segments: asArr(segments),
    shots: asArr(shots),
    assets: asArr(assets).filter(a => a && a.id),
    outline: outline || {},
    bible: (bible && bible.bible) || {},
  }
}

/* 分镜 → 分段映射：优先 segment_id；老数据没有 segment_id 时按顺序对齐分段 */
function mapShotsToSegments(b) {
  const map = new Map()
  b.segments.forEach(g => map.set(g.id, []))
  const segsBy = {}
  b.segments.forEach(g => { const k = g.script_id || ''; (segsBy[k] = segsBy[k] || []).push(g) })
  Object.keys(segsBy).forEach(k => segsBy[k].sort((a, c) => (a.idx || 0) - (c.idx || 0)))
  const shotsBy = {}
  b.shots.forEach(s => { const k = s.script_id || ''; (shotsBy[k] = shotsBy[k] || []).push(s) })
  Object.keys(shotsBy).forEach(k => {
    const segs = segsBy[k] || []
    const shots = shotsBy[k].sort((a, c) => (a.idx || 0) - (c.idx || 0))
    const rest = []
    shots.forEach(s => { if (s.segment_id && map.has(s.segment_id)) map.get(s.segment_id).push(s); else rest.push(s) })
    if (rest.length) {
      if (segs.length && rest.length === segs.length) rest.forEach((s, i) => map.get(segs[i].id).push(s))
      else if (segs.length === 1) map.get(segs[0].id).push(...rest)
    }
  })
  return map
}

/* ---------- ① 项目画布：项目 + 旁白 / 剧本大纲 / 人物简介 ---------- */
function worldText(b) {
  const bb = b.bible || {}
  const rules = asArr(bb.worldRules).map(r => '- ' + (r.text || r.name || '')).filter(s => s.length > 3)
  const locs = asArr(bb.locations).map(r => '- ' + [r.name, r.note].filter(Boolean).join('：')).filter(s => s.length > 3)
  const events = asArr(bb.events).map(r => '- ' + [r.title || r.name, r.text || r.note || r.desc].filter(Boolean).join('：')).filter(s => s.length > 3)
  return join(b.outline.worldview || b.outline.world || '',
    rules.length ? '世界规则：\n' + rules.join('\n') : '',
    locs.length ? '场景地点：\n' + locs.join('\n') : '',
    events.length ? '关键事件：\n' + events.slice(0, 12).join('\n') : '') || '（还没有世界观：到 项目系统 → 项目大纲 / 故事档案 补充，重新发送项目后会刷新这里）'
}
function outlineText(b) {
  return join(b.outline.synopsis || b.outline.summary || '', b.outline.outline || b.outline.plot || '',
    b.outline.notes ? '备注与灵感：' + b.outline.notes : '') || '（还没有剧本大纲：到 项目系统 → 项目大纲 填写）'
}
function charsText(b) {
  const people = asArr((b.bible || {}).people).map(p => '- ' + [p.name || '未命名', p.role, p.identity || p.note].filter(Boolean).join('｜')).join('\n')
  return join(b.outline.characters || '', people ? '故事档案 · 人物：\n' + people : '') || '（还没有人物简介：到 项目系统 → 项目大纲 / 故事档案 填写）'
}

function textH(t) {
  const lines = String(t || '').split('\n').reduce((n, ln) => n + Math.max(1, Math.ceil(String(ln).length / 17)), 0)
  return Math.min(780, 52 + lines * 21)
}

function buildRoot(pid, b) {
  const name = b.project.name || '未命名项目'
  const fid = 'pf_' + pid
  const wId = 'pt_world_' + pid, oId = 'pt_outline_' + pid, cId = 'pt_chars_' + pid
  const wT = worldText(b), oT = outlineText(b), cT = charsText(b)
  const yW = 40, yO = yW + textH(wT) + 48, yC = yO + textH(oT) + 48
  const fy = Math.max(80, Math.round(yW + (yC + textH(cT) - yW) / 2 - 100))
  const nodes = [
    { id: fid, type: 'folder', folderKind: 'project', x: 120, y: fy, name, desc: `项目 · ${b.scripts.length} 集 · ${b.shots.length} 个分镜`, target: cvTreeId(pid), projectId: pid, source: 'studio', planLocked: true, auto: true },
    { id: wId, type: 'text', x: 700, y: yW, name: '旁白 · 世界观', text: wT, bg: '#232a3f', auto: true, readonly: true },
    { id: oId, type: 'text', x: 700, y: yO, name: '剧本大纲', text: oT, bg: '#23302b', auto: true, readonly: true },
    { id: cId, type: 'text', x: 700, y: yC, name: '人物简介', text: cT, bg: '#33282a', auto: true, readonly: true },
  ]
  const edges = [wId, oId, cId].map(t => ({ id: 'e_' + fid + '_' + t, from: fid, to: t }))
  return { nodes, edges }
}

/* ---------- ② 项目内容：项目引用 + 各集目录 ---------- */
function buildTree(pid, b) {
  const name = b.project.name || '未命名项目'
  const prId = 'pr_' + pid
  const scripts = b.scripts
  const nodes = [{
    id: prId, type: 'projectref', x: 100, y: 120 + Math.max(0, Math.floor((scripts.length - 1) / 2)) * 230,
    name, desc: `项目引用 · ${scripts.length} 集 · ${b.shots.length} 个分镜`, projectId: pid, source: 'studio', planLocked: true, auto: true,
  }]
  const edges = []
  scripts.forEach((sc, i) => {
    const shs = b.shots.filter(s => s.script_id === sc.id)
    const segs = b.segments.filter(g => g.script_id === sc.id)
    const done = shs.filter(s => s.status === 'done' || !!(parseJ(s.params, {}).chosenTakeId)).length
    const fid = 'ef_' + sc.id
    nodes.push({
      id: fid, type: 'folder', folderKind: 'episode', x: 640, y: 40 + i * 230,
      name: `第${i + 1}集 · ${stripEp(sc.title)}`,
      desc: `${words(sc.content)} 字 · ${segs.length} 段 · ${shs.length} 个分镜 · ${done} 已出成片`,
      target: cvEpId(sc.id), scriptId: sc.id, projectId: pid, source: 'studio', planLocked: true, auto: true,
    })
    edges.push({ id: 'e_' + prId + '_' + fid, from: prId, to: fid })
  })
  return { nodes, edges }
}

/* ---------- ③ 单集画布：剧本 → 各分段目录 ---------- */
function buildEpisode(pid, sc, b, shotMap) {
  const sid = sc.id
  const nodes = [{ id: 'ns_' + sid, type: 'script', name: sc.title || '未命名剧本', x: 40, y: 60, scriptId: sid, title: sc.title || '未命名剧本', text: String(sc.content || '').slice(0, 4000), source: 'studio', planLocked: true, auto: true }]
  const edges = []
  const segs = b.segments.filter(g => g.script_id === sid).sort((a, c) => (a.idx || 0) - (c.idx || 0))
  segs.forEach((g, i) => {
    const shs = shotMap.get(g.id) || []
    const matN = collectSegMaterials(g, shs, b).length
    const fid = 'sf_' + g.id
    nodes.push({
      id: fid, type: 'folder', folderKind: 'segment', x: 640, y: 40 + i * 230,
      name: `第${g.idx || (i + 1)}段 · ${g.title || '未命名'}`,
      desc: `${words(g.content)} 字 · ${shs.length} 个分镜 · ${matN} 项素材`,
      target: cvSegId(g.id), scriptId: sid, segmentId: g.id, projectId: pid, source: 'studio', planLocked: true, auto: true,
    })
    edges.push({ id: 'e_ns_' + sid + '_' + fid, from: 'ns_' + sid, to: fid })
  })
  if (!segs.length) {
    nodes.push({ id: 'sf_hint_' + sid, type: 'text', x: 640, y: 40, name: '还没有分段', text: '本集还没有解析分段：到「短剧工作室 / 剧本」点「一键解析剧本」后，点画布顶部「⟳ 同步项目」即可出现各分段目录。', bg: '#1f2127', scriptId: sid, auto: true })
  }
  return { nodes, edges }
}

/* ---------- ④ 分段画布：本段正文 + 该段素材 + 分镜 ---------- */
const normKind = (a) => {
  const k = String((a && a.kind) || '').toLowerCase()
  if (k === 'chr' || k === 'character') return 'chr'
  if (k === 'scn' || k === 'scene') return 'scn'
  if (k === 'prp' || k === 'prop') return 'prp'
  if (k === 'video') return 'video'
  if (k === 'audio') return 'audio'
  if (k === 'image' || k === 'img') return 'image'
  return 'other'
}
const assetBase = (a) => String((a && a.name) || '').split(' · ')[0].trim()
const slotIdsOf = (s) => {
  const sl = parseJ(s && s.slots, {})
  return [...asArr(sl.img), ...asArr(sl.aud), ...asArr(sl.vid)].filter(Boolean)
}
function assetNodeType(a) {
  const k = normKind(a)
  /* 角色 / 场景 / 道具 素材统一用图片节点（有图时）：与即梦画布一致，选中后拥有全套图片工具（智能改图 / 扩图 / 超清 / 抠图 / 预设 / 生成视频…） */
  if (k === 'chr' || k === 'scn' || k === 'prp' || k === 'image') return (a && a.url) ? 'image' : ''
  if (k === 'video') return (a && a.url) ? 'video' : ''
  if (k === 'audio') return (a && a.url) ? 'audio' : ''
  return ''
}

/* 本段素材池：槽位绑定的素材 + 分镜已出画面素材 + 本段文字里提到的人物 / 场景 / 道具资产 */
function collectSegMaterials(g, shs, b) {
  const amap = new Map(b.assets.map(a => [a.id, a]))
  const mats = new Map()   // assetId -> { a, shots:Set }
  const add = (a, shotId) => {
    if (!a || !a.id) return
    let m = mats.get(a.id)
    if (!m) { m = { a, shots: new Set() }; mats.set(a.id, m) }
    if (shotId) m.shots.add(shotId)
  }
  shs.forEach(s => {
    slotIdsOf(s).forEach(id => add(amap.get(id), s.id))
    if (s.asset_id) add(amap.get(s.asset_id), s.id)
  })
  const text = [g.content || '', ...shs.map(s => [s.dialogue || '', s.description || '', s.title || ''].join(' '))].join(' ')
  b.assets.forEach(a => {
    const k = normKind(a)
    if (!(k === 'chr' || k === 'scn' || k === 'prp')) return
    const base = assetBase(a)
    if (!base || !text.includes(base)) return
    shs.forEach(s => add(a, s.id))
  })
  return [...mats.values()].filter(m => { const t = assetNodeType(m.a); return !!t && (t === 'subject' || !!m.a.url) })
}

function buildSegment(pid, sc, g, j, shs, b) {
  const segId = g.id
  const gid = 'sg_' + segId
  const nodes = []
  const edges = []
  nodes.push({
    id: gid, type: 'text', x: 40, y: 60, name: `第${g.idx || (j + 1)}段 · ${g.title || '段落正文'}`,
    text: join(g.content || '', g.duration ? '时长：' + g.duration + ' 秒' : ''), bg: '#23302b',
    scriptId: sc.id, segmentId: segId, source: 'studio', auto: true,
  })
  const mats = collectSegMaterials(g, shs, b)
  let refY = 40
  const matNodeId = new Map()
  mats.forEach(m => {
    const a = m.a
    const type = assetNodeType(a)
    const aid = 'na_' + a.id
    const url = a.url || ''
    let hh = 372
    if (type === 'subject') {
      nodes.push({ id: aid, type: 'subject', name: a.name || '角色', thumb: url, desc: '', x: 470, y: refY, scriptId: sc.id, segmentId: segId, source: 'studio', assetId: a.id, auto: true }); hh = 500
    } else if (type === 'video') {
      nodes.push({ id: aid, type: 'video', name: a.name || '视频', url, x: 470, y: refY, scriptId: sc.id, segmentId: segId, source: 'studio', assetId: a.id, auto: true }); hh = 356
    } else if (type === 'audio') {
      nodes.push({ id: aid, type: 'audio', name: a.name || '音频', url, x: 470, y: refY, scriptId: sc.id, segmentId: segId, source: 'studio', assetId: a.id, auto: true }); hh = 176
    } else {
      nodes.push({ id: aid, type: 'image', name: a.name || '参考图', url, x: 470, y: refY, scriptId: sc.id, segmentId: segId, source: 'studio', assetId: a.id, auto: true }); hh = 372
    }
    matNodeId.set(a.id, aid)
    refY += hh + 36
  })
  const X0 = 960, Y0 = 40, PER = 2
  shs.forEach((s, i) => {
    const nid = 'nh_' + s.id
    const aa = s.asset_id ? b.assets.find(x => x && x.id === s.asset_id) : null
    const pad = String(s.idx == null ? i + 1 : s.idx).padStart(2, '0')
    nodes.push({
      id: nid, type: 'shot', name: '片段 ' + pad + (s.title ? ' · ' + s.title : ''), x: X0 + (i % PER) * 400, y: Y0 + Math.floor(i / PER) * 600,
      shotId: s.id, scriptId: sc.id, segmentId: segId, idx: s.idx, title: s.title || '', scene: s.scene || '', shotSize: s.shot_size || '',
      prompt: s.prompt || '', description: s.description || '', dialogue: s.dialogue || '',
      assetId: s.asset_id || '', thumb: (aa && aa.url) || '', source: 'studio', planLocked: true, auto: true,
    })
    edges.push({ id: 'e_' + gid + '_' + nid, from: gid, to: nid })
  })
  const shotIds = new Set(nodes.filter(n => n.type === 'shot').map(n => n.id))
  mats.forEach(m => {
    const aid = matNodeId.get(m.a.id)
    if (!aid) return
    const targets = m.shots.size
      ? [...m.shots].map(x => 'nh_' + x).filter(id => shotIds.has(id))
      : (shs.length ? shs.map(s => 'nh_' + s.id).filter(id => shotIds.has(id)) : [])
    if (targets.length) targets.forEach(tid => edges.push({ id: 'e_' + aid + '_' + tid, from: aid, to: tid }))
    else if (!shs.length) edges.push({ id: 'e_' + aid + '_' + gid, from: aid, to: gid })
  })
  return { nodes, edges }
}

/* 单层「合并 + 清理」：更新 / 新增自动节点，清掉源数据已不存在的自动节点与失效连线，保留用户节点 */
function syncLayer(canvasId, built) {
  const oldNodes = cvNodes(canvasId)
  const oldEdges = cvEdges(canvasId)
  const builtNodes = built.nodes || []
  const autoIds = new Set(builtNodes.map(n => n.id))
  const kept = oldNodes.filter(n => !isAutoNode(n))
  const merged = cvMergeNodes(kept, builtNodes)
  const nodes = merged.filter(n => !isAutoNode(n) || autoIds.has(n.id))
  const ids = new Set(nodes.map(n => n.id))
  const edges = []
  const seen = new Set()
  oldEdges.concat(built.edges || []).forEach(e => {
    if (!e || !ids.has(e.from) || !ids.has(e.to)) return
    const k = e.from + '>' + e.to
    if (seen.has(k)) return
    seen.add(k)
    edges.push(e)
  })
  cvSave(canvasId, nodes, edges)
  return { nodes, edges }
}

/* 清理已删除的集 / 分段对应的画布（cv_ep_* / cv_seg_*），不留死画布 */
function pruneOrphanCanvases(pid, liveEp, liveSeg) {
  const list = cvList()
  list.forEach(c => {
    const id = String((c && c.id) || '')
    const mine = !c.project_id || c.project_id === pid || id.endsWith('_' + pid)
    if (!mine) return
    if (id.startsWith('cv_ep_') && !liveEp.has(id)) { try { cvDelete(id) } catch (e) {} }
    else if (id.startsWith('cv_seg_') && !liveSeg.has(id)) { try { cvDelete(id) } catch (e) {} }
  })
}

/* 发送 / 同步整个项目到画布（四层），返回项目画布 id */
export async function sendProjectToCanvas(pid, opts = {}) {
  if (!pid) return ''
  const b = await loadBundle(pid)
  const name = opts.projectName || b.project.name || '未命名项目'
  const rootId = cvRootId(pid), treeId = cvTreeId(pid)
  cvEnsure(rootId, name + ' · 画布', 'project', pid, pid)
  cvEnsure(treeId, name + ' · 项目内容', 'project_tree', pid, pid)
  syncLayer(rootId, buildRoot(pid, b))
  syncLayer(treeId, buildTree(pid, b))
  const shotMap = mapShotsToSegments(b)
  const liveEp = new Set(), liveSeg = new Set()
  b.scripts.forEach((sc, i) => {
    const eid = cvEpId(sc.id)
    liveEp.add(eid)
    cvEnsure(eid, `第${i + 1}集 · ${stripEp(sc.title)} · 画布`, 'script', sc.id, pid)
    syncLayer(eid, buildEpisode(pid, sc, b, shotMap))
    const segs = b.segments.filter(g => g.script_id === sc.id).sort((a, c) => (a.idx || 0) - (c.idx || 0))
    segs.forEach((g, j) => {
      const sid2 = cvSegId(g.id)
      liveSeg.add(sid2)
      cvEnsure(sid2, `第${g.idx || (j + 1)}段 · ${g.title || '未命名'} · 分段画布`, 'segment', g.id, pid)
      syncLayer(sid2, buildSegment(pid, sc, g, j, shotMap.get(g.id) || [], b))
    })
  })
  pruneOrphanCanvases(pid, liveEp, liveSeg)
  return rootId
}

/* 确保项目已在画布上（没有则自动发送整个项目），返回项目画布 id */
export async function ensureProjectCanvas(pid, opts = {}) {
  if (!pid) return ''
  const rootId = cvRootId(pid)
  if (!cvNodes(rootId).length) await sendProjectToCanvas(pid, opts)
  else cvEnsure(rootId, (opts.projectName || '项目') + ' · 画布', 'project', pid, pid)
  return rootId
}

/* 在画布里编辑：没发送过 → 自动发送整个项目；已发送 → 直接打开项目画布 */
export async function openProjectCanvas(pid, opts = {}) {
  const id = await ensureProjectCanvas(pid, opts)
  if (id) cvOpen(id)
  return id
}

/* 静默刷新：只对「已经发过画布」的项目做同步（剧本保存 / 重新解析 / 分段 / 删集等之后调用），不留残留节点 */
const _refreshTimers = {}
export function refreshProjectCanvases(pid, opts = {}) {
  if (!pid) return
  clearTimeout(_refreshTimers[pid])
  _refreshTimers[pid] = setTimeout(() => {
    try {
      if (!cvNodes(cvRootId(pid)).length) return
      sendProjectToCanvas(pid, opts).catch(() => {})
    } catch (e) {}
  }, 500)
}
