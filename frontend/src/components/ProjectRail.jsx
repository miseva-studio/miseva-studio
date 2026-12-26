import React from 'react'

/* 项目系统左侧图标导航 */
const RAIL_DEFAULTS = ['outline', 'script', 'segments', 'assets', 'storyboard', 'edit', 'history']
const RAIL_META = {
  outline: { ic: 'outline', title: '项目大纲（梗概 / 世界观 / 人物 / 剧情主线）' },
  script: { ic: 'script', title: '剧本' },
  segments: { ic: 'segments', title: '剧本分段' },
  assets: { ic: 'folder', title: '制作资产库' },
  storyboard: { ic: 'shot', title: '分镜' },
  edit: { ic: 'edit', title: '剪辑' },
  history: { ic: 'history', title: '剧本修改历史' },
}

export default function ProjectRail(P) {
  const { Icon, ICONS, mode, openCanvas, setMode, pid } = P
  return (
      <nav className="psys-rail">
        {RAIL_DEFAULTS.map(k => {
          const m = RAIL_META[k]
          if (!m) return null
          return (
            <button key={k} className={'psys-rail-btn' + (mode === k ? ' active' : '')} title={m.title} onClick={() => setMode(k)}><Icon d={ICONS[m.ic]} /></button>
          )
        })}
        <div className="psys-rail-sep" />
        <div className="psys-rail-sp" />
        <button className="psys-rail-btn" title="交付中心（交付体检 / 开工门禁 / 时间线 / 剪辑导出）" onClick={() => { if (P.onDelivery) P.onDelivery() }}>▣</button>
        <button className="psys-rail-btn psys-rail-studio" title="打开短剧工作室（上传/解析/剧本医生/分镜视频）" onClick={() => { location.hash = '#/scripts' }}><Icon d={ICONS.studio} /></button>
        <button className="psys-rail-btn" title="在画布里编辑项目（没发过画布会自动把整个项目发送到画布）" onClick={openCanvas}><Icon d={ICONS.canvas} /></button>
      </nav>
  )
}
