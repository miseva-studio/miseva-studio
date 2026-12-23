import React from 'react'

export default function ScriptCard({ activeScript, idx, editing, epLabel, edT, setEdT, edC, setEdC, edBusy, saveEdit, startEdit, activeContent, contentLoading, onScrollBar, paragraphs }) {
  return (

        <div className="psys-card psys-card-scroll" onScroll={onScrollBar}>
          <div className="psys-card-h psys-card-h-edit">
            <span className="psys-card-title-txt">{editing ? (edT.trim() || '编辑本集') : epLabel(idx, activeScript)}</span>
            {editing
              ? <button className="psys-parse-btn psys-edit-save" disabled={edBusy} onClick={saveEdit}>{edBusy ? '保存中…' : '保存'}</button>
              : <button className="psys-ac-btn psys-edit-btn" title="编辑本集标题和正文" onClick={() => startEdit(activeScript)}>✎ 编辑</button>}
          </div>
          {editing ? (
            <div className="psys-edit">
              <div className="psys-edit-row">
                <label>本集标题 / 集数（改「第N集」后目录会自动按数字重排）</label>
                <input className="psys-edit-title" value={edT} onChange={e => setEdT(e.target.value)} placeholder="如：第1集 附身" />
              </div>
              <div className="psys-edit-row">
                <label>正文</label>
                <textarea className="psys-edit-body" value={edC} onChange={e => setEdC(e.target.value)} placeholder="输入本集剧本正文…" rows={18} />
              </div>
              <div className="psys-empty-d">修改只在点右上角「保存」后生效；未保存直接离开或切换集数不会改动原内容。</div>
            </div>
          ) : (
            <>
              {activeContent === null
                ? <div className="psys-empty-d">{contentLoading ? '正在加载本集正文…' : '正文尚未加载'}</div>
                : paragraphs(activeContent).length
                  ? paragraphs(activeContent).map((p, i) => <p className="psys-p" key={i}>{p}</p>)
                  : <div className="psys-empty-d">这一集还没有正文，可点右上角「编辑」补写标题和正文，或让右侧助手帮你写。</div>}
            </>
          )}
        </div>
  )
}
