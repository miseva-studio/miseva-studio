import React from 'react'

export default function SegmentsPanel(P) {
  const { activeScript, addSeg, addSegOpen, addSegSubmit, confirmedScripts, delSeg, epMenu, genAllSeg, genSeg, linkConfirmed, linkMap, loadSegments, loadShots, msg, openLinks, openCanvas, canvasLabel, parseAssets, project, scripts, segBusy, segEp, segExpandAll, segManage, segOpen, segments, setAddSeg, setAddSegOpen, setEpMenu, setMode, setSegEp, setSegExpandAll, setSegManage, setSegOpen } = P
  return (
    <>

            <div className="psys-head">
              <div>
                <h2 className="psys-title">剧本分段 · {project?.name || '未命名项目'}</h2>
                <div className="psys-sub">共 {segments.length} 段 · 上传剧本自动分段，分段完成后再做镜头衔接</div>
              </div>
              <div className="psys-head-actions">
                <button className="psys-ghost-btn" onClick={() => setMode('script')}>← 剧本</button>
                <button className="psys-ghost-btn" onClick={() => loadSegments()}>刷新</button>
                <button className="psys-ghost-btn" onClick={openCanvas} title="没发过画布会自动把整个项目发送到画布，再打开项目画布">{canvasLabel || '在画布里编辑'} →</button>
                <button className="psys-parse-btn" disabled={!!segBusy || !scripts.length} onClick={() => genAllSeg(false)}>{segBusy === 'all' ? '分段中…' : '一键全部分段'}</button>
              </div>
            </div>
            {msg && <div className="psys-msg">{msg}</div>}
            {(() => {
              const epTabs = scripts.map((sc, i) => ({ sc, i, list: segments.filter(g => g.script_id === sc.id) }))
              const total = epTabs.reduce((n, e) => n + e.list.length, 0)
              const shown = segEp ? epTabs.filter(e => e.sc.id === segEp) : epTabs.filter(e => e.list.length)
              const linkCounts = { '硬切': 0, '文字承接': 0, '空镜': 0, '尾帧承接': 0, '待处理': 0 }
              let seams = 0
              for (const e of epTabs) e.list.forEach((sg, idx) => { if (idx > 0) { seams++; const t = linkMap[sg.id] || '待处理'; linkCounts[t] = (linkCounts[t] || 0) + 1 } })
              const needEps = epTabs.filter(e => e.list.length > 1)
              const doneEps = needEps.filter(e => confirmedScripts && confirmedScripts[e.sc.id]).length
              return (
                <div className="seg-wrap">
                  <div className="seg-banner">
                    <div className="seg-banner-l">
                      <span className="seg-b-title">镜头衔接</span>
                      <span className="seg-b-sep" />
                      <span className="seg-b-stat">全项目 <b>{seams}</b> 处衔接</span>
                      <span className="seg-b-chip hard">硬切 {linkCounts['硬切']}</span>
                      <span className="seg-b-chip text">文字承接 {linkCounts['文字承接']}</span>
                      <span className="seg-b-chip empty">空镜 {linkCounts['空镜']}</span>
                      <span className="seg-b-chip tail">尾帧承接 {linkCounts['尾帧承接']}</span>
                      {linkCounts['待处理'] > 0 && <span className="seg-b-chip pending">待处理 {linkCounts['待处理']}</span>}
                      {needEps.length > 0 && <span className={'seg-b-chip ' + (doneEps === needEps.length ? 'ok' : 'pending')}>{doneEps === needEps.length ? '✓ ' : ''}已确认 {doneEps}/{needEps.length} 集</span>}
                    </div>
                    <div className="seg-banner-r">
                      <span className="seg-banner-next">下一步：去「素材」提取全局资产</span>
                      <button onClick={parseAssets}>去素材</button>
                      <button onClick={openLinks}>查看 / 修改衔接</button>
                    </div>
                  </div>

                  <div className="seg-epbar">
                    <span className="seg-epbar-lb">分集</span>
                    <div className="seg-ep-tabs">
                      <button className={'seg-ep-tab' + (!segEp ? ' active' : '')} onClick={() => setSegEp('')}>全部 <em>{total} 段</em></button>
                      {epTabs.map(({ sc, i, list }) => (
                        <button key={sc.id} className={'seg-ep-tab' + (segEp === sc.id ? ' active' : '')} onClick={() => setSegEp(sc.id)}>
                          第{i + 1}集 <span>{sc.title || ''}</span><em> · {list.length}段 · {list.reduce((a, b) => a + (b.duration || 0), 0)}s</em>
                          {list.length > 1 && <i className={'seg-ep-seam ' + (confirmedScripts && confirmedScripts[sc.id] ? 'ok' : 'pend')}>{(confirmedScripts && confirmedScripts[sc.id]) ? '✓ 已确认' : '待确认'}</i>}
                        </button>
                      ))}
                    </div>
                    <span className="seg-epbar-sp" />
                    <div className="seg-epbar-actions">
                      <button className="seg-mini-btn primary" disabled={!!segBusy} onClick={() => genAllSeg(false)}>{segBusy === 'all' ? '分段中…' : '一键全部分段'}</button>
                      <div className="seg-epmenu-wrap" onMouseLeave={() => { if (epMenu) setEpMenu(false) }}>
                        <button className="seg-mini-btn" onClick={() => setEpMenu(v => !v)}>EP 设置 ▾</button>
                        {epMenu && (
                          <div className="seg-epmenu">
                            <button disabled={!!segBusy} onClick={() => { setEpMenu(false); genAllSeg(false) }}>全部分段（补齐空白集）</button>
                            <button disabled={!!segBusy} onClick={() => { setEpMenu(false); genAllSeg(true) }}>全部重新分段（覆盖原有）</button>
                            <button onClick={() => { setEpMenu(false); setSegExpandAll(v => !v) }}>{segExpandAll ? '全部收起正文' : '全部展开正文'}</button>
                            <button onClick={() => { setEpMenu(false); loadSegments(); loadShots() }}>刷新分段</button>
                          </div>
                        )}
                      </div>
                      <button className="seg-mini-btn" onClick={() => setSegManage(v => !v)}>{segManage ? '完成管理' : '管理段'}</button>
                      <button className="seg-mini-btn primary" onClick={() => setAddSegOpen(v => !v)}>＋ 手动补一段</button>
                    </div>
                  </div>
                  {addSegOpen && (
                    <div className="seg-addbox">
                      <div className="seg-addrow">
                        <select value={addSeg.script_id || (activeScript ? activeScript.id : (scripts[0] ? scripts[0].id : ''))} onChange={e => setAddSeg({ ...addSeg, script_id: e.target.value })}>
                          {scripts.map((sc, i) => <option key={sc.id} value={sc.id}>第{i + 1}集 {sc.title || ''}</option>)}
                        </select>
                        <input value={addSeg.title} onChange={e => setAddSeg({ ...addSeg, title: e.target.value })} placeholder="片段标题（可留空）" />
                      </div>
                      <textarea rows={2} value={addSeg.content} onChange={e => setAddSeg({ ...addSeg, content: e.target.value })} placeholder="输入这一段的内容…" />
                      <div className="seg-addbtns">
                        <button className="psys-parse-btn" onClick={addSegSubmit}>添加片段</button>
                        <button className="psys-ghost-btn" onClick={() => setAddSegOpen(false)}>取消</button>
                      </div>
                    </div>
                  )}
                  {segEp ? shown.map(({ sc, i, list }) => (
                    <div className="seg-ep" key={sc.id}>
                      <div className="seg-ep-head">
                        <div className="seg-ep-title"><b>第{i + 1}集</b><span className="seg-ep-bar">｜</span><span>{sc.title || '未命名'}</span></div>
                        <span className="seg-ep-meta">{list.length} 段 · {list.reduce((a, b) => a + (b.duration || 0), 0)}s</span>
                        <span className="seg-epbar-sp" />
                        {list.length === 0 && <button className="seg-mini-btn" disabled={segBusy === sc.id} onClick={() => genSeg(sc.id)}>{segBusy === sc.id ? '分段中…' : '开始分段'}</button>}
                      </div>
                      {list.length === 0 && <div className="seg-empty-ep">这一集还没分段，点击「开始分段」。</div>}
                      <div className="seg-list">
                        {list.map(sg => {
                          const open = segExpandAll || segOpen === sg.id
                          const lines = String(sg.content || '').split('\n').filter(l => l.trim())
                          const show = open ? lines : lines.slice(0, 3)
                          return (
                            <div className={'seg-row' + (open ? ' open' : '')} key={sg.id}>
                              <div className="seg-row-h">
                                <span className="seg-idx">{sg.idx}.</span>
                                <b className="seg-title">{sg.title}</b>
                                <span className="seg-dur">{sg.duration || 3}s</span>
                                <span className="seg-status">{sg.status || '待制作'}</span>
                                <span className="seg-epbar-sp" />
                                {segManage && <button className="seg-act danger" onClick={() => delSeg(sg.id)}>删除</button>}
                                <button className="seg-act" onClick={() => { if (segExpandAll) { setSegExpandAll(false); setSegOpen('') } else setSegOpen(segOpen === sg.id ? '' : sg.id) }}>{open ? '收起' : '结构'}</button>
                                <button className="seg-act" onClick={() => { location.hash = '#/storyboard?script=' + sc.id }}>制作</button>
                              </div>
                              <div className={'seg-content' + (open ? ' full' : '')}>
                                {show.map((ln, li) => {
                                  const t = ln.trim()
                                  const cls = t.startsWith('场景') ? ' scene' : (t.startsWith('△') ? ' act' : (/^[^△（\s]{1,10}(（|\：|:)/.test(t) ? ' dlg' : ''))
                                  return <div key={li} className={'seg-line' + cls}>{t}</div>
                                })}
                                {!open && lines.length > 3 && <div className="seg-more">… 还有 {lines.length - 3} 行，点「结构」展开</div>}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  )) : (
                    <div className="seg-overview">
                      <div className="seg-ov-head">共 {epTabs.length} 集 · {total} 段，点击某一集查看分段</div>
                      <div className="seg-ov-grid">
                        {epTabs.map(({ sc, i, list }) => {
                          const dur = list.reduce((a, b) => a + (b.duration || 0), 0)
                          return (
                            <button key={sc.id} className="seg-ov-card" onClick={() => setSegEp(sc.id)}>
                              <div className="seg-ov-t">第{i + 1}集 <span>｜</span> {sc.title || '未命名'}</div>
                              <div className="seg-ov-m"><b>{list.length}</b> 段 <em>· {dur}s</em></div>
                              <div className="seg-ov-foot">{list.length ? `平均约 ${Math.round(dur / list.length)}s/段` : '未分段，点击进入后开始分段'}</div>
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  )}
                  {!total && (
                    <div className="psys-empty">
                      <div className="psys-empty-t">还没有分段</div>
                      <div className="psys-empty-d">上传剧本后会自动分段，也可以一键为全部剧集分段。</div>
                      <div className="seg-empty-btns">
                        <button className="psys-parse-btn" disabled={!!segBusy || !scripts.length} onClick={() => genAllSeg(false)}>{segBusy === 'all' ? '分段中…' : '一键全部分段'}</button>
                        {activeScript && <button className="psys-ghost-btn" onClick={() => genSeg(activeScript.id)}>只分当前集</button>}
                      </div>
                    </div>
                  )}
                </div>
              )
            })()}
          
    </>
  )
}
