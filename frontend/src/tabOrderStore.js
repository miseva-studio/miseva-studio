/* 按项目记忆页签顺序（公共存储约定，供短剧工作室 / 后期工作台 / 项目系统 / 画布 / 素材库复用）。
   每个作用域一个 localStorage key，值为 { 项目id: [页签key,...] }；读取时把缺失的页签按默认顺序补在末尾。 */
export const TAB_ORDER_SCOPES = {
  scripts: { key: 'aistudio_scr_tab_order_by_pid', legacy: 'aistudio_scr_tab_order', label: '短剧工作室页签' },
  post: { key: 'aistudio_po_tab_order_by_pid', label: '后期工作台子页签' },
  rail: { key: 'aistudio_rail_tab_order_by_pid', label: '项目系统主导航' },
  canvas: { key: 'aistudio_cv_tab_order_by_pid', label: '画布右栏工具' },
  assets: { key: 'aistudio_as_tab_order_by_pid', label: '素材库视图切换' },
}

export const scopeKey = (scope) => (TAB_ORDER_SCOPES[scope] && TAB_ORDER_SCOPES[scope].key) || ('aistudio_tab_order_' + scope)

/* 素材库偏好（当前视图 + 类型筛选）：{ 项目id: { view, kindFilter } }；随页签顺序导出/导入一起带走 */
export const ASSET_VIEW_KEYS = ['big', 'small', 'list', 'detail']
export const ASSET_PREF_KEY = 'aistudio_assets_prefs_by_pid'

export function readAssetPrefsMap() {
  try {
    const m = JSON.parse(localStorage.getItem(ASSET_PREF_KEY) || 'null')
    return (m && typeof m === 'object' && !Array.isArray(m)) ? m : {}
  } catch (e) { return {} }
}

export function writeAssetPrefsMap(map) {
  try { localStorage.setItem(ASSET_PREF_KEY, JSON.stringify(map || {})) } catch (e) {}
}

export function cleanAssetPref(raw) {
  const r = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {}
  const view = ASSET_VIEW_KEYS.includes(r.view) ? r.view : 'big'
  const kindFilter = typeof r.kindFilter === 'string' ? r.kindFilter.trim() : ''
  return { view, kindFilter }
}

export function loadAssetPref(pid) {
  const m = readAssetPrefsMap()
  return cleanAssetPref(pid ? m[pid] : null)
}

export function saveAssetPref(pid, patch) {
  if (!pid) return
  try {
    const m = readAssetPrefsMap()
    m[pid] = { ...cleanAssetPref(m[pid]), ...(patch || {}) }
    writeAssetPrefsMap(m)
  } catch (e) {}
}

export function readOrderMap(scope) {
  try {
    const m = JSON.parse(localStorage.getItem(scopeKey(scope)) || 'null')
    return (m && typeof m === 'object' && !Array.isArray(m)) ? m : {}
  } catch (e) { return {} }
}

export function writeOrderMap(scope, map) {
  try { localStorage.setItem(scopeKey(scope), JSON.stringify(map || {})) } catch (e) {}
}

/* 只保留合法页签 key（valid 为空 / 未传时不校验，仅去空、去重、保序） */
export function cleanOrder(arr, valid) {
  if (!Array.isArray(arr)) return []
  const set = Array.isArray(valid) && valid.length ? new Set(valid) : null
  const out = []
  arr.forEach(k => {
    if (typeof k !== 'string' || !k.trim()) return
    const key = k.trim()
    if (set && !set.has(key)) return
    if (!out.includes(key)) out.push(key)
  })
  return out
}

/* 读取某作用域在某项目下的顺序；无专属记录时回退旧全局键（仅 scripts）再回退默认 */
export function loadTabOrder(scope, pid, defaults) {
  const defs = Array.isArray(defaults) ? defaults : []
  const map = readOrderMap(scope)
  const own = pid ? map[pid] : null
  const cleaned = cleanOrder(own, defs)
  if (cleaned.length) return [...cleaned, ...defs.filter(k => !cleaned.includes(k))]
  const legacyKey = (TAB_ORDER_SCOPES[scope] || {}).legacy
  if (legacyKey) {
    try {
      const raw = JSON.parse(localStorage.getItem(legacyKey) || 'null')
      const old = cleanOrder(raw, defs)
      if (old.length) return [...old, ...defs.filter(k => !old.includes(k))]
    } catch (e) {}
  }
  return [...defs]
}

export function saveTabOrder(scope, pid, arr) {
  if (!pid) return
  try {
    const map = readOrderMap(scope)
    map[pid] = Array.isArray(arr) ? arr : []
    writeOrderMap(scope, map)
  } catch (e) {}
}

/* 把已保存的顺序与默认顺序合并成最终顺序（未知 key 丢弃、缺失 key 追加） */
export function effectiveOrder(order, defaults) {
  const defs = Array.isArray(defaults) ? defaults : []
  const kept = cleanOrder(order, defs)
  return [...kept, ...defs.filter(k => !kept.includes(k))]
}

/* 导出配置：本机所有作用域的按项目顺序；currentByScope 用于把当前页正在用的顺序写入当前项目。
   opts.onlyCurrent=true 时只导出当前项目（避免交接时带上其它项目 id），文件名也带 current。 */
export function buildExportPayload(pid, defaultsByScope, labelsByScope, currentByScope, opts) {
  const onlyCurrent = !!(opts && opts.onlyCurrent)
  const scopes = {}
  const outDefaults = {}
  const outLabels = {}
  let scriptsMap = {}
  let prefsMap = readAssetPrefsMap()
  if (onlyCurrent) {
    const one = {}
    if (pid && prefsMap[pid]) one[pid] = cleanAssetPref(prefsMap[pid])
    prefsMap = one
  }
  Object.keys(TAB_ORDER_SCOPES).forEach(sc => {
    let map = { ...readOrderMap(sc) }
    const cur = currentByScope && currentByScope[sc]
    if (pid && Array.isArray(cur)) map[pid] = cur
    if (onlyCurrent) {
      const one = {}
      if (pid && map[pid]) one[pid] = map[pid]
      map = one
    }
    scopes[sc] = { label: TAB_ORDER_SCOPES[sc].label, byPid: map }
    if (sc === 'scripts') scriptsMap = map
    if (defaultsByScope && defaultsByScope[sc]) outDefaults[sc] = defaultsByScope[sc]
    if (labelsByScope && labelsByScope[sc]) outLabels[sc] = labelsByScope[sc]
  })
  if (scopes.assets) scopes.assets.prefs = prefsMap
  return {
    app: 'miseva', kind: 'tab_orders', version: 2, current: pid || '', onlyCurrent: !!onlyCurrent, exportedAt: new Date().toISOString(),
    note: (onlyCurrent ? '仅当前项目的页签顺序：' : '按项目记忆的页签顺序：') + 'scopes.<作用域>.byPid = {项目id: [页签key,...]}；scopes.assets.prefs = {项目id: {view,kindFilter}}；导入时按作用域合并（旧版 byPid / order 数组也兼容）。',
    defaults: outDefaults, labels: outLabels, byPid: scriptsMap, scopes,
  }
}

/* 导入配置：支持新格式 scopes.*.byPid、旧格式 byPid（scripts）、{order:[...]} / 纯数组（当前项目 scripts） */
export function importTabOrderPayload(data, pid, opts) {
  const defaultsByScope = (opts && opts.defaultsByScope) || {}
  const updates = {}
  const prefUpdates = {}
  if (Array.isArray(data)) {
    const ord = cleanOrder(data, defaultsByScope.scripts)
    if (ord.length && pid) updates.scripts = { [pid]: ord }
  } else if (data && typeof data === 'object') {
    if (data.scopes && typeof data.scopes === 'object' && !Array.isArray(data.scopes)) {
      Object.entries(data.scopes).forEach(([sc, v]) => {
        const src = (v && typeof v === 'object' && !Array.isArray(v)) ? v.byPid : null
        if (src && typeof src === 'object') {
          const m = {}
          Object.entries(src).forEach(([k, arr]) => {
            const ord = cleanOrder(arr, defaultsByScope[sc])
            if (k && ord.length) m[k] = ord
          })
          if (Object.keys(m).length) updates[sc] = m
        }
        // 素材库偏好（当前视图 + 类型筛选）：随文件一起导入
        if (sc === 'assets' && v && typeof v === 'object' && v.prefs && typeof v.prefs === 'object' && !Array.isArray(v.prefs)) {
          Object.entries(v.prefs).forEach(([k, p]) => {
            if (k && p && typeof p === 'object' && !Array.isArray(p)) prefUpdates[k] = cleanAssetPref(p)
          })
        }
      })
    }
    if (!Object.keys(updates).length) {
      const src = (data.byPid && typeof data.byPid === 'object' && !Array.isArray(data.byPid)) ? data.byPid : null
      if (src) {
        const m = {}
        Object.entries(src).forEach(([k, arr]) => { const ord = cleanOrder(arr, defaultsByScope.scripts); if (k && ord.length) m[k] = ord })
        if (Object.keys(m).length) updates.scripts = m
      } else {
        const raw = Array.isArray(data.order) ? data.order : (Array.isArray(data.tabs) ? data.tabs : [])
        const ord = cleanOrder(raw, defaultsByScope.scripts)
        if (ord.length && pid) updates.scripts = { [pid]: ord }
      }
    }
  }
  let count = 0
  const touched = []
  let currentApplied = false
  Object.entries(updates).forEach(([sc, m]) => {
    const map = readOrderMap(sc)
    Object.entries(m).forEach(([k, arr]) => { map[k] = arr; count++ })
    writeOrderMap(sc, map)
    touched.push(sc)
    if (pid && m[pid]) currentApplied = true
  })
  if (Object.keys(prefUpdates).length) {
    const pm = readAssetPrefsMap()
    Object.entries(prefUpdates).forEach(([k, p]) => { pm[k] = p; count++ })
    writeAssetPrefsMap(pm)
    if (!touched.includes('assets')) touched.push('assets')
    if (pid && prefUpdates[pid]) currentApplied = true
  }
  if (!count) return { ok: false, msg: '导入失败：文件里没有可识别的页签顺序', count: 0, touched: [], currentApplied: false }
  return { ok: true, count, touched, currentApplied }
}
