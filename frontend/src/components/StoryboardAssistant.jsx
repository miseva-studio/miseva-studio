import React, { useEffect, useRef, useState } from 'react'
import { streamChat } from '../api.js'
import { useAutoGrow } from '../autoGrow.js'

const SKILLS = [
  { t: '镜头优化', d: '根据分镜想突出的人物或动作，优化构图、机位和运镜', p: '请优化当前镜头的构图、机位和运镜：' },
  { t: '分镜打分', d: '评估短剧或漫剧片段中其内部一个或多个单分镜的质量。', p: '请给当前镜头打分并给出改进建议：' },
  { t: '剧本拆分镜', d: '上传剧本，直接解析资产并创建视频生成提示词', p: '请把这份剧本拆成镜头并列出需要的资产：' },
  { t: '参考短剧拉片', d: '上传短剧视频，根据成片还原剧情、动作和对白，按场景整理成剧本', p: '请帮我拉片分析一部参考短剧：' },
]

export default function Assistant({ pid, projectName, curShot, onApply }) {
  const [msgs, setMsgs] = useState([])
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [err, setErr] = useState('')
  const cidRef = useRef('')
  const taRef = useRef(null)
  useAutoGrow(taRef, input)
  const endRef = useRef(null)
  useEffect(() => { if (endRef.current) endRef.current.scrollIntoView({ block: 'end' }) }, [msgs])

  const send = async (raw) => {
    const text = (raw !== undefined ? raw : input).trim()
    if (!text || sending) return
    setErr(''); if (raw === undefined) setInput('')
    setSending(true)
    setMsgs(m => [...m, { role: 'user', content: text }, { role: 'assistant', content: '', _stream: true }])
    try {
      await streamChat({ project_id: pid, conversation_id: cidRef.current || undefined, content: text }, (ev, d) => {
        if (ev === 'start' && d.conversation_id && !cidRef.current) cidRef.current = d.conversation_id
        if (ev === 'delta') setMsgs(m => { const c = [...m]; const last = c[c.length - 1]; c[c.length - 1] = { ...last, content: (last.content || '') + d.text }; return c })
        if (ev === 'error') setErr(d.message || '生成失败')
      })
      setMsgs(m => { const c = [...m]; const last = c[c.length - 1]; if (last && last._stream) c[c.length - 1] = { ...last, _stream: false }; return c })
    } catch (e) {
      setErr(e.message || '发送失败')
      setMsgs(m => m.filter((x, i) => !(i === m.length - 1 && x._stream)))
    }
    setSending(false)
  }

  const skillText = (k) => {
    const ctx = curShot
      ? `\n当前镜头：${curShot.title || ''}｜${curShot.description || ''}｜景别：${curShot.shot_size || '—'}｜运镜：${curShot.camera || '—'}｜提示词：${curShot.prompt || ''}`
      : ''
    return k.p + (projectName ? `（项目：${projectName}）` : '') + ctx
  }

  return (
    <aside className="sbx-assistant">
      <div className="sbx-as-head">
        <b>和 AI 短剧助手聊聊</b>
        {msgs.length > 0 && <button className="sbx-mini" onClick={() => { setMsgs([]); setErr('') }}>新对话</button>}
      </div>
      <div className="sbx-as-body">
        {!msgs.length && (
          <div className="sbx-as-welcome">
            <div className="sbx-as-logo">✎</div>
            <div className="sbx-as-title">和 AI 短剧助手聊聊</div>
            <div className="sbx-as-cards">
              {SKILLS.map(k => (
                <button key={k.t} className="sbx-as-card" onClick={() => send(skillText(k))}>
                  <span className="sbx-as-card-t">{k.t}</span>
                  <span className="sbx-as-card-d">{k.d}</span>
                  <span className="sbx-as-card-arrow">→</span>
                </button>
              ))}
            </div>
          </div>
        )}
        {msgs.map((m, i) => (
          <div key={i} className={'sbx-msg ' + m.role}>
            <div className="sbx-msg-role">{m.role === 'user' ? '我' : '短剧助手'}</div>
            <div className="sbx-msg-text">{m.content || (m._stream ? '思考中…' : '')}</div>
            {m.role === 'assistant' && !m._stream && m.content && curShot && onApply && (
              <button className="sbx-msg-apply" onClick={() => onApply(m.content)}>采纳到当前镜头提示词</button>
            )}
          </div>
        ))}
        {err && <div className="sbx-as-err">{err}</div>}
        <div ref={endRef} />
      </div>
      <div className="sbx-as-input">
        <textarea ref={taRef} value={input} onChange={e => setInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } }} placeholder="输入想法，或让助手优化当前镜头…" />
        <button className="sbx-as-send" disabled={sending || !input.trim()} onClick={() => send()}>{sending ? '…' : '↑'}</button>
      </div>
    </aside>
  )
}
