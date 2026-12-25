import React from 'react'

export const FEATURES = [
  { ic: '✦', t: '提示词反推', s: '图片 → 提示词', go: 'workflows?use=image', g: 'linear-gradient(135deg,#0ea5e9,#6366f1)' },
  { ic: '🎬', t: '剧本分镜', s: '剧本 → 分镜 → 出图', go: 'scripts', g: 'linear-gradient(135deg,#f59e0b,#ef4444)' },
  { ic: '🖼', t: '图片工坊', s: '文生图 / 图生图', go: 'images', g: 'linear-gradient(135deg,#10b981,#0ea5e9)' },
  { ic: '▶', t: '视频生成', s: '文生视频 / 图生视频', go: 'video', g: 'linear-gradient(135deg,#8b5cf6,#ec4899)' },
  { ic: '🧬', t: '工作流库', s: '43 套预设工作流', go: 'workflows', g: 'linear-gradient(135deg,#06b6d4,#3b82f6)' },
  { ic: '🗂', t: '素材库', s: '角色 / 场景 / 道具统一管理', go: 'assets', g: 'linear-gradient(135deg,#14b8a6,#22c55e)' },
  { ic: '📚', t: '项目库', s: '剧本 / 设定 / 文档沉淀', go: 'knowledge', g: 'linear-gradient(135deg,#f97316,#f59e0b)' },
  { ic: '💬', t: 'AI 对话', s: '对话创作 / 剧本医生', go: 'chat', g: 'linear-gradient(135deg,#6366f1,#a855f7)' },
]

export const SKILLS = [
  ['一键生成分镜', '/一键生成分镜 '],
  ['AI 剧本对话', '/AI 剧本对话 '],
  ['分镜批量出图', '/分镜批量出图 '],
  ['视频生成', '/视频生成 '],
]

export const STARTERS = [
  { k: '素材', t: '从素材开始', s: '上传本地素材，开启创作', ic: '▧', g: 'linear-gradient(135deg,#38bdf8,#6366f1)' },
  { k: '模板', t: '从模板开始', s: '挑选现成工作流，自由编辑', ic: '▤', g: 'linear-gradient(135deg,#22c55e,#0ea5e9)' },
  { k: '角色', t: '从角色开始', s: '设计角色形象，展开创作', ic: '◎', g: 'linear-gradient(135deg,#f59e0b,#ec4899)' },
  { k: '灵感', t: '从灵感开始', s: '和 AI 聊聊，找点创作灵感', ic: '✦', g: 'linear-gradient(135deg,#818cf8,#a855f7)' },
]
export const TOOLS = [
  { k: 'text', ic: 'T', label: '文本' },
  { k: 'image', ic: '▧', label: '图片' },
  { k: 'video', ic: '▶', label: '视频' },
  { k: 'audio', ic: '♪', label: '音频' },
  { k: 'timeline', ic: '▦', label: '时间线' },
  { k: 'subject', ic: '◎', label: '主体' },
  { k: '3d', ic: '◈', label: '3D' },
  { k: 'inspire', ic: '✦', label: '更多' },
]
export const CTX_NODES = [
  { k: 'text', ic: 'T', label: '文本' },
  { k: 'image', ic: '▧', label: '图片' },
  { k: 'video', ic: '▶', label: '视频' },
  { k: 'audio', ic: '♪', label: '音频' },
  { k: 'subject', ic: '◎', label: '主体' },
]
export const OUTPAINT_ASPECTS = ['16:9', '21:9', '3:2', '4:3', '1:1', '9:16', '3:4', '2:3']
export const SEC_TOOLS = [
  { k: 'template', ic: '▤', label: '工作流模板' },
  { k: 'assets', ic: '▦', label: '资产库' },
  { k: 'upload', ic: '⇪', label: '上传' },
]

export const Arrow = () => (
  <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 19V5" /><path d="M5.5 11.5 12 5l6.5 6.5" />
  </svg>
)

export const compress = (file) => new Promise((resolve) => {
  const fr = new FileReader()
  fr.onload = () => {
    const img = new Image()
    img.onload = () => {
      const max = 1280
      let w = img.width, h = img.height
      if (Math.max(w, h) > max) { const k = max / Math.max(w, h); w = Math.round(w * k); h = Math.round(h * k) }
      const cv = document.createElement('canvas'); cv.width = w; cv.height = h
      cv.getContext('2d').drawImage(img, 0, 0, w, h)
      resolve(cv.toDataURL('image/jpeg', 0.9))
    }
    img.src = fr.result
  }
  fr.readAsDataURL(file)
})
