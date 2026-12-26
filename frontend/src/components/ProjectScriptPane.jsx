import React from 'react'
import ScriptCard from './ScriptCard.jsx'
import UploadNotice from './UploadNotice.jsx'

/* 项目系统 · 剧本模式主区：标题栏/更多菜单 + 上传问题提示 + 剧本卡片/空态 */
export default function ProjectScriptPane(P) {
  const {
    activeScript, activeContent, askDelete, busy, contentLoading, createScript, doResplit, edBusy, edC, edT, editing,
    epLabel, fetchContent, loading, loadScripts, menuOpen, msg, onScrollBar, paragraphs, project, saveEdit, scripts,
    setEdC, setEdT, setMenuOpen, setMode, setUpNotice, startEdit, upNotice, upRef, uploading, mergeUploadDups,
    sendScriptsToCanvas, openCanvas, hasCanvas,
  } = P

  const renderScript = () => {
    if (loading) return <div className="psys-empty">加载中…</div>
    if (!scripts.length) {
      return (
        <div className="psys-empty">
          <div className="psys-empty-t">这个项目还没有剧本</div>
          <div className="psys-empty-d">可以新建一集剧本、上传现成剧本，或在右侧和短剧助手聊聊，从一个点子开始。</div>
          <div className="psys-empty-actions">
            <button className="psys-parse-btn" onClick={createScript}>＋ 新建第 1 集</button>
            <button className="psys-ghost-btn" disabled={uploading} onClick={() => upRef.current && upRef.current.click()}>{uploading ? '上传中…' : '⤒ 上传剧本（TXT / MD / DOCX）'}</button>
          </div>
        </div>
      )
    }
    if (activeScript) {
      const idx = scripts.findIndex(s => s.id === activeScript.id)
      return <ScriptCard {...{ activeScript, idx, editing, epLabel, edT, setEdT, edC, setEdC, edBusy, saveEdit, startEdit, activeContent, contentLoading, onScrollBar, paragraphs }} />
    }
    return (
      <div className="psys-card psys-card-scroll" onScroll={onScrollBar}>
        <div className="psys-card-h"><span className="psys-ic">▾</span> 故事大纲</div>
        {scripts.map((s, i) => (
          <div className="psys-ep" key={s.id}>
            <div className="psys-ep-t">{epLabel(i, s)}</div>
            {paragraphs(s.content).length ? paragraphs(s.content).map((p, j) => <p className="psys-p" key={j}>{p}</p>)
              : <div className="psys-empty-d">暂无正文</div>}
          </div>
        ))}
      </div>
    )
  }

  return (
    <>
      <div className="psys-head">
        <div>
          <h2 className="psys-title">剧本 · {project?.name || '未命名项目'}</h2>
          <div className="psys-sub">已完成 {scripts.length} 集正文 · 包含AI生成内容</div>
        </div>
        <div className="psys-head-actions" onMouseLeave={() => { if (menuOpen) setMenuOpen(false) }}>
          <button className="psys-more" title="更多" onClick={() => setMenuOpen(v => !v)}>⋯</button>
          <button className="psys-ghost-btn" onClick={() => { location.hash = '#/scripts' }}>短剧工作室 →</button>
          <button className="psys-parse-btn" disabled={uploading} onClick={() => upRef.current && upRef.current.click()}>{uploading ? '上传中…' : '⤒ 上传剧本'}</button>
          {hasCanvas ? (
            <button className="psys-parse-btn" onClick={openCanvas} title="项目已发送到画布：打开项目画布（项目 → 旁白·世界观 / 剧本大纲 / 人物简介 → 各集 → 各分段）">在画布里打开</button>
          ) : (
            <button className="psys-parse-btn" onClick={sendScriptsToCanvas} disabled={busy === 'cv'} title="把整个项目发送到画布：项目 → 旁白·世界观 / 剧本大纲 / 人物简介 → 点「项目」进入各集画布">{busy === 'cv' ? '发送中…' : '发送到画布'}</button>
          )}
          <button className="psys-parse-btn" onClick={() => setMode('segments')}>剧本分段 →</button>
          {menuOpen && (
            <div className="psys-menu">
              <div className="psys-menu-item" onClick={createScript}>＋ 新建一集</div>
              <div className="psys-menu-item" onClick={() => { loadScripts(); setMenuOpen(false) }}>⟳ 刷新剧本</div>
              <div className="psys-menu-item" onClick={async () => { setMenuOpen(false); let tx = ''; try { tx = activeScript ? await fetchContent(activeScript.id) : '' } catch (e) {} doResplit(tx) }}>{busy === 'resplit' ? 'AI 分集中…' : '🪄 重新分集（AI 去重分集）'}</div>
              {activeScript && (
                <div className="psys-menu-item danger" onClick={() => askDelete(activeScript)}>删除</div>
              )}
            </div>
          )}
        </div>
      </div>
      {msg && <div className="psys-msg">{msg}</div>}
      {upNotice && <UploadNotice upNotice={upNotice} busy={busy} onMerge={mergeUploadDups} onResplit={() => doResplit(upNotice.content)} onKeep={() => setUpNotice(null)} />}
      {renderScript()}
    </>
  )
}
