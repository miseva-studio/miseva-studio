import { useEffect, useMemo, useState } from 'react'
import { get } from '../api.js'

/* 项目页核心数据：剧本 / 分镜 / 素材 / 历史 / 分段 / 正文缓存 */
export default function useProjectData({ pid, mode }) {
  const [scripts, setScripts] = useState([])
  const [viewId, setViewId] = useState('')
  const [loading, setLoading] = useState(true)
  const [shots, setShots] = useState([])
  const [assets, setAssets] = useState([])
  const [history, setHistory] = useState([])
  const [sbScript, setSbScript] = useState('')
  const [segments, setSegments] = useState([])
  const [scriptTab, setScriptTab] = useState('__init')
  const [segEp, setSegEp] = useState('')
  const [contentMap, setContentMap] = useState({})
  const [contentLoading, setContentLoading] = useState(false)

  const resetData = () => {
    setViewId(''); setLoading(true); setScripts([]); setShots([]); setAssets([]); setHistory([])
    setSegments([]); setScriptTab('__init'); setSegEp(''); setContentMap({})
  }

  const loadScripts = async () => {
    if (!pid) return
    try {
      const l = await get('/api/projects/' + pid + '/scripts?light=1')
      const raw = (Array.isArray(l) ? l : []).slice().sort((a, b) => (a.created_at || 0) - (b.created_at || 0))
      const numOf = (s, i) => {
        const m = String(s.title || '').match(/第\s*([0-9]+)\s*[集话章节回]/)
        return m ? parseInt(m[1], 10) : (i + 1)
      }
      const arr = raw.map((s, i) => ({ s, n: numOf(s, i), i })).sort((a, b) => (a.n - b.n) || (a.i - b.i)).map(x => x.s)
      // fix-F7: 保留本地未保存的新建草稿（__draft），刷新列表不丢
      setScripts(prev => [...arr, ...((prev || []).filter(s => s && s.__draft && !arr.some(x => x.id === s.id)))])
      setSbScript(prev => (prev && arr.some(s => s.id === prev)) ? prev : (arr[0]?.id || ''))
      setViewId(prev => (prev && (arr.some(s => s.id === prev) || String(prev).startsWith('draft-'))) ? prev : (arr[0]?.id || ''))
    } catch (e) { setScripts([]) }
    setLoading(false)
  }
  const loadShots = async (scriptId) => {
    if (!pid) return
    try {
      const sid = scriptId !== undefined ? scriptId : sbScript
      const qs = '?segmented=1' + (sid ? ('&script_id=' + encodeURIComponent(sid)) : '')
      setShots(await get('/api/projects/' + pid + '/shots' + qs) || [])
    } catch (e) { setShots([]) }
  }
  const loadSegments = async () => {
    if (!pid) return
    try {
      const arr = await get('/api/projects/' + pid + '/segments')
      const list = Array.isArray(arr) ? arr : []
      setSegments(list)
      setSegEp(prev => prev || (list[0] ? list[0].script_id : ''))
      setScriptTab(prev => prev === '__init' ? (list.length ? 'segments' : 'text') : prev)
      return list
    } catch (e) { setSegments([]); return [] }
  }
  const loadAssets = async () => {
    if (!pid) return
    try { setAssets(await get('/api/assets?project_id=' + pid) || []) } catch (e) { setAssets([]) }
  }
  const loadHistory = async () => {
    if (!pid) return
    try { setHistory(await get('/api/projects/' + pid + '/script-history') || []) } catch (e) { setHistory([]) }
  }

  useEffect(() => {
    if (!pid) return
    if (mode === 'script') loadScripts()
    if (mode === 'assets') loadAssets()
    if (mode === 'segments') loadSegments()
    if (mode === 'storyboard') { loadAssets(); loadScripts() }
    if (mode === 'edit') { loadAssets() }
    if (mode === 'history') { loadHistory(); loadScripts() }
  }, [mode, pid])
  useEffect(() => {
    if (mode === 'storyboard' && pid && sbScript) loadShots(sbScript)
  }, [mode, pid, sbScript])

  const activeScript = useMemo(() => scripts.find(s => s.id === viewId) || scripts[0] || null, [scripts, viewId])
  const activeId = activeScript ? activeScript.id : ''
  const activeContent = activeId && contentMap[activeId] !== undefined ? contentMap[activeId] : null
  const fetchContent = async (sid) => {
    const r = await get('/api/scripts/' + sid)
    const c = (r && typeof r.content === 'string') ? r.content : ''
    setContentMap(mp => ({ ...mp, [sid]: c }))
    return c
  }
  useEffect(() => {
    if (!activeId || mode !== 'script') return
    if (contentMap[activeId] !== undefined) return
    let live = true
    setContentLoading(true)
    get('/api/scripts/' + activeId)
      .then(r => { if (live) setContentMap(mp => ({ ...mp, [activeId]: (r && typeof r.content === 'string') ? r.content : '' })) })
      .catch(() => { if (live) setContentMap(mp => ({ ...mp, [activeId]: '' })) })
      .finally(() => { if (live) setContentLoading(false) })
    return () => { live = false }
  }, [activeId, mode])
  const assetMap = useMemo(() => { const m = {}; assets.forEach(a => { m[a.id] = a }); return m }, [assets])

  return {
    scripts, setScripts, viewId, setViewId, loading, shots, setShots, assets, setAssets, history, setHistory,
    sbScript, setSbScript, segments, setSegments, scriptTab, setScriptTab, segEp, setSegEp,
    contentMap, setContentMap, contentLoading, activeScript, activeId, activeContent, fetchContent,
    loadScripts, loadShots, loadSegments, loadAssets, loadHistory, assetMap, resetData,
  }
}
