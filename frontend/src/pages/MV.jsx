import React, { useEffect, useState } from 'react'
import { get, post } from '../api.js'
import { toast } from '../ui.js'

const fmtT = (s) => {
  s = Number(s) || 0
  const m = Math.floor(s / 60)
  return String(m).padStart(2, '0') + ':' + (s - m * 60).toFixed(2).padStart(5, '0')
}

/* MV 工作室：整曲音乐视频。选曲 → 分析音乐段落 → 在项目里落成普通 MV 段落（自动挂整曲音频）→ 批量生成镜头提示词；
   之后就是普通镜头段：去短剧工作室 / 导演台出片 → 后期配音/字幕/混音 → 交付中心剪辑导出，全程与项目系统联动。 */
export default function MV({ pid, project, ensureProject, now }) {
  const [audio, setAudio] = useState([])
  const [assetId, setAssetId] = useState('')
  const [name, setName] = useState('')
  const [concept, setConcept] = useState('')
  const [style, setStyle] = useState('电影感真人写实')
  const [segments, setSegments] = useState([])
  const [dur, setDur] = useState(0)
  const [state, setState] = useState(null)
  const [busy, setBusy] = useState('')
  const [result, setResult] = useState(null)

  const loadAudio = async () => {
    try { const r = await get('/api/assets?kind=audio'); setAudio((r || []).filter(a => a.path)) } catch (e) {}
  }
  const loadMv = async () => {
    if (!pid) { setState(null); return }
    try {
      const r = await get('/api/mv/projects/' + pid)
      setState(r)
      if (r && r.mv && r.mv.script_id) {
        setAssetId(r.mv.asset_id || ''); setConcept(r.mv.concept || ''); setStyle(r.mv.style || '')
        setDur(r.mv.duration || 0); setSegments(r.mv.segments || [])
      }
    } catch (e) { setState(null) }
  }
  useEffect(() => { loadAudio() }, [pid])
  useEffect(() => { loadMv() }, [pid])

  const analyze = async () => {
    if (!assetId) { toast('请先选择一首音频素材（音频可在「素材库 → 上传」里添加）'); return }
    setBusy('analyze')
    try {
      const r = await post('/api/mv/analyze', { asset_id: assetId })
      setSegments(r.segments || []); setDur(r.duration || 0)
      toast(`音频分析完成：${r.duration}s · 分成 ${r.count} 个音乐段落（${r.method === 'silence' ? '按静音自然切点' : '按时长均分'}）`)
    } catch (e) { toast('分析失败：' + (e.message || e)) }
    setBusy('')
  }
  const create = async () => {
    if (!assetId) { toast('请先选择音频素材'); return }
    if (!segments.length) { toast('请先点「分析音频」生成分段，或在下方手动添加段落'); return }
    setBusy('create')
    try {
      let usePid = pid
      if (!usePid && ensureProject) usePid = await ensureProject()
      const r = await post('/api/mv/projects', { project_id: usePid, asset_id: assetId, name: name || undefined, concept, style, segments })
      setResult(r)
      toast(`已创建 MV 段落 ${r.count} 段（每段已挂上整曲音频）`)
      if (now) now()
      await loadMv()
    } catch (e) { toast('创建失败：' + (e.message || e)) }
    setBusy('')
  }
  const genPrompt = async () => {
    const usePid = pid
    if (!usePid) { toast('请先创建 MV 段落'); return }
    setBusy('prompt')
    try {
      const r = await post('/api/mv/prompt', { project_id: usePid })
      toast(`已生成 ${r.updated}/${r.count} 段镜头提示词${(r.errors || []).length ? `，失败 ${r.errors.length} 段` : ''}`)
      await loadMv()
    } catch (e) { toast('生成提示词失败：' + (e.message || e)) }
    setBusy('')
  }
  const updSeg = (i, k, v) => setSegments(list => list.map((x, idx) => {
    if (idx !== i) return x
    const nxt = { ...x, [k]: Number(v) || 0 }
    nxt.duration = Math.max(0.5, (Number(nxt.end) || 0) - (Number(nxt.start) || 0))
    return nxt
  }))
  const addSeg = () => {
    const last = segments[segments.length - 1]
    const st = last ? Number(last.end) || 0 : 0
    setSegments(list => [...list, { idx: list.length + 1, start: st, end: st + 15, duration: 15 }])
  }
  const rmSeg = (i) => setSegments(list => list.filter((_, idx) => idx !== i).map((x, idx) => ({ ...x, idx: idx + 1 })))

  const cur = state && state.mv && state.mv.script_id ? state : null
  const shots = (cur && cur.shots) || []
  const prompted = shots.filter(s => String(s.prompt || '').trim()).length
  const audioName = (a) => a.name || String(a.path || '').split('/').pop()

  return (
    <div className="page mv-page">
      <div className="mv-head">
        <div>
          <h1>MV 工作室</h1>
          <p>整曲音乐视频：分析音乐段落 → 在项目里生成 MV 镜头段（自动挂整曲音频）→ 导演台出片 → 后期与剪辑导出，全程与项目系统互通。</p>
        </div>
        <div className="mv-head-ops">
          {pid && <span className="mv-proj">当前项目：{project?.name || pid}</span>}
          <button className="btn small" onClick={() => { loadAudio(); loadMv() }}>刷新</button>
        </div>
      </div>

      <div className="mv-grid">
        <section className="mv-card">
          <div className="mv-card-t">① 选曲与主题</div>
          <label className="mv-field"><span>音频素材</span>
            <select value={assetId} onChange={e => { setAssetId(e.target.value); setSegments([]) }}>
              <option value="">选择音频素材…</option>
              {audio.map(a => <option key={a.id} value={a.id}>{audioName(a)}</option>)}
            </select>
          </label>
          {!audio.length && <div className="mv-hint">还没有音频素材：先到「素材库」上传一首歌曲（kind=audio）。</div>}
          <label className="mv-field"><span>MV 名称（新建项目时用）</span><input value={name} onChange={e => setName(e.target.value)} placeholder="例如：雨夜独白 MV" /></label>
          <label className="mv-field"><span>整曲主题 / 概念</span><textarea rows={2} value={concept} onChange={e => setConcept(e.target.value)} placeholder="例如：失恋后的雨夜城市漫步，从孤独到释怀" /></label>
          <label className="mv-field"><span>画面风格</span><input value={style} onChange={e => setStyle(e.target.value)} placeholder="例如：电影感真人写实 / 日系清新 / 赛博朋克" /></label>
          {dur > 0 && <div className="mv-hint">时长 {dur}s · 当前分段 {segments.length} 个</div>}
        </section>

        <section className="mv-card">
          <div className="mv-card-t">② 音乐段落
            <span className="mv-grow" />
            <button className="btn small" disabled={!!busy || !assetId} onClick={analyze}>{busy === 'analyze' ? '分析中…' : '分析音频'}</button>
            <button className="btn small" onClick={addSeg}>＋ 加一段</button>
          </div>
          {!segments.length ? <div className="mv-hint">选好音频后点「分析音频」：按静音自然切点（太少/太碎会按时长均分）给出音乐段落；可手动调整每段起止秒数。</div> : (
            <div className="mv-segs">
              <div className="mv-seg mv-seg-h"><span>#</span><span>开始(s)</span><span>结束(s)</span><span>时长</span><span>时间范围</span><span /></div>
              {segments.map((s, i) => (
                <div className="mv-seg" key={i}>
                  <span>{i + 1}</span>
                  <input type="number" step="0.1" min="0" value={s.start} onChange={e => updSeg(i, 'start', e.target.value)} />
                  <input type="number" step="0.1" min="0" value={s.end} onChange={e => updSeg(i, 'end', e.target.value)} />
                  <span>{(Number(s.end) - Number(s.start) > 0 ? (Number(s.end) - Number(s.start)).toFixed(1) : '—') + 's'}</span>
                  <span>{fmtT(s.start)} – {fmtT(s.end)}</span>
                  <button className="btn small" onClick={() => rmSeg(i)} title="删除这一段">×</button>
                </div>
              ))}
            </div>
          )}
          <div className="mv-actions">
            <button className="btn primary" disabled={!!busy || !assetId || !segments.length} onClick={create}>{busy === 'create' ? '创建中…' : `在项目里创建 MV 段落（${segments.length} 段）`}</button>
            <span className="mv-hint">会在当前项目新建一集「MV · 主题」，每段自动挂上整曲音频并作为普通镜头段。</span>
          </div>
        </section>

        <section className="mv-card">
          <div className="mv-card-t">③ 提示词与下一步</div>
          {!cur ? <div className="mv-hint">还没有 MV 段落：先完成 ①② 步创建。</div> : (
            <>
              <div className="mv-stats">
                <span>段落 <b>{shots.length}</b></span>
                <span>已写提示词 <b>{prompted}/{shots.length}</b></span>
                <span>音频 <b>{cur.mv.audio_name || '—'}</b></span>
              </div>
              <div className="mv-list">
                {shots.slice(0, 8).map(s => (
                  <div className="mv-shot" key={s.id} title={s.prompt || ''}>
                    <b>{String(s.idx).padStart(2, '0')}</b><span>{s.title}</span><em>{s.duration}s</em>
                    <i className={String(s.prompt || '').trim() ? 'ok' : ''}>{String(s.prompt || '').trim() ? '已有提示词' : '待生成'}</i>
                  </div>
                ))}
                {shots.length > 8 && <div className="mv-hint">…共 {shots.length} 段</div>}
              </div>
              <div className="mv-actions">
                <button className="btn primary" disabled={!!busy} onClick={genPrompt}>{busy === 'prompt' ? '生成中…' : `批量生成镜头提示词（${shots.length} 段）`}</button>
                <button className="btn" onClick={() => { location.hash = '#/scripts' }}>去短剧工作室出片 →</button>
                <button className="btn" onClick={() => { location.hash = '#/project?mod=script' }}>打开项目/导演台 →</button>
              </div>
              <div className="mv-hint">出片、选片、后期、交付与普通短剧完全一致：每段已挂整曲音频（资产卡音频槽），视频工坊/导演台出片后在后期台做字幕/配音/混音，在交付中心导出剪辑工程（EDL / FCPXML / Premiere / 剪映草稿）与成片。</div>
            </>
          )}
          {result && <div className="mv-hint">刚创建：{result.count} 段 · 音频 {result.audio?.name || ''}（{result.audio?.duration || 0}s）</div>}
        </section>
      </div>
    </div>
  )
}
