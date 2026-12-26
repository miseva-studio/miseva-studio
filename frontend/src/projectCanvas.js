import { get } from './api.js'
import { cvEnsure, cvNodes, cvEdges, cvSave, cvOpen, cvMergeNodes, cvRootId, cvTreeId, cvEpId } from './canvasStore.js'

/* 项目 → 画布（三层目录结构，连线按真实引用建立）：
 *
 *  ① 项目画布（cv_root_<pid>）：项目目录节点（可点进入）
 *        ├─ 旁白 · 世界观（世界观 / 世界规则 / 场景地点）
 *        ├─ 剧本大纲（梗概 / 主线 / 备注）
 *        └─ 人物简介（人物小传 / 故事档案人物）
 *  ② 项目内容（cv_tree_<pid>）：项目引用节点（只读引用，不再进入）
 *        └─ 各集目录节点（可点进入单集画布）
 *  ③ 单集画布（cv_ep_<脚本id>）：即梦式引用图
 *        剧本节点 → 每个分镜节点；素材（角色 / 场景 / 道具 / 图片 / 音频 / 视频）节点
 *        → 被本集分镜槽位绑定的素材自动连线到对应分镜（生成时作为参考图 / 参考提示词）
 *
 * 连线生效方式：
 *  - 分镜节点「生成画面」：上游图片 / 角色节点作为参考图传入 /api/shots/{id}/generate（images），
 *    上游文本节点 / 角色名拼进提示词；
 *  - 图片 / 视频 / 音频节点：上游图片 / 角色节点作为参考图，上游文本 / 角色名拼进提示词（getInputs）。
 */

const join = (...xs) => xs.filter(x => x && String(x).trim()).join('\n\n').trim()
const stripEp = (t) => String(t || '').replace(/^第\s*[0-9一二三四五六七八九十百千]+\s*[集话章]\s*[·\-—_.:：、\s]*/, '').trim() || '未命名'
const words = (s) => String(s || '').replace(/\s/g, '').length
const asArr = (v) => (Array.isArray(v) ? v : [])
const parseJ = (v, d) => { try { const x = typeof v === 'string' ? JSON.parse(v || '{}') : (v || {}); return x && typeof x === 'object' ? x : d } catch (e) { return d } }

async function loadBundle(pid) {
  const safe = (p) => p.catch(() => null)
  const [projects, scripts, shots, assets, outline, bible] = await Promise.all([
    safe(get('/api/projects')),
    safe(get('/api/projects/' + encodeURIComponent(pid) + '/scripts')),
    safe(get('/api/projects/' + encodeURIComponent(pid) + '/shots')),
    safe(get('/api/assets?project_id=' + encodeURIComponent(pid))),
    safe(get('/api/projects/' + encodeURIComponent(pid) + '/outline')),
    safe(get('/api/projects/' + encodeURIComponent(pid) + '/bible')),
  ])
  const proj = asArr(projects).find(p => p && p.id === pid) || {}
  return {
    project: proj,
    scripts: asArr(scripts).filter(s => s && s.id && !String(s.id).startsWith('draft-')),
    shots: asArr(shots),
    assets: asArr(assets),
    outline: outline || {},
    bible: (bible && bible.bible) || {},
  }
}

/* ---------- 根画布：项目 + 旁白 / 剧本大纲 / 人物简介 ---------- */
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

function buildRoot(pid, b) {
  const name = b.project.name || '未命名项目'
  const fid = 'pf_' + pid
  const wId = 'pt_world_' + pid, oId = 'pt_outline_' + pid, cId = 'pt_chars_' + pid
  /* 文本节点高度随内容估算，避免三个文本节点上下重叠 */
  const textH = (t) => {
    const lines = String(t || '').split('\n').reduce((n, ln) => n + Math.max(1, Math.ceil(String(ln).length / 17)), 0)
    return Math.min(780, 52 + lines * 21)
  }
  const wT = worldText(b), oT = outlineText(b), cT = charsText(b)
  const yW = 40, yO = yW + textH(wT) + 48, yC = yO + textH(oT) + 48
  const fy = Math.max(80, Math.round(yW + (yC + textH(cT) - yW) / 2 - 100))
  const nodes = [
    { id: fid, type: 'folder', folderKind: 'project', x: 120, y: fy, name, desc: `项目 · ${b.scripts.length} 集 · ${b.shots.length} 个分镜`, target: cvTreeId(pid), projectId: pid, source: 'studio', planLocked: true },
    { id: wId, type: 'text', x: 700, y: yW, name: '旁白 · 世界观', text: wT, bg: '#232a3f' },
    { id: oId, type: 'text', x: 700, y: yO, name: '剧本大纲', text: oT, bg: '#23302b' },
    { id: cId, type: 'text', x: 700, y: yC, name: '人物简介', text: cT, bg: '#33282a' },
  ]
  const edges = [wId, oId, cId].map(t => ({ id: 'e_' + fid + '_' + t, from: fid, to: t }))
  return { nodes, edges }
}

/* ---------- 项目内容：项目引用 + 各集目录 ---------- */
function buildTree(pid, b) {
  const name = b.project.name || '未命名项目'
  const prId = 'pr_' + pid
  const scripts = b.scripts
  const nodes = [{
    id: prId, type: 'projectref', x: 100, y: 120 + Math.max(0, Math.floor((scripts.length - 1) / 2)) * 230,
    name, desc: `项目引用 · ${scripts.length} 集 · ${b.shots.length} 个分镜`, projectId: pid, source: 'studio', planLocked: true,
  }]
  const edges = []
  scripts.forEach((sc, i) => {
    const shs = b.shots.filter(s => s.script_id === sc.id)
    const done = shs.filter(s => s.status === 'done' || !!(parseJ(s.params, {}).chosenTakeId)).length
    const fid = 'ef_' + sc.id
    nodes.push({
      id: fid, type: 'folder', folderKind: 'episode', x: 640, y: 40 + i * 230,
      name: `第${i + 1}集 · ${stripEp(sc.title)}`,
      desc: `${words(sc.content)} 字 · ${shs.length} 个分镜 · ${done} 已出成片`,
      target: cvEpId(sc.id), scriptId: sc.id, projectId: pid, source: 'studio', planLocked: true,
    })
    edges.push({ id: 'e_' + prId + '_' + fid, from: prId, to: fid })
  })
  return { nodes, edges }
}

/* ---------- 单集画布：剧本 → 分镜，素材 / 角色 → 分镜（槽位绑定的自动连线） ---------- */
function buildEpisode(pid, sc, b) {
  const sid = sc.id
  const nodes = []
  const edges = []
  nodes.push({ id: 'ns_' + sid, type: 'script', x: 40, y: 60, scriptId: sid, title: sc.title || '未命名剧本', text: String(sc.content || '').slice(0, 4000), source: 'studio', planLocked: true })
  const amap = new Map()
  const refAssets = b.assets.filter(a => {
    if (!a || !a.id) return false
    const nm = String(a.name || '')
    if (/^成片/.test(nm)) return false
    if (/\/takes\//.test(String(a.path || ''))) return false
    return true
  }).slice(0, 24)
  let k = 0
  let refY = 40
  refAssets.forEach(a => {
    const kind = String(a.kind || '').toLowerCase()
    const aid = 'na_' + a.id
    const url = a.url || ''
    let node = null
    let hh = 360
    if (kind === 'chr' || kind === 'character') {
      /* 主体节点（角色）：340x360 + 头部/描述/动作按钮 ≈ 460 */
      node = { id: aid, type: 'subject', name: a.name || '角色', thumb: url, desc: '', x: 470, y: refY, source: 'studio', assetId: a.id }
      hh = 500
    } else if (kind === 'video') {
      node = { id: aid, type: 'video', name: a.name || '视频', url, x: 470, y: refY, source: 'studio', assetId: a.id }
      hh = 356
    } else if (kind === 'audio') {
      node = { id: aid, type: 'audio', name: a.name || '音频', url, x: 470, y: refY, source: 'studio', assetId: a.id }
      hh = 176
    } else if (url) {
      node = { id: aid, type: 'image', name: a.name || '参考图', url, x: 470, y: refY, source: 'studio', assetId: a.id }
      hh = 372
    }
    if (!node) return
    nodes.push(node); amap.set(a.id, node); k++
    refY += hh + 36
  })
  const shots = b.shots.filter(s => s.script_id === sid).sort((a, c) => (a.idx || 0) - (c.idx || 0))
  const X0 = 960, Y0 = 40, PER = 2
  shots.forEach((s, i) => {
    const nid = 'nh_' + s.id
    const a = s.asset_id ? b.assets.find(x => x && x.id === s.asset_id) : null
    const pad = String(s.idx == null ? i + 1 : s.idx).padStart(2, '0')
    nodes.push({
      id: nid, type: 'shot', name: '片段 ' + pad + (s.title ? ' · ' + s.title : ''), x: X0 + (i % PER) * 380, y: Y0 + Math.floor(i / PER) * 460,
      shotId: s.id, idx: s.idx, title: s.title || '', scene: s.scene || '', shotSize: s.shot_size || '',
      prompt: s.prompt || '', description: s.description || '', dialogue: s.dialogue || '',
      assetId: s.asset_id || '', thumb: (a && a.url) || '', source: 'studio', planLocked: true,
    })
    edges.push({ id: 'e_ns_' + sid + '_' + nid, from: 'ns_' + sid, to: nid })
    const slots = parseJ(s.slots, {})
    const ids = [...asArr(slots.img), ...asArr(slots.aud), ...asArr(slots.vid)].filter(Boolean)
    ids.forEach(aid => {
      const an = amap.get(aid)
      if (an && !edges.some(e => e.from === an.id && e.to === nid)) edges.push({ id: 'e_' + an.id + '_' + nid, from: an.id, to: nid })
    })
  })
  return { nodes, edges }
}

function mergeEdges(oldE, addE) {
  const out = [...(oldE || [])]
  const key = (e) => e.from + '>' + e.to
  const seen = new Set(out.map(key))
  ;(addE || []).forEach(e => { if (!seen.has(key(e))) { seen.add(key(e)); out.push(e) } })
  return out
}

/* 发送整个项目到画布：刷新 ① 项目画布、② 项目内容、③ 各集画布（已存在的保留位置与用户追加的节点） */
export async function sendProjectToCanvas(pid, opts = {}) {
  if (!pid) return ''
  const b = await loadBundle(pid)
  const name = opts.projectName || b.project.name || '未命名项目'
  const rootId = cvRootId(pid), treeId = cvTreeId(pid)
  cvEnsure(rootId, name + ' · 画布', 'project', pid, pid)
  cvEnsure(treeId, name + ' · 项目内容', 'project_tree', pid, pid)
  const r = buildRoot(pid, b)
  cvSave(rootId, cvMergeNodes(cvNodes(rootId), r.nodes), mergeEdges(cvEdges(rootId), r.edges))
  const t = buildTree(pid, b)
  cvSave(treeId, cvMergeNodes(cvNodes(treeId), t.nodes), mergeEdges(cvEdges(treeId), t.edges))
  b.scripts.forEach((sc, i) => {
    const eid = cvEpId(sc.id)
    cvEnsure(eid, '第' + (i + 1) + '集 · ' + stripEp(sc.title) + ' · 画布', 'script', sc.id, pid)
    const e = buildEpisode(pid, sc, b)
    const old = cvNodes(eid)
    const add = old.length ? e.nodes.filter(n => !old.some(o => o.id === n.id)) : e.nodes
    cvSave(eid, cvMergeNodes(old, add), mergeEdges(cvEdges(eid), e.edges))
  })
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
