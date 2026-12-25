import { useEffect, useRef, useState } from 'react'
import { get, post } from '../api.js'

const EMPTY = { synopsis: '', worldview: '', characters: '', outline: '', notes: '' }

/* 项目大纲：加载 + 失焦防抖保存（900ms） */
export default function useProjectOutline({ pid, mode, say }) {
  const [outline, setOutline] = useState(EMPTY)
  const [outlineBusy, setOutlineBusy] = useState(false)
  const [outlineTip, setOutlineTip] = useState('')
  const outlineRef = useRef(outline)
  outlineRef.current = outline
  const outlineTimer = useRef(null)
  const pidRef = useRef(pid)
  pidRef.current = pid

  const loadOutline = async () => {
    if (!pid) return
    const forPid = pid
    try {
      const o = await get('/api/projects/' + forPid + '/outline') || {}
      if (pidRef.current !== forPid) return
      setOutline({ synopsis: o.synopsis || '', worldview: o.worldview || '', characters: o.characters || '', outline: o.outline || '', notes: o.notes || '' })
      setOutlineTip('')
    } catch (e) { if (pidRef.current === forPid) setOutline(EMPTY) }
  }
  const saveOutline = async (silent) => {
    if (!pid) return
    const forPid = pid
    clearTimeout(outlineTimer.current)
    setOutlineBusy(true)
    try {
      await post('/api/projects/' + forPid + '/outline', outlineRef.current || outline)
      if (pidRef.current !== forPid) return
      if (silent) setOutlineTip('已自动保存 ' + new Date().toLocaleTimeString())
      else { setOutlineTip('已保存 ' + new Date().toLocaleTimeString()); say('大纲已保存') }
    } catch (e) { if (pidRef.current === forPid) say('大纲保存失败：' + (e.message || e)) }
    if (pidRef.current === forPid) setOutlineBusy(false)
  }
  const queueOutlineSave = () => {
    clearTimeout(outlineTimer.current)
    outlineTimer.current = setTimeout(() => { saveOutline(true) }, 900)
  }

  useEffect(() => {
    clearTimeout(outlineTimer.current)
    setOutline(EMPTY); setOutlineTip('')
  }, [pid])
  useEffect(() => {
    if (pid && mode === 'outline') loadOutline()
  }, [mode, pid])
  useEffect(() => () => clearTimeout(outlineTimer.current), [])

  return { outline, setOutline, outlineBusy, outlineTip, loadOutline, saveOutline, queueOutlineSave }
}
