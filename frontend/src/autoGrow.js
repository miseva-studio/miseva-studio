import { useEffect } from 'react'

/* Agent 输入框自动增高：随文字变多向下延伸，最多显示 15 行，超出后内部滚动 */
export const MAX_INPUT_LINES = 15

export function fitTextarea(el, maxLines = MAX_INPUT_LINES) {
  if (!el) return
  // 空内容直接交回 CSS 高度（避免 placeholder 折行影响 scrollHeight）
  if (!el.value) {
    el.style.height = ''
    el.style.overflowY = ''
    return
  }
  const cs = window.getComputedStyle(el)
  let lh = parseFloat(cs.lineHeight)
  if (!lh || Number.isNaN(lh)) lh = (parseFloat(cs.fontSize) || 14) * 1.45
  const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0)
  const bd = (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0)
  const maxH = Math.ceil(lh * maxLines + pad + bd)
  const minH = parseFloat(cs.minHeight) || 0
  el.style.height = 'auto'
  const sh = el.scrollHeight + bd
  const target = Math.max(Math.min(sh, maxH), Math.min(minH, maxH))
  el.style.height = target + 'px'
  el.style.overflowY = sh > maxH ? 'auto' : 'hidden'
}

/* React hook：value 变化时自动增高；active=false 时清掉内联高度，交回 CSS */
export function useAutoGrow(ref, value, maxLines = MAX_INPUT_LINES, active = true) {
  useEffect(() => {
    const el = ref && ref.current
    if (!el) return
    if (!active) {
      el.style.height = ''
      el.style.overflowY = ''
      return
    }
    fitTextarea(el, maxLines)
  }, [value, maxLines, active])
}
