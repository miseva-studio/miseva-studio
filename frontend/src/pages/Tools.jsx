import React, { useState } from 'react'

const TABS = [['all', '全部'], ['image', '图片'], ['video', '视频'], ['audio', '音频'], ['page', '工作台']]

const TOOLS = [
  // 图片
  { cat: 'image', to: 'cinecore-qwen-turbo-t2i', ic: '✨', name: '文生图 Turbo', desc: 'Qwen-Image 2.1 Turbo · 8 步极速出图', tag: 'Hot', g: 'g1' },
  { cat: 'image', to: 'cinecore-qwen-turbo-edit', ic: '🪄', name: '智能编辑', desc: '参考图 + 指令改图，支持多图参考', tag: '', g: 'g2' },
  { cat: 'image', to: 'cinecore-upscale4x', ic: '🔍', name: '智能超清 4×', desc: '图片放大 4 倍，保留细节', tag: '', g: 'g3' },
  { cat: 'image', to: 'cinecore-h3-image-edit', ic: '🧍', name: '人物参考编辑', desc: 'MiniMax H3 Image 参考编辑 6 步', tag: 'New', g: 'g4' },
  { cat: 'image', to: 'cinecore-h3-image-2step', ic: '⚡', name: '文生图 2 步加速', desc: 'MiniMax H3 Image · 2 NFE 极速', tag: '', g: 'g5' },
  { cat: 'image', to: 'cinecore-h3-image-6step', ic: '🖼', name: 'H3 文生图', desc: 'MiniMax H3 Image 6 步', tag: '', g: 'g6' },
  // 视频
  { cat: 'video', to: 'pika-h3-flex-t2v', ic: '🎬', name: '文生视频', desc: 'Pika Flex · 5–15 秒带同步音频', tag: 'Hot', g: 'g1' },
  { cat: 'video', to: 'pika-h3-flex-fl2va', ic: '🎞', name: '首尾帧视频', desc: 'Pika Flex 首尾帧 6 步', tag: '', g: 'g4' },
  // 音频
  { cat: 'audio', to: 'cinecore-a02-acestep15', ic: '🎵', name: 'AI 配乐', desc: 'ACE-Step 1.5 纯音乐配乐', tag: '', g: 'g2' },
  { cat: 'audio', to: 'cinecore-a03-sa3-sfx', ic: '🔊', name: '音效与环境音', desc: 'Stable Audio 3 · 几秒出片', tag: '', g: 'g5' },
  { cat: 'audio', to: 'cinecore-a04-sa3-music', ic: '🎼', name: '短配乐', desc: 'Stable Audio 3 · 氛围音乐', tag: '', g: 'g3' },
  // 工作台
  { cat: 'page', to: 'images', ic: '🖌', name: '图片工坊', desc: '文生图 / 图生图 / 批量张数', tag: '', g: 'g6' },
  { cat: 'page', to: 'workflows', ic: '🧬', name: '工作流库', desc: '全部 43 套影视工作流', tag: '', g: 'g1' },
  { cat: 'page', to: 'scripts', ic: '🎙', name: '短剧工作室', desc: '剧本 → 一键分镜 → 出图', tag: 'New', g: 'g2' },
]

export default function Tools() {
  const [tab, setTab] = useState('all')
  const list = TOOLS.filter(t => tab === 'all' || t.cat === tab)
  const open = (t) => {
    if (t.cat === 'page') location.hash = '#/' + t.to
    else location.hash = '#/workflows?use=' + t.cat + '&select=' + t.to
  }
  return (
    <div className="page tools-page">
      <h1 className="tools-hero">创作所需 · 一应俱全</h1>
      <div className="tools-tabs">
        {TABS.map(([k, label]) => (
          <button key={k} className={'tools-tab' + (tab === k ? ' active' : '')} onClick={() => setTab(k)}>{label}</button>
        ))}
      </div>
      {TABS.filter(([k]) => k !== 'all' && (tab === 'all' || tab === k)).map(([k, label]) => {
        const items = list.filter(t => t.cat === k)
        if (!items.length) return null
        return (
          <div key={k} className="tools-group">
            <div className="tools-group-title">{label}</div>
            <div className="tools-grid">
              {items.map(t => (
                <div className="tool-card" key={t.name} onClick={() => open(t)}>
                  <div className={'tool-cover ' + t.g}>
                    {t.tag && <span className={'tool-badge ' + t.tag.toLowerCase()}>{t.tag}</span>}
                    <span className="tool-emoji">{t.ic}</span>
                  </div>
                  <div className="tool-body">
                    <div className="tool-name">{t.name}</div>
                    <div className="tool-desc">{t.desc}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )
      })}
    </div>
  )
}
