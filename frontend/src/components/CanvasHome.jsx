import React, { useEffect, useState } from 'react'
import CanvasNewFx from './CanvasNewFx.jsx'
import { useAutoGrow } from '../autoGrow.js'
import { cvOpen, cvNodes } from '../canvasStore.js'

export default function CanvasHome(P) {
  const [view, setView] = useState(null)
  useEffect(() => {
    if (!view) return
    const h = (e) => { if (e.key === 'Escape') setView(null) }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [view])
  const { Arrow, FEATURES, expertSkills, loadCanvasSkills, skillsBusy, skillsErr, assets, canvases, curAgent, delCanvas, expanded, fileRef, insertText, menu, newCanvas, onPick, ratio, refs, renameCanvas, send, setExpanded, setMenu, setRatio, setRefs, setText, subjects, taRef, text, wrapRef } = P
  const [renaming, setRenaming] = useState(null)
  const [renameText, setRenameText] = useState('')
  const mine = Array.isArray(canvases) ? canvases.slice().sort((a, b) => (b.at || 0) - (a.at || 0)) : []
  const nodeCountOf = (c) => (typeof c.nodesCount === 'number' ? c.nodesCount : cvNodes(c.id).length)
  const fmtAt = (t) => {
    if (!t) return ''
    const d = new Date(t)
    const p = (n) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
  }
  const submitRename = (id) => { if (renameCanvas) renameCanvas(id, renameText); setRenaming(null) }
  useAutoGrow(taRef, text, 15, expanded)
  return (
    <div className="page cvs-page">
      <div className="cvs-wrap">
        <div className="cvs-head">
          <div>
            <h1 className="cvs-h1">把灵感铺开，让画面自己生长</h1>
            <div className="cvs-sub">无限画布 · 多模态素材 · Agent 协作</div>
          </div>
        </div>

        {/* 顶部：仅新建画布大卡（鼠标移动触发流光） */}
        <div className="cvs-board">
          <div className="cvs-new" onClick={newCanvas} title="新建画布">
            <div className="cvs-dots" />
            <CanvasNewFx />
            <div className="cvs-new-inner">
              <div className="cvs-plus">＋</div>
              <div className="cvs-new-t">新建画布</div>
            </div>
          </div>
        </div>

        {/* 居中输入框 */}
        <div className="cvs-composer-wrap">
          <div className={'cvs-composer' + (expanded ? ' open' : '')} ref={wrapRef} onClick={() => { if (!expanded) setExpanded(true) }}>
            {refs.length > 0 && (
              <div className="cvs-refs">
                {refs.map((r, i) => (
                  <div className="cvs-ref" key={i} title={r.name}>
                    <img src={r.url} />
                    <button onClick={() => setRefs(refs.filter((_, x) => x !== i))}>×</button>
                  </div>
                ))}
              </div>
            )}
            <div className="cvs-input-row">
              <textarea ref={taRef} value={text} rows={1}
                placeholder="输入想法、剧本或上传参考，支持 / 使用技能、@ 添加主体，和 Agent 一起创作"
                onFocus={() => setExpanded(true)}
                onChange={e => setText(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) send()
                  if (e.key === 'Escape') { setExpanded(false); setMenu(null) }
                  if (e.key === '/' && !text) { e.preventDefault(); setMenu('skill') }
                  if (e.key === '@') { setMenu('at') }
                  if (e.key === 'Backspace' && !text && menu) setMenu(null)
                }} />
              <button className="cvs-send small" disabled={!text.trim() && !refs.length} onClick={send} title="发送给 Agent"><Arrow /></button>
            </div>
            <div className="cvs-tools" onMouseLeave={() => { if (menu) setMenu(null) }}>
                <input ref={fileRef} type="file" accept="image/*" multiple style={{ display: 'none' }} onChange={e => { onPick(e.target.files); e.target.value = '' }} />
                <button className="cvs-tool" title="添加参考图" onClick={() => fileRef.current?.click()}>＋</button>
                <div className="cvs-pop-wrap">
                  <button className={'cvs-tool' + (menu === 'set' ? ' on' : '')} onClick={() => setMenu(menu === 'set' ? null : 'set')}>⚙ 创作设置</button>
                  {menu === 'set' && (
                    <div className="cvs-menu">
                      <div className="cvs-menu-t">画幅比例</div>
                      {['16:9', '9:16', '1:1', '4:3'].map(r => (
                        <div key={r} className={'cvs-mi' + (ratio === r ? ' active' : '')} onClick={() => { setRatio(r); setMenu(null) }}>{r}{ratio === r && <span>✓</span>}</div>
                      ))}
                    </div>
                  )}
                </div>
                <div className="cvs-pop-wrap">
                  <button className={'cvs-tool' + (menu === 'skill' ? ' on' : '')} onClick={() => { const next = menu === 'skill' ? null : 'skill'; setMenu(next); if (next && loadCanvasSkills) loadCanvasSkills() }}>✂ 技能</button>
                  {menu === 'skill' && (
                    <div className="cvs-menu cvs-menu-sk">
                      <div className="cvs-menu-t">专家技能（来自 专家SKILL）</div>
                      {(expertSkills || []).map(s => (
                        <div key={s.id} className="cvs-mi cvs-mi-sk" title={s.desc || ''} onClick={() => {
                          try { if (s.expert_id) localStorage.setItem('aistudio_chat_expert', s.expert_id) } catch (e) {}
                          insertText(s.text)
                        }}>
                          <span className="cvs-mi-name">{s.ic} {s.name}</span>
                          {s.expert_name && <em className="cvs-mi-tag">{s.expert_name}</em>}
                        </div>
                      ))}
                      {!(expertSkills || []).length && (skillsBusy
                        ? <div className="cvs-mi dim">正在读取专家技能…</div>
                        : <div className="cvs-mi dim cvs-mi-empty">
                            <span>{skillsErr || '还没有专家技能'}</span>
                            <a className="cvs-link" onClick={() => { setMenu(null); location.hash = '#/skillpack' }}>去专家SKILL添加 →</a>
                          </div>)}
                    </div>
                  )}
                </div>
                <div className="cvs-pop-wrap">
                  <button className={'cvs-tool' + (menu === 'at' ? ' on' : '')} onClick={() => setMenu(menu === 'at' ? null : 'at')}>@ 主体</button>
                  {menu === 'at' && (
                    <div className="cvs-menu">
                      <div className="cvs-menu-t">@ 主体</div>
                      {subjects.length ? subjects.map(s => (
                        <div key={s.id} className="cvs-mi" onClick={() => insertText('@' + s.name + ' ')}>
                          {s.thumb ? <img src={s.thumb} /> : '🖼'} {s.name}
                        </div>
                      )) : <div className="cvs-mi dim">暂无主体，可在首页 @ 主体里创建</div>}
                    </div>
                  )}
                </div>
                <div className="cvs-tools-right">
                  <div className="cvs-pop-wrap">
                    <button className="cvs-model" onClick={() => setMenu(menu === 'model' ? null : 'model')} title="Agent 统一调用「接口配置 → AGENT 模式通用接口」（仅支持 API 模型）">
                      <span className="cvs-model-dot" /> {curAgent ? curAgent.model : '未配置 AGENT 接口'} <span className="ct-caret">▾</span>
                    </button>
                    {menu === 'model' && (
                      <div className="cvs-menu right">
                        <div className="cvs-menu-t">AGENT 模式通用接口（仅 API）</div>
                        {curAgent ? (
                          <div className="cvs-mi active">{curAgent.model} · {curAgent.provider_name}<span>✓</span></div>
                        ) : <div className="cvs-mi dim">未设置 AGENT 模式通用接口</div>}
                        <div className="cvs-mi" onClick={() => { setMenu(null); location.hash = '#/settings' }}>去接口配置设置 →</div>
                      </div>
                    )}
                  </div>
                  <button className="cvs-send" disabled={!text.trim() && !refs.length} onClick={send} title="发送给 Agent"><Arrow /></button>
                </div>
              </div>
          </div>
        </div>

        <section className="cvs-sec">
          <div className="cvs-sec-h">亮点功能</div>
          <div className="cvs-feats-grid">
            {FEATURES.map(f => (
              <div key={f.t} className="cvs-feat" onClick={() => { location.hash = '#/' + f.go }}>
                <div className="cvs-feat-art" style={{ background: f.g }}>{f.ic}</div>
                <div className="cvs-feat-tx">
                  <div className="cvs-feat-t">{f.t}</div>
                  <div className="cvs-feat-s">{f.s} · 立即体验</div>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="cvs-sec">
          <div className="cvs-sec-h">我的画布 <span className="cvs-cnt">{mine.length}</span></div>
          {mine.length ? (
            <div className="cvs-mine">
              {mine.map(c => (
                <div className="cvs-mine-card" key={c.id} title="点击打开这个画布"
                  onClick={() => { if (renaming !== c.id) cvOpen(c.id) }}>
                  {renaming === c.id ? (
                    <input className="cvs-mine-in" autoFocus value={renameText}
                      onChange={e => setRenameText(e.target.value)}
                      onClick={e => e.stopPropagation()}
                      onBlur={() => submitRename(c.id)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') { e.preventDefault(); submitRename(c.id) }
                        if (e.key === 'Escape') { e.preventDefault(); setRenaming(null) }
                      }} />
                  ) : (
                    <div className="cvs-mine-t">{c.title || '未命名画布'}</div>
                  )}
                  <div className="cvs-mine-s">{nodeCountOf(c)} 个节点 · {fmtAt(c.at)}</div>
                  <div className="cvs-mine-acts">
                    <button onClick={e => { e.stopPropagation(); setRenaming(c.id); setRenameText(c.title || '') }}>重命名</button>
                    <button onClick={e => delCanvas(e, c.id)}>删除</button>
                  </div>
                </div>
              ))}
            </div>
          ) : <div className="cvs-empty-line">还没有画布，点上面的「新建画布」开始。</div>}
        </section>

        <section className="cvs-sec">
          <div className="cvs-sec-h">画布作品 <span className="cvs-cnt">{assets.length}</span></div>
          {assets.length ? (
            <div className="cvs-works">
              {assets.map(a => (
                <div className="cvs-work" key={a.id} onClick={() => setView(a)}>
                  {(a.kind || 'image') === 'image' && a.url && <img src={a.url} loading="lazy" />}
                  {a.kind === 'video' && a.url && <video src={a.url} muted preload="metadata" />}
                  {a.kind === 'audio' && <div className="cvs-work-aud"><i>♪</i><span>{a.name || a.prompt || '音频'}</span></div>}
                  <div className="cvs-work-t">{a.prompt || a.name || '作品'}</div>
                </div>
              ))}
            </div>
          ) : <div className="cvs-empty-line">生成作品后会出现在这里。</div>}
        </section>
      </div>

      {view && (
        <div className="cvs-viewer" onClick={() => setView(null)}>
          <button className="cvs-viewer-x" onClick={e => { e.stopPropagation(); setView(null) }} title="关闭">×</button>
          <div className="cvs-viewer-body" onClick={e => e.stopPropagation()}>
            {(view.kind || 'image') === 'image' && <img src={view.url} alt={view.prompt || view.name || ''} />}
            {view.kind === 'video' && <video src={view.url} controls autoPlay playsInline />}
            {view.kind === 'audio' && <audio src={view.url} controls autoPlay />}
            <div className="cvs-viewer-t">{view.prompt || view.name || '作品'}</div>
          </div>
        </div>
      )}
    </div>
  )
}
