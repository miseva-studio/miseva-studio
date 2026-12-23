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

  const loadOutline = async () => {
    if (!pid) return
    try {
      const o = await get('/api/projects/' + pid + '/outline') || {}
      setOutline({ synopsis: o.synopsis || '', worldview: o.worldview || '', characters: o.characters || '', outline: o.outline || '', notes: o.notes || '' })
      setOutlineTip('')
    } catch (e) { setOutline(EMPTY) }
  }
  const saveOutline = async (silent) => {
    if (!pid) return
    clearTimeout(outlineTimer.current)
    setOutlineBusy(true)
    try {
      await post('/api/projects/' + pid + '/outline', outlineRef.current || outline)
      if (silent) setOutlineTip('已自动保存 ' + new Date().toLocaleTimeString())
      else { setOutlineTip('已保存 ' + new Date().toLocaleTimeString()); say('大纲已保存') }
    } catch (e) { say('大纲保存失败：' + (e.message || e)) }
    setOutlineBusy(false)
  }
  const queueOutlineSave = () => {
    clearTimeout(outlineTimer.current)
    outlineTimer.current = setTimeout(() => { saveOutline(true) }, 900)
  }

  useEffect(() => {
    if (pid && mode === 'outline') loadOutline()
  }, [mode, pid])
  useEffect(() => () => clearTimeout(outlineTimer.current), [])

  return { outline, setOutline, outlineBusy, outlineTip, loadOutline, saveOutline, queueOutlineSave }
}
