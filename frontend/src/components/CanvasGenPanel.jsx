import React, { useEffect, useState } from 'react'
import { OUTPAINT_ASPECTS } from '../canvasConstants.jsx'
import { TOOL_DEFS } from '../hooks/useCanvasGen.js'
import { STYLE_LIST, COLOR_LIST, COMP_LIST } from '../canvasTools.js'
import { get } from '../api.js'

const IMG_OPS = { panorama: 'outpaint', outpaint: 'outpaint', upscale: 'upscale', cutout: 'cutout', angles: 'angles', layers: 'layers' }
const CARDS = [
  { key: 'style', label: '风格', list: STYLE_LIST, ic: '▧' },
  { key: 'color', label: '配色', list: COLOR_LIST, ic: '◐' },
  { key: 'comp', label: '构图', list: COMP_LIST, ic: '▦' },
]

/* 即梦式吸底生成器：跟随当前选中节点（图片/视频/音频），选风格/配色/构图与提示词后点 ↑ 直接生成 */
export default function CanvasGenPanel({ node, gen, setGen, nodes, edges, job, onGenerate, onClose, onAddRef, onCamera, onAssets, pos }) {
  const [autoLink, setAutoLink] = useState(true)
  const [openCard, setOpenCard] = useState('')
  const [collapsed, setCollapsed] = useState(false)
  const [modelsOpen, setModelsOpen] = useState(false)
  const [modelsData, setModelsData] = useState(null)
  const [modelQ, setModelQ] = useState('')
  const nodeId = node && node.id
  useEffect(() => { setAutoLink(true); setOpenCard(''); setCollapsed(false); setModelsOpen(false) }, [nodeId])
  useEffect(() => {
    if (!node || node.type !== 'image') return
    let alive = true
    get('/api/images/models').then(d => { if (alive) setModelsData(d) }).catch(() => {})
    return () => { alive = false }
  }, [nodeId, node && node.type])
  if (!node || !gen || gen.nodeId !== node.id) return null
  const type = node.type
  const def = IMG_OPS[gen.mode] ? TOOL_DEFS[gen.mode] : null
  const noPrompt = !!(def && !def.hasPrompt)
  const upImgs = autoLink
    ? edges.filter(e => e.to === node.id).map(e => nodes.find(x => x.id === e.from)).filter(x => x && x.type === 'image' && x.url)
    : []
  const refs = []
  if (node.url) refs.push({ url: node.url, tag: '当前图' })
  upImgs.slice(-3).forEach(u => { if (!refs.some(r => r.url === u.url)) refs.push({ url: u.url, tag: u.name || '参考' }) })
  const running = job && job.state === 'running'
  const set = (patch) => setGen(g => ({ ...g, ...patch }))
  const label = gen.label || (type === 'video' ? '视频生成' : type === 'audio' ? '音频生成' : '图片生成')
  const hint = gen.hint || (def
    ? def.hint
    : type === 'image'
      ? (node.url ? '输入修改描述，基于当前图生成新版本（结果作为新节点出现在右侧）' : '输入画面描述，生成图片并回填到该节点；连接参考图可做图生图')
      : type === 'video'
        ? '输入镜头描述；连接图片节点可作为首帧参考图'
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
  const cinemaText = gen.cinema ? ['camera', 'lens', 'focal', 'aperture', 'color', 'style'].map(k => gen.cinema[k]).filter(x => x && x !== '自动').join(' · ') : ''
  /* 生成模型：本机 ComfyUI 模型 + 已配置的 API 图片模型，合并为一个选择器 */
  const modelOpts = []
  ;((modelsData && modelsData.local) || []).forEach(m => modelOpts.push({ key: 'local:' + m.id, name: m.name, sub: m.group === 'qwen' ? '本机 · Qwen-Image' : '本机 · Checkpoint', desc: m.desc || '', group: 'local' }))
  ;((modelsData && modelsData.api) || []).forEach(p => (p.models || []).forEach(m => modelOpts.push({ key: 'api:' + p.provider_id + '|' + m, name: m, sub: 'API · ' + p.provider_name, desc: p.base_url || '', group: 'api' })))
  const curKey = String(gen.modelKey || '')
  const curModel = modelOpts.find(x => x.key === curKey) || (curKey ? { key: curKey, name: curKey.split(':').pop(), sub: '' } : null)
  const mq = modelQ.trim().toLowerCase()
  const filterOpts = modelOpts.filter(x => !mq || x.name.toLowerCase().includes(mq) || x.sub.toLowerCase().includes(mq))
  const localOpts = filterOpts.filter(x => x.group === 'local')
  const apiOpts = filterOpts.filter(x => x.group === 'api')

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

      {noPrompt ? (
        <div className="cxe-gp-noprompt">此工具无需提示词，点击右下角 ↑ 直接开始。</div>
      ) : (
        <textarea className="cxe-gp-input" value={gen.prompt || ''} rows={2}
          onChange={e => set({ prompt: e.target.value })}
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
              {modelsOpen && (
                <div className="cxe-gp-modelmenu" onMouseDown={e => e.stopPropagation()}>
                  <div className="cxe-gpm-search"><input autoFocus placeholder="搜索模型…" value={modelQ} onChange={e => setModelQ(e.target.value)} /></div>
                  <button className={'cxe-gpm-i' + (!curKey ? ' on' : '')} onClick={() => { set({ modelKey: '', model: 'auto' }); setModelsOpen(false) }}>
                    <i>✦</i><span><b>自动通道</b><em>本机 ComfyUI 优先；配置了 API 图片接口时自动走 API</em></span>
                  </button>
                  {localOpts.length > 0 && <div className="cxe-gpm-sec">本机模型 · ComfyUI（{localOpts.length}）</div>}
                  {localOpts.map(m => (
                    <button key={m.key} className={'cxe-gpm-i' + (curKey === m.key ? ' on' : '')} title={m.desc}
                      onClick={() => { set({ modelKey: m.key, model: 'local' }); setModelsOpen(false) }}>
                      <i className="loc">本</i>
                      <span><b>{m.name}</b><em>{m.sub}{m.desc && m.desc !== m.name ? ' · ' + m.desc : ''}</em></span>
                      {curKey === m.key && <em className="cxe-gpm-ck">✓</em>}
                    </button>
                  ))}
                  <div className="cxe-gpm-sec">API 图片模型（{apiOpts.length}）</div>
                  {apiOpts.map(m => (
                    <button key={m.key} className={'cxe-gpm-i' + (curKey === m.key ? ' on' : '')} title={m.desc}
                      onClick={() => { set({ modelKey: m.key, model: 'api' }); setModelsOpen(false) }}>
                      <i className="api">云</i>
                      <span><b>{m.name}</b><em>{m.sub}</em></span>
                      {curKey === m.key && <em className="cxe-gpm-ck">✓</em>}
                    </button>
                  ))}
                  {!apiOpts.length && (
                    <div className="cxe-gpm-empty">还没有配置 API 图片模型
                      <button onClick={() => { setModelsOpen(false); location.hash = '#/settings?tab=image' }}>去配置 →</button>
                    </div>
                  )}
                </div>
              )}
            </div>
            <select className="cxe-gp-chip" value={gen.aspect || ''} onChange={e => set({ aspect: e.target.value })} title="画幅比例">
              <option value="">智能比例</option>
              {OUTPAINT_ASPECTS.map(a => <option key={a} value={a}>{a}</option>)}
            </select>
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
          <select className="cxe-gp-chip" value={String(gen.seconds || 5)} onChange={e => set({ seconds: Number(e.target.value) })} title="视频时长">
            {[4, 5, 8, 10].map(s => <option key={s} value={String(s)}>{s}s</option>)}
          </select>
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
        <span className="cxe-gp-cost">{def ? '本机 · 免费' : (type === 'image' ? '本机优先' : (type === 'text' ? '' : '本机工作流'))}</span>
        <div className="cxe-gp-spacer" />
        <span className="cxe-gp-kbd">Ctrl+Enter</span>
        <button className="cxe-gp-send" disabled={!canRun} onClick={submit} title="生成（Ctrl+Enter）">{running ? <span className="cxe-spin" /> : '↑'}</button>
      </div>
      </>)}
    </div>
  )
}
