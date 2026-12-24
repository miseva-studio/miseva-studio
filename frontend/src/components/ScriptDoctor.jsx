import React, { useEffect, useMemo, useRef, useState } from 'react'
import { streamChat, patch } from '../api.js'
import { useAutoGrow } from '../autoGrow.js'
import '../doctorTools.css'

/* 当前步骤中文名 */
const STEP_LABEL = {
  overview: '概览', plan: '创作方案', script: '剧本', links: '镜头衔接',
  assets: '制作素材', director: '导演台', deliver: '审片与交付',
}

/* 工具箱名称 → 中文标签（剧本医生 · 多轮 + 工具箱） */
const TOOL_LABELS = {
  get_episode_overview: '查看本集概况',
  get_segment: '读取段落详情',
  search_episode: '检索本集内容',
  get_script_text: '读取剧本正文',
  list_assets: '查看项目素材',
  get_plan: '读取创作方案',
  apply_script_content: '写回剧本正文',
  update_segment: '修改段落',
  update_shot_fields: '修改分镜',
  update_shot_prompt: '写入提示词',
  update_shot_params: '调整出片参数',
  set_review: '审核操作',
  open_segment: '跳转段落',
  goto_step: '切换页签',
  web_search: '联网搜索',
}

/* 各步骤下的推荐卡片（只面向当前步骤、当前集） */
const DOCTOR_SKILLS_BY_TAB = {
  overview: [
    { t: '项目整体诊断', d: '从集数结构、节奏、人设与素材覆盖度给出项目级建议', p: '请从项目整体角度诊断当前短剧：集数结构、主线节奏、人设一致性、分镜与素材覆盖度，给出最需要改进的 3 点。只做分析，不要直接改写剧本。' },
    { t: '下一步建议', d: '根据当前进度推荐最该做的 3 件事', p: '根据项目目前进度，列出下一步最优先做的 3 件事及原因（列表回答）。' },
    { t: '分集节奏评估', d: '评估各集节奏与钩子分布（可参考其他集）', p: '请评估各集的节奏与钩子分布（可参考其他集），指出当前集最需要调整的地方与建议，不要输出改写稿。' },
  ],
  plan: [
    { t: '生成创作方案', d: '题材、人设、分集节奏与视觉风格方案', p: '请为这份剧本生成完整创作方案：题材定位、主要人设、分集节奏、视觉风格与制作要点。' },
    { t: '优化人设', d: '补充动机、缺点、成长弧与关系张力', p: '请只针对当前集与项目已有设定，优化主要人物人设：补充动机、缺点、成长弧与关系张力。' },
    { t: '补齐视觉风格', d: '色调、光线、镜头语言与服装陈设关键词', p: '请为当前项目确定视觉风格：色调、光线、镜头语言、服装陈设关键词，给出可直接用于提示词的描述。' },
  ],
  script: [
    { t: '剧本诊断', d: '指出结构、节奏、人设、对白的问题，并给出修改建议', p: '请以剧本医生身份诊断这份剧本：指出结构、节奏、人设、对白的问题，并给出具体可执行的修改建议。' },
    { t: '润色台词', d: '保留剧情，优化对白，让台词更自然有力', p: '请润色这份剧本的台词，让对白更自然、更有张力，保留原有剧情。' },
    { t: '强化冲突', d: '明确每场戏的目标、阻碍与反转', p: '请强化这份剧本的戏剧冲突：明确每场戏的目标、阻碍和反转。' },
    { t: '调整节奏', d: '压缩拖沓段落，放大高光场面', p: '请调整这份剧本的节奏：压缩拖沓段落，放大高光场面。' },
    { t: '扩写续写', d: '按现有风格扩写或续写剧情', p: '请按现有风格扩写/续写这份剧本的下一段剧情。' },
    { t: '生成创作方案', d: '题材、人设、分集节奏与视觉风格方案', p: '请为这份剧本生成完整创作方案：题材定位、主要人设、分集节奏、视觉风格与制作要点。' },
  ],
  links: [
    { t: '衔接诊断', d: '检查段落之间的衔接是否自然', p: '请检查当前集的镜头衔接：逐段指出上一段到下一段的衔接问题（动作、情绪或节奏断层），并给出衔接方式建议（硬切/动作接/情绪接/空镜过场），不要改写剧本正文。' },
    { t: '优化衔接方案', d: '给出每段之间的衔接方式与过渡设计', p: '请为当前集每两段之间给出具体的衔接方案与过渡设计，标明硬切/动作接/情绪接/空镜等。不要改写剧本正文。' },
    { t: '钩子检查', d: '每段结尾是否留下追看动力', p: '请检查当前集各段结尾的钩子：是否留下追看动力，逐段给出改进建议，不要输出改写稿。' },
  ],
  assets: [
    { t: '资产清单诊断', d: '当前集缺哪些角色 / 场景 / 道具 / 特效', p: '请检查当前集的制作素材清单：是否有缺少的角色、场景、道具或特效，给出补充清单与优先级（只针对当前集）。' },
    { t: '优化角色提示词', d: '给人设出图用的提示词', p: '请优化当前集主要角色的出图提示词：年龄、长相、发型、服装、气质，给出简洁可用的提示词。' },
    { t: '场景与道具一致性', d: '检查设定是否前后统一', p: '请检查当前集场景与道具描述的一致性，指出冲突并给出统一设定建议。' },
  ],
  director: [
    { t: '镜头调度建议', d: '景别、角度、运镜、时长与剪辑节奏', p: '请为当前集按段给出导演台镜头调度建议：景别、角度、运镜、时长与剪辑节奏。只针对当前集，不要改写剧本正文。' },
    { t: '优化镜头提示词', d: '当前集分镜的出图 / 视频提示词', p: '请为当前集的分镜优化出图/视频提示词，保持画面与角色一致，按段号逐条给出。' },
    { t: '补全镜头描述', d: '补全缺失的画面描述与运镜说明', p: '请补全当前集分镜缺失的画面描述与运镜说明，按段号输出，不要改动台词。' },
  ],
  deliver: [
    { t: '审片检查', d: '节奏、衔接、字幕、音画与画面一致性', p: '请以审片/交付视角检查当前集：节奏、衔接、字幕、音画与画面一致性，列出问题与修改优先级。' },
    { t: '台词字幕校对', d: '错别字、标点、口语自然度', p: '请校对当前集的台词与字幕文本：错别字、标点、口语自然度，给出修改对照表。' },
    { t: '成片节奏建议', d: '哪段该删、该压、该留白', p: '请给出当前集成片的剪辑节奏建议：哪段该删除、哪段该压缩、哪段该留白。' },
  ],
}

/* 清理 AI 回复里的 <!--options-->...<!--/options--> 选项块（显示与写回都不带入剧本） */
const stripOpts = (s) => String(s || '')
  .replace(/<!--\s*options\s*-->[\s\S]*?<!--\s*\/options\s*-->/gi, '')
  .replace(/<!--\s*\/?options\s*-->/gi, '')
  .trim()
/* 流式显示：未闭合的选项块也不显示 */
const liveText = (s) => { let t = String(s || ''); const i = t.indexOf('<!--'); if (i >= 0) t = t.slice(0, i); return t.trim() }

/* 中文 / 阿拉伯数字集数解析与当前集判断 */
const CN_NUM = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 }
const parseEpNo = (s) => {
  const t = String(s || '').trim()
  if (/^\d+$/.test(t)) return parseInt(t, 10)
  if (t.length === 1 && CN_NUM[t]) return CN_NUM[t]
  const m = t.match(/^([一二三四五六七八九])?十([一二三四五六七八九])?$/)
  if (m) return (m[1] ? CN_NUM[m[1]] : 1) * 10 + (m[2] ? CN_NUM[m[2]] : 0)
  return NaN
}
const epNoOf = (s, i) => {
  const m = String((s && s.title) || '').trim().match(/^第\s*([0-9一二三四五六七八九十百千]+)\s*[集话章]/)
  const n = m ? parseEpNo(m[1]) : NaN
  return Number.isFinite(n) ? n : (i + 1)
}
const MOD_INTENT = /修改|改写|改成|改为|改一下|改得|润色|重写|替换|调整|删掉|删除|加上|添加|插入|续写|扩写|补写|优化|修正/

export default function ScriptDoctor({ pid, script, scriptTitle, scriptContent, onApply, tab = 'script', list = [], open, onReload, onTab }) {
  const [msgs, setMsgs] = useState([])
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [err, setErr] = useState('')
  const [note, setNote] = useState('')
  const [jump, setJump] = useState(null)
  const [webSearch, setWebSearch] = useState(() => { try { return localStorage.getItem('aistudio_doctor_web') === '1' } catch (e) { return false } })
  const cidRef = useRef('')
  const taRef = useRef(null)
  useAutoGrow(taRef, input)
  const endRef = useRef(null)
  const lastContent = useRef('')
  const sidRef = useRef(script?.id || '')
  sidRef.current = script?.id || ''

  const stepLabel = STEP_LABEL[tab] || '剧本'
  const curIdx = useMemo(() => Math.max(0, (list || []).findIndex(x => x.id === (script?.id || ''))), [list, script?.id])
  const curEpNo = useMemo(() => epNoOf(script, curIdx), [script, curIdx])
  const skills = DOCTOR_SKILLS_BY_TAB[tab] || DOCTOR_SKILLS_BY_TAB.script

  useEffect(() => { if (endRef.current) endRef.current.scrollIntoView({ block: 'end' }) }, [msgs])
  /* 切换集数时开启新的医生对话，避免串集；同一集内切换步骤保留多轮上下文（工具箱可跨步骤操作本集） */
  useEffect(() => {
    setMsgs([]); setErr(''); setJump(null); cidRef.current = ''; setSending(false); lastContent.current = ''
  }, [script?.id])

  /* 请求修改其他集 → 拦截并提示先跳转 */
  const findOtherEpEdit = (text) => {
    const t = String(text || '')
    if (!MOD_INTENT.test(t)) return null
    const re = /第\s*([0-9一二三四五六七八九十百千]+)\s*[集话章]/g
    let m
    while ((m = re.exec(t))) {
      const n = parseEpNo(m[1])
      if (!Number.isFinite(n) || n === curEpNo) continue
      const idx = (list || []).findIndex((s, i) => epNoOf(s, i) === n)
      return { n, idx }
    }
    return null
  }

  /* ---------- 工具箱动作：由前端用界面同款接口执行，只作用于当前集 ---------- */
  const runAction = async (act, sid) => {
    if (!act || !act.type) return
    if (sid && sid !== sidRef.current) return
    try {
      if (act.type === 'apply_script') {
        if (!script || script.id !== act.sid) return
        if (onApply) onApply(act.content, act.mode === 'append' ? 'append' : 'replace', act.sid)
        return
      }
      if (act.type === 'update_segment') {
        if (!act.segment_id) return
        await patch('/api/segments/' + encodeURIComponent(act.segment_id), act.body || {})
        if (onReload) await onReload()
        return
      }
      if (act.type === 'patch_shot') {
        if (!act.shot_id) return
        await patch('/api/shots/' + encodeURIComponent(act.shot_id), act.body || {})
        if (onReload) await onReload()
        return
      }
      if (act.type === 'apply_prompt') {
        if (!act.shot_id || !act.prompt) return
        await patch('/api/shots/' + encodeURIComponent(act.shot_id), { prompt: act.prompt })
        try { window.dispatchEvent(new CustomEvent('aistudio:dd-prompt-applied', { detail: { shotId: act.shot_id, prompt: act.prompt } })) } catch (e) {}
        if (onReload) await onReload()
        return
      }
      if (act.type === 'apply_params') {
        if (!act.shot_id) return
        await patch('/api/shots/' + encodeURIComponent(act.shot_id) + '/director', { params: act.params || {} })
        try { window.dispatchEvent(new CustomEvent('aistudio:dd-params-applied', { detail: { shotId: act.shot_id, params: act.params || {} } })) } catch (e) {}
        if (onReload) await onReload()
        return
      }
      if (act.type === 'open_segment') {
        const segId = act.segment_id || ''
        if (!segId) return
        if (tab === 'director') {
          try { window.dispatchEvent(new CustomEvent('aistudio:dd-select-seg', { detail: { segmentId: segId } })) } catch (e) {}
        } else {
          try { localStorage.setItem('aistudio_dd_seg', segId) } catch (e) {}
          if (onTab) onTab('director')
        }
        return
      }
      if (act.type === 'goto_tab') {
        if (onTab && act.tab) onTab(act.tab)
        return
      }
    } catch (e) { setErr('工具执行失败：' + (e.message || e)) }
  }

  const send = async (raw) => {
    const text = (raw !== undefined ? raw : input).trim()
    if (!text || sending || !script) return
    if (!scriptContent.trim() && raw !== undefined) {
      setErr('当前剧本为空，请先输入或上传剧本')
      return
    }
    const other = findOtherEpEdit(text)
    if (other) {
      setErr('当前位于第 ' + curEpNo + ' 集，请先跳转到第 ' + other.n + ' 集再修改')
      setJump(other.idx >= 0 ? other : { n: other.n, idx: -1 })
      return
    }
    setJump(null)
    const mySid = script.id || ''
    setErr('')
    setNote('')
    if (raw === undefined) setInput('')
    setSending(true)
    setMsgs(m => [...m, { role: 'user', content: raw === undefined ? text : text.split('\n')[0] }, { role: 'assistant', content: '', _stream: true, sid: mySid, tools: [] }])
    let acc = ''
    try {
      await streamChat({
        project_id: pid,
        conversation_id: cidRef.current || undefined,
        content: text,
        studio: 1,
        studio_step: tab,
        tools: 1,
        web_search: webSearch ? 1 : 0,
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
        if (ev === 'tool') {
          setMsgs(m => { const c = [...m]; const last = c[c.length - 1]; if (!last || !last._stream) return m; c[c.length - 1] = { ...last, tools: [...(last.tools || []), { name: d.name || '', ok: !!d.ok, summary: d.summary || '' }] }; return c })
        }
        if (ev === 'action') { runAction(d, mySid) }
        if (ev === 'refresh') { if (onReload) onReload() }
        if (ev === 'info') setNote((d && (d.message || d)) || '')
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
          <b>剧本医生 · AI 助手 <em className="scr-agent-tool-tag">🧰 工具箱</em></b>
          <span>{stepLabel} · 第{curEpNo}集 · 只针对当前集（不跨集修改）· 可读写本集段落/分镜/提示词</span>
        </div>
        {msgs.length > 0 && <button className="sbx-mini" onClick={() => { setMsgs([]); setErr(''); setJump(null); cidRef.current = '' }}>新对话</button>}
      </div>
      <div className="scr-agent-body">
        {!msgs.length && (
          <div className="scr-doctor-cards">
            {skills.map(k => (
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
            {m.role === 'assistant' && (m.tools || []).length > 0 && (
              <div className="scr-tool-steps">
                {(m.tools || []).map((t, j) => (
                  <div key={j} className={'scr-tool-step' + (t.ok ? ' ok' : ' bad')}>
                    <i>{t.ok ? '✓' : '!'}</i><b>{TOOL_LABELS[t.name] || t.name}</b><span>{t.summary}</span>
                  </div>
                ))}
              </div>
            )}
            <div className="sbx-msg-text">{m.role === 'assistant' ? (liveText(m.content) || (m._stream ? ((m.tools || []).length ? '正在处理…' : '思考中…') : '')) : m.content}</div>
            {m.role === 'assistant' && !m._stream && stripOpts(m.content) && (
              <div className="scr-apply-row">
                <button onClick={() => onApply && onApply(stripOpts(m.content), 'append', m.sid)}>追加到剧本</button>
                <button onClick={() => onApply && onApply(stripOpts(m.content), 'replace', m.sid)}>替换为修改稿</button>
                <span className="scr-apply-hint">写回当前集并自动归档历史版本</span>
              </div>
            )}
          </div>
        ))}
        {note && sending && <div className="scr-apply-hint" style={{ padding: '2px 10px' }}>{note}</div>}
        {err && <div className="sbx-as-err">{err}</div>}
        {jump && jump.idx >= 0 && (
          <div className="scr-jump-tip">
            <span>跳转到第 {jump.n} 集后即可修改</span>
            <button onClick={() => { const t = (list || [])[jump.idx]; setErr(''); setJump(null); if (t && open) open(t) }}>前往第 {jump.n} 集 →</button>
          </div>
        )}
        {jump && jump.idx < 0 && (
          <div className="scr-jump-tip"><span>项目里没有第 {jump.n} 集，请确认集数</span></div>
        )}
        <div ref={endRef} />
      </div>
      <div className="sbx-as-wrap">
        <div className="scr-web-row">
          <button type="button" className={'scr-web-chip' + (webSearch ? ' on' : '')}
            onClick={() => { const v = !webSearch; setWebSearch(v); try { localStorage.setItem('aistudio_doctor_web', v ? '1' : '0') } catch (e) {} }}
            title={webSearch ? '联网搜索已开启：需要最新资料时查询公开网页（只发搜索关键词）' : '开启后助手可联网搜索公开网页（必应结果），默认关闭'}
          >{webSearch ? '🌐 联网已开' : '🌐 联网'}</button>
          <span className="scr-web-hint">{sending ? '助手处理中：完成后可继续多轮追问' : (webSearch ? '会查公开网页并标注来源' : '工具：可查/改本集段落·分镜·提示词·审核')}</span>
        </div>
        <div className="sbx-as-input">
          <textarea ref={taRef} value={input} onChange={e => setInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } }} placeholder={'当前：' + stepLabel + ' · 第' + curEpNo + '集。例如：把第 3 场改得更紧张，或让反派动机更充分…'} />
          <button className="sbx-as-send" disabled={sending || !input.trim()} onClick={() => send()}>{sending ? '…' : '↑'}</button>
        </div>
      </div>
    </aside>
  )
}
