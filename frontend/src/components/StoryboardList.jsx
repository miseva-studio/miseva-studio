import React from 'react'

export default function StoryboardList(P) {
  const { armDeleteEp, batch, batchDelete, batchGen, createEp, delArm, episodes, exportScript, openEditor, roleCount, selEp, setBatch, setSelEp, toast, toggleSel } = P
  return (

      <div className="page sbx-page">
        {toast && <div className="sbx-toast">{toast}</div>}
        <div className="sbx-head">
          <div>
            <h2>分镜</h2>
            <div className="sbx-sub">共 {episodes.length} 集 · 本地 ComfyUI 生成 · 不消耗积分</div>
          </div>
          <div className="sbx-head-btns">
            {batch && <button className="sbx-btn danger" onClick={batchDelete}>{delArm === '__batch__' ? '再次点击：确认删除' : `删除所选（${selEp.size}）`}</button>}
            {batch && <button className="sbx-btn" onClick={batchGen}>批量生成画面</button>}
            <button className={'sbx-btn' + (batch ? ' active' : '')} onClick={() => { setBatch(v => !v); setSelEp(new Set()) }}>☰ 批量</button>
            <button className="sbx-btn primary" onClick={createEp}>＋ 新增一集</button>
          </div>
        </div>
        {!episodes.length && (
          <div className="sbx-empty">
            <div>还没有分镜集</div>
            <button className="sbx-btn primary" onClick={createEp}>＋ 新增一集</button>
            <span className="sbx-sub">新建后到「剧本」里写内容并一键生成分镜，再回来生成视频</span>
          </div>
        )}
        <div className="sbx-grid">
          {episodes.map(e => (
            <div className={'sbx-card' + (selEp.has(e.sc.id) ? ' selected' : '')} key={e.sc.id}>
              {batch && <input type="checkbox" className="sbx-card-check" checked={selEp.has(e.sc.id)} onChange={() => toggleSel(e.sc.id)} />}
              <div className="sbx-card-cover" onClick={() => openEditor(e.sc.id)}>
                {e.cover ? <img src={e.cover} alt="" /> : <div className="sbx-card-ph">暂无封面</div>}
              </div>
              <div className="sbx-card-body">
                <div className="sbx-card-top">
                  <span className={'sbx-card-st' + (e.st === '已完成' ? ' ok' : e.st === '生成中' ? ' run' : '')}>{e.st}</span>
                  <button className="sbx-card-more" title="操作" onClick={() => armDeleteEp(e.sc.id)}>
                    {delArm === e.sc.id ? '确认删除？' : '···'}
                  </button>
                </div>
                <div className="sbx-card-title" onClick={() => openEditor(e.sc.id)}>第 {e.ep} 集：{e.sc.title || '故事板'}</div>
                <div className="sbx-card-meta">
                  <span>角色 {roleCount}</span>
                  <span>场景 {e.scenes}</span>
                  <span>分镜视频 {e.done}/{e.list.length}</span>
                </div>
                <div className="sbx-card-btns">
                  <button className="sbx-btn primary" onClick={() => openEditor(e.sc.id)}>生成视频</button>
                  <button className="sbx-btn" onClick={() => exportScript(e.sc, e.list, e.ep)}>导出</button>
                  <button className="sbx-btn" onClick={() => openEditor(e.sc.id)}>编辑</button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
  )
}
