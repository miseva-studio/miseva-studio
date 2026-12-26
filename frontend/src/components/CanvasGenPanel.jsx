import React, { useEffect, useRef, useState } from 'react'
import { OUTPAINT_ASPECTS } from '../canvasConstants.jsx'
import { TOOL_DEFS } from '../hooks/useCanvasGen.js'
import { STYLE_LIST, COLOR_LIST, COMP_LIST } from '../canvasTools.js'
import { get, post } from '../api.js'

const IMG_OPS = { panorama: 'outpaint', outpaint: 'outpaint', upscale: 'upscale', cutout: 'cutout', angles: 'angles', layers: 'layers' }
const CARDS = [
  { key: 'style', label: '风格', list: STYLE_LIST, ic: '▧' },
  { key: 'color', label: '配色', list: COLOR_LIST, ic: '◐' },
  { key: 'comp', label: '构图', list: COMP_LIST, ic: '▦' },
]
const RESOLUTIONS = ['480p', '720p', '1080p']

/* 即梦式吸底生成器：跟随当前选中节点（图片/视频/音频），选模型/风格/配色与提示词后点 ↑ 直接生成。
   自由画布节点可选本机 + API 全部模型；来自项目 / 短剧工作室的节点（planLocked）跟随项目创作方案。 */
export default function CanvasGenPanel({ node, gen, setGen, nodes, edges, job, onGenerate, onClose, onAddRef, onCamera, onAssets, pid, pos, onPrompt }) {
  const [autoLink, setAutoLink] = useState(true)
  const [openCard, setOpenCard] = useState('')
  const [collapsed, setCollapsed] = useState(false)
  const [modelsOpen, setModelsOpen] = useState(false)
  const [modelsData, setModelsData] = useState(null)
  const [videoModels, setVideoModels] = useState(null)
  const [plan, setPlan] = useState(null)
  const [modelQ, setModelQ] = useState('')
  const [promptBusy, setPromptBusy] = useState(false)
  const [promptErr, setPromptErr] = useState('')
  const nodeId = node && node.id
  /* 分镜节点（shot）：即梦式——沿用视频生成的面板（模型/画幅/分辨率/时长） */
  const type = node && (node.type === 'shot' ? 'video' : node.type)
  const locked = !!(node && (gen.planLocked || node.planLocked || node.source === 'studio' || node.type === 'shot' || node.type === 'script'))
  const planApplied = useRef('')
  useEffect(() => { setAutoLink(true); setOpenCard(''); setCollapsed(false); setModelsOpen(false); setModelQ(''); setPlan(null); planApplied.current = ''; setPromptBusy(false); setPromptErr('') }, [nodeId])
  useEffect(() => {
    if (!node || node.type !== 'image') return
    let alive = true
    get('/api/images/models').then(d => { if (alive) setModelsData(d) }).catch(() => {})
    return () => { alive = false }
  }, [nodeId, type])
  useEffect(() => {
    if (!node || (node.type !== 'video' && node.type !== 'shot')) return
    let alive = true
    get('/api/videos/models').then(d => { if (alive) setVideoModels(d) }).catch(() => {})
    return () => { alive = false }
  }, [nodeId, type])
  useEffect(() => {
    if (!node || !locked) return
    let alive = true
    let pp = pid
    const run = async () => {
      try {
        if (!pp) {
          try { const r = await get('/api/projects'); const first = Array.isArray(r) && r[0] ? r[0].id : ''; if (first) pp = first } catch (e) {}
        }
        if (!pp) return
        const p = await get('/api/projects/' + encodeURIComponent(pp) + '/plan')
        if (alive && p && typeof p === 'object') setPlan(p)
      } catch (e) {}
    }
    run()
    return () => { alive = false }
  }, [nodeId, locked, pid])
  /* 锁定节点：画幅跟随项目创作方案（只作用于来自项目 / 短剧工作室的节点） */
  useEffect(() => {
    if (!plan || !plan.aspect || !locked) return
    if (node && (node.type === 'image' || node.type === 'video' || node.type === 'shot') && planApplied.current !== nodeId + '|' + plan.aspect) {
      planApplied.current = nodeId + '|' + plan.aspect
      setGen(g => ({ ...g, aspect: plan.aspect }))
    }
  }, [plan && plan.aspect, nodeId, type, locked])
  if (!node || !gen || gen.nodeId !== node.id) return null
  const def = IMG_OPS[gen.mode] ? TOOL_DEFS[gen.mode] : null
  const noPrompt = !!(def && !def.hasPrompt)
  const upImgs = (node.type === 'video' || autoLink)
    ? edges.filter(e => e.to === node.id).map(e => nodes.find(x => x.id === e.from)).filter(x => x && x.type === 'image' && x.url)
    : []
  const refs = []
  if (node.url || (node.type === 'shot' && node.thumb)) refs.push({ url: node.url || node.thumb, tag: node.type === 'shot' ? '当前分镜画面' : '当前图' })
  upImgs.slice(-3).forEach(u => { if (!refs.some(r => r.url === u.url)) refs.push({ url: u.url, tag: u.name || '参考' }) })
  const running = job && job.state === 'running'
  const set = (patch) => setGen(g => ({ ...g, ...patch }))
  const label = gen.label || (type === 'video' ? '视频生成' : type === 'audio' ? '音频生成' : '图片生成')
  const hint = gen.hint || (def
    ? def.hint
    : type === 'image'
      ? (node.url ? '输入修改描述，基于当前图生成新版本（结果作为新节点出现在右侧）' : '输入画面描述，生成图片并回填到该节点；连接参考图可做图生图')
      : type === 'video'
        ? '输入镜头描述；连接图片节点可作为参考图'
        : type === 'text'
          ? '输入提示词后点 ↑ 生成图片；连接图片节点可作为参考图'
          : '输入音频描述；连接文本节点可引用其内容')
  const prompt = String(gen.prompt || '').trim()
  let canRun = true
  if (type === 'image') {
    if (def) {
      if (gen.mode === 'angles' && !prompt) canRun = false
      if (!node.url) canRun = false
    } else if (!prompt && !refs.length) canRun = false
  } else if (type === 'video') {
    if (!prompt && !upImgs.length) canRun = false
  } else if (type === 'audio') {
    if (!prompt) canRun = false
  } else if (type === 'text') {
    if (!prompt) canRun = false
  }
  if (running) canRun = false
  const submit = () => { if (canRun) onGenerate() }
  /* AI 生成提示词（视频 / 图片节点没有提示词时）：根据节点自身的名称/描述 + 连线文本 / 素材 + 项目上下文写一段可直接用的提示词 */
  const genPrompt = async () => {
    if (promptBusy) return
    setPromptBusy(true); setPromptErr('')
    try {
      const linked = (edges || []).filter(e => e && e.to === node.id).map(e => (nodes || []).find(x => x.id === e.from)).filter(Boolean)
      const ctxText = linked.filter(x => x.type === 'text').map(x => String(x.text || '').trim()).filter(Boolean).join('\n\n')
      const names = linked.filter(x => x.type === 'image' || x.type === 'subject' || x.type === 'video').map(x => x.name || '').filter(Boolean).join('、')
      const brief = [
        node.type === 'shot' ? [node.title, node.description, node.dialogue].filter(Boolean).join('；') : '',
        String(node.prompt || node.text || '').trim(),
        names ? '参考素材：' + names : '',
      ].filter(Boolean).join('\n').slice(0, 3000)
      const r = await post('/api/canvas/prompt', {
        kind: type === 'video' ? 'video' : 'image', brief, context: ctxText.slice(0, 5000),
        project_id: pid || '', subject: node.type === 'shot' ? (node.title || '分镜') : (node.name || ''),
      })
      if (r && r.prompt) { set({ prompt: r.prompt }); if (onPrompt) onPrompt(r.prompt) }
      else setPromptErr('模型没有返回提示词，请稍后重试')
    } catch (e) { setPromptErr('生成失败：' + (e.message || e)) }
    setPromptBusy(false)
  }
  const cinemaText = gen.cinema ? ['camera', 'lens', 'focal', 'aperture', 'color', 'style'].map(k => gen.cinema[k]).filter(x => x && x !== '自动').join(' · ') : ''

  /* ---- 图片模型：本机 ComfyUI + API 图片模型 ---- */
  const modelOpts = []
  ;((modelsData && modelsData.local) || []).forEach(m => modelOpts.push({ key: 'local:' + m.id, name: m.name, sub: m.group === 'qwen' ? '本机 · Qwen-Image' : '本机 · Checkpoint', desc: m.desc || '', group: 'local' }))
  ;((modelsData && modelsData.api) || []).forEach(p => (p.models || []).forEach(m => modelOpts.push({ key: 'api:' + p.provider_id + '|' + m, name: m, sub: 'API · ' + p.provider_name, desc: p.base_url || '', group: 'api' })))
  const curKey = String(gen.modelKey || '')
  const curModel = modelOpts.find(x => x.key === curKey) || (curKey ? { key: curKey, name: curKey.split(':').pop(), sub: '' } : null)

  /* ---- 视频模型：本机视频工作流 + API 视频模型 ---- */
  const videoOpts = []
  ;((videoModels && videoModels.local) || []).forEach(w => videoOpts.push({
    key: 'wf:' + w.id, wfId: w.id,
    name: String(w.name || w.id).replace(/^[A-Z0-9]+\s*·\s*/, ''),
    sub: '本机工作流' + (w.images ? ' · 需 ' + w.images + ' 张参考图' : ' · 文生'),
    desc: w.desc || '', group: 'local',
  }))
  ;((videoModels && videoModels.api) || []).forEach(p => (p.models || []).forEach(m => videoOpts.push({
    key: 'api:' + p.provider_id + '|' + m, name: m, sub: 'API · ' + p.provider_name, desc: p.base_url || '', group: 'api',
  })))
  const curVideo = videoOpts.find(x => x.key === curKey) || (curKey && curKey.startsWith('wf:') ? { key: curKey, name: curKey.slice(3), sub: '本机工作流' } : null)
  const planVid = plan && plan.videoModel ? (videoOpts.find(v => v.wfId === plan.videoModel) || { name: plan.videoModel, sub: '项目方案工作流' }) : null
  const planModelName = planVid ? planVid.name : (plan && plan.videoModel === '' ? '本机默认（有参考图用首尾帧，否则文生）' : (plan ? '本机默认' : '读取方案中…'))
  const planAspect = plan && plan.aspect ? plan.aspect : ''

  const listForMenu = type === 'video' ? videoOpts : modelOpts
  const mq = modelQ.trim().toLowerCase()
  const filterOpts = listForMenu.filter(x => !mq || x.name.toLowerCase().includes(mq) || x.sub.toLowerCase().includes(mq))
  const localOpts = filterOpts.filter(x => x.group === 'local')
  const apiOpts = filterOpts.filter(x => x.group === 'api')
  const costText = def
    ? '本机 · 免费'
    : type === 'image'
      ? '本机优先'
      : type === 'video'
        ? (locked ? '项目方案' : (String(gen.modelKey || '').startsWith('api:') ? 'API 视频 · 按量' : '本机工作流'))
        : (type === 'text' ? '' : '本机工作流')

  const modelMenu = (
    <div className="cxe-gp-modelmenu" onMouseDown={e => e.stopPropagation()}>
      <div className="cxe-gpm-search"><input autoFocus placeholder="搜索模型…" value={modelQ} onChange={e => setModelQ(e.target.value)} /></div>
      <button className={'cxe-gpm-i' + (!curKey ? ' on' : '')} onClick={() => { set({ modelKey: '', model: 'auto' }); setModelsOpen(false) }}>
        <i>✦</i><span><b>自动通道</b><em>{type === 'video' ? '本机默认视频工作流；连了图片用首尾帧，否则文生' : '本机 ComfyUI 优先；配置了 API 图片接口时自动走 API'}</em></span>
      </button>
      {localOpts.length > 0 && <div className="cxe-gpm-sec">{type === 'video' ? '本机视频工作流' : '本机模型 · ComfyUI'}（{localOpts.length}）</div>}
      {localOpts.map(m => (
        <button key={m.key} className={'cxe-gpm-i' + (curKey === m.key ? ' on' : '')} title={m.desc}
          onClick={() => { set({ modelKey: m.key, model: 'local' }); setModelsOpen(false) }}>
          <i className="loc">{type === 'video' ? '▶' : '本'}</i>
          <span><b>{m.name}</b><em>{m.sub}{m.desc && m.desc !== m.name ? ' · ' + m.desc : ''}</em></span>
          {curKey === m.key && <em className="cxe-gpm-ck">✓</em>}
        </button>
      ))}
      <div className="cxe-gpm-sec">API {type === 'video' ? '视频模型' : '图片模型'}（{apiOpts.length}）</div>
      {apiOpts.map(m => (
        <button key={m.key} className={'cxe-gpm-i' + (curKey === m.key ? ' on' : '')} title={m.desc}
          onClick={() => { set({ modelKey: m.key, model: 'api' }); setModelsOpen(false) }}>
          <i className="api">云</i>
          <span><b>{m.name}</b><em>{m.sub}</em></span>
          {curKey === m.key && <em className="cxe-gpm-ck">✓</em>}
        </button>
      ))}
      {!apiOpts.length && (
        <div className="cxe-gpm-empty">还没有配置 API {type === 'video' ? '视频接口' : '图片模型'}
          <button onClick={() => { setModelsOpen(false); location.hash = '#/settings?tab=' + (type === 'video' ? 'video' : 'image') }}>去配置 →</button>
        </div>
      )}
    </div>
  )

  return (
    <div className={'cxe-genpanel anchored' + (type === 'text' ? ' txt' : '')} style={pos || undefined} onMouseDown={e => e.stopPropagation()}>
      {type === 'text' ? (
        <div className="cxe-gp-top">
          <button className="cxe-gp-plus" title="添加参考图 / 上传素材" onClick={() => onAddRef && onAddRef()}>＋</button>
          <span className="cxe-gp-hint">{hint}</span>
          <button className="cxe-gp-x" title="关闭生成面板（Esc）" onClick={onClose}>×</button>
        </div>
      ) : (
      <div className="cxe-gp-top">
        <div className="cxe-gp-refs">
          {refs.slice(0, 4).map((r, i) => (
            <div className="cxe-gp-ref" key={i} title={r.tag}><img src={r.url} alt="" /></div>
          ))}
          {!refs.length && <div className="cxe-gp-ref ph" title="暂无参考图">＋</div>}
        </div>
        <span className={'cxe-gp-tool' + (running ? ' running' : '')}>{running ? <span className="cxe-spin" /> : '✦'} {label}</span>
        {locked && <span className="cxe-gp-locktag" title="来自项目 / 短剧工作室：生成参数跟随项目创作方案">🔒 项目方案</span>}
        {cinemaText && (
          <span className="cxe-gp-cinema" title={'Cinema Kit：' + cinemaText}>
            🎥 <b>{cinemaText}</b>
            <button onClick={() => set({ cinema: null })} title="清除 Cinema 参数">×</button>
          </span>
        )}
        <span className="cxe-gp-hint">{hint}</span>
        <button className="cxe-gp-fold" title={collapsed ? '展开生成器' : '收起生成器'} onClick={() => setCollapsed(v => !v)}>{collapsed ? '▴' : '▾'}</button>
        <button className="cxe-gp-x" title="关闭生成面板（Esc）" onClick={onClose}>×</button>
      </div>
      )}
      {!collapsed && (<>
      {type === 'image' && !noPrompt && (
        <div className="cxe-gp-cards">
          <button className={'cxe-gp-card cam' + (gen.cinema ? ' on' : '')} title="Cinema Kit：机型 / 镜头 / 焦段 / 光圈" onClick={() => onCamera && onCamera()}>
            <span className="cxe-gp-cardic camera">🎥</span>
            <span className="cxe-gp-cardtx">
              <b>相机</b>
              <em>{gen.cinema ? [gen.cinema.camera, gen.cinema.lens, gen.cinema.focal, gen.cinema.aperture].filter(x => x && x !== '自动').join(' · ') || '已配置' : '不指定'}</em>
            </span>
            <i className="cxe-gp-cardcaret">▾</i>
          </button>
          {CARDS.map(c => {
            const val = gen[c.key] || ''
            const cur = c.list.find(x => x.label === val)
            return (
              <div className={'cxe-gp-cardwrap' + (openCard === c.key ? ' open' : '')} key={c.key}>
                <button className={'cxe-gp-card' + (val ? ' on' : '')} onClick={() => setOpenCard(openCard === c.key ? '' : c.key)}>
                  <span className={'cxe-gp-cardic ' + c.key}>{c.ic}</span>
                  <span className="cxe-gp-cardtx">
                    <b>{c.label}</b>
                    <em>{val || '不指定'}</em>
                  </span>
                  <i className="cxe-gp-cardcaret">▾</i>
                </button>
                {openCard === c.key && (
                  <div className="cxe-gp-cardmenu">
                    <button className={'cxe-gp-cardmi' + (!val ? ' on' : '')} onClick={() => { set({ [c.key]: '' }); setOpenCard('') }}>不指定</button>
                    {c.list.map(x => (
                      <button key={x.label} className={'cxe-gp-cardmi' + (val === x.label ? ' on' : '')}
                        title={cur && cur.label === x.label ? x.p : x.p}
                        onClick={() => { set({ [c.key]: val === x.label ? '' : x.label }); setOpenCard('') }}>
                        {x.label}
                        {val === x.label && <span>✓</span>}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {!noPrompt && !prompt && type === 'video' && (
        <div className="cxe-gp-genprompt">
          <span>{promptErr || '还没有提示词：可自己写，或让 AI 根据节点 / 连线文本生成'}</span>
          <button type="button" disabled={promptBusy} onClick={genPrompt} title="让写作模型根据节点名称 / 描述、连线的文本与素材生成一段可直接用于生成的提示词">{promptBusy ? '生成中…' : '✦ 生成提示词'}</button>
        </div>
      )}
      {noPrompt ? (
        <div className="cxe-gp-noprompt">此工具无需提示词，点击右下角 ↑ 直接开始。</div>
      ) : (
        <textarea className="cxe-gp-input" value={gen.prompt || ''} rows={2}
          onChange={e => { const v = e.target.value; set({ prompt: v }); if (onPrompt) onPrompt(v) }}
          placeholder={type === 'image'
            ? (node.url ? '描述你想怎么改这张图，例如：换成夜景 / 加上一顶帽子 / 改成水彩画风…' : '描述你想要生成的画面，例如：雨夜古建筑天台，黑衣剑客执剑而立，冷蓝色电影光…')
            : type === 'video' ? '描述镜头运动与画面内容，例如：镜头从远处缓慢推近，人物抬眼，电影质感…'
              : type === 'text' ? '描述你想写什么。添加文字、图像、视频、音频或 Markdown 文件作为参考。'
                : '描述想生成的音乐或音效，例如：紧张悬疑的弦乐铺底，节奏逐渐加快…'}
          onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit() } }} />
      )}

      <div className="cxe-gp-bottom">
        <div className="cxe-gp-mini">
          <button title="添加参考图 / 上传素材" onClick={() => onAddRef && onAddRef()}>＋</button>
          <button title="从资产库选择" onClick={() => onAssets && onAssets()}>▤</button>
        </div>
        {running && (
          <span className="cxe-gp-prog"><span className="cxe-spin" /> {job.label || label} {job.progress ? Math.round(job.progress) + '%' : '…'}</span>
        )}
        {type === 'image' && !def && (
          <>
            <div className="cxe-gp-modelwrap">
              <button className={'cxe-gp-chip model' + (curModel ? ' on' : '')} title={curModel ? ('当前模型：' + curModel.name + (curModel.sub ? '（' + curModel.sub + '）' : '')) : '选择生成模型：本机 ComfyUI + API 图片模型'} onClick={() => setModelsOpen(v => !v)}>
                ▦ {curModel ? curModel.name.slice(0, 12) : '自动通道'} ▾
              </button>
              {modelsOpen && modelMenu}
            </div>
            {locked && planAspect ? (
              <span className="cxe-gp-chip locked" title="画幅跟随项目创作方案（短剧工作室 → 创作方案）">🔒 {planAspect}</span>
            ) : (
              <select className="cxe-gp-chip" value={gen.aspect || ''} onChange={e => set({ aspect: e.target.value })} title="画幅比例">
                <option value="">智能比例</option>
                {OUTPAINT_ASPECTS.map(a => <option key={a} value={a}>{a}</option>)}
              </select>
            )}
            <select className="cxe-gp-chip" value={String(gen.count || 1)} onChange={e => set({ count: Number(e.target.value) })} title="生成张数">
              {[1, 2, 3, 4].map(c => <option key={c} value={String(c)}>{c} 张</option>)}
            </select>
            <button className={'cxe-gp-toggle' + (autoLink ? ' on' : '')} title="自动引用上游相连的图片节点作为参考（AutoLink）" onClick={() => setAutoLink(v => !v)}>
              <i /> 智能引用
            </button>
          </>
        )}
        {type === 'image' && def && def.hasAspect && (
          <select className="cxe-gp-chip" value={gen.aspect || def.aspect || '16:9'} onChange={e => set({ aspect: e.target.value })} title="目标画幅">
            {OUTPAINT_ASPECTS.map(a => <option key={a} value={a}>{a}</option>)}
          </select>
        )}
        {type === 'video' && (
          <>
            {locked ? (
              <span className="cxe-gp-chip locked model" title="该节点来自项目 / 短剧工作室，模型跟随项目创作方案（短剧工作室 → 创作方案 · 视频模型）">🔒 项目方案 · {planModelName}</span>
            ) : (
              <div className="cxe-gp-modelwrap">
                <button className={'cxe-gp-chip model' + (curVideo ? ' on' : '')} title={curVideo ? ('当前模型：' + curVideo.name + '（' + curVideo.sub + '）') : '选择视频模型：本机工作流 + API 视频模型'} onClick={() => setModelsOpen(v => !v)}>
                  🎬 {curVideo ? curVideo.name.slice(0, 12) : '自动通道'} ▾
                </button>
                {modelsOpen && modelMenu}
              </div>
            )}
            {locked && planAspect ? (
              <span className="cxe-gp-chip locked" title="画幅跟随项目创作方案">🔒 {planAspect}</span>
            ) : (
              <select className="cxe-gp-chip" value={gen.aspect || '16:9'} onChange={e => set({ aspect: e.target.value })} title="视频画幅 / 比例">
                {OUTPAINT_ASPECTS.map(a => <option key={a} value={a}>{a}</option>)}
              </select>
            )}
            <select className="cxe-gp-chip" value={gen.resolution || '720p'} onChange={e => set({ resolution: e.target.value })} title="分辨率（API 视频模型生效）">
              {RESOLUTIONS.map(r => <option key={r} value={r}>{r}</option>)}
            </select>
            <select className="cxe-gp-chip" value={String(gen.seconds || 5)} onChange={e => set({ seconds: Number(e.target.value) })} title="视频时长">
              {[4, 5, 8, 10].map(s => <option key={s} value={String(s)}>{s}s</option>)}
            </select>
          </>
        )}
        {type === 'audio' && (
          <>
            <div className="cxe-gp-seg">
              <button className={gen.audioKind === 'music' ? 'on' : ''} onClick={() => set({ audioKind: 'music', seconds: 30, label: '生成配乐' })}>配乐</button>
              <button className={gen.audioKind === 'sfx' ? 'on' : ''} onClick={() => set({ audioKind: 'sfx', seconds: 8, label: '生成音效' })}>音效</button>
            </div>
            <select className="cxe-gp-chip" value={String(gen.seconds || 30)} onChange={e => set({ seconds: Number(e.target.value) })} title="时长">
              {[8, 15, 30, 60].map(s => <option key={s} value={String(s)}>{s}s</option>)}
            </select>
          </>
        )}
        {type === 'text' && <span className="cxe-gp-model" title="当前使用的文本模型">自动模型 ▾</span>}
        <span className="cxe-gp-cost">{costText}</span>
        <div className="cxe-gp-spacer" />
        <span className="cxe-gp-kbd">Ctrl+Enter</span>
        <button className="cxe-gp-send" disabled={!canRun} onClick={submit} title="生成（Ctrl+Enter）">{running ? <span className="cxe-spin" /> : '↑'}</button>
      </div>
      </>)}
    </div>
  )
}
