import React from 'react'
import { catOf, fmtSize, kindText } from '../assetsConstants.js'

/* 素材库 · 预览弹窗 */
export default function AssetPreviewModal(P) {
  const { pMap, preview, removeAsset, sel, setPreview, toggleSel } = P

  const renderMedia = (a) => {
    const cat = catOf(a)
    if (a.exists === false) return <div className="lib-modal-miss">文件异常：磁盘文件缺失或路径失效</div>
    if (cat === 'image') return <img className="lib-modal-media" src={a.url} alt="" />
    if (cat === 'video') return <video className="lib-modal-media" src={a.url} controls playsInline />
    if (cat === 'audio') return <div className="lib-modal-audio"><div className="lib-audio-ic">♪</div><audio src={a.url} controls /></div>
    return <a href={a.url} target="_blank" rel="noreferrer">打开原文件</a>
  }

  return (
    <div className="lib-mask" onClick={() => setPreview(null)}>
      <div className="lib-modal" onClick={e => e.stopPropagation()}>
        <div className="lib-modal-head">
          <b>{preview.name || '素材预览'}</b>
          <button className="mini-btn" onClick={() => setPreview(null)}>关闭</button>
        </div>
        <div className="lib-modal-body">{renderMedia(preview)}</div>
        <div className="lib-modal-info">
          <span>{kindText(preview.kind)}</span>
          <span>{preview.project_id ? `项目：${pMap[preview.project_id] || preview.project_id}` : '共享素材'}</span>
          <span>{fmtSize(preview.size)}</span>
          <span className="lib-path">{(preview.path || '').split('/').pop()}</span>
          {preview.exists === false && <span className="lib-bad-txt">文件异常</span>}
        </div>
        <div className="lib-modal-actions">
          <button className="btn small" onClick={() => toggleSel(preview.id)}>{sel.has(preview.id) ? '取消选中' : '选中'}</button>
          <a className="btn small" href={preview.url} target="_blank" rel="noreferrer">原文件</a>
          <button className="btn small danger" onClick={() => removeAsset(preview)}>仅删除登记</button>
        </div>
      </div>
    </div>
  )
}
