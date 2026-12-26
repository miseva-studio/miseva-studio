import React from 'react'
import { useAutoGrow } from '../autoGrow.js'
import { apiLlmProviders } from '../providerUtil.js'

export default function ProjectChat(P) {
  const { AGENT_SKILLS, QUICK_CARDS, addDocFiles, addImgFiles, assets, boxRef, docRef, err, imgRef, input, kindLabel, localRef, modelName, msgs, newChat, onPickLocal, openLib, openModelMenu, pickCard, pickModel, pickOpen, provs, refs, removeRef, selModel, send, sending, setInput, setPickOpen, settings, taRef } = P
  const apiProvs = apiLlmProviders(provs)
  useAutoGrow(taRef, input)
  return (
    <>
      <aside className="psys-chat">
        <div className="psys-chat-head">
          <button className="psys-newchat" onClick={newChat} title="开始新对话">新对话 <span>▾</span></button>
        </div>
        <div className="psys-chat-body" ref={boxRef}>
          {!msgs.length ? (
            <>
              <div className="psys-hello">
                <div className="psys-hello-ic">✎</div>
                <div className="psys-hello-t">和短剧助手聊聊</div>
              </div>
              {QUICK_CARDS.map(c => (
                <div className="psys-qcard" key={c.t} onClick={() => pickCard(c)}>
                  <div className="psys-qcard-main">
                    <div className="psys-qcard-t">{c.t}</div>
                    <div className="psys-qcard-d">{c.d}</div>
                  </div>
                  <div className="psys-qcard-go">→</div>
                </div>
              ))}
            </>
          ) : msgs.map((m, i) => (
            <div key={i} className={'psys-msg-row ' + m.role}>
              <div className="psys-msg-col">
                {m.atts && m.atts.length > 0 && (
                  <div className="psys-msg-atts">
                    {m.atts.map((r, x) => r.kind === 'img'
                      ? <img key={x} className="psys-msg-att" src={r.url} title={r.name} alt={r.name} />
                      : <span key={x} className="psys-msg-doc" title={r.name}>📄 {r.name}</span>)}
                  </div>
                )}
                <div className={'psys-bubble ' + m.role}>{m.content || (m._stream ? '…' : '')}</div>
              </div>
            </div>
          ))}
          {err && <div className="psys-err">{err}</div>}
        </div>
        <div className="psys-composer">
          <div className="psys-box" onMouseLeave={() => { if (pickOpen) setPickOpen('') }}>
          {pickOpen === 'add' && (
            <div className="psys-pop sm">
              <div className="psys-pop-list">
                <button className="psys-pop-i add" onClick={() => { setPickOpen(''); localRef.current && localRef.current.click() }}>
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M12 16V4M7 9l5-5 5 5M4 20h16" /></svg>
                  <b>本地上传</b>
                </button>
                <button className="psys-pop-i add" onClick={openLib}>
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></svg>
                  <b>素材库</b>
                </button>
              </div>
            </div>
          )}
          {pickOpen === 'at' && (
            <div className="psys-pop">
              <div className="psys-pop-h">引用本项目素材</div>
              <div className="psys-pop-list">
                {assets.length ? assets.slice(0, 40).map(a => (
                  <button key={a.id} className="psys-pop-i" onClick={() => {
                    setInput(v => (v && !/[\s@]$/.test(v) ? v + ' ' : v) + '@' + (a.name || '素材') + ' ')
                    setPickOpen(''); taRef.current && taRef.current.focus()
                  }}><span>{kindLabel(a)}</span> {a.name || a.id}</button>
                )) : <div className="psys-pop-empty">项目里还没有素材，可先在素材库添加</div>}
              </div>
            </div>
          )}
          {pickOpen === 'skill' && (
            <div className="psys-pop">
              <div className="psys-pop-h">选择技能</div>
              <div className="psys-pop-list">
                {AGENT_SKILLS.map(k => (
                  <button key={k.t} className="psys-pop-i sk" onClick={() => { setInput(k.p); setPickOpen(''); taRef.current && taRef.current.focus() }}><b>{k.t}</b><span>{k.d}</span></button>
                ))}
              </div>
            </div>
          )}
          {pickOpen === 'model' && (
            <div className="psys-pop">
              <div className="psys-pop-h"><span>切换文本模型</span><span className="psys-pop-cur">当前：{modelName}</span></div>
              <div className="psys-pop-list">
                <button className={'psys-pop-i mdl' + (!selModel ? ' active' : '')} onClick={() => pickModel(null)}>
                  <b>默认 · AGENT 接口</b>
                  <span>{settings?.purposes?.agent?.provider_id ? (settings.purposes.agent.model || '已配置') : '未配置 AGENT 接口'}</span>
                </button>
                {apiProvs.map(p => (p.models || []).map(m => {
                  const on = selModel && selModel.provider_id === p.id && selModel.model === m
                  return (
                    <button key={p.id + ':' + m} className={'psys-pop-i mdl' + (on ? ' active' : '')} onClick={() => pickModel(p, m)}>
                      <b>{m}</b><span>{p.name}</span>
                    </button>
                  )
                }))}
                {!apiProvs.length && <div className="psys-pop-empty">{provs.length ? '暂无可用 API 文本模型（本机 / 内网模型不能用于 AGENT）' : '读取模型列表…'}</div>}
              </div>
              <div className="psys-pop-foot">只影响本项目之后的对话（仅 API 模型），不改全局 AGENT 接口设置</div>
            </div>
          )}
            {refs.length > 0 && (
              <div className="psys-atts">
                {refs.map((r, i) => (
                  <div className={'psys-att ' + r.kind} key={i} title={r.name}>
                    {r.kind === 'img' ? <img src={r.url} alt={r.name} /> : <span className="psys-att-file">📄<em>{r.name.slice(0, 10)}</em></span>}
                    <button title="移除" onClick={() => removeRef(i)}>×</button>
                  </div>
                ))}
              </div>
            )}
            <textarea ref={taRef} value={input} onChange={e => setInput(e.target.value)} rows={3}
              placeholder="输入想法、剧本或上传参考，支持 / 使用技能，@ 添加素材，和短剧 Agent 一起创作"
              onPaste={e => {
                const fs = Array.from((e.clipboardData && e.clipboardData.files) || []).filter(f => (f.type || '').startsWith('image/'))
                if (fs.length) { e.preventDefault(); addImgFiles(fs) }
              }}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() }
                else if (e.key === '/' && !input) { e.preventDefault(); setPickOpen('skill') }
                else if (e.key === '@') { setPickOpen('at') }
              }} />
            <div className="psys-tools">
              <button className={'psys-ic' + (pickOpen === 'add' ? ' on' : '')} title="添加图片或文档" onClick={() => setPickOpen(p => p === 'add' ? '' : 'add')}>＋</button>
              <button className={'psys-ic' + (pickOpen === 'skill' ? ' on' : '')} title="技能模板（输入 / 也可打开）" onClick={() => setPickOpen(p => p === 'skill' ? '' : 'skill')}><i className="psys-ic-s">✂</i> 技能</button>
              <button className={'psys-ic' + (pickOpen === 'model' ? ' on' : '')} title={'当前模型：' + modelName + '（点击切换文本模型）'} onClick={openModelMenu}><i className="psys-ic-s">◇</i> 模型</button>
              <button className={'psys-ic' + (pickOpen === 'at' ? ' on' : '')} title="引用本项目素材（对话中可用 @）" onClick={() => setPickOpen(p => p === 'at' ? '' : 'at')}>@</button>
              <span className="psys-tools-sp" />
              <button className="psys-send" disabled={sending || (!input.trim() && !refs.length)} onClick={send} title="发送">{sending ? '…' : '↑'}</button>
            </div>
          </div>
          <div className="psys-ai-note">以上内容由 AI 生成</div>
          <input ref={localRef} type="file" accept="image/*,.txt,.md,.markdown,.docx,.json,.csv,.srt,.fountain" multiple style={{ display: 'none' }}
            onChange={e => { onPickLocal(e.target.files); e.target.value = '' }} />
          <input ref={imgRef} type="file" accept="image/*" multiple style={{ display: 'none' }}
            onChange={e => { addImgFiles(e.target.files); e.target.value = '' }} />
          <input ref={docRef} type="file" accept=".txt,.md,.markdown,.docx,.json,.csv,.srt,.fountain" multiple style={{ display: 'none' }}
            onChange={e => { addDocFiles(e.target.files); e.target.value = '' }} />
        </div>
      </aside>
    </>
  )
}
