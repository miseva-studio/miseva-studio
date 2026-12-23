export const TYPE_LABEL = { image: '图片', video: '视频', prompt: '提示词', script: '剧本', asset: '资产', polish: '润色', workflow: '工作流', chat: 'AI 对话', llm: '大模型', canvas: '画布' }
const KIND_LABEL = {
  chat: 'AI 对话', storyboard: '剧本', resplit: '剧本', segments: '剧本', segments_all: '剧本', transitions: '剧本',
  shot_prompt: '提示词', prompt_fix: '提示词', prompt_translate: '提示词',
  asset_extract: '资产', asset_optimize: '资产', polish: '润色', take: '视频',
}
export const typeLabel = (t) => {
  if (!t) return '任务'
  const k = (t.payload || {}).kind
  if (t.type === 'llm' && KIND_LABEL[k]) return KIND_LABEL[k]
  return TYPE_LABEL[t.type] || t.type || '任务'
}
export const typeKey = (t) => {
  if (!t) return ''
  const k = (t.payload || {}).kind
  if (t.type === 'llm' && KIND_LABEL[k]) {
    const hit = Object.keys(TYPE_LABEL).find(x => TYPE_LABEL[x] === KIND_LABEL[k])
    if (hit) return hit
  }
  return t.type || ''
}
export const STATUS_TEXT = { pending: '排队', running: '进行中', done: '已完成', failed: '失败', cancelled: '已停止' }
export const PAGE_OF = { image: '#/images', video: '#/video', workflow: '#/workflows', canvas: '#/canvas', prompt: '#/scripts', script: '#/scripts', asset: '#/scripts' }
export const TABS = [['all', '全部'], ['running', '进行中'], ['pending', '排队'], ['done', '已完成'], ['failed', '失败'], ['cancelled', '已停止']]

export const fmtTime = (t) => {
  if (!t) return '—'
  const d = new Date(t * 1000)
  const p = (v) => String(v).padStart(2, '0')
  return `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
export const fmtFull = (t) => {
  if (!t) return '—'
  const d = new Date(t * 1000)
  const p = (v) => String(v).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}
export const taskName = (t) => {
  const p = t.payload || {}, r = t.result || {}
  const s = p.prompt || r.prompt || p.name || p.title || p.workflow || p.wid || p.shot_id || ''
  return String(s).trim() || typeLabel(t)
}
export const taskSource = (t) => {
  const p = t.payload || {}, r = t.result || {}
  if (p.source || r.source) return p.source || r.source
  if (p.provider_id || r.provider) return '云端'
  return '本机'
}
export const taskDetail = (t) => {
  const p = t.payload || {}, r = t.result || {}
  if (t.status === 'failed') return t.error || '执行失败'
  if (t.status === 'done') {
    const a = Array.isArray(r.assets) ? r.assets[0] : null
    const path = r.path || r.url || r.message || (a && (a.path || a.url || a.filename)) || ''
    if (path) return '已完成：' + String(path)
    if (r.asset_id) return '已生成素材 ' + r.asset_id
    return '执行完成'
  }
  const tip = p.prompt ? '：' + String(p.prompt).slice(0, 40) : ''
  if (t.status === 'running') return '正在执行' + tip
  return '等待调度' + tip
}
export const resultUrl = (t) => {
  const r = t.result || {}
  const clean = (u) => String(u).replace(/^\/+/, '')
  if (r.url) return r.url
  if (r.path) return '/media/' + clean(r.path).replace(/^media\//, '')
  const a = Array.isArray(r.assets) ? r.assets[0] : null
  if (a) {
    if (a.url) return a.url
    if (a.path) return '/media/' + clean(a.path)
  }
  return ''
}
