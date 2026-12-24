import React, { useEffect, useState } from 'react'
import { get } from '../api.js'

/* 短剧工作室 · 弹层组：重新分集确认 / 分集提示条 / 删除确认 / 上传问题提示 / 剧本历史版本与差异对比 */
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
  /* ---------- 版本差异对比（当前正文 ↔ 历史版本，或任意两个历史版本） ---------- */
  const [diff, setDiff] = useState(null)
  const [diffFrom, setDiffFrom] = useState('')
  const [diffTo, setDiffTo] = useState('current')
  const [diffBusy, setDiffBusy] = useState(false)
  const [diffErr, setDiffErr] = useState('')
  useEffect(() => {
    if (!scriptHistOpen) { setDiff(null); setDiffErr(''); setDiffBusy(false) }
  }, [scriptHistOpen])
  useEffect(() => {
    setDiff(null); setDiffErr(''); setDiffFrom(''); setDiffTo('current')
  }, [cur && cur.id])
  useEffect(() => {
    if (scriptHistOpen && !diffFrom && (scriptHistList || []).length) setDiffFrom(scriptHistList[0].id)
  }, [scriptHistOpen, scriptHistList])
  const diffOptions = ([...(scriptHistList || [])].map(h => ({ id: h.id, label: '历史版本 · ' + (h.created_at ? new Date(Number(h.created_at) * 1000).toLocaleString() : '') + '（' + String(h.content || '').length + ' 字）' }))).concat([{ id: 'current', label: '当前正文' }])
  const loadDiff = async (fromId, toId) => {
    if (!cur || !cur.id) return
    const f = fromId !== undefined ? fromId : diffFrom
    const t = toId !== undefined ? toId : diffTo
    if (!f) { setDiffErr('请选择要比对的历史版本'); return }
    if (f === t) { setDiffErr('两个版本相同，请选不同的版本进行对比'); return }
    setDiffErr(''); setDiffBusy(true)
    try {
      const r = await get(`/api/scripts/${encodeURIComponent(cur.id)}/diff?from=${encodeURIComponent(f)}&to=${encodeURIComponent(t)}`)
      setDiff(r)
    } catch (e) { setDiffErr(e.message || '对比失败') }
    finally { setDiffBusy(false) }
  }
  const quickDiff = (h) => { setDiffFrom(h.id); setDiffTo('current'); loadDiff(h.id, 'current') }
  const renderDiffBlock = (blk, i) => {
    if (blk.tag === 'gap') return <div key={i} className="scr-diff-gap">… 省略 {blk.omitted} 行相同内容</div>
    if (blk.tag === 'equal') {
      return (
        <div key={i} className="scr-diff-block">
          {(blk.old_lines || []).map((ln, j) => <div key={j} className="scr-diff-line eq"><i>{blk.old_no + j}</i><span>{ln || ' '}</span></div>)}
          {blk.omitted > 0 && <div className="scr-diff-gap">… 省略 {blk.omitted} 行相同内容</div>}
        </div>
      )
    }
    if (blk.tag === 'delete') {
      return (
        <div key={i} className="scr-diff-block">
          {(blk.old_lines || []).map((ln, j) => <div key={j} className="scr-diff-line del"><i>{blk.old_no + j}</i><span>− {ln || ' '}</span></div>)}
        </div>
      )
    }
    if (blk.tag === 'insert') {
      return (
        <div key={i} className="scr-diff-block">
          {(blk.new_lines || []).map((ln, j) => <div key={j} className="scr-diff-line ins"><i>{blk.new_no + j}</i><span>+ {ln || ' '}</span></div>)}
        </div>
      )
    }
    return (
      <div key={i} className="scr-diff-block">
        {(blk.old_lines || []).map((ln, j) => <div key={'o' + j} className="scr-diff-line del"><i>{blk.old_no + j}</i><span>− {ln || ' '}</span></div>)}
        {(blk.new_lines || []).map((ln, j) => <div key={'n' + j} className="scr-diff-line ins"><i>{blk.new_no + j}</i><span>+ {ln || ' '}</span></div>)}
      </div>
    )
  }
  return (
    <>
      {scriptHistOpen && (
        <div className="scr-notice-mask" onClick={() => setScriptHistOpen(false)}>
          <div className={'scr-notice scr-hist-modal' + (diff ? ' scr-diff-modal' : '')} onClick={e => e.stopPropagation()}>
            <div className="scr-notice-t">剧本历史版本 · {cur?.title || '未命名'}</div>
            <div className="scr-notice-sub">每次修改剧本会自动存档旧稿（每集最多保留 50 个版本）；可任选两个版本对比差异，恢复会用该版本覆盖当前正文。</div>
            {diff ? (
              <div className="scr-diff-view">
                <div className="scr-diff-bar">
                  <select value={diffFrom} onChange={e => setDiffFrom(e.target.value)} title="旧版本">
                    {diffOptions.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
                  </select>
                  <span className="scr-diff-arrow">→</span>
                  <select value={diffTo} onChange={e => setDiffTo(e.target.value)} title="新版本">
                    {diffOptions.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
                  </select>
                  <button className="sbx-btn" disabled={diffBusy} onClick={() => loadDiff()}>{diffBusy ? '对比中…' : '重新对比'}</button>
                  <span className="scr-diff-arrow">｜</span>
                  <button className="sbx-btn" onClick={() => { setDiff(null); setDiffErr('') }}>← 返回版本列表</button>
                </div>
                {diffErr && <div className="scr-diff-bar-empty" style={{ color: '#ffb4b4' }}>{diffErr}</div>}
                {diff && (
                  <>
                    <div className="scr-diff-head">
                      <b>{diff.from.label}</b><span className="scr-diff-arrow">→</span><b>{diff.to.label}</b>
                      <span className="scr-diff-arrow">·</span>
                      <span>{diff.from.chars} 字 → {diff.to.chars} 字</span>
                      <span className="scr-diff-stat"><span className="add">+{diff.stat.added} 行</span><span className="del">−{diff.stat.removed} 行</span></span>
                      {diff.from.title !== diff.to.title && <span className="scr-diff-arrow">标题：{diff.from.title} → {diff.to.title}</span>}
                    </div>
                    {diff.same ? <div className="scr-empty">两个版本内容完全相同</div> : (
                      <div className="scr-diff-body">{diff.blocks.map(renderDiffBlock)}</div>
                    )}
                    {diff.truncated && <div className="scr-diff-bar-empty">差异过长，仅显示前面一部分</div>}
                  </>
                )}
              </div>
            ) : (
              <>
                <div className="scr-diff-bar">
                  <span className="scr-diff-bar-empty">版本对比：</span>
                  <select value={diffFrom} onChange={e => setDiffFrom(e.target.value)} title="旧版本">
                    {!diffOptions.length && <option value="">暂无版本</option>}
                    {diffOptions.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
                  </select>
                  <span className="scr-diff-arrow">→</span>
                  <select value={diffTo} onChange={e => setDiffTo(e.target.value)} title="新版本">
                    {diffOptions.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
                  </select>
                  <button className="sbx-btn primary" disabled={diffBusy || !diffFrom} onClick={() => loadDiff()}>{diffBusy ? '对比中…' : '对比版本'}</button>
                </div>
                {diffErr && <div className="scr-diff-bar-empty" style={{ color: '#ffb4b4' }}>{diffErr}</div>}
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
                        <button className="sbx-btn" onClick={() => quickDiff(h)}>与当前对比</button>
                        <button className="sbx-btn" onClick={() => restoreScriptHistory && restoreScriptHistory(h)}>恢复此版本</button>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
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
