import React from 'react'
import useImageStudio from '../hooks/useImageStudio.js'
import ImageStudioMain from '../components/ImageStudioMain.jsx'
import ImageStudioRecords from '../components/ImageStudioRecords.jsx'

export default function Images({ pid, settings, ensureProject, now }) {
  const img = useImageStudio({ pid, settings, ensureProject, now })
  const { activeModel, mode, setMode, toast } = img
  return (
    <div className="page img-studio">
      {toast && <div className="toast">{toast}</div>}

      {/* 顶行：通道 + 模型 */}
      <div className="is-top">
        <div className="is-modes">
          <button className={'is-mode' + (mode === 'local' ? ' active' : '')} onClick={() => setMode('local')}>
            <span className="is-mode-ic">▣</span> 本地显卡推理 <em className="is-tag free">免费</em>
          </button>
          <button className={'is-mode' + (mode === 'api' ? ' active' : '')} onClick={() => setMode('api')}>
            <span className="is-mode-ic">☁</span> API 调用 <em className="is-tag api">计费</em>
          </button>
        </div>
        <div className="is-model" onClick={() => { if (mode === 'api') location.hash = '#/settings' }} title={mode === 'api' ? '在设置里更改图片模型' : ''}>
          {activeModel} <span className="caret">▾</span>
        </div>
        <span className="hint is-channel">{mode === 'local' ? `ComfyUI ${settings?.comfyui?.url || ''}` : '使用已配置的 API 图片模型，按量计费'}</span>
      </div>

      <div className="is-body">
        <ImageStudioMain {...img} />
        <ImageStudioRecords {...img} />
      </div>
    </div>
  )
}
