import { useEffect, useState } from 'react'
import { get, post } from '../api.js'

export const LINK_TYPES = ['硬切', '文字承接', '空镜', '尾帧承接', '待处理']

/* 项目级镜头衔接：读取 / 保存 / 单段循环 / 大模型判定 / 批量设置 */
export default function useProjectTransitions({ pid, mode, segments, shots, loadShots }) {
  const [linkOpen, setLinkOpen] = useState(false)
  const [linkMap, setLinkMap] = useState({})
  const [linkConfirmed, setLinkConfirmed] = useState(false)
  const [linkBusy, setLinkBusy] = useState('')
  const [linkTip, setLinkTip] = useState('')

  const saveLinks = async (next, confirmed) => {
    setLinkMap(next)
    if (confirmed !== undefined) setLinkConfirmed(confirmed)
    try { await post(`/api/projects/${pid}/transitions`, { links: next, confirmed: confirmed !== undefined ? confirmed : linkConfirmed }) } catch (e) { setLinkTip('保存失败：' + (e.message || e)) }
  }
  const openLinks = async () => {
    setLinkOpen(true); setLinkBusy('load'); setLinkTip('')
    try {
      const r = await get(`/api/projects/${pid}/transitions`)
      setLinkMap(r.links || {}); setLinkConfirmed(!!r.confirmed)
      loadShots()
    } catch (e) { setLinkTip('加载失败：' + (e.message || e)) }
    setLinkBusy('')
  }
  const cycleLink = (id) => {
    const cur = linkMap[id] || '待处理'
    const next = LINK_TYPES[(LINK_TYPES.indexOf(cur) + 1) % LINK_TYPES.length]
    saveLinks({ ...linkMap, [id]: next }, false)
  }
  const autoLinks = async () => {
    setLinkBusy('auto'); setLinkTip('大模型正在判定镜头衔接…（调用剧本写作与拆段接口）')
    try {
      const r = await post(`/api/projects/${pid}/transitions/auto`, { mode: 'llm' })
      setLinkMap(r.links || {}); setLinkConfirmed(false)
      setLinkTip((r.mode === 'llm' ? '大模型已判定' : '规则判定') + (r.note ? '：' + r.note : ''))
    } catch (e) { setLinkTip('判定失败：' + (e.message || e)) }
    setLinkBusy('')
  }
  const setAllLinks = (type) => {
    const m = { ...linkMap }
    const byScript = {}
    for (const s of shots) {
      if (!byScript[s.script_id]) byScript[s.script_id] = []
      byScript[s.script_id].push(s)
    }
    for (const k of Object.keys(byScript)) {
      byScript[k].sort((a, b) => (a.idx || 0) - (b.idx || 0))
      byScript[k].forEach((s, i) => { if (i > 0) m[s.id] = type })
    }
    saveLinks(m, false); setLinkTip('已全部设为「' + type + '」（首段除外）')
  }
  const confirmLinks = () => { saveLinks({ ...linkMap }, true); setLinkTip('已确认全项目衔接') }
  const closeLinks = () => setLinkOpen(false)

  useEffect(() => {
    if (pid && mode === 'segments') {
      get(`/api/projects/${pid}/transitions`).then(r => { setLinkMap(r.links || {}); setLinkConfirmed(!!r.confirmed) }).catch(() => {})
    }
  }, [pid, mode, segments.length])

  return { linkOpen, linkMap, linkConfirmed, linkBusy, linkTip, openLinks, closeLinks, cycleLink, autoLinks, setAllLinks, confirmLinks }
}
