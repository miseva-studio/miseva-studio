/* 模型服务商类型判断：本机 Local AI（6010）算本地模型；AGENT 模式只能使用 API（远程）模型 */
export const isLocalProvider = (p) => {
  const base = String((p && p.base_url) || '').trim().toLowerCase()
  if (!base) return false
  try {
    const u = new URL(base.replace(/\{[^}]+\}/g, 'placeholder'))
    const h = u.hostname.toLowerCase()
    const loop = ['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]'].includes(h) || /^127\./.test(h)
    if (!loop) return false
    return String(u.port || '') === '6010'
  } catch (e) {
    return /127\.0\.0\.1:6010|localhost:6010/.test(base)
  }
}

export const isApiProvider = (p) => !!(p && String(p.base_url || '').trim() && !isLocalProvider(p))

/* 可用于 AGENT 的 API 文本模型服务商 */
export const apiLlmProviders = (providers) => (providers || []).filter(p => {
  if (!p || p.enabled === 0) return false
  if (p.kind && p.kind !== 'llm') return false
  return isApiProvider(p)
})
