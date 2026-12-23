import React from 'react'

export default function ProjectRail(P) {
  const { Icon, ICONS, mode, openCanvas, setMode } = P
  return (
      <nav className="psys-rail">
        <button className={'psys-rail-btn' + (mode === 'outline' ? ' active' : '')} title="项目大纲（梗概 / 世界观 / 人物 / 剧情主线）" onClick={() => setMode('outline')}><Icon d={ICONS.outline} /></button>
        <button className={'psys-rail-btn' + (mode === 'script' ? ' active' : '')} title="剧本" onClick={() => setMode('script')}><Icon d={ICONS.script} /></button>
        <button className={'psys-rail-btn' + (mode === 'segments' ? ' active' : '')} title="剧本分段" onClick={() => setMode('segments')}><Icon d={ICONS.segments} /></button>
        <button className={'psys-rail-btn' + (mode === 'assets' ? ' active' : '')} title="制作资产库" onClick={() => setMode('assets')}><Icon d={ICONS.folder} /></button>
        <button className={'psys-rail-btn' + (mode === 'storyboard' ? ' active' : '')} title="分镜" onClick={() => setMode('storyboard')}><Icon d={ICONS.shot} /></button>
        <button className={'psys-rail-btn' + (mode === 'edit' ? ' active' : '')} title="剪辑" onClick={() => setMode('edit')}><Icon d={ICONS.edit} /></button>
        <div className="psys-rail-sep" />
        <button className={'psys-rail-btn' + (mode === 'history' ? ' active' : '')} title="剧本修改历史" onClick={() => setMode('history')}><Icon d={ICONS.history} /></button>
        <div className="psys-rail-sp" />
        <button className="psys-rail-btn psys-rail-studio" title="打开短剧工作室（上传/解析/剧本医生/分镜视频）" onClick={() => { location.hash = '#/scripts' }}><Icon d={ICONS.studio} /></button>
        <button className="psys-rail-btn" title="在画布中打开项目" onClick={openCanvas}><Icon d={ICONS.canvas} /></button>
      </nav>
  )
}
