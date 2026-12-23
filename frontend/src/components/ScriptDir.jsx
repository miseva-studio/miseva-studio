import React from 'react'

export default function ScriptDir(P) {
  const { activeScript, createScript, epLabel, scripts, setViewId, upRef, uploading, viewId } = P
  return (
<aside className="psys-dir" onScroll={e => {
          const el = e.currentTarget
          el.classList.add('scrolling')
          clearTimeout(el._scTimer)
          el._scTimer = setTimeout(() => el.classList.remove('scrolling'), 700)
        }}>
          <div className="psys-dir-head">目录 <span>‹</span></div>
          {scripts.map((s, i) => (
            <div key={s.id} className={'psys-dir-item' + ((viewId === s.id || (!viewId && activeScript && activeScript.id === s.id)) ? ' active' : '')} onClick={() => setViewId(s.id)} title={epLabel(i, s)}>
              <span className="psys-dir-name">{epLabel(i, s)}</span>
            </div>
          ))}
          <button className="psys-dir-add" onClick={createScript}>＋ 新建一集</button>
          <button className="psys-dir-add psys-dir-upload" disabled={uploading} onClick={() => upRef.current && upRef.current.click()}>{uploading ? '上传中…' : '⤒ 上传剧本'}</button>
        </aside>
  )
}
