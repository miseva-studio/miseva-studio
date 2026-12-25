/* 模型服务商类型判断：本机 / 内网地址（localhost、127.*、10.*、172.16-31.*、192.168.*、169.254.*、::1、fc00::/7、fe80::/10、.local 等）算本地模型；
   AGENT 模式只能使用公网 API（远程）模型 */
const isInternalHost = (h) => {
  const host = String(h || '').trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (!host) return false
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')
    || host.endsWith('.lan') || host.endsWith('.home') || host.endsWith('.intranet')) return true
  if (host === '::1' || host === '0:0:0:0:0:0:0:1' || host === '::' || host === '0.0.0.0') return true
  if (host.startsWith('127.')) return true
  if (/^(fc|fd|fe8|fe9|fea|feb)/i.test(host)) return true
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (m) {
    const a = Number(m[1]), b = Number(m[2])
    if (a === 0 || a === 10 || a === 127) return true
    if (a === 169 && b === 254) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 100 && b >= 64 && b <= 127) return true
    if (a >= 224) return true
    return false
  }
  return false
}

export const isLocalProvider = (p) => {
  const base = String((p && p.base_url) || '').trim().toLowerCase()
  if (!base) return false
  try {
    const u = new URL(base.replace(/\{[^}]+\}/g, 'placeholder'))
    return isInternalHost(u.hostname)
  } catch (e) {
    return /localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|::1|\.local\b|\.internal\b|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\./.test(base)
  }
}

export const isApiProvider = (p) => !!(p && String(p.base_url || '').trim() && !isLocalProvider(p))

/* 可用于 AGENT 的公网 API 文本模型服务商 */
export const apiLlmProviders = (providers) => (providers || []).filter(p => {
  if (!p || p.enabled === 0) return false
  if (p.kind && p.kind !== 'llm') return false
  return isApiProvider(p)
})
