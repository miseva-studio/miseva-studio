import { useEffect, useRef, useState } from 'react'
import { get, post } from '../api.js'

export const LINK_TYPES = ['硬切', '文字承接', '空镜', '尾帧承接', '待处理']

/* 项目级镜头衔接：读取 / 保存 / 单段循环 / 大模型判定 / 批量设置
   确认按集独立：传入 scriptId 只操作该集，不传则保持旧的全项目语义；带 pid 竞态保护 */
export default function useProjectTransitions({ pid, mode, segments, shots, loadShots }) {
  const [linkOpen, setLinkOpen] = useState(false)
  const [linkMap, setLinkMap] = useState({})
  const [linkConfirmed, setLinkConfirmed] = useState(false)
  const [confirmedScripts, setConfirmedScripts] = useState({})
  const [linkBusy, setLinkBusy] = useState('')
  const [linkTip, setLinkTip] = useState('')
  const pidRef = useRef(pid)
  pidRef.current = pid

  const applyState = (r) => {
    setLinkMap((r && r.links) || {})
    setConfirmedScripts((r && r.confirmed_scripts) || {})
    setLinkConfirmed(!!(r && r.confirmed))
  }

  const saveLinks = async (next, confirmed, scriptId) => {
    const forPid = pid
    const sid = scriptId || ''
    setLinkMap(next)
    if (confirmed !== undefined) {
      if (sid) setConfirmedScripts(m => ({ ...m, [sid]: !!confirmed }))
      else setLinkConfirmed(!!confirmed)
    }
    try {
      const body = { links: next }
      if (confirmed !== undefined) body.confirmed = !!confirmed
      if (sid) body.script_id = sid
      const r = await post(`/api/projects/${forPid}/transitions`, body)
      if (pidRef.current !== forPid) return
      if (r && r.confirmed_scripts) applyState(r)
    } catch (e) { if (pidRef.current === forPid) setLinkTip('保存失败：' + (e.message || e)) }
  }
  const openLinks = async () => {
    const forPid = pid
    setLinkOpen(true); setLinkBusy('load'); setLinkTip('')
    try {
      const r = await get(`/api/projects/${forPid}/transitions`)
      if (pidRef.current !== forPid) return
      applyState(r)
      loadShots()
    } catch (e) { if (pidRef.current === forPid) setLinkTip('加载失败：' + (e.message || e)) }
    finally { if (pidRef.current === forPid) setLinkBusy('') }
  }
  const cycleLink = (id, scriptId) => {
    const cur = linkMap[id] || '待处理'
    const next = LINK_TYPES[(LINK_TYPES.indexOf(cur) + 1) % LINK_TYPES.length]
    saveLinks({ ...linkMap, [id]: next }, false, scriptId)
  }
  const autoLinks = async (scriptId) => {
    const forPid = pid
    const sid = scriptId || ''
    setLinkBusy('auto'); setLinkTip(sid ? '大模型正在判定本集镜头衔接…（调用剧本写作与拆段接口）' : '大模型正在判定镜头衔接…（调用剧本写作与拆段接口）')
    try {
      const body = { mode: 'llm' }
      if (sid) body.script_id = sid
      const r = await post(`/api/projects/${forPid}/transitions/auto`, body)
      if (pidRef.current !== forPid) return
      applyState(r)
      setLinkTip((r.mode === 'llm' ? '大模型已判定' : '规则判定') + (r.note ? '：' + r.note : ''))
    } catch (e) { if (pidRef.current === forPid) setLinkTip('判定失败：' + (e.message || e)) }
    finally { if (pidRef.current === forPid) setLinkBusy('') }
  }
  const setAllLinks = (type, scriptId) => {
    const sid = scriptId || ''
    const m = { ...linkMap }
    const src = (segments && segments.length) ? segments : shots
    const byScript = {}
    for (const s of (src || [])) {
      if (!s || !s.script_id) continue
      if (sid && s.script_id !== sid) continue
      if (!byScript[s.script_id]) byScript[s.script_id] = []
      byScript[s.script_id].push(s)
    }
    for (const k of Object.keys(byScript)) {
      byScript[k].sort((a, b) => (a.idx || 0) - (b.idx || 0))
      byScript[k].forEach((s, i) => { if (i > 0) m[s.id] = type })
    }
    saveLinks(m, false, sid)
    setLinkTip(sid ? ('已把本集设为「' + type + '」（首段除外）') : ('已全部设为「' + type + '」（首段除外）'))
  }
  const confirmLinks = (scriptId) => {
    const sid = scriptId || ''
    saveLinks({ ...linkMap }, true, sid)
    setLinkTip(sid ? '已确认本集衔接' : '已确认全项目衔接')
  }
  const closeLinks = () => setLinkOpen(false)

  useEffect(() => {
    setLinkMap({}); setConfirmedScripts({}); setLinkConfirmed(false); setLinkBusy(''); setLinkTip(''); setLinkOpen(false)
  }, [pid])
  useEffect(() => {
    if (pid && mode === 'segments') {
      const forPid = pid
      get(`/api/projects/${forPid}/transitions`).then(r => { if (pidRef.current === forPid) applyState(r) }).catch(() => {})
    }
  }, [pid, mode, segments.length])

  return { linkOpen, linkMap, linkConfirmed, confirmedScripts, linkBusy, linkTip, openLinks, closeLinks, cycleLink, autoLinks, setAllLinks, confirmLinks }
}
