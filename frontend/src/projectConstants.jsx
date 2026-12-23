import React from 'react'

export const QUICK_CARDS = [
  { t: '从一个点子写剧本', d: '说一句故事想法，先整理成短剧设定', p: '我有一个短剧点子：' },
  { t: '小说改编', d: '把小说改编成短剧，根据原作梳理人物和情节，一起确定改编方向，再分步创作故事设定、分集大纲和剧本正文。', p: '我想把一部小说改编成短剧：' },
  { t: '参考短剧拉片', d: '上传短剧视频，根据成片还原剧情、动作和对白，按场景整理成剧本', p: '请帮我拉片分析一部参考短剧：' },
  { t: '剧本拆镜', d: '上传剧本，直接解析资产并创建视频生成提示词', p: '请把这份剧本拆成镜头并列出需要的资产：' },
]

export const AGENT_SKILLS = [
  { t: '续写剧本', d: '顺着当前剧情往下写一场戏', p: '请根据当前剧情，续写接下来的一场戏。要求：标明场次与时间，动作和台词分开写，节奏紧凑，结尾留下钩子。' },
  { t: '润色对白', d: '让台词更口语、更有张力', p: '请润色下面的对白，让它更口语化、更有冲突张力，保持人物性格不变，并给出修改后的版本：\n\n' },
  { t: '场景拆解', d: '整理成场次表（场号/场景/人物/事件）', p: '请把下面的内容整理成场次表：每场列出场号、时间、内/外景、地点、出场人物和核心事件：\n\n' },
  { t: '起标题', d: '为剧本起 5 个短剧感标题', p: '请为这个剧本起 5 个有短剧爆款感的标题，每个 20 字以内，并简单说明卖点。' },
  { t: '检查逻辑', d: '找剧情漏洞与人设矛盾', p: '请检查下面剧本的剧情逻辑漏洞、人设前后矛盾、节奏拖沓之处，逐条列出并给出修改建议：\n\n' },
  { t: '拆成镜头', d: '按镜头拆分并给画面/台词提示', p: '请把下面剧本拆成镜头，每行：镜号｜景别｜画面｜台词，按 5 分钟一集控制节奏：\n\n' },
]

export const ICONS = {
  script: 'M4 5.5A2.5 2.5 0 0 1 6.5 3H12v18H6.5A2.5 2.5 0 0 1 4 18.5zM12 3h5.5A2.5 2.5 0 0 1 20 5.5v13a2.5 2.5 0 0 1-2.5 2.5H12',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  shot: 'M3.5 5h17v14h-17zM3.5 9.5h17M8 5l-1.5 4.5M13 5l-1.5 4.5M18 5l-1.5 4.5',
  edit: 'M3.5 6.5h17v11h-17zM10 9.2l4.5 2.8-4.5 2.8z',
  history: 'M3.5 12a8.5 8.5 0 1 0 2.5-6M3.5 4.5V9H8M12 7.5V12l3 2',
  canvas: 'M8 5a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM16 5a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM12 15a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM9 8.5l2.5 7M15 8.5l-2.5 7M8 6h8',
  studio: 'M3.5 6.5h17v11h-17zM3.5 6.5l14-2.5 1 3.5M8 6l1-2.5M13 6l1-2.5',
  segments: 'M4 6h16M4 12h16M4 18h10M17 16l3 2-3 2z',
  outline: 'M6 3.5h9l4 4V20.5H6zM15 3.5v4h4M9 12h7M9 15.5h7M9 8.5h3',
}
export const Icon = ({ d, size = 18 }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
)

export const fmtFull = (t) => {
  if (!t) return '—'
  const d = new Date(t * 1000); const p = v => String(v).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}
export const catOf = (a) => {
  if (a.category) return a.category
  const ext = (a.path || '').split('.').pop().toLowerCase()
  if (['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif'].includes(ext)) return 'image'
  if (['wav', 'mp3', 'm4a', 'flac', 'ogg'].includes(ext)) return 'audio'
  if (['mp4', 'mov', 'mkv', 'webm'].includes(ext)) return 'video'
  if (a.kind === 'video' || a.kind === 'VID') return 'video'
  if (a.kind === 'audio' || a.kind === 'AUD' || a.kind === 'SND') return 'audio'
  return 'image'
}
export const kindLabel = (a) => ({ CHR: '角色', SCN: '场景', PRP: '道具', VFX: '特效', AUD: '音色', FRAME: '首帧', SND: '音效', IMG: '图片', VID: '视频', image: '图片', video: '视频', audio: '音频' }[a.kind] || a.kind || '素材')
