import { useEffect, useMemo, useRef, useState } from 'react'
import { get, post, del } from '../api.js'
import { uiConfirm, uiAlert } from '../ui.js'
import { EXTRA_KINDS, KINDS, kindText } from '../assetsConstants.js'

/* 素材库视图与类型筛选：按项目记忆（{pid: {view, kindFilter}}，只存当前浏览器） */
const PREF_KEY = 'aistudio_assets_prefs_by_pid'
const VIEW_KEYS = ['big', 'small', 'list', 'detail']
const KIND_KEYS = new Set([...(KINDS || []), ...(EXTRA_KINDS || [])].map(x => x && x.k).filter(Boolean))
const readPrefMap = () => {
  try { const m = JSON.parse(localStorage.getItem(PREF_KEY) || 'null'); return (m && typeof m === 'object' && !Array.isArray(m)) ? m : {} } catch (e) { return {} }
}
const loadPref = (pid) => {
  const raw = pid ? (readPrefMap()[pid] || {}) : {}
  const view = VIEW_KEYS.includes(raw.view) ? raw.view : 'big'
  const kindFilter = (typeof raw.kindFilter === 'string' && (!raw.kindFilter || KIND_KEYS.has(raw.kindFilter))) ? raw.kindFilter : ''
  return { view, kindFilter }
}

/* 素材库页：列表加载 / 筛选 / 多选 / 登记入库 / 引用到项目 / 删除登记 / 预览 */
export default function useAssets({ pid, now }) {
  const [assets, setAssets] = useState([])
  const [projects, setProjects] = useState([])
  const [loading, setLoading] = useState(true)
  const [kindFilter, setKindFilterState] = useState(() => loadPref(pid).kindFilter)
  const [q, setQ] = useState('')
  const [view, setViewState] = useState(() => loadPref(pid).view)
  const [sel, setSel] = useState(() => new Set())
  const [crossRef, setCrossRef] = useState(true)

  const savePref = (patch) => {
    if (!pid) return
    try {
      const map = readPrefMap()
      map[pid] = { ...loadPref(pid), ...patch }
      localStorage.setItem(PREF_KEY, JSON.stringify(map))
    } catch (e) {}
  }
  const setKindFilter = (v) => { setKindFilterState(v); savePref({ kindFilter: v }) }
  const setView = (v) => { setViewState(v); savePref({ view: v }) }
  /* 切换项目：重新读取该项目自己的视图与类型筛选 */
  useEffect(() => { const p = loadPref(pid); setViewState(p.view); setKindFilterState(p.kindFilter) }, [pid])

  const [rProj, setRProj] = useState('')
  const [rKind, setRKind] = useState('CHR')
  const [rName, setRName] = useState('')
  const [rPath, setRPath] = useState('')
  const [rFile, setRFile] = useState(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [msgBad, setMsgBad] = useState(false)
  const fileRef = useRef(null)

  const [preview, setPreview] = useState(null)
  const [quoteOpen, setQuoteOpen] = useState(false)
  const [quotePid, setQuotePid] = useState('')

  const say = (s, bad = false) => { setMsg(s); setMsgBad(bad) }

  const load = async () => {
    try {
      const [a, p] = await Promise.all([get('/api/assets'), get('/api/projects')])
      const rows = Array.isArray(a) ? a : []
      setAssets(rows)
      setProjects(Array.isArray(p) ? p : [])
      const alive = new Set(rows.map(x => x.id))
      setSel(prev => new Set([...prev].filter(id => alive.has(id))))
    } catch (e) {
      say(e.message || '加载失败', true)
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => { load() }, [])

  const pMap = useMemo(() => Object.fromEntries(projects.map(p => [p.id, p.name])), [projects])

  const list = useMemo(() => {
    const kw = q.trim().toLowerCase()
    return assets.filter(a => {
      if (!crossRef && pid && a.project_id && a.project_id !== pid) return false
      if (kindFilter && (a.kind || '') !== kindFilter) return false
      if (kw) {
        const hay = `${a.name || ''} ${a.path || ''} ${kindText(a.kind)} ${pMap[a.project_id] || ''}`.toLowerCase()
        if (!hay.includes(kw)) return false
      }
      return true
    })
  }, [assets, crossRef, pid, kindFilter, q, pMap])

  const abnormal = useMemo(() => list.filter(a => a.exists === false).length, [list])

  const toggleSel = (id) => setSel(prev => {
    const n = new Set(prev)
    if (n.has(id)) n.delete(id); else n.add(id)
    return n
  })
  const selectAll = () => setSel(new Set(list.map(a => a.id)))
  const clearSel = () => setSel(new Set())

  const pickFile = (f) => {
    setRFile(f || null)
    if (f && !rName.trim() && !rPath.trim()) setRName(f.name.replace(/\.[^.]+$/, ''))
  }

  const doRegister = async () => {
    if (busy) return
    say('')
    if (!rFile && !rPath.trim()) { say('给出文件路径，或先用「选择文件」落盘', true); return }
    setBusy(true)
    try {
      let j
      if (rFile) {
        const fd = new FormData()
        fd.append('file', rFile)
        fd.append('kind', rKind)
        fd.append('project_id', rProj)
        fd.append('name', rName.trim())
        const r = await fetch('/api/assets/upload', { method: 'POST', body: fd })
        j = await r.json().catch(() => ({}))
        if (!r.ok) throw new Error(j.detail || '上传失败')
      } else {
        j = await post('/api/assets/register', { kind: rKind, project_id: rProj, name: rName.trim(), path: rPath.trim() })
      }
      say((j.updated ? '同文件已在库，已更新条目：' : '已登记：') + (j.asset?.name || ''))
      setRName(''); setRPath(''); setRFile(null)
      if (fileRef.current) fileRef.current.value = ''
      await load()
      if (now) now()
    } catch (e) {
      say(e.message || '登记失败', true)
    } finally {
      setBusy(false)
    }
  }

  const openQuote = () => {
    if (!sel.size) { say('请先勾选要引用的素材', true); return }
    if (!projects.length) { say('请先创建项目', true); return }
    setQuotePid(pid || projects[0].id)
    setQuoteOpen(true)
  }
  const doQuote = async () => {
    if (!quotePid) { say('先选择项目', true); return }
    try {
      const j = await post('/api/assets/quote', { ids: [...sel], project_id: quotePid })
      setQuoteOpen(false)
      say(`素材已引用到「${pMap[quotePid] || ''}」（新增 ${j.added || 0} 项${j.skipped ? `，跳过 ${j.skipped} 项` : ''}）`)
      await load()
      if (now) now()
    } catch (e) {
      uiAlert(e.message || '引用失败')
    }
  }

  const removeAsset = async (a) => {
    if (!(await uiConfirm(`仅从素材库解除登记「${a.name || a.path}」？磁盘文件会保留。`))) return
    try {
      await del('/api/assets/' + a.id)
      if (preview && preview.id === a.id) setPreview(null)
      setSel(prev => { const n = new Set(prev); n.delete(a.id); return n })
      say('已从素材库解除登记：' + (a.name || ''))
      await load()
      if (now) now()
    } catch (e) {
      uiAlert(e.message || '删除失败')
    }
  }

  const removeSelected = async () => {
    const ids = [...sel]
    if (!ids.length) { say('请先勾选要删除的素材', true); return }
    if (!(await uiConfirm(`从素材库删除所选 ${ids.length} 项？仅解除登记，磁盘文件会保留。`))) return
    let ok = 0, fail = 0, lastErr = ''
    for (const id of ids) {
      try { await del('/api/assets/' + id); ok += 1 } catch (e) { fail += 1; lastErr = e.message || String(e) }
    }
    setSel(new Set())
    say(`已解除登记 ${ok} 项` + (fail ? `，失败 ${fail} 项（${String(lastErr).slice(0, 80)}）` : ''), !!fail)
    await load()
    if (now) now()
  }

  return {
    assets, projects, loading, kindFilter, setKindFilter, q, setQ, view, setView, sel, toggleSel, selectAll, clearSel,
    crossRef, setCrossRef, rProj, setRProj, rKind, setRKind, rName, setRName, rPath, setRPath, rFile, rFileSet: setRFile,
    busy, msg, msgBad, fileRef, preview, setPreview, quoteOpen, setQuoteOpen, quotePid, setQuotePid,
    load, pMap, list, abnormal, pickFile, doRegister, openQuote, doQuote, removeAsset, removeSelected,
  }
}
