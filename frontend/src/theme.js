/* 全局主题配色：主菜单底部 8 色卡（仅深色模式生效；第 1 个「原」为当前配色方案）
 * 点击后对界面 CSS 的主色 / 强调色 / 背景色做色相映射，语义绿红保留，图片与画布编辑页不受影响。
 */
export const ACCENT_THEMES = [
  { id: 'default', name: '原 · 经典蓝', dot: '#4c8dff', hue: null },
  { id: 'violet', name: '紫罗兰', dot: '#8b5cf6', hue: 262 },
  { id: 'pink', name: '樱花粉', dot: '#ec4899', hue: 328 },
  { id: 'rose', name: '玫红', dot: '#f43f5e', hue: 350 },
  { id: 'orange', name: '珊瑚橙', dot: '#f97316', hue: 22 },
  { id: 'amber', name: '琥珀金', dot: '#f59e0b', hue: 38 },
  { id: 'emerald', name: '翠绿', dot: '#10b981', hue: 160 },
  { id: 'cyan', name: '青碧', dot: '#06b6d4', hue: 190 },
]

let _baseCss = null
const _cache = {}
let _observer = null
let _current = 'default'

function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn
  let h = 0
  if (d !== 0) {
    if (mx === r) h = ((g - b) / d) % 6
    else if (mx === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
    h *= 60
    if (h < 0) h += 360
  }
  const s = mx === 0 ? 0 : d / mx
  return [h, s, mx]
}

function hsvToRgb(h, s, v) {
  const c = v * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = v - c
  let r = 0, g = 0, b = 0
  if (h < 60) { r = c; g = x } else if (h < 120) { r = x; g = c }
  else if (h < 180) { g = c; b = x } else if (h < 240) { g = x; b = c }
  else if (h < 300) { r = x; b = c } else { r = c; b = x }
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)]
}

/* 色相映射：仅强调色与亮色状态映射到目标色相；背景与模块底色保持原色；语义绿(90-164)与纯红(345-12)保留 */
function mapHue(h, hue) {
  if (h >= 13 && h <= 89) return hue + (h - 45) * 0.12
  if (h >= 165 && h <= 265) return hue + (h - 210) * 0.12
  if (h >= 280 && h <= 344) return hue + (h - 312) * 0.1
  return null
}

function shiftColor(r, g, b, hue) {
  const [h, s, v] = rgbToHsv(r, g, b)
  if (s < 0.15 || v < 0.20) return null
  const nh = mapHue(h, hue)
  if (nh == null) return null
  const nn = ((nh % 360) + 360) % 360
  return hsvToRgb(nn, s, v)
}

function transformCss(css, hue) {
  let out = css.replace(/#[0-9a-fA-F]{6}\b/g, (m) => {
    const r = parseInt(m.slice(1, 3), 16), g = parseInt(m.slice(3, 5), 16), b = parseInt(m.slice(5, 7), 16)
    const c = shiftColor(r, g, b, hue)
    if (!c) return m
    return '#' + c.map(n => n.toString(16).padStart(2, '0')).join('')
  })
  out = out.replace(/(rgba?)\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(\s*,\s*[^)]+)?\)/g, (m, fn, rs, gs, bs, rest) => {
    const r = Number(rs), g = Number(gs), b = Number(bs)
    if (r > 255 || g > 255 || b > 255) return m
    const c = shiftColor(r, g, b, hue)
    if (!c) return m
    return fn + '(' + c[0] + ', ' + c[1] + ', ' + c[2] + (rest || '') + ')'
  })
  return out
}

async function loadBaseCss() {
  if (_baseCss) return _baseCss
  const links = [...document.querySelectorAll('link[rel="stylesheet"]')].filter(l => l.href && l.href.includes('/assets/'))
  let txt = ''
  for (const l of links) {
    try {
      const r = await fetch(l.href)
      if (r.ok) txt += '\n' + await r.text()
    } catch (e) {}
  }
  _baseCss = txt
  return txt
}

/* 画布编辑页固定主题；浅色模式固定原配色（不生效） */
function syncLock() {
  const st = document.getElementById('accent-theme-css')
  if (!st) return
  const th = ACCENT_THEMES.find(t => t.id === _current)
  const locked = document.body.classList.contains('cvs-fixed-theme') || document.body.classList.contains('light')
  st.disabled = !th || !th.hue || locked
}

export function applyAccentTheme(id) {
  const theme = ACCENT_THEMES.find(t => t.id === id) || ACCENT_THEMES[0]
  _current = theme.id
  try { localStorage.setItem('aistudio_accent', theme.id) } catch (e) {}
  document.documentElement.setAttribute('data-accent', theme.id)
  let st = document.getElementById('accent-theme-css')
  if (!theme.hue) {
    if (st) st.disabled = true
    return
  }
  if (st && _cache[theme.id]) {
    st.textContent = _cache[theme.id]
    syncLock()
    return
  }
  loadBaseCss().then(txt => {
    if (!txt) return
    if (!_cache[theme.id]) _cache[theme.id] = transformCss(txt, theme.hue)
    let s = document.getElementById('accent-theme-css')
    if (!s) {
      s = document.createElement('style')
      s.id = 'accent-theme-css'
      document.head.appendChild(s)
    }
    s.textContent = _cache[theme.id]
    syncLock()
  })
}

export function initAccentTheme() {
  if (!_observer && document.body) {
    _observer = new MutationObserver(syncLock)
    _observer.observe(document.body, { attributes: true, attributeFilter: ['class'] })
  }
  let id = 'default'
  try { id = localStorage.getItem('aistudio_accent') || 'default' } catch (e) {}
  applyAccentTheme(id)
}
