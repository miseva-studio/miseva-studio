import React, { useEffect, useRef, useState } from 'react'
import { streamChat } from '../api.js'
import { useAutoGrow } from '../autoGrow.js'

const DOCTOR_SKILLS = [
  { t: '剧本诊断', d: '指出结构、节奏、人设、对白的问题，并给出修改建议', p: '请以剧本医生身份诊断这份剧本：指出结构、节奏、人设、对白的问题，并给出具体可执行的修改建议。' },
  { t: '润色台词', d: '保留剧情，优化对白，让台词更自然有力', p: '请润色这份剧本的台词，让对白更自然、更有张力，保留原有剧情。' },
  { t: '强化冲突', d: '明确每场戏的目标、阻碍与反转', p: '请强化这份剧本的戏剧冲突：明确每场戏的目标、阻碍和反转。' },
  { t: '调整节奏', d: '压缩拖沓段落，放大高光场面', p: '请调整这份剧本的节奏：压缩拖沓段落，放大高光场面。' },
  { t: '扩写续写', d: '按现有风格扩写或续写剧情', p: '请按现有风格扩写/续写这份剧本的下一段剧情。' },
  { t: '生成创作方案', d: '题材、人设、分集节奏与视觉风格方案', p: '请为这份剧本生成完整创作方案：题材定位、主要人设、分集节奏、视觉风格与制作要点。' },
]

/* 清理 AI 回复里的 <!--options-->...<!--/options--> 选项块（显示与写回都不带入剧本） */
const stripOpts = (s) => String(s || '')
  .replace(/<!--\s*options\s*-->[\s\S]*?<!--\s*\/options\s*-->/gi, '')
  .replace(/<!--\s*\/?options\s*-->/gi, '')
  .trim()
/* 流式显示：未闭合的选项块也不显示 */
const liveText = (s) => { let t = String(s || ''); const i = t.indexOf('<!--'); if (i >= 0) t = t.slice(0, i); return t.trim() }

export default function ScriptDoctor({ pid, script, scriptTitle, scriptContent, onApply }) {
  const [msgs, setMsgs] = useState([])
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [err, setErr] = useState('')
  const cidRef = useRef('')
  const taRef = useRef(null)
  useAutoGrow(taRef, input)
  const endRef = useRef(null)
  const lastContent = useRef('')
  const sidRef = useRef(script?.id || '')
  sidRef.current = script?.id || ''
  useEffect(() => { if (endRef.current) endRef.current.scrollIntoView({ block: 'end' }) }, [msgs])
  useEffect(() => { setMsgs([]); setErr(''); cidRef.current = ''; setSending(false); lastContent.current = '' }, [script?.id])

  const send = async (raw) => {
    const text = (raw !== undefined ? raw : input).trim()
    if (!text || sending || !script) return
    if (!scriptContent.trim() && raw !== undefined) {
      setErr('当前剧本为空，请先输入或上传剧本')
      return
    }
    const mySid = script.id || ''
    setErr('')
    if (raw === undefined) setInput('')
    setSending(true)
    setMsgs(m => [...m, { role: 'user', content: raw === undefined ? text : text.split('\n')[0] }, { role: 'assistant', content: '', _stream: true, sid: mySid }])
    let acc = ''
    try {
      await streamChat({
        project_id: pid,
        conversation_id: cidRef.current || undefined,
        content: text,
        studio: 1,
        script_id: script.__draft ? '' : mySid,
        script_title: scriptTitle || '',
        script_content: scriptContent || '',
      }, (ev, d) => {
        if (sidRef.current !== mySid) return
        if (ev === 'start' && d.conversation_id && !cidRef.current) cidRef.current = d.conversation_id
        if (ev === 'delta') {
          acc += d.text || ''
          setMsgs(m => { const c = [...m]; const last = c[c.length - 1]; c[c.length - 1] = { ...last, content: (last.content || '') + d.text }; return c })
        }
        if (ev === 'error') setErr(d.message || '调用失败，请重试')
      })
      if (sidRef.current !== mySid) return
      const clean = stripOpts(acc.trim())
      lastContent.current = clean
      if (clean && /创作方案/.test(text)) onApply && onApply(clean, 'plan', mySid)
      setMsgs(m => { const c = [...m]; const last = c[c.length - 1]; if (last && last._stream) c[c.length - 1] = { ...last, _stream: false }; return c })
    } catch (e) {
      if (sidRef.current !== mySid) return
      setErr(e.message || '发送失败')
      setMsgs(m => m.filter((x, i) => !(i === m.length - 1 && x._stream)))
    } finally {
      if (sidRef.current === mySid) setSending(false)
    }
  }

  /* 当前集标题+正文等上下文由后端按项目/当前集统一注入，预设卡片只发指令即可 */
  const skillText = (k) => k.p

  return (
    <aside className="scr-agent">
      <div className="scr-agent-head">
        <div>
          <b>剧本医生 · AI 助手</b>
          <span>诊断 / 润色 / 改写，采纳后直接写回剧本</span>
        </div>
        {msgs.length > 0 && <button className="sbx-mini" onClick={() => { setMsgs([]); setErr(''); cidRef.current = '' }}>新对话</button>}
      </div>
      <div className="scr-agent-body">
        {!msgs.length && (
          <div className="scr-doctor-cards">
            {DOCTOR_SKILLS.map(k => (
              <button key={k.t} className="scr-doctor-card" onClick={() => send(skillText(k))}>
                <span className="scr-doctor-t">{k.t}</span>
                <span className="scr-doctor-d">{k.d}</span>
                <span className="scr-doctor-arrow">→</span>
              </button>
            ))}
          </div>
        )}
        {msgs.map((m, i) => (
          <div key={i} className={'sbx-msg ' + m.role}>
            <div className="sbx-msg-role">{m.role === 'user' ? '我' : '剧本医生'}</div>
            <div className="sbx-msg-text">{m.role === 'assistant' ? (liveText(m.content) || (m._stream ? '思考中…' : '')) : m.content}</div>
            {m.role === 'assistant' && !m._stream && stripOpts(m.content) && (
              <div className="scr-apply-row">
                <button onClick={() => onApply && onApply(stripOpts(m.content), 'append', m.sid)}>追加到剧本</button>
                <button onClick={() => onApply && onApply(stripOpts(m.content), 'replace', m.sid)}>替换为修改稿</button>
              </div>
            )}
          </div>
        ))}
        {err && <div className="sbx-as-err">{err}</div>}
        <div ref={endRef} />
      </div>
      <div className="sbx-as-input">
        <textarea ref={taRef} value={input} onChange={e => setInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } }} placeholder="例如：把第 3 场改得更紧张，或让反派动机更充分…" />
        <button className="sbx-as-send" disabled={sending || !input.trim()} onClick={() => send()}>{sending ? '…' : '↑'}</button>
      </div>
    </aside>
  )
}
