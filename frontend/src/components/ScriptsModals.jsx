import React, { useEffect, useState } from 'react'

/* 短剧工作室 · 弹层组：重新分集确认 / 分集提示条 / 删除确认 / 上传问题提示 */
export default function ScriptsModals(P) {
  const {
    content, cur, delTarget, doRemove, doResplit, list, mergeDuplicates, notice, resplitAsk, resplitTip, resplitting,
    setDelTarget, setNotice, setResplitAsk, setResplitTip,
    scriptHistOpen, setScriptHistOpen, scriptHistList, scriptHistBusy, restoreScriptHistory,
  } = P
  const [delV, setDelV] = useState('')
  useEffect(() => { setDelV('') }, [delTarget])
  const delName = (delTarget && (delTarget.title || '未命名')) || ''
  const delOk = !!delTarget && delV.trim() === delName
  return (
    <>
      {scriptHistOpen && (
        <div className="scr-notice-mask" onClick={() => setScriptHistOpen(false)}>
          <div className="scr-notice scr-hist-modal" onClick={e => e.stopPropagation()}>
            <div className="scr-notice-t">剧本历史版本 · {cur?.title || '未命名'}</div>
            <div className="scr-notice-sub">每次修改剧本会自动存档旧稿（每集最多保留 50 个版本）；恢复会用该版本覆盖当前正文。</div>
            <div className="scr-hist-list">
              {scriptHistBusy && <div className="scr-empty">加载中…</div>}
              {!scriptHistBusy && !(scriptHistList || []).length && <div className="scr-empty">暂无历史版本（保存修改剧本后会自动存档旧稿）</div>}
              {(scriptHistList || []).map(h => (
                <div key={h.id} className="scr-hist-item">
                  <div className="scr-hist-meta">
                    <b>{h.title || '未命名'}</b>
                    <span>{h.created_at ? new Date(Number(h.created_at) * 1000).toLocaleString() : ''}</span>
                    <span>{String(h.content || '').length} 字</span>
                  </div>
                  <pre className="scr-hist-pv">{String(h.content || '').slice(0, 600)}{String(h.content || '').length > 600 ? '…' : ''}</pre>
                  <div className="scr-hist-ops">
                    <button className="sbx-btn" onClick={() => restoreScriptHistory && restoreScriptHistory(h)}>恢复此版本</button>
                  </div>
                </div>
              ))}
            </div>
            <div className="scr-notice-btns"><button className="sbx-btn" onClick={() => setScriptHistOpen(false)}>关闭</button></div>
          </div>
        </div>
      )}

      {resplitAsk && (
        <div className="scr-notice-mask" onClick={() => setResplitAsk(false)}>
          <div className="scr-notice" onClick={e => e.stopPropagation()}>
            <div className="scr-notice-t">确认重新分集</div>
            <div className="scr-notice-sub">将重新拆分第 {(list.findIndex(x => x.id === cur?.id) + 1) || '?'} 集「{cur?.title || '未命名'}」的内容，覆盖本项目当前所有分集与分镜。带「第N集」标题的剧本会直接按标题拆分。</div>
            <div className="scr-notice-btns">
              <button className="sbx-btn" onClick={() => setResplitAsk(false)}>取消</button>
              <button className="sbx-btn primary" onClick={() => { setResplitAsk(false); doResplit(content) }}>确认重新分集</button>
            </div>
          </div>
        </div>
      )}

      {resplitTip && (
        <div className={'scr-tipbar' + (resplitting ? '' : ' err')}>
          {resplitting && <span className="scr-tipbar-spin" />}
          <span>{resplitTip}</span>
          {!resplitting && <button onClick={() => setResplitTip('')}>关闭</button>}
        </div>
      )}

      {delTarget && (
        <div className="scr-notice-mask" onClick={() => setDelTarget(null)}>
          <div className="scr-notice" onClick={e => e.stopPropagation()}>
            <div className="scr-notice-t">确认删除</div>
            <div className="scr-notice-sub">将删除：第 {(list.findIndex(x => x.id === delTarget.id) + 1) || '?'} 集 · {delTarget.title || '未命名'}（该集分镜也会一并删除）</div>
            <div className="scr-notice-sub" style={{ marginTop: 6 }}>请输入完整名称「{delName}」以确认：</div>
            <input
              className="delproj-input"
              style={{ width: '100%', boxSizing: 'border-box', marginTop: 8 }}
              autoFocus
              value={delV}
              placeholder={delName}
              onChange={e => setDelV(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && delOk) doRemove() }}
            />
            <div className="scr-notice-btns">
              <button className="sbx-btn" onClick={() => setDelTarget(null)}>取消</button>
              <button className="sbx-btn danger" disabled={!delOk} onClick={() => delOk && doRemove()}>确认删除</button>
            </div>
          </div>
        </div>
      )}

      {notice && (
        <div className="scr-notice-mask" onClick={() => setNotice(null)}>
          <div className="scr-notice" onClick={e => e.stopPropagation()}>
            <div className="scr-notice-t">⚠ 检测到剧本可能有问题</div>
            <div className="scr-notice-sub">刚上传：{notice.filename} · {notice.content.length} 字</div>
            {(notice.dups || []).map(d => (
              <div key={d.script_id} className="scr-notice-item">
                与已有分集「{d.title || '未命名'}」内容高度重复（相似度 {Math.round((d.similarity || 0) * 100)}%{d.contained ? '，整篇被包含' : ''}），可能是同一份剧本上传到了不同集。
              </div>
            ))}
            {notice.repeated > 0 && (
              <div className="scr-notice-item">
                正文中检测到 {notice.repeated} 处重复段落{notice.samples && notice.samples.length ? '，例如：' + notice.samples.join(' / ') : ''}，可能是重复粘贴或混入了重复分集。
              </div>
            )}
            {(notice.checkIssues || []).map((x, i) => (
              <div key={(x.id || x.code || 'ck') + i} className="scr-notice-item">
                检查提醒 {x.code || ''}：{x.message || ''}
              </div>
            ))}
            <div className="scr-notice-hint">可以合并去重，或让 AI 按剧情重新分集到剧本里（会覆盖本项目当前所有分集与分镜）。</div>
            <div className="scr-notice-btns">
              {(notice.dups || []).length > 0 && <button className="sbx-btn" onClick={mergeDuplicates}>合并去重（删除重复分集）</button>}
              <button className="sbx-btn primary" disabled={resplitting} onClick={() => doResplit(notice.content)}>{resplitting ? 'AI 分集中…' : '重新分集到剧本里'}</button>
              <button className="sbx-btn" onClick={() => setNotice(null)}>保留不动</button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
