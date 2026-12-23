export const KINDS = [
  { k: 'CHR', name: '角色 4 View', hint: 'CHR-<角色>-viewN.png' },
  { k: 'SCN', name: '场景母版/机位版', hint: 'SCN-<场景>-master.png' },
  { k: 'VFX', name: '视觉特效参考图', hint: '' },
  { k: 'PRP', name: '道具', hint: 'PRP-<道具>.png' },
  { k: 'AUD', name: '角色音色', hint: 'AUD-<角色>-voice.wav' },
  { k: 'FRAME', name: '首帧/段逐帧', hint: '' },
  { k: 'SND', name: '环境声/音效与音乐', hint: '' },
  { k: 'IMG', name: '通用图片（独立生图）', hint: '' },
  { k: 'VID', name: '视频素材/成片（可在工具箱提取尾帧与音轨）', hint: '' },
]
const KIND_MAP = Object.fromEntries(KINDS.map(x => [x.k, x]))
export const EXTRA_KINDS = [
  { k: 'image', name: '生成图片' },
  { k: 'video', name: '生成视频' },
  { k: 'audio', name: '生成音频' },
]
export const kindText = (k) => {
  if (KIND_MAP[k]) return k + ' · ' + KIND_MAP[k].name
  const ex = EXTRA_KINDS.find(x => x.k === k)
  return ex ? (k + ' · ' + ex.name) : (k || '素材')
}
export const catOf = (a) => {
  if (a.category) return a.category
  const ext = (a.path || '').split('.').pop().toLowerCase()
  if (['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif'].includes(ext)) return 'image'
  if (['wav', 'mp3', 'm4a', 'flac', 'ogg'].includes(ext)) return 'audio'
  if (['mp4', 'mov', 'mkv', 'webm'].includes(ext)) return 'video'
  return 'other'
}
export const fmtSize = (n) => {
  if (!n) return '-'
  if (n < 1024) return n + ' B'
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
  return (n / 1024 / 1024).toFixed(1) + ' MB'
}
export const fmtTime = (t) => {
  if (!t) return '-'
  const d = new Date(t * 1000)
  const p = (v) => String(v).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
