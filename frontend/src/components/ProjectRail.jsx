import React from 'react'
import useTabOrder from '../hooks/useTabOrder.js'
import TabSortButton from './TabSortButton.jsx'

/* 项目系统左侧图标导航：页签顺序按项目记忆（共用 tabOrderStore） */
const RAIL_DEFAULTS = ['outline', 'script', 'segments', 'assets', 'storyboard', 'edit', 'history']
const RAIL_LABELS = { outline: '大纲', script: '剧本', segments: '分段', assets: '资产库', storyboard: '分镜', edit: '剪辑', history: '历史' }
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
  const rail = useTabOrder('rail', pid || '', RAIL_DEFAULTS)
  return (
      <nav className="psys-rail">
        {rail.keys.map(k => {
          const m = RAIL_META[k]
          if (!m) return null
          return (
            <button key={k} className={'psys-rail-btn' + (mode === k ? ' active' : '')} title={m.title} onClick={() => setMode(k)}><Icon d={ICONS[m.ic]} /></button>
          )
        })}
        <div className="psys-rail-sep" />
        <div className="psys-rail-sp" />
        <button className="psys-rail-btn psys-rail-studio" title="打开短剧工作室（上传/解析/剧本医生/分镜视频）" onClick={() => { location.hash = '#/scripts' }}><Icon d={ICONS.studio} /></button>
        <button className="psys-rail-btn" title="在画布中打开项目" onClick={openCanvas}><Icon d={ICONS.canvas} /></button>
        <TabSortButton scope="rail" pid={pid || ''} order={rail.order} defaults={RAIL_DEFAULTS} labels={RAIL_LABELS} onChange={rail.setOrder}
          title="项目系统导航顺序" tip="按项目分别保存在当前浏览器，不影响其他项目；可导出 / 导入配置。" wrapClass="psys-rail-sort-wrap" btnClass="psys-rail-sort-btn" />
      </nav>
  )
}
