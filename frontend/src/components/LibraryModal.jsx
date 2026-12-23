import React from 'react'

export default function LibraryModal({ libOpen, setLibOpen, libScope, switchLibScope, libTab, setLibTab, libQ, setLibQ, libSel, setLibSel, toggleLib, libShown, libLoading, libKind, confirmLib }) {
  return (
    <>
      {libOpen && (
        <div className="psys-lib-mask" onClick={() => setLibOpen(false)}>
          <div className="psys-lib" onClick={e => e.stopPropagation()}>
            <div className="psys-lib-head">
              <div className="psys-lib-scopes">
                <button className={'psys-lib-scope' + (libScope === 'lib' ? ' on' : '')} onClick={() => switchLibScope('lib')}>素材</button>
                <button className={'psys-lib-scope' + (libScope === 'short' ? ' on' : '')} onClick={() => switchLibScope('short')}>短剧素材</button>
              </div>
              <button className="psys-lib-x" title="关闭" onClick={() => setLibOpen(false)}>✕</button>
            </div>
            <div className="psys-lib-bar">
              <div className="psys-lib-tabs">
                {[['image', '图片'], ['video', '视频'], ['audio', '音频'], ['doc', '文档']].map(([k, lb]) => (
                  <button key={k} className={'psys-lib-tab' + (libTab === k ? ' on' : '')} onClick={() => { setLibTab(k); setLibSel([]) }}>{lb}</button>
                ))}
              </div>
              <div className="psys-lib-search">
                <span>⌕</span>
                <input placeholder="搜索" value={libQ} onChange={e => setLibQ(e.target.value)} />
              </div>
            </div>
            <div className="psys-lib-grid-wrap">
              {libLoading ? (
                <div className="psys-lib-empty">加载中…</div>
              ) : libShown.length ? (
                <div className="psys-lib-grid">
                  {libShown.map(a => {
                    const on = libSel.includes(a.id)
                    const url = a.url || ('/media/' + (a.path || ''))
                    const k = libKind(a)
                    return (
                      <div key={a.id} className={'psys-lib-cell' + (on ? ' on' : '')} title={a.name || ''} onClick={() => toggleLib(a.id)}>
                        {k === 'image' ? <img src={url} loading="lazy" alt={a.name || ''} />
                          : k === 'video' ? <video src={url} muted preload="metadata" />
                          : <span className="psys-lib-ic">{k === 'audio' ? '♪' : '📄'}</span>}
                        <span className="psys-lib-name">{a.name || '未命名'}</span>
                        <span className={'psys-lib-chk' + (on ? ' on' : '')}>{on ? '✓' : ''}</span>
                      </div>
                    )
                  })}
                </div>
              ) : (
                <div className="psys-lib-empty">{libScope === 'short' ? '当前项目还没有' : '素材库还没有'}{({ image: '图片', video: '视频', audio: '音频', doc: '文档' })[libTab]}素材</div>
              )}
            </div>
            <div className="psys-lib-foot">
              <span>已选择 {libSel.length} 个素材</span>
              <button className="psys-lib-ok" disabled={!libSel.length} onClick={confirmLib}>确认</button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
