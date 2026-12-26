import React, { useEffect, useRef, useState } from 'react'
import StudioAssets from './StudioAssets.jsx'
import PlanHub from './PlanHub.jsx'
import StoryBible from './StoryBible.jsx'
import DirectorDesk from './DirectorDesk.jsx'
import LinkPreviewModal from './LinkPreviewModal.jsx'
import SegmentArchives from './SegmentArchives.jsx'
import ReviewPanel from './ReviewPanel.jsx'
import PostWorkbench from './PostWorkbench.jsx'
import DeliveryCenter from './DeliveryCenter.jsx'
import TeamWorkbench from './TeamWorkbench.jsx'
import { get, post, patch } from '../api.js'
import { toast, uiConfirm } from '../ui.js'
import { remOn } from '../reminders.js'
import '../deliverFilters.css'
import { stripEpTitle, epTitle } from '../hooks/useScriptsStudio.js'
import '../autoBoard.css'
import '../review.css'
import '../post.css'
import '../team.css'

const shotChosen = (s) => {
  try {
    const p = typeof s.params === 'string' ? JSON.parse(s.params || '{}') : (s.params || {})
    return !!(p && p.chosenTakeId)
  } catch (e) { return false }
}

/* ---------- 自动制作看板：项目概览主入口（数据全部来自现有分镜/段落/素材，不新增后端状态） ---------- */
const AB_STAGES = [
  { k: 'script', t: '剧本' },
  { k: 'assets', t: '素材' },
  { k: 'prompt', t: '提示词' },
  { k: 'video', t: '视频' },
  { k: 'deliver', t: '交付' },
]
const AB_ST_TEXT = { ok: '完成', run: '进行中', warn: '需要看一眼', bad: '失败', idle: '未开始' }
const abParse = (v) => { try { return typeof v === 'string' ? JSON.parse(v || '{}') : (v || {}) } catch (e) { return {} } }

function abCells(seg, shot, assets) {
  const p = shot ? abParse(shot.params) : {}
  const slots = shot ? abParse(shot.slots) : {}
  const out = {}
  out.script = String(seg.content || '').trim() ? { st: 'ok', note: '已有本段正文' } : { st: 'warn', note: '本段还没有正文，点开补一句剧情' }
  /* 素材：本段绑定槽位的素材 + 素材清单里归属本镜的素材 */
  const amap = new Map((assets || []).map(a => [a.id, a]))
  const slotIds = [...(slots.img || []), ...(slots.aud || []), ...(slots.vid || [])].filter(Boolean)
  const pool = new Map()
  ;(assets || []).forEach(a => { if (shot && Array.isArray((a.meta || {}).shots) && a.meta.shots.includes(shot.id)) pool.set(a.id, a) })
  slotIds.forEach(id => { const a = amap.get(id); if (a) pool.set(a.id, a) })
  const hasFile = (a) => !!(a && (a.exists || String(a.path || '').trim()))
  const missing = [...pool.values()].filter(a => !hasFile(a))
  const wf = String(p.workflowId || '')
  out.assets = !shot ? { st: 'idle', note: '还没有生成分镜' }
    : (!slotIds.length && !pool.size) ? (/t2va/i.test(wf) ? { st: 'ok', note: '文生视频，不需要参考素材' } : { st: 'idle', note: '还没有匹配或绑定本段素材' })
    : missing.length ? { st: 'warn', note: `${missing.length} 项素材缺或失败：${missing.slice(0, 3).map(a => a.name || a.id).join('、')}${missing.length > 3 ? ' 等' : ''}` }
    : !slotIds.length ? { st: 'warn', note: '素材已就绪，还没放进本段槽位' }
    : { st: 'ok', note: '素材齐全' }
  /* 提示词 */
  const pr = shot ? String(shot.prompt || '').trim() : ''
  out.prompt = !shot || !pr ? { st: 'idle', note: '还没有提示词' }
    : shot.prompt_stale ? { st: 'warn', note: '提示词待更新：' + shot.prompt_stale }
    : shot.prompt_locked ? { st: 'ok', note: '提示词已锁定' }
    : !String(shot.prompt_cn || '').trim() ? { st: 'warn', note: '有提示词，中文对照还没做' }
    : { st: 'ok', note: '提示词齐全' }
  /* 视频 */
  const st = shot ? String(shot.status || '') : ''
  out.video = !shot ? { st: 'idle', note: '还没出片' }
    : st === 'generating' ? { st: 'run', note: '正在生成视频' }
    : st === 'failed' ? { st: 'bad', note: '视频生成失败' }
    : p.chosenTakeId ? (shot.video_stale ? { st: 'warn', note: '视频需更新（已采用成片）' } : { st: 'ok', note: '已采用成片' })
    : st === 'done' ? (shot.video_stale ? { st: 'warn', note: '视频需更新：' + shot.video_stale } : { st: 'ok', note: '已出片' })
    : shot.video_stale ? { st: 'warn', note: '视频需更新' }
    : { st: 'idle', note: '还没出片' }
  /* 交付 */
  const rv = p.review || 'pending'
  out.deliver = rv === 'accepted' ? { st: 'ok', note: '已通过' }
    : rv === 'rework' ? { st: 'bad', note: '需返工，修改后重新出片' }
    : p.chosenTakeId ? { st: 'warn', note: '成片等你审片' }
    : { st: 'idle', note: '出片后在这里审片' }
  return out
}

function AutoBoard({ curSegments, myShots, assets, setTab, pad2, cur, reload }) {
  const [only, setOnly] = useState('')
  const [batchBusy, setBatchBusy] = useState('')
  const list = curSegments || []
  const rows = list.map((g, i) => {
    const shot = (myShots || []).find(s => s.segment_id === g.id) || (myShots || []).find(s => s.id === g.id) || (myShots || [])[i] || null
    return { seg: g, shot, cells: abCells(g, shot, assets) }
  })
  const total = rows.length
  const doneOf = (k) => rows.filter(r => r.cells[k].st === 'ok').length
  const jump = (seg, stage) => {
    if (stage === 'deliver') { setTab('deliver'); return }
    try { if (seg && seg.id) localStorage.setItem('aistudio_dd_seg', seg.id) } catch (e) {}
    setTab('director')
  }
  const guide = (() => {
    if (!total) return { tab: 'overview', text: '先去解析剧本生成段落', hint: '在剧本页点「一键解析剧本」' }
    const c = (k) => rows.filter(r => r.cells[k].st === 'ok').length
    const badOf = (k) => rows.filter(r => r.cells[k].st === 'warn' || r.cells[k].st === 'bad')
    if (c('script') < total) return { tab: 'script', text: '去剧本页补齐分段正文', hint: `${total - c('script')} 段还没有正文` }
    const badAssets = badOf('assets')
    if (badAssets.length) return { tab: 'assets', text: '去素材补齐/绑定素材', hint: `${badAssets.length} 段素材缺或未绑定` }
    const idleAssets = rows.filter(r => r.cells.assets.st === 'idle')
    if (idleAssets.length) return { tab: 'assets', text: '去素材匹配本段素材', hint: `${idleAssets.length} 段还没有素材` }
    const noP = rows.filter(r => r.cells.prompt.st === 'idle')
    if (noP.length) return { tab: 'director', text: '去导演台生成提示词', hint: `${noP.length} 段还没有提示词` }
    const staleP = badOf('prompt')
    if (staleP.length) return { tab: 'director', text: '去导演台更新待更新提示词', hint: `${staleP.length} 段提示词待更新` }
    const running = rows.filter(r => r.cells.video.st === 'run')
    if (running.length) return { tab: 'director', text: '等待本集视频生成完成', hint: `${running.length} 段正在生成` }
    const noV = rows.filter(r => ['idle', 'bad', 'warn'].includes(r.cells.video.st))
    if (noV.length) return { tab: 'director', text: '去导演台生成视频', hint: `${noV.length} 段还没有可用成片` }
    const waitRev = rows.filter(r => r.cells.deliver.st === 'warn')
    if (waitRev.length) return { tab: 'deliver', text: '去交付审核成片', hint: `${waitRev.length} 段成片等你审片` }
    const rework = rows.filter(r => r.cells.deliver.st === 'bad')
    if (rework.length) return { tab: 'deliver', text: '去处理返工段', hint: `${rework.length} 段需返工` }
    return { tab: 'deliver', text: '全部通过，去串接导出成片', hint: '本集交付已完成，可导出字幕/台账或串接成片' }
  })()
  const shown = only ? rows.filter(r => r.cells[only].st !== 'ok') : rows
  /* 批量：需要生成提示词的段（缺提示词或待更新且未锁定）；可批量出片的段（有提示词、未采用成片、未在生成中） */
  const needP = rows.filter(r => r.shot && !r.shot.prompt_locked && (r.cells.prompt.st === 'idle' || !!r.shot.prompt_stale)).map(r => r.shot.id)
  const needV = rows.filter(r => {
    if (!r.shot) return false
    if (!String(r.shot.prompt || '').trim()) return false
    if (r.shot.status === 'generating') return false
    const p = abParse(r.shot.params)
    return !p.chosenTakeId || !!r.shot.video_stale
  }).map(r => r.shot.id)
  const batchPrompt = async () => {
    if (batchBusy || !cur || !cur.id) return
    if (!needP.length) return toast('本集没有需要生成提示词的段')
    const ok = remOn('billing') ? await uiConfirm(`批量生成提示词：将为 ${needP.length} 段生成英文提示词与中文对照（已锁定或已是最新的段会自动跳过）。\n使用当前写作模型，在线模型会产生接口费用，逐段处理需要等待。确认开始？`, '开始生成') : true
    if (!ok) return
    setBatchBusy('p')
    try {
      const r = await post(`/api/scripts/${encodeURIComponent(cur.id)}/batch/prompt-generate`, { shot_ids: needP })
      toast(r.count ? `已提交批量生成提示词任务（${r.count} 段），可在任务中心查看进度` : (r.note || '没有需要处理的段'))
      if (reload) reload()
    } catch (e) { toast('批量生成提示词失败：' + (e.message || e)) }
    finally { setBatchBusy('') }
  }
  const batchVideo = async () => {
    if (batchBusy || !cur || !cur.id) return
    if (!needV.length) return toast('本集没有可批量出片的段（需要有提示词且尚未采用成片）')
    const n = Math.min(12, needV.length)
    const ok = remOn('billing') ? await uiConfirm(`批量出片：将对 ${n} 段提交视频生成${needV.length > 12 ? '（一次最多 12 段，其余请再次点击）' : '（每段生成 1 条版本）'}。\n沿用各段当前出片口与工作流参数；云端接口会按量计费，本机出片会占用显卡并需要等待。确认开始？`, '开始出片') : true
    if (!ok) return
    setBatchBusy('v')
    try {
      const r = await post(`/api/scripts/${encodeURIComponent(cur.id)}/batch/video-generate`, { shot_ids: needV.slice(0, 12), force: true })
      const errs = r.errors || []
      toast(`已提交 ${r.count} 段出片${r.skipped ? `（跳过 ${r.skipped} 段）` : ''}${errs.length ? `，${errs.length} 段提交失败：${errs[0].error}` : ''}，到「任务中心」看进度`)
      if (reload) await reload()
    } catch (e) { toast('批量出片失败：' + (e.message || e)) }
    finally { setBatchBusy('') }
  }
  return (
    <div className="ab-card">
      <div className="ab-head">
        <div className="ab-guide">
          <span className="ab-guide-dot" />
          <b>现在该点什么</b>
          <span className="ab-guide-text">{guide.text}</span>
          <span className="ab-guide-hint">{guide.hint}</span>
        </div>
        <div className="ab-stages">
          {AB_STAGES.map(x => {
            const d = doneOf(x.k); const on = only === x.k
            return (
              <button key={x.k} className={'ab-stage' + (on ? ' on' : '') + (d === total && total ? ' full' : '')}
                onClick={() => setOnly(on ? '' : x.k)} title={`点开只看「${x.t}」还没完成的段，再点一次显示全部`}>
                <span>{x.t}</span><b>{d}/{total}</b>
              </button>
            )
          })}
          {only && <button className="ab-clear" onClick={() => setOnly('')}>显示全部</button>}
        </div>
        <button className="ab-go" onClick={() => setTab(guide.tab)}>{guide.text} →</button>
      </div>
      <div className="ab-batch">
        <span className="ab-batch-lab">批量操作</span>
        <button className="ab-batch-btn" disabled={batchBusy === 'p' || !needP.length} onClick={batchPrompt} title={needP.length ? `本集 ${needP.length} 段没有提示词或提示词待更新` : '本集提示词已全部就绪'}>{batchBusy === 'p' ? '提交中…' : `批量生成提示词（${needP.length}）`}</button>
        <button className="ab-batch-btn" disabled={batchBusy === 'v' || !needV.length} onClick={batchVideo} title={needV.length ? `本集 ${needV.length} 段可批量出片（未采用成片，或成片需更新）` : '没有可批量出片的段'}>{batchBusy === 'v' ? '提交中…' : `批量出片（${needV.length}）`}</button>
        {needV.length > 12 && <span className="ab-batch-tip">出片一次最多 12 段</span>}
      </div>
      {shown.length ? (
        <div className="ab-table">
          <div className="ab-row ab-th">
            <div className="ab-c-seg">片段</div>
            {AB_STAGES.map(x => <div key={x.k} className="ab-c-st">{x.t}</div>)}
          </div>
          {shown.map(({ seg, shot, cells }) => (
            <div key={seg.id} className="ab-row">
              <button className="ab-c-seg ab-seg-btn" onClick={() => jump(seg)} title="在导演台打开本段">
                <b>片段 {pad2(seg.idx || 0)}</b><span>{seg.title || (shot && shot.title) || '未命名'}</span>
              </button>
              {AB_STAGES.map(x => {
                const c = cells[x.k]
                return (
                  <button key={x.k} className={'ab-c-st ab-cell ab-' + c.st} onClick={() => jump(seg, x.k)}
                    title={`${x.t}：${AB_ST_TEXT[c.st] || ''} · ${c.note}`}>
                    <i className="ab-dot" aria-hidden="true" /><span>{c.note}</span>
                  </button>
                )
              })}
            </div>
          ))}
        </div>
      ) : (
        <div className="ab-empty">{only ? `「${(AB_STAGES.find(x => x.k === only) || {}).t}」全部完成` : '还没有段落，先在剧本页一键解析剧本生成段落'}</div>
      )}
    </div>
  )
}

/* 交付：优先播已采用成片；旧数据（生成画面留下的静态图）仍兼容显示 */
function DeliverShot({ s, pad2, assets }) {
  const [take, setTake] = useState(null)
  const chosenId = (() => {
    try { const p = typeof s.params === 'string' ? JSON.parse(s.params || '{}') : (s.params || {}); return (p && p.chosenTakeId) || '' } catch (e) { return '' }
  })()
  useEffect(() => {
    let alive = true
    if (!chosenId) { setTake(null); return () => { alive = false } }
    get(`/api/shots/${encodeURIComponent(s.id)}/takes`).then(r => {
      if (!alive) return
      setTake((((r && r.items) || []).find(x => x.chosen)) || null)
    }).catch(() => { if (alive) setTake(null) })
    return () => { alive = false }
  }, [s.id, chosenId])
  const a = (assets || []).find(x => x.id === s.asset_id)
  const isVideoAsset = (x) => x && (String(x.kind || '').toLowerCase() === 'video' || /\.(mp4|mov|mkv|webm)$/i.test(String(x.url || x.path || x.name || '')))
  const imgUrl = a && a.url && !isVideoAsset(a) ? a.url : ''
  const vidUrl = (take && take.url) || (isVideoAsset(a) ? a.url : '')
  return (
    <div className="scr-asset">
      <div className="scr-asset-th">
        {vidUrl ? <video src={vidUrl} controls preload="metadata" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : (imgUrl ? <img src={imgUrl} alt="" /> : <span>▣</span>)}
      </div>
      <div className="scr-asset-name">片段 {pad2(s.idx)} · {s.title || ''}</div>
      <div className="scr-asset-kind">{s.shot_size || ''} {s.duration || ''}{take ? ` · 第${take.number}版` : ''}</div>
    </div>
  )
}

/* 交付预检列表用：按段关键帧缩略图（已采用成片 → 后端 ffmpeg 抽帧缓存 /api/shots/{id}/thumb；无成片回退参考图 / 资产图，最后占位） */
const _isVideoLike = (a) => a && (String(a.kind || '').toLowerCase() === 'video' || /\.(mp4|mov|mkv|webm)$/i.test(String(a.url || a.path || a.name || '')))
function PfThumb({ s, assets }) {
  const [thumbBad, setThumbBad] = useState(false)
  const chosenId = (() => {
    try { const p = typeof s.params === 'string' ? JSON.parse(s.params || '{}') : (s.params || {}); return (p && p.chosenTakeId) || '' } catch (e) { return '' }
  })()
  useEffect(() => { setThumbBad(false) }, [s.id, chosenId])
  const amap = new Map((assets || []).map(a => [a.id, a]))
  const slots = abParse(s.slots)
  const slotImg = (slots.img || []).map(id => amap.get(id)).find(a => a && a.url && !_isVideoLike(a))
  const assetImg = s.asset_id ? amap.get(s.asset_id) : null
  const refImg = (slotImg && slotImg.url) || (assetImg && assetImg.url && !_isVideoLike(assetImg) ? assetImg.url : '')
  const useThumb = !!chosenId && !thumbBad
  const src = useThumb ? `/api/shots/${encodeURIComponent(s.id)}/thumb?k=${encodeURIComponent(chosenId)}` : refImg
  return (
    <span className={'scr-pf-th' + (src ? ' has' : '')} title={useThumb ? '已采用成片首帧（后端抽帧缓存）' : (refImg ? '本段参考图 / 资产图' : '暂无缩略图')}>
      {src ? <img src={src} alt="" loading="lazy" onError={() => { if (useThumb) setThumbBad(true) }} /> : <span className="scr-pf-th-ph">▣</span>}
    </span>
  )
}

/* 提示词历史版本展示辅助 */
const VER_SRC_LABEL = { edit: '手动编辑', generate: '模型生成', 'before-fix': '修正前', 'before-restore': '恢复前', restore: '历史恢复' }
const fmtVerTime = (ms) => {
  if (!ms) return '—'
  const d = new Date(Number(ms) < 1e12 ? Number(ms) * 1000 : Number(ms))
  const p = (x) => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
/* 行级差异：fromText（历史稿）→ toText（当前稿）；'-' 为历史稿有而当前稿没有，'+' 为当前稿新增/修改 */
const lineDiff = (fromText, toText) => {
  const A = String(fromText || '').split('\n'), B = String(toText || '').split('\n')
  const out = []
  if (A.length > 300 || B.length > 300) {
    const n = Math.max(A.length, B.length)
    for (let i = 0; i < n; i++) {
      if (A[i] === B[i]) { if (A[i] !== undefined) out.push({ t: ' ', s: A[i] }) }
      else { if (A[i] !== undefined) out.push({ t: '-', s: A[i] }); if (B[i] !== undefined) out.push({ t: '+', s: B[i] }) }
    }
    return out
  }
  const dp = Array.from({ length: A.length + 1 }, () => new Uint16Array(B.length + 1))
  for (let i = A.length - 1; i >= 0; i--) {
    for (let j = B.length - 1; j >= 0; j--) {
      dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  let i = 0, j = 0
  while (i < A.length && j < B.length) {
    if (A[i] === B[j]) { out.push({ t: ' ', s: A[i] }); i++; j++ }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ t: '-', s: A[i] }); i++ }
    else { out.push({ t: '+', s: B[j] }); j++ }
  }
  while (i < A.length) { out.push({ t: '-', s: A[i++] }) }
  while (j < B.length) { out.push({ t: '+', s: B[j++] }) }
  return out
}

/* 提示词抽屉：交付页风险段快捷查看 / 编辑提示词（无需跳转导演台；锁稿段只读；含检查 / 一键修正 / 历史版本） */
function PromptEditDrawer({ shot, pad2, onClose, onSaved }) {
  const [val, setVal] = useState(String(shot.prompt || ''))
  const [cn, setCn] = useState(String(shot.prompt_cn || ''))
  const [cnOpen, setCnOpen] = useState(() => !!String(shot.prompt_cn || '').trim())
  const [diffId, setDiffId] = useState('')
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [issues, setIssues] = useState(null)
  const [chkBusy, setChkBusy] = useState(false)
  const [fixBusy, setFixBusy] = useState(false)
  const [verOpen, setVerOpen] = useState(false)
  const [vers, setVers] = useState([])
  const [verBusy, setVerBusy] = useState(false)
  const [restoreBusy, setRestoreBusy] = useState('')
  const locked = !!shot.prompt_locked
  const stale = String(shot.prompt_stale || '')
  const lockClose = busy || fixBusy || !!restoreBusy
  useEffect(() => {
    const h = (e) => { if (e.key === 'Escape' && !lockClose && !document.querySelector('.aui-mask')) onClose() }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [lockClose, onClose])
  const runCheck = async (text, silent = false) => {
    if (chkBusy) return
    setChkBusy(true)
    try {
      const r = await post(`/api/shots/${encodeURIComponent(shot.id)}/prompt/check`, { prompt: text })
      const list = (r && r.issues) || []
      setIssues(list)
      if (!silent) toast(list.length ? `提示词检查：发现 ${list.length} 项提醒` : '提示词检查通过')
    } catch (e) { if (!silent) toast('检查失败：' + (e.message || e)) }
    finally { setChkBusy(false) }
  }
  /* 打开抽屉时先静默本地检查一次（不调用模型） */
  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const r = await post(`/api/shots/${encodeURIComponent(shot.id)}/prompt/check`, { prompt: String(shot.prompt || '') })
        if (alive) setIssues((r && r.issues) || [])
      } catch (e) { /* ignore */ }
    })()
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shot.id])
  const loadVersions = async () => {
    setVerBusy(true)
    try {
      const list = (await get(`/api/shots/${encodeURIComponent(shot.id)}/prompt/versions`)) || []
      setVers(Array.isArray(list) ? list : [])
    } catch (e) { setVers([]); toast('读取历史版本失败：' + (e.message || e)) }
    finally { setVerBusy(false) }
  }
  const toggleVersions = () => {
    const next = !verOpen
    setVerOpen(next)
    if (next) loadVersions()
  }
  const doFix = async () => {
    if (fixBusy || chkBusy || busy) return
    if (locked) { toast('提示词已锁定，请先到导演台解除锁定再修正'); return }
    if (!val.trim()) { toast('请先填写提示词'); return }
    setFixBusy(true)
    try {
      const r = await post(`/api/shots/${encodeURIComponent(shot.id)}/prompt/fix`, { prompt: val })
      if (r && r.prompt) {
        setVal(r.prompt); setDirty(false); setIssues(r.issues || [])
        if (r.prompt_cn !== undefined) { setCn(String(r.prompt_cn || '')); if (r.prompt_cn) setCnOpen(true) }
        toast('已一键修正并保存本段提示词（旧稿已存入历史版本）' + (r.quality != null ? `，质量 ${r.quality}` : '') + (r.issues && r.issues.length ? `，提醒 ${r.issues.length} 项` : ''))
        if (onSaved) await onSaved()
        if (verOpen) await loadVersions()
      }
    } catch (e) { toast('一键修正失败：' + (e.message || e)) }
    finally { setFixBusy(false) }
  }
  const doRestore = async (v) => {
    if (restoreBusy || fixBusy || busy) return
    const ok = await uiConfirm(`恢复到历史版本（${fmtVerTime(v.created_at)} · ${VER_SRC_LABEL[v.source] || v.source || '历史'}）？\n当前提示词会先存入历史版本，再替换为该版本。`, '恢复此版本')
    if (!ok) return
    setRestoreBusy(v.id)
    try {
      await post(`/api/shots/${encodeURIComponent(shot.id)}/prompt/restore`, { version_id: v.id })
      setVal(String(v.prompt || '')); setCn(''); setDirty(false); setIssues(null); setDiffId('')
      toast('已恢复历史版本')
      await loadVersions()
      if (onSaved) await onSaved()
      runCheck(String(v.prompt || ''), true)
    } catch (e) { toast('恢复失败：' + (e.message || e)) }
    finally { setRestoreBusy('') }
  }
  const save = async () => {
    if (busy || locked) return
    setBusy(true)
    try {
      await patch('/api/shots/' + encodeURIComponent(shot.id), { prompt: val, prompt_cn: cn })
      toast('已保存本段提示词')
      setDirty(false)
      if (onSaved) await onSaved()
      onClose()
    } catch (e) { toast('保存提示词失败：' + (e.message || e)) }
    finally { setBusy(false) }
  }
  return (
    <div className="scr-pedit-mask" onClick={() => { if (!lockClose) onClose() }}>
      <aside className="scr-pedit" onClick={e => e.stopPropagation()} role="dialog" aria-label="查看 / 编辑提示词">
        <div className="scr-pedit-h">
          <b>查看 / 编辑提示词 · 片段 {pad2(shot.idx)} {shot.title || ''}</b>
          <button type="button" className="scr-pedit-x" onClick={onClose} disabled={lockClose} title="关闭">×</button>
        </div>
        <div className="scr-pedit-meta">
          <span>{val.trim() ? `${val.trim().length} 字符` : '还没有提示词'}{cn.trim() ? ` · 中文对照 ${cn.trim().length} 字` : ''}{dirty ? ' · 未保存' : ''}</span>
          {locked ? <span className="scr-pedit-tag warn" title="提示词已锁定：需先到导演台解除锁定再编辑">已锁稿</span> : null}
          {stale ? <span className="scr-pedit-tag warn" title={stale}>提示词待更新</span> : null}
          {shot.video_stale ? <span className="scr-pedit-tag warn" title={shot.video_stale}>成片需更新</span> : null}
        </div>
        {locked ? <div className="scr-pedit-note">本段提示词已锁定（锁稿快照保护）。如需修改，请先点「去导演台」解除锁定。</div> : null}
        {stale && !locked ? <div className="scr-pedit-note">待更新原因：{stale}</div> : null}
        <div className="scr-pedit-tools">
          <button type="button" className="sbx-btn" disabled={!!chkBusy || !!busy || !!fixBusy} onClick={() => runCheck(val, false)} title="本地规则检查当前提示词（不调用模型）">{chkBusy ? '检查中…' : '检查提示词'}</button>
          <button type="button" className="sbx-btn" disabled={!!busy || !!fixBusy || !!chkBusy || locked} onClick={doFix} title={locked ? '提示词已锁定，需先去导演台解除锁定' : '让写作模型一键修正当前提示词并保存（旧稿自动存入历史版本，需写作模型）'}>{fixBusy ? '修正中…' : '一键修正'}</button>
          <button type="button" className={'sbx-btn' + (verOpen ? ' primary' : '')} disabled={!!verBusy} onClick={toggleVersions} title="查看 / 恢复本段提示词历史版本">{verBusy ? '读取中…' : (verOpen ? '收起历史版本' : '恢复历史版本')}</button>
          <span className="scr-pedit-grow" />
          <span className={'scr-pedit-cnt' + (issues && issues.length ? ' warn' : (issues ? ' ok' : ''))}>{issues ? (issues.length ? `检查提醒 ${issues.length} 项` : '检查通过') : ''}</span>
        </div>
        {issues && issues.length ? (
          <div className="scr-pedit-issues">
            {issues.map((x, i) => (
              <div key={i} className={'scr-pedit-issue ' + (x.level || 'info')}>
                {x.message || x.msg || x.code || String(x)}
              </div>
            ))}
          </div>
        ) : null}
        {verOpen ? (
          <div className="scr-pedit-vers">
            {verBusy && !vers.length ? <div className="scr-pedit-ver-empty">正在读取历史版本…</div> : null}
            {!verBusy && !vers.length ? <div className="scr-pedit-ver-empty">还没有历史版本（保存 / 修正 / 恢复时会自动记录旧稿）</div> : null}
            {vers.map(v => (
              <div className="scr-pedit-ver" key={v.id}>
                <div className="scr-pedit-ver-h">
                  <b>{fmtVerTime(v.created_at)}</b>
                  <span className="scr-pedit-tag">{VER_SRC_LABEL[v.source] || v.source || '历史'}</span>
                  <span className="scr-pedit-ver-len">{String(v.prompt || '').trim().length} 字符</span>
                  <span className="scr-pedit-grow" />
                  <button type="button" className={'sbx-btn' + (diffId === v.id ? ' primary' : '')} onClick={() => setDiffId(diffId === v.id ? '' : v.id)} title="与此版本对比当前编辑稿的差异（- 历史稿 / + 当前稿）">{diffId === v.id ? '收起对比' : '对比当前'}</button>
                  <button type="button" className="sbx-btn" disabled={locked || !!restoreBusy || !!fixBusy || !!busy} onClick={() => doRestore(v)} title={locked ? '提示词已锁定，需先去导演台解除锁定' : '把提示词恢复为此版本（当前稿会先存入历史版本）'}>{restoreBusy === v.id ? '恢复中…' : '恢复'}</button>
                </div>
                <div className="scr-pedit-ver-p" title={v.prompt || ''}>{String(v.prompt || '').slice(0, 120)}{String(v.prompt || '').length > 120 ? '…' : ''}</div>
                {diffId === v.id ? (() => {
                  const dl = lineDiff(v.prompt || '', val)
                  const addN = dl.filter(x => x.t === '+').length
                  const delN = dl.filter(x => x.t === '-').length
                  return (
                    <div className="scr-pedit-diff">
                      <div className="scr-pedit-diff-h">与当前编辑稿对比：<span className="del">- 历史稿 {delN} 行</span> / <span className="add">+ 当前稿 {addN} 行</span>{addN === 0 && delN === 0 ? ' · 内容相同' : ''}</div>
                      {dl.map((x, k) => (
                        <div key={k} className={'scr-pedit-dl' + (x.t === '+' ? ' add' : (x.t === '-' ? ' del' : ''))}>
                          <span className="scr-pedit-dl-t">{x.t === ' ' ? ' ' : x.t}</span>{x.s || ' '}
                        </div>
                      ))}
                    </div>
                  )
                })() : null}
              </div>
            ))}
          </div>
        ) : null}
        <textarea className="scr-pedit-ta" value={val} disabled={busy || locked} spellCheck={false}
          placeholder="输入本段英文镜头提示词…"
          onChange={e => { setVal(e.target.value); setDirty(true) }} />
        <details className="scr-pedit-cn" open={cnOpen} onToggle={e => setCnOpen(e.currentTarget.open)}>
          <summary>中文对照（可选，保存时一并写入）{cn.trim() ? ` · ${cn.trim().length} 字` : ''}</summary>
          {cnOpen ? (
          <textarea className="scr-pedit-cn-ta" value={cn} disabled={busy || locked} spellCheck={false}
            placeholder="本段提示词的中文对照 / 中文版（可选）…"
            onChange={e => { setCn(e.target.value); setDirty(true) }} />
          ) : null}
        </details>
        <div className="scr-pedit-foot">
          <span className="scr-pedit-hint">保存后自动刷新交付列表；不跳转导演台即可修改本段提示词（保存会记录历史版本，并按规则标记成片待更新）</span>
          <span className="scr-pedit-grow" />
          <button type="button" className="sbx-btn" onClick={onClose} disabled={lockClose}>取消</button>
          <button type="button" className="sbx-btn primary" onClick={save} disabled={busy || locked || !dirty || fixBusy}
            title={locked ? '提示词已锁定，需先去导演台解除锁定' : (dirty ? '保存本段提示词' : '内容未修改')}>{busy ? '保存中…' : '保存提示词'}</button>
        </div>
      </aside>
    </div>
  )
}

function DeliverBoard({ myShots, assets, pad2, exportShots, setTab, cur, reload, pid }) {
  const [busy, setBusy] = useState('')
  const [sel, setSel] = useState([])
  const [rev, setRev] = useState(null)
  const [dfilter, setDfilter] = useState('all')
  const [pfOpen, setPfOpen] = useState(false)
  const [focusId, setFocusId] = useState('')
  const [dcOpen, setDcOpen] = useState(false)
  const [focusNote, setFocusNote] = useState('')
  const [pEdit, setPEdit] = useState('')
  const focusTimer = useRef(null)
  useEffect(() => () => { if (focusTimer.current) clearTimeout(focusTimer.current) }, [])
  const [regenBusy, setRegenBusy] = useState('')
  const P = (s) => { try { return typeof s.params === 'string' ? JSON.parse(s.params || '{}') : (s.params || {}) } catch (e) { return {} } }
  const isNewPending = (p) => !!(p.review === 'accepted' && p.chosenTakeId && p.reviewedTakeId && p.reviewedTakeId !== p.chosenTakeId)
  const shotMeta = (s) => {
    const p = P(s); const chosen = !!p.chosenTakeId
    const ps = String(s.prompt_stale || '')
    const vsRaw = String(s.video_stale || '')
    const vs = vsRaw || (chosen && ps ? '提示词已更新，现有成片需重新生成' : '')
    const ar = /故事档案/.test(ps + ' ' + vsRaw)
    return { p, chosen, ps, vs, ar }
  }
  const stats = { total: myShots.length, accepted: 0, pending: 0, rework: 0, chosen: 0, newPending: 0, promptStale: 0, videoStale: 0, archiveReview: 0 }
  myShots.forEach(s => {
    const m = shotMeta(s); const rv = m.p.review || 'pending'
    if (rv === 'accepted') stats.accepted += 1
    else if (rv === 'rework') stats.rework += 1
    else stats.pending += 1
    if (m.chosen) stats.chosen += 1
    if (isNewPending(m.p)) stats.newPending += 1
    if (m.ps) stats.promptStale += 1
    if (m.vs) stats.videoStale += 1
    if (m.ar) stats.archiveReview += 1
  })
  const baseRows = myShots.map((s, i) => ({ s, i, m: shotMeta(s) }))
  const shownRows = baseRows.filter(({ m }) => dfilter === 'stale' ? !!m.ps : dfilter === 'video' ? !!m.vs : dfilter === 'archive' ? m.ar : true)
  const regenTargets = shownRows.filter(({ s, m }) => !!m.vs && String(s.prompt || '').trim() && s.status !== 'generating').map(({ s }) => s.id)
  const regenStale = async () => {
    if (busy || regenBusy || !cur || !cur.id || !regenTargets.length) return
    const n = Math.min(12, regenTargets.length)
    const ok = remOn('billing') ? await uiConfirm(`批量重新出片：将对 ${n} 段「成片需更新」提交视频生成${regenTargets.length > 12 ? '（一次最多 12 段，其余请再次点击）' : '（每段生成 1 条新版本，原采用版本保留）'}。\n沿用各段当前出片口与工作流参数；云端接口会按量计费，本机出片会占用显卡。确认开始？`, '开始出片') : true
    if (!ok) return
    setRegenBusy('1')
    try {
      const r = await post(`/api/scripts/${encodeURIComponent(cur.id)}/batch/video-generate`, { shot_ids: regenTargets.slice(0, 12), force: true })
      const errs = r.errors || []
      toast(`已提交 ${r.count} 段重新出片${r.skipped ? `（跳过 ${r.skipped} 段）` : ''}${errs.length ? `，${errs.length} 段提交失败：${errs[0].error}` : ''}，到「任务中心」看进度`)
      if (reload) await reload()
    } catch (e) { toast('批量重新出片失败：' + (e.message || e)) }
    finally { setRegenBusy('') }
  }
  /* 风险段快捷操作：单段重新生成提示词（同步写作模型，覆盖当前提示词）/ 单段重新出片 */
  const regenPromptOne = async (s) => {
    if (busy || regenBusy) return
    if (s.prompt_locked) { toast('提示词已锁定：请先到导演台解除锁定再重新生成'); return }
    if (s.status === 'generating') { toast('该段正在生成中，请稍候'); return }
    const nm = s.title || ('片段 ' + pad2(s.idx))
    const ok = remOn('billing') ? await uiConfirm(`重新生成提示词：让写作模型为「${nm}」重新生成镜头提示词并保存（会覆盖当前提示词；只影响本段）。确认开始？`, '重新生成') : true
    if (!ok) return
    setRegenBusy('p:' + s.id)
    try {
      await post(`/api/shots/${encodeURIComponent(s.id)}/prompt/generate`, {})
      toast(`已重新生成「${nm}」的提示词`)
      if (reload) await reload()
    } catch (e) { toast('重新生成提示词失败：' + (e.message || e)) }
    finally { setRegenBusy('') }
  }
  const regenOne = async (s) => {
    if (busy || regenBusy || !cur || !cur.id) return
    if (!String(s.prompt || '').trim()) { toast('该段还没有提示词：先点「重新生成提示词」或去导演台填写'); return }
    if (s.status === 'generating') { toast('该段正在生成中，请稍候'); return }
    const nm = s.title || ('片段 ' + pad2(s.idx))
    const ok = remOn('billing') ? await uiConfirm(`重新出片：对「${nm}」提交视频生成（沿用当前出片口与工作流参数，原采用版本保留）。\n云端接口会按量计费，本机出片会占用显卡。确认开始？`, '开始出片') : true
    if (!ok) return
    setRegenBusy('v:' + s.id)
    try {
      const r = await post(`/api/scripts/${encodeURIComponent(cur.id)}/batch/video-generate`, { shot_ids: [s.id], force: true })
      const errs = (r && r.errors) || []
      toast(`已提交「${nm}」重新出片${errs.length ? `，失败：${errs[0].error}` : ''}，到「任务中心」看进度`)
      if (reload) await reload()
    } catch (e) { toast('重新出片失败：' + (e.message || e)) }
    finally { setRegenBusy('') }
  }
  const selSet = new Set(sel)
  const toggleSel = (id) => setSel(v => v.includes(id) ? v.filter(x => x !== id) : [...v, id])
  const allSel = myShots.length > 0 && sel.length === myShots.length
  const batchSet = async (state) => {
    if (busy || !sel.length || !cur || !cur.id) return
    const label = state === 'accepted' ? '通过' : state === 'rework' ? '退回返工' : '恢复待审核'
    const ok = remOn('changes') ? await uiConfirm(`将选中的 ${sel.length} 段批量设为「${label}」？${state === 'accepted' ? '没有采用成片的段会自动跳过。' : ''}`, '确认' + label) : true
    if (!ok) return
    setBusy('batch')
    try {
      const r = await post(`/api/scripts/${encodeURIComponent(cur.id)}/batch/review`, { state, shot_ids: sel })
      toast(`已${label} ${r.updated} 段${r.skipped ? `（${r.skipped} 段没有采用成片已跳过）` : ''}`)
      setSel([])
      if (reload) await reload()
    } catch (e) { toast('批量审核失败：' + (e.message || e)) }
    finally { setBusy('') }
  }
  const decideQuick = async (s, decision) => {
    if (busy) return
    setBusy('rv:' + s.id)
    try {
      await post(`/api/shots/${encodeURIComponent(s.id)}/review/decision`, { decision })
      toast(decision === 'accepted' ? '已通过本段审核' : '已恢复为待审核')
      if (reload) await reload()
    } catch (e) { toast('操作失败：' + (e.message || e)) }
    finally { setBusy('') }
  }
  const openSeg = (s) => {
    try { if (s.segment_id) localStorage.setItem('aistudio_dd_seg', s.segment_id) } catch (e) {}
    setTab('director')
  }
  const openReview = (s, rework = false) => {
    const i = myShots.findIndex(x => x.id === s.id)
    setRev({ idx: i >= 0 ? i : 0, rework: !!rework })
  }
  const preflight = (rows, onlyAccepted) => {
    const inc = [], skipNoChosen = [], skipNotAccepted = [], risk = []
    rows.forEach(({ s, m }) => {
      const tt = s.title || ('片段 ' + (s.idx || ''))
      if (!m.chosen) { skipNoChosen.push(tt); return }
      if (onlyAccepted && (m.p.review || 'pending') !== 'accepted') { skipNotAccepted.push(tt); return }
      inc.push(tt)
      if (m.vs) risk.push(tt + '（成片需更新）')
      else if (m.ar) risk.push(tt + '（档案待复核）')
      else if (m.ps) risk.push(tt + '（提示词待更新）')
    })
    return { included: inc, skipNoChosen, skipNotAccepted, risk }
  }
  const pfRows = dfilter === 'all' ? baseRows : shownRows
  const pfConcat = preflight(pfRows, true)
  const pfMix = preflight(pfRows, false)
  const dfilterLabel = ({ all: '全部', stale: '提示词待更新', video: '成片需更新', archive: '档案待复核' })[dfilter] || dfilter
  /* 当前筛选范围：筛选非「全部」时实际串接 / 混音只处理筛选出的段（传 shot_ids 给后端；空范围不提交） */
  const scopeShotIds = dfilter === 'all' ? null : pfRows.map(({ s }) => s.id)
  const scopeEmpty = !!scopeShotIds && !scopeShotIds.length
  const scopeNote = scopeShotIds ? `按当前筛选「${dfilterLabel}」仅 ${scopeShotIds.length} 段` : ''
  /* 定位到交付列表里的某段（从确认清单点击行触发）：滚动到可见并高亮；含⚠ 风险段同时在交付行显示风险详情 */
  const locateShot = (id) => {
    if (!id) return
    const row = baseRows.find(r => r.s && r.s.id === id)
    let note = ''
    if (row) {
      const m = row.m
      const parts = []
      if (m.vs) parts.push('成片需更新：' + m.vs)
      else if (m.ps) parts.push('提示词待更新：' + m.ps)
      if (m.ar) parts.push('故事档案已变更：建议先复核提示词 / 成片')
      note = parts.join('；')
    }
    setFocusId(id); setFocusNote(note)
    if (focusTimer.current) clearTimeout(focusTimer.current)
    focusTimer.current = setTimeout(() => { setFocusId(''); setFocusNote('') }, note ? 5200 : 2800)
    setTimeout(() => {
      try {
        const el = document.getElementById('deliver-row-' + id)
        if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'center' })
      } catch (e) {}
    }, 80)
  }
  /* 确认前可折叠的选中段清单（按当前范围 + 模式：串接仅已通过 / 混音不要求通过） */
  const segTxt = (s, i) => `${pad2((s && s.idx) || (i + 1))} ${(s && s.title) || '未命名'}`
  const rvTxt = (rv) => rv === 'accepted' ? '已通过' : rv === 'rework' ? '需返工' : '待审核'
  const riskOf = (m) => m.vs ? '成片需更新' : m.ar ? '档案待复核' : m.ps ? '提示词待更新' : ''
  const listDetails = (onlyAccepted, modeLabel) => {
    const lines = [], items = []
    let inc = 0, sk = 0
    pfRows.forEach(({ s, i, m }) => {
      const name = segTxt(s, i)
      const rv = m.p.review || 'pending'
      if (!m.chosen) {
        const txt = `[跳过] ${name} · 未采用成片`
        lines.push(txt); items.push({ id: s.id, kind: 'skip', text: txt }); sk += 1; return
      }
      if (onlyAccepted && rv !== 'accepted') {
        const txt = `[跳过] ${name} · 未通过审核（${rvTxt(rv)}）`
        lines.push(txt); items.push({ id: s.id, kind: 'skip', text: txt }); sk += 1; return
      }
      const risk = riskOf(m)
      inc += 1
      const txt = `[${risk ? '含⚠' : '包含'}] ${name} · ${rvTxt(rv)}${risk ? ' · ⚠ ' + risk : ''} · ${s.duration || '—'}s`
      lines.push(txt); items.push({ id: s.id, kind: risk ? 'warn' : 'ok', text: txt })
    })
    return {
      summary: `${modeLabel}选中段清单（${scopeShotIds ? '当前筛选「' + dfilterLabel + '」' : '整集'}：包含 ${inc} 段${sk ? ` / 跳过 ${sk} 段` : ''}）`,
      lines, items,
      onPick: (it) => { if (it && it.id) locateShot(it.id) },
    }
  }
  const doConcat = async (onlyAccepted) => {
    if (!cur || !cur.id) return
    if (busy) return
    if (scopeEmpty) { toast('当前筛选没有可处理的段：请切换筛选或点「全部」'); return }
    const pf = preflight(pfRows, onlyAccepted)
    const bits = []
    if (pf.skipNoChosen.length) bits.push(`未采用成片跳过 ${pf.skipNoChosen.length} 段（${pf.skipNoChosen.slice(0, 4).join('、')}${pf.skipNoChosen.length > 4 ? '…' : ''}）`)
    if (pf.skipNotAccepted.length) bits.push(`未通过审核跳过 ${pf.skipNotAccepted.length} 段（${pf.skipNotAccepted.slice(0, 4).join('、')}${pf.skipNotAccepted.length > 4 ? '…' : ''}）`)
    if (pf.risk.length) bits.push(`⚠ 待更新 ${pf.risk.length} 段（仍会用现有成片，建议先重出片）：${pf.risk.slice(0, 4).join('、')}${pf.risk.length > 4 ? '…' : ''}`)
    const ok = await uiConfirm(`串接${onlyAccepted ? '（仅已通过段）' : '（全部已采用）'}${scopeShotIds ? ' · ' + scopeNote + '（其余段不参与）' : '本集'}：将包含 ${pf.included.length} 段${pf.included.length ? '（' + pf.included.slice(0, 4).join('、') + (pf.included.length > 4 ? '…' : '') + '）' : ''}。${bits.length ? '\n预检：' + bits.join('；') : ''}`, '开始串接', '取消', listDetails(onlyAccepted, '串接'))
    if (!ok) return
    setBusy('concat')
    try {
      const body = { only_accepted: onlyAccepted }
      if (scopeShotIds) body.shot_ids = scopeShotIds
      const r = await post(`/api/scripts/${encodeURIComponent(cur.id)}/deliver/concat`, body)
      toast(`已提交串接任务：${r.count} 段${scopeShotIds ? '（按当前筛选）' : ''}${r.skipped ? `（跳过 ${r.skipped} 段）` : ''}，到「任务中心」看进度，完成后成片会出现在项目素材里`)
    } catch (e) { toast(e.message || '串接失败') }
    finally { setBusy('') }
  }
  const doMix = async () => {
    if (!cur || !cur.id) return
    if (busy) return
    if (scopeEmpty) { toast('当前筛选没有可处理的段：请切换筛选或点「全部」'); return }
    const pf = preflight(pfRows, false)
    const bits = []
    if (pf.skipNoChosen.length) bits.push(`未采用成片跳过 ${pf.skipNoChosen.length} 段（${pf.skipNoChosen.slice(0, 4).join('、')}${pf.skipNoChosen.length > 4 ? '…' : ''}）`)
    if (pf.risk.length) bits.push(`⚠ 待更新 ${pf.risk.length} 段（仍会用现有成片，建议先重出片）：${pf.risk.slice(0, 4).join('、')}${pf.risk.length > 4 ? '…' : ''}`)
    const ok = await uiConfirm(`混音导出${scopeShotIds ? ' · ' + scopeNote + '（其余段不参与）' : ''}：将包含 ${pf.included.length} 段${pf.included.length ? '（' + pf.included.slice(0, 4).join('、') + (pf.included.length > 4 ? '…' : '') + '）' : ''}。${bits.length ? '\n预检：' + bits.join('；') : ''}`, '开始混音导出', '取消', listDetails(false, '混音'))
    if (!ok) return
    setBusy('mix')
    try {
      const body = { embed_subtitles: true }
      if (scopeShotIds) body.shot_ids = scopeShotIds
      const r = await post(`/api/scripts/${encodeURIComponent(cur.id)}/post/mix`, body)
      toast(`已提交混音导出：${r.count} 段${scopeShotIds ? '（按当前筛选）' : ''}${r.skipped ? `（跳过 ${r.skipped} 段）` : ''}${r.voices ? ` · 配音 ${r.voices} 句` : ''}，到「任务中心」看进度，完成后成片会出现在项目素材`)
    } catch (e) { toast(e.message || '混音提交失败') }
    finally { setBusy('') }
  }
  const exportSub = async (fmt) => {
    if (!cur || !cur.id) return
    try {
      const r = await get(`/api/scripts/${encodeURIComponent(cur.id)}/post/srt?format=${fmt}`)
      if (r && r.count > 0 && r.text) {
        const blob = new Blob([r.text], { type: 'text/plain;charset=utf-8' })
        const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = `${(cur && cur.title) || '本集'}-字幕.${r.ext || fmt}`; a.click()
        setTimeout(() => URL.revokeObjectURL(url), 800)
        toast(`已按后期字幕设置导出 ${fmt.toUpperCase()}（${r.count} 条，总时长 ${r.duration}s${fmt === 'ass' ? '，带字幕样式' : ''}）`)
        return
      }
      if (r && r.count === 0) { toast('所有段都设为不加字幕，或本集没有可出声的台词；可到「后期工作台」调整字幕设置'); return }
    } catch (e) { toast('导出字幕失败：' + (e.message || e)) }
  }
  const exportSrt = async () => {
    if (!cur || !cur.id) return
    try {
      const r = await get(`/api/scripts/${encodeURIComponent(cur.id)}/post/srt`)
      if (r && r.count > 0 && r.srt) {
        const blob = new Blob([r.srt], { type: 'text/plain;charset=utf-8' })
        const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = `${(cur && cur.title) || '本集'}-字幕.srt`; a.click()
        setTimeout(() => URL.revokeObjectURL(url), 800)
        toast(`已按后期设置导出字幕 SRT（${r.count} 条，总时长 ${r.duration}s）`)
        return
      }
      if (r && r.count === 0) { toast('所有段都设为不加字幕，或本集没有可出声的台词；可到「后期工作台」调整字幕设置'); return }
    } catch (e) { /* 回退到旧估算逻辑 */ }
    const fmt = (t) => {
      const ms = Math.max(0, Math.round(t * 1000))
      const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), s = Math.floor((ms % 60000) / 1000), x = ms % 1000
      return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(x).padStart(3, '0')}`
    }
    let t = 0, idx = 0; const lines = []
    myShots.forEach(s => {
      const dur = Number(String(s.duration || '').replace(/[^\d.]/g, '')) || 5
      const dlg = String(s.dialogue || '').trim()
      if (dlg) { idx += 1; lines.push(String(idx), `${fmt(t)} --> ${fmt(t + dur)}`, dlg, '') }
      t += dur
    })
    if (!lines.length) return toast('本集分镜还没有台词，无法导出字幕')
    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = `${(cur && cur.title) || '本集'}-字幕.srt`; a.click()
    setTimeout(() => URL.revokeObjectURL(url), 800)
    toast(`已导出字幕 SRT（${idx} 条对白，时间轴按分镜时长估算）`)
  }
  const exportLedger = (kind) => {
    const data = myShots.map((s, i) => {
      const p = P(s)
      return {
        idx: s.idx || i + 1, title: s.title || '', duration: s.duration || '', review: p.review || 'pending',
        new_version_pending: isNewPending(p), rework_reason: p.reworkReason || '',
        review_notes: Array.isArray(p.reviewNotes) ? p.reviewNotes : [],
        locked: !!s.prompt_locked, prompt_stale: s.prompt_stale || '', video_stale: s.video_stale || '',
        chosenTakeId: p.chosenTakeId || '', reviewedTakeId: p.reviewedTakeId || '', status: s.status || '', prompt_chars: String(s.prompt || '').length,
      }
    })
    const payload = { project: pid || '', script: (cur && cur.title) || '', exported_at: new Date().toISOString(), stats, shots: data }
    const text = kind === 'json' ? JSON.stringify(payload, null, 2) : [
      `${(cur && cur.title) || '本集'} · 交付台账`, `导出时间：${new Date().toLocaleString()}`,
      `段落 ${stats.total} · 已通过 ${stats.accepted} · 待审核 ${stats.pending} · 需返工 ${stats.rework} · 新版待复核 ${stats.newPending} · 已采用成片 ${stats.chosen}`, '',
      ...myShots.map((s, i) => {
        const p = P(s); const rv = p.review === 'accepted' ? '已通过' : p.review === 'rework' ? '需返工' : '待审核'
        const notes = Array.isArray(p.reviewNotes) ? p.reviewNotes : []
        const tail = [
          p.chosenTakeId ? '已采用成片' : '未采用成片',
          isNewPending(p) ? '新版待复核' : '',
          notes.length ? `问题标注 ${notes.length} 条` : '',
          p.reworkReason ? `返工原因：${p.reworkReason}` : '',
          s.prompt_stale ? '提示词待更新' : '', s.video_stale ? '视频需更新' : '',
        ].filter(Boolean).join(' · ')
        const noteLines = notes.map(n => `    · [${n.kind === 'visual' ? '画面' : n.kind === 'subtitle' ? '字幕' : '声音'}] ${String(n.at || 0).toFixed(1)}s ${n.text}`)
        return [`【${String(s.idx || i + 1).padStart(2, '0')}】${s.title || ''} · ${s.duration || '—'}s · ${rv} · ${tail}`, ...noteLines].join('\n')
      }),
    ].join('\n')
    const blob = new Blob([text], { type: kind === 'json' ? 'application/json;charset=utf-8' : 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = `${(cur && cur.title) || '本集'}-交付台账.${kind === 'json' ? 'json' : 'txt'}`; a.click()
    setTimeout(() => URL.revokeObjectURL(url), 800)
    toast('已导出交付台账')
  }
  return (
    <div className="scr-tabpane">
      <div className="scr-tabhead"><b>交付</b>
        <div className="scr-quick">
          <button className="sbx-btn primary" disabled={busy === 'concat' || !myShots.length || scopeEmpty} onClick={() => doConcat(true)} title="按段顺序把已通过审核且已采用成片的视频串接成一个 MP4（当前筛选非「全部」时只串接筛选出的段，其余段不参与）">{busy === 'concat' ? '提交中…' : (scopeShotIds ? `串接筛选段（仅已通过 · ${pfRows.length} 段）` : '串接本集（仅已通过段）')}</button>
          <button className="sbx-btn primary" disabled={busy === 'mix' || !myShots.length || scopeEmpty} onClick={doMix} title="把采纳成片 + 逐句配音 + 配乐 + 环境音混成一个 MP4（内嵌可开关的软字幕轨；当前筛选非「全部」时只混音筛选出的段）">{busy === 'mix' ? '提交中…' : (scopeShotIds ? `混音导出筛选段（${pfRows.length} 段）` : '混音导出（配音/配乐/环境音）')}</button>
          <button className="sbx-btn" disabled={busy === 'concat' || !myShots.length || scopeEmpty} onClick={() => doConcat(false)} title="不要求审核通过，只要有已采用成片就串接；筛选非「全部」时只串接筛选出的段">{scopeShotIds ? `串接筛选段（全部已采用 · ${pfRows.length} 段）` : '串接本集（全部已采用）'}</button>
          <button className="sbx-btn" onClick={() => setDcOpen(true)} title="交付中心：交付体检 / 开工门禁（G1–G7）/ 时间线 / 剪辑工程导出（EDL、FCPXML、Premiere XML、剪映草稿）">交付中心 · 剪辑导出</button>
          <button className="sbx-btn" onClick={exportSrt} title="按分镜台词与分镜时长估算时间轴，导出 SRT 字幕">导出字幕 SRT</button>
  <button className="sbx-btn" onClick={() => exportSub('ass')} title="按后期工作台保存的字幕样式（字体 / 字号 / 颜色 / 描边 / 位置）导出 ASS 字幕">导出字幕 ASS</button>
  <button className="sbx-btn" onClick={() => exportSub('vtt')} title="导出网页字幕 VTT">导出字幕 VTT</button>
          <button className="sbx-btn" onClick={() => exportLedger('txt')}>导出台账 TXT</button>
          <button className="sbx-btn" onClick={() => exportLedger('json')}>导出台账 JSON</button>
          <button className="sbx-btn" disabled={!myShots.length} onClick={exportShots}>导出分镜 TXT</button>
          <button className="sbx-btn" onClick={() => setTab('director')}>去导演台</button>
          <button className="sbx-btn" disabled={!myShots.length} onClick={() => setSel(allSel ? [] : myShots.map(s => s.id))}>{allSel ? '取消全选' : '全选'}</button>
          <button className="sbx-btn primary" disabled={!sel.length || !!busy} onClick={() => batchSet('accepted')} title="批量通过审核：没有采用成片的段会自动跳过">批量通过{sel.length ? `（${sel.length}）` : ''}</button>
          <button className="sbx-btn danger" disabled={!sel.length || !!busy} onClick={() => batchSet('rework')}>批量退回返工{sel.length ? `（${sel.length}）` : ''}</button>
          <button className="sbx-btn" disabled={!sel.length || !!busy} onClick={() => batchSet('pending')}>批量恢复待审核</button>
        </div>
      </div>
      <div className="scr-deliver-stats">
        <span className="scr-dstat">段落 <b>{stats.total}</b></span>
        <span className="scr-dstat ok">已通过 <b>{stats.accepted}</b></span>
        <span className="scr-dstat warn">待审核 <b>{stats.pending}</b></span>
        <span className="scr-dstat bad">需返工 <b>{stats.rework}</b></span>
        {stats.newPending ? <span className="scr-dstat bad" title="审核通过之后采用成片又换了新版本，需要复看核对">新版待复核 <b>{stats.newPending}</b></span> : null}
        {stats.promptStale ? <span className="scr-dstat warn" title="提示词待更新：需在导演台重新生成提示词">提示词待更新 <b>{stats.promptStale}</b></span> : null}
        {stats.videoStale ? <span className="scr-dstat warn" title="成片需更新：提示词或故事档案已变更，需重新出片">成片需更新 <b>{stats.videoStale}</b></span> : null}
        {stats.archiveReview ? <span className="scr-dstat warn" title="故事档案已变更，提示词/成片需复核">档案待复核 <b>{stats.archiveReview}</b></span> : null}
        <span className="scr-dstat">已采用成片 <b>{stats.chosen}</b></span>
      </div>
      <div className="scr-dfilterbar">
        {[['all', '全部'], ['stale', '提示词待更新'], ['video', '成片需更新'], ['archive', '档案待复核']].map(([k, lb]) => (
          <button key={k} className={'scr-dfilter' + (dfilter === k ? ' on' : '')} onClick={() => setDfilter(k)}>
            {lb}{k === 'stale' ? ' ' + stats.promptStale : k === 'video' ? ' ' + stats.videoStale : k === 'archive' ? ' ' + stats.archiveReview : ''}
          </button>
        ))}
        <span className="scr-dfilter-info">显示 {shownRows.length} / {myShots.length}</span>
        <span className="scr-dfilter-grow" />
        <button className="sbx-btn" disabled={!!regenBusy || !regenTargets.length} onClick={regenStale}
          title="对当前筛选里「成片需更新」且有提示词的段提交重新出片（保留原采用版本；一次最多 12 段）">
          {regenBusy ? '提交中…' : `批量重新出片${regenTargets.length ? '（' + regenTargets.length + '）' : ''}`}
        </button>
      </div>
      <div className={'scr-preflight' + ((pfMix.risk.length || pfConcat.skipNotAccepted.length || pfMix.skipNoChosen.length) ? ' warn' : '')}>
        <b>串接 / 混音预检</b>
        <span className="scr-pf-scope">{dfilter === 'all' ? '全集合计' : `按当前筛选「${dfilterLabel}」${shownRows.length} 段`}</span>
        <span>串接（仅已通过）：含 {pfConcat.included.length} 段 · 跳过 未采用 {pfConcat.skipNoChosen.length} / 未通过 {pfConcat.skipNotAccepted.length}</span>
        <span>混音：含 {pfMix.included.length} 段 · 跳过 未采用 {pfMix.skipNoChosen.length}</span>
        {pfMix.risk.length ? <span className="scr-pf-risk">⚠ 待更新仍可用旧片 {pfMix.risk.length} 段：{pfMix.risk.slice(0, 5).join('、')}{pfMix.risk.length > 5 ? '…' : ''}</span> : null}
        {(pfConcat.skipNotAccepted.length || pfMix.skipNoChosen.length) ? (
          <span className="scr-pf-skip">
            {pfMix.skipNoChosen.length ? '未采用成片：' + pfMix.skipNoChosen.slice(0, 5).join('、') + (pfMix.skipNoChosen.length > 5 ? '…' : '') + '　' : ''}
            {pfConcat.skipNotAccepted.length ? '未通过审核：' + pfConcat.skipNotAccepted.slice(0, 5).join('、') + (pfConcat.skipNotAccepted.length > 5 ? '…' : '') : ''}
          </span>
        ) : null}
        {dfilter !== 'all' ? <span className="scr-pf-note">实际串接 / 混音只处理当前筛选出的 {pfRows.length} 段（按整集顺序，其余段不参与）；点筛选「全部」恢复整集</span> : null}
        {pfRows.length ? (
          <details className="scr-pf-details" open={pfOpen} onToggle={e => setPfOpen(e.currentTarget.open)}>
            <summary>查看当前范围段清单（{pfRows.length} 段：混音含 {pfMix.included.length} / 串接仅已通过含 {pfConcat.included.length}）</summary>
            {pfOpen ? (
            <div className="scr-pf-details-body">
              {pfRows.map(({ s, i, m }) => {
                const rv = m.p.review || 'pending'
                const risk = riskOf(m)
                let tag, cls
                if (!m.chosen) { tag = '跳过 · 未采用'; cls = 'skip' }
                else if (rv !== 'accepted') { tag = '混音含 · 串接跳过'; cls = 'warn' }
                else { tag = '包含'; cls = 'ok' }
                return (
                  <div className={'scr-pf-row ' + cls} key={s.id}>
                    <PfThumb s={s} assets={assets} />
                    <span className="scr-pf-tag">{tag}</span>
                    <span className="scr-pf-name">{segTxt(s, i)}</span>
                    <span className="scr-pf-meta">{rvTxt(rv)} · {m.chosen ? '已采用成片' : '未采用成片'}{risk ? ` · ⚠ ${risk}` : ''} · {s.duration || '—'}s</span>
                  </div>
                )
              })}
            </div>
            ) : null}
          </details>
        ) : null}
      </div>
      <div className="scr-deliver-list">
        {shownRows.map(({ s, i, m }) => {
          const p = m.p; const rv = p.review || 'pending'; const chosen = m.chosen
          const np = isNewPending(p)
          const notes = Array.isArray(p.reviewNotes) ? p.reviewNotes : []
          return (
            <div key={s.id} id={'deliver-row-' + s.id} className={'scr-deliver-row' + (focusId === s.id ? ' focus' : '')}>
              <div className="scr-deliver-th"><DeliverShot s={s} pad2={pad2} assets={assets} /></div>
              <div className="scr-deliver-info">
                <div className="scr-deliver-t"><b>片段 {pad2(s.idx || i + 1)}</b> {s.title || ''}</div>
                <div className="scr-deliver-tags">
                  <span className={'scr-dtag ' + (rv === 'accepted' ? 'ok' : rv === 'rework' ? 'bad' : 'warn')}>{rv === 'accepted' ? '已通过' : rv === 'rework' ? '需返工' : '待审核'}</span>
                  <span className={'scr-dtag ' + (chosen ? 'ok' : '')}>{chosen ? '已采用成片' : '未采用成片'}</span>
                  {np ? <span className="scr-dtag bad" title="审核通过后采用成片已换新版，需复看核对">新版待复核</span> : null}
                  {notes.length ? <span className="scr-dtag warn" title="本段问题标注数">{`问题 ${notes.length}`}</span> : null}
                  {s.prompt_stale ? <span className="scr-dtag warn" title={s.prompt_stale}>提示词待更新</span> : null}
                  {m.vs ? <span className="scr-dtag warn" title={m.vs}>视频需更新</span> : null}
                  {m.ar ? <span className="scr-dtag warn" title="故事档案已变更，需复核提示词 / 成片">档案待复核</span> : null}
                </div>
                {focusId === s.id && focusNote ? (
                  <div className="scr-deliver-focus-note">
                    <div className="scr-dfn-text">⚠ 定位段风险：{focusNote}</div>
                    <div className="scr-dfn-ops">
                      <button className="sbx-btn" onClick={() => openSeg(s)} title="打开该段到导演台（可调整提示词 / 素材 / 参数）">去导演台</button>
                      <button className="sbx-btn" onClick={() => setPEdit(s.id)} title="右侧抽屉查看 / 编辑本段提示词（无需跳转导演台；锁稿段只读）">查看/编辑提示词</button>
                      {s.prompt_locked ? <span className="scr-dfn-lock" title="提示词已锁定，需先到导演台解除锁定才能重新生成">提示词已锁稿</span> : (
                        <button className="sbx-btn" disabled={!!busy || !!regenBusy || s.status === 'generating'} onClick={() => regenPromptOne(s)} title="让写作模型为本段重新生成英文镜头提示词并保存（覆盖当前提示词，需写作模型）">{regenBusy === 'p:' + s.id ? '生成中…' : '重新生成提示词'}</button>
                      )}
                      <button className="sbx-btn primary" disabled={!!busy || !!regenBusy || !String(s.prompt || '').trim() || s.status === 'generating'} onClick={() => regenOne(s)} title={String(s.prompt || '').trim() ? '重新出片：提交视频生成（保留原采用版本）' : '该段还没有提示词，先重新生成提示词'}>{regenBusy === 'v:' + s.id ? '提交中…' : '重新出片'}</button>
                    </div>
                  </div>
                ) : null}
                {rv === 'rework' && p.reworkReason ? <div className="scr-deliver-reason" title={p.reworkReason}>返工原因：{p.reworkReason}</div> : null}
              </div>
              <div className="scr-deliver-ops">
                <label className="scr-dchk" title="选中本段用于批量审核"><input type="checkbox" checked={selSet.has(s.id)} onChange={() => toggleSel(s.id)} /><span>选</span></label>
                <button className={'sbx-btn' + (np ? ' primary' : '')} onClick={() => openReview(s, false)} title="打开审片：播放成片、逐秒记问题、对白核对、通过/返工">{np ? '复看新版' : '审片'}</button>
                <button className="sbx-btn" onClick={() => openSeg(s)} title="打开该段到导演台">打开该段</button>
                <button className="sbx-btn" onClick={() => setPEdit(s.id)} title="查看 / 编辑本段提示词（右侧抽屉，不跳转导演台）">提示词</button>
                {rv !== 'accepted' && chosen ? <button className="sbx-btn primary" disabled={busy === 'rv:' + s.id} onClick={() => decideQuick(s, 'accepted')} title="有成片后通过审核">通过</button> : null}
                {rv === 'accepted' ? <button className="sbx-btn" disabled={busy === 'rv:' + s.id} onClick={() => decideQuick(s, 'pending')}>撤回通过</button> : null}
                {rv !== 'rework' ? <button className="sbx-btn danger" disabled={busy === 'rv:' + s.id} onClick={() => openReview(s, true)} title="打开审片并写下要改的问题，退回返工">需返工</button> : <button className="sbx-btn" disabled={busy === 'rv:' + s.id} onClick={() => decideQuick(s, 'pending')}>取消返工</button>}
              </div>
            </div>
          )
        })}
      </div>
      {rev && (
        <ReviewPanel shots={myShots} startIndex={rev.idx} startRework={rev.rework} pid={pid} pad2={pad2}
          onClose={() => setRev(null)} onChanged={() => { if (reload) reload() }} />
      )}
      {pEdit ? (() => {
        const pe = (baseRows.find(r => r.s && r.s.id === pEdit) || {}).s || null
        if (!pe) return null
        return <PromptEditDrawer key={pe.id} shot={pe} pad2={pad2} onClose={() => setPEdit('')} onSaved={async () => { if (reload) await reload() }} />
      })() : null}
      <DeliveryCenter pid={pid} scriptId={(cur && cur.id) || ''} open={dcOpen} onClose={() => setDcOpen(false)} onChanged={() => { if (reload) reload() }} />
    </div>
  )
}

export default function ScriptsTabContent(P) {
  const { askRemove, assets, busy, chars, content, cur, doneShots, exportShots, fileRef, flowSteps, hasCanvas, loadProjectData, msg, myShots, pad2, pid, plan, save, setContent, setMsg, setTab, setTitle, tab, title, toCanvas, toCvBusy, toStoryboard, uploading, list, open, create, createNext, askResplit, resplitting, needContent, project, now,
    segments, linkMap, linkConfirmed, linkConfirmedByScript, linkBusy, linkTip, cycleLink, autoLinks, setAllLinks, confirmLinks, refreshLinks, openScriptHistory } = P

  const [shotsOpen, setShotsOpen] = useState(false)
  useEffect(() => { setShotsOpen(false) }, [cur && cur.id])

  /* 步骤完成度（用于逐级门控）：创作方案已保存 / 故事档案有内容 / 项目分工已派单 / 后期已做设置 */
  const [stepInfo, setStepInfo] = useState({ planSaved: false, bibleDone: false, teamDone: false, postDone: false })
  useEffect(() => {
    let alive = true
    const loadStepInfo = async () => {
      if (!pid) return
      const out = { planSaved: false, bibleDone: false, teamDone: false, postDone: false }
      try {
        const pl = await get(`/api/projects/${encodeURIComponent(pid)}/plan`)
        const INTERNAL = ['version', 'versions', 'epOverrides', 'skillSettings', 'epSkillSettings']
        out.planSaved = !!(pl && typeof pl === 'object' && Object.keys(pl).some(k => !INTERNAL.includes(k) && pl[k] !== '' && pl[k] !== null && pl[k] !== undefined))
      } catch (e) {}
      try {
        const b = await get(`/api/projects/${encodeURIComponent(pid)}/bible`)
        const bb = (b && b.bible) || {}
        out.bibleDone = ['people', 'relations', 'worldRules', 'locations', 'props', 'threads', 'knows', 'events'].some(k => Array.isArray(bb[k]) && bb[k].length > 0)
      } catch (e) {}
      try {
        const t = await get(`/api/projects/${encodeURIComponent(pid)}/team`)
        const tasks = (t && t.tasks) || []
        out.teamDone = tasks.length > 0
      } catch (e) {}
      try {
        if (cur && cur.id) {
          const pv = await get(`/api/scripts/${encodeURIComponent(cur.id)}/post`)
          const sh = (pv && pv.shots) || []
          out.postDone = sh.some(s => (Number(s.voiced_count) || 0) > 0 || s.music_on || s.ambience_on || (s.subtitle_mode && s.subtitle_mode !== 'auto'))
        }
      } catch (e) {}
      if (alive) setStepInfo(out)
    }
    loadStepInfo()
    return () => { alive = false }
  }, [pid, tab, cur && cur.id])

  /* 当前集数：按剧本在列表中的顺序（第 N 集），不手改；新建/空剧本只有一条时自然为第 1 集 */
  const epIdx = (list || []).findIndex(x => x && cur && x.id === cur.id)
  const epNo = epIdx >= 0 ? epIdx + 1 : 1

  /* ---------- 步骤门控 ---------- */
  const hasScript = !!(cur && String(content || '').trim())
  const curSegments = (segments || []).filter(s => cur && s.script_id === cur.id).sort((a, b) => (a.idx || 0) - (b.idx || 0))
  const hasSegments = curSegments.length > 0
  const curSeams = curSegments.slice(1)
  const seamDone = hasSegments && (curSeams.length === 0 || !!linkConfirmed)
  const hasShots = !!(cur && myShots.length > 0)
  const gate = (need, jumpKey, jumpName, tip) => (
    <div className="scr-gate">
      <div className="scr-gate-ic">⚑</div>
      <div className="scr-gate-t">请先完成「{need}」</div>
      <div className="scr-gate-d">{tip || `完成「${need}」后才能进入后面步骤`}</div>
      <button className="sbx-btn primary" onClick={() => setTab(jumpKey)}>点击跳转到「{jumpName}」 →</button>
    </div>
  )

  /* ---------- 逐级门控：每个页签需先完成上一步，否则显示提示 ---------- */
  const assetsAck = (() => { try { return localStorage.getItem('aistudio_step_assets_ack_' + pid) === '1' } catch (e) { return false } })()
  const assetsDone = (assets || []).length > 0 || assetsAck
  const promptsDone = myShots.length > 0 && myShots.every(s => String(s.prompt || '').trim())
  const stepChecks = {
    script: { ok: hasScript, need: '上传 / 编写剧本', key: 'script', name: '剧本', tip: '到「剧本」页上传、新建或编写本集剧本内容' },
    plan: { ok: !!stepInfo.planSaved, need: '创作方案', key: 'plan', name: '创作方案', tip: '到「创作方案」修改任意一项（自动保存）或点「存为新版本」' },
    bible: { ok: !!stepInfo.bibleDone, need: '故事档案', key: 'bible', name: '故事档案', tip: '到「故事档案」添加内容，可点「快速扫描」自动识别人物' },
    seg: { ok: hasSegments, need: '一键解析剧本（生成段落）', key: 'overview', name: '概览', tip: '在「概览」或「剧本」里点「一键解析剧本」' },
    seam: { ok: seamDone, need: '镜头衔接（确认衔接）', key: 'links', name: '镜头衔接', tip: '到「镜头衔接」确认本集各段衔接方式' },
    shots: { ok: hasShots, need: '生成分镜', key: 'overview', name: '概览', tip: '一键解析剧本后会自动生成分镜' },
    assets: { ok: assetsDone, need: '素材', key: 'assets', name: '素材', tip: '到「素材」提取/添加素材，或点「进入导演台按段生成 →」标记完成' },
    prompts: { ok: promptsDone, need: '导演台（生成提示词）', key: 'director', name: '导演台', tip: '到「导演台」为本集全部分镜生成或填写提示词' },
    team: { ok: !!stepInfo.teamDone, need: '项目分工', key: 'team', name: '项目分工', tip: '到「项目分工」创建并派单至少一个任务' },
    post: { ok: !!stepInfo.postDone, need: '后期工作台', key: 'post', name: '后期工作台', tip: '到「后期工作台」完成字幕/配音/配乐/混音任一设置并保存' },
  }
  const gateChain = (keys) => {
    for (const k of keys) {
      const g = stepChecks[k]
      if (g && !g.ok) return gate(g.need, g.key, g.name, g.tip)
    }
    return null
  }

  /* 本集分镜列表（原「生成分镜」页签，已并入剧本页折叠区） */
  const renderShotList = () => (
    <div className="scr-shot-list">
      {myShots.map(s => (
        <div className="scr-shot" key={s.id}>
          <div className="scr-shot-h"><b>片段 {pad2(s.idx)}</b><span>{s.shot_size || '—'}</span><span>{s.duration || '—'}</span><span className={'scr-st ' + s.status}>{s.status === 'done' ? '已出画面' : s.status === 'generating' ? '生成中' : s.status === 'failed' ? '失败' : '待生成'}</span></div>
          <div className="scr-shot-title">{s.title || '未命名镜头'}</div>
          {s.scene && <div className="scr-shot-row"><i>场景</i>{s.scene}</div>}
          {s.description && <div className="scr-shot-row"><i>画面</i>{s.description}</div>}
          {s.dialogue && <div className="scr-shot-row"><i>台词</i>{s.dialogue}</div>}
          {s.camera && <div className="scr-shot-row"><i>运镜</i>{s.camera}</div>}
        </div>
      ))}
    </div>
  )

  const renderTab = () => {
    if (tab === 'overview') {
      return (
        <div className="scr-tabpane">
          <div className="scr-flow">
            {flowSteps.map((s, i) => (
              <div key={s.k} className={'scr-step' + (s.ok ? ' ok' : '') + (s.cur ? ' cur' : '')}>
                <span className="scr-step-no">{s.ok ? '✓' : i + 1}</span>
                <span>{s.t}</span>
              </div>
            ))}
          </div>
          {list.length > 0 && (
            <div className="scr-epseams" title="各集镜头衔接确认状态（点击切换当前集）">
              <span className="scr-epseams-lb">分集衔接</span>
              {list.map((sc, i) => {
                const n = (segments || []).filter(g => g.script_id === sc.id).length
                const ok = !!(linkConfirmedByScript && linkConfirmedByScript[sc.id])
                const st = n > 1 ? (ok ? ' ok' : ' pend') : (n === 1 ? ' solo' : ' idle')
                const lb = n > 1 ? (ok ? '✓ 已确认' : '待确认') : (n === 1 ? '无需衔接' : '未分段')
                return (
                  <button key={sc.id} type="button" className={'scr-epseam' + st + (cur && cur.id === sc.id ? ' cur' : '')} onClick={() => { if (open && (!cur || sc.id !== cur.id)) open(sc) }} title={'第' + (i + 1) + '集 · ' + (sc.title || '') + ' · ' + (n ? n + ' 段' : '未分段') + ' · ' + lb + '（点击切换当前集）'}>
                    <b>第{i + 1}集</b><em>{n ? n + ' 段' : '未分段'}</em><i>{lb}</i>
                  </button>
                )
              })}
            </div>
          )}
          <div className="scr-stat-grid">
            <div className="scr-stat"><b>{chars}</b><span>剧本字数</span></div>
            <div className="scr-stat"><b>{myShots.length}</b><span>分镜镜头</span></div>
            <div className="scr-stat"><b>{doneShots}/{myShots.length}</b><span>已出成片</span></div>
            <div className="scr-stat"><b>{assets.length}</b><span>项目素材</span></div>
          </div>
          <AutoBoard curSegments={curSegments} myShots={myShots} assets={assets} setTab={setTab} pad2={pad2} cur={cur} reload={loadProjectData} />
          <div className="scr-quick">
            <button className="sbx-btn" onClick={() => setTab('script')}>编辑剧本</button>
            <button className="sbx-btn" onClick={() => create && create()}>＋ 新建剧本</button>
            <button className="sbx-btn" onClick={() => fileRef.current && fileRef.current.click()} disabled={uploading}>⤒ 上传新剧本</button>
            <button className="sbx-btn primary" onClick={toStoryboard} disabled={busy || !content.trim()}>{busy ? '解析中…' : (curSegments.length ? '重新解析剧本 →' : '一键解析剧本 →')}</button>
            {curSegments.length > 0 && <button className="sbx-btn" onClick={() => setTab('links')}>镜头衔接 →</button>}
            {seamDone && <button className="sbx-btn" onClick={() => setTab('director')}>进入导演台 →</button>}
            {curSegments.length > 0 && <SegmentArchives cur={cur} pid={pid} reload={loadProjectData} />}
          </div>
        </div>
      )
    }
    if (tab === 'script') {
      if (!cur) return (
        <div className="scr-empty scr-empty-upload">
          <div className="scr-empty-t">还没有剧本</div>
          <button className="sbx-btn primary scr-upload-big" disabled={uploading} onClick={() => fileRef.current && fileRef.current.click()}>
            {uploading ? '上传中…' : '⤒ 上传剧本'}
          </button>
          <div className="scr-empty-sub">支持 TXT / MD / DOCX，上传后自动进入剧本编辑</div>
          <button className="scr-empty-new" onClick={() => create && create()}>＋ 新建空白剧本</button>
        </div>
      )
      return (
        <div className="scr-tabpane scr-scriptpane">
          <div className="scr-title-row">
            <span className="scr-ep-badge" title="集数按当前剧本顺序自动编号，不可编辑">第{epNo}集</span>
            <input className="title-input" value={stripEpTitle(title)} onChange={e => setTitle(epTitle(epNo, e.target.value))} placeholder="本集标题（可编辑）" />
          </div>
          <textarea className="script-area scr-textarea" value={content} onChange={e => setContent(e.target.value)}
            placeholder="在这里写本集剧本内容…" />
          <div className="editor-bar">
            <button className="btn" onClick={() => save()}>保存第{epNo}集</button>
            <button className="btn" onClick={() => openScriptHistory && openScriptHistory()} title="查看/恢复本集剧本的历史版本">历史版本</button>
            <button className="btn accent" disabled={toCvBusy} onClick={() => { if (!needContent('发送到画布')) return; toCanvas() }}>{toCvBusy ? '导入中…' : (hasCanvas ? '✦ 更新到画布' : '✦ 发送到画布')}</button>
            <button className="btn" onClick={() => createNext && createNext()}>＋ 添加下一集</button>
            <button className="btn danger" onClick={() => askRemove(cur)}>删除</button>
            <span className="hint">{msg}{msg ? ' · ' : ''}{chars} 字</span>
          </div>
          {myShots.length > 0 && (
            <div className="scr-shots-fold">
              <div className="scr-shots-head">
                <button className="scr-shots-toggle" onClick={() => setShotsOpen(v => !v)} title="展开 / 收起本集分镜列表">
                  <span className="scr-shots-arrow">{shotsOpen ? '▾' : '▸'}</span> 本集分镜 · {myShots.length} 镜
                </button>
                {seamDone
                  ? <button className="sbx-btn" onClick={() => setTab('director')}>进入导演台 →</button>
                  : <button className="sbx-btn" onClick={() => setTab('links')}>镜头衔接 →</button>}
              </div>
              {shotsOpen && <div className="scr-shots-body">{renderShotList()}</div>}
            </div>
          )}
        </div>
      )
    }
    if (tab === 'links') {
      const g = gateChain(['script', 'plan', 'bible', 'seg'])
      if (g) return g
      return (
        <div className="scr-tabpane dd-links-pane">
          <LinkPreviewModal
            inline
            segments={curSegments}
            scopeLabel={'第' + epNo + '集'}
            linkMap={linkMap || {}}
            linkConfirmed={!!linkConfirmed}
            linkBusy={linkBusy || ''}
            linkTip={linkTip || ''}
            onClose={() => setTab('script')}
            onConfirm={confirmLinks}
            onCycle={cycleLink}
            onAuto={autoLinks}
            onSetAll={setAllLinks}
            onRefresh={refreshLinks}
            onParseAssets={() => setTab('assets')}
          />
        </div>
      )
    }
    if (tab === 'assets') {
      const g = gateChain(['script', 'plan', 'bible', 'seg', 'seam', 'shots'])
      if (g) return g
      return (
        <div className="scr-tabpane scr-assetpane">
          <StudioAssets pid={pid} cur={cur} shots={myShots} assets={assets} reload={loadProjectData} setTab={setTab} />
        </div>
      )
    }
    if (tab === 'team') {
      const g = gateChain(['script', 'plan', 'bible', 'seg', 'seam', 'shots', 'assets', 'prompts'])
      if (g) return g
      return (
        <div className="scr-tabpane">
          <TeamWorkbench pid={pid} cur={cur} shots={myShots || []} pad2={pad2} setTab={setTab} reload={loadProjectData} />
        </div>
      )
    }
    if (tab === 'director') {
      const g = gateChain(['script', 'plan', 'bible', 'seg', 'seam', 'shots', 'assets'])
      if (g) return g
      return (
        <div className="scr-tabpane dd-tabpane">
          <DirectorDesk pid={pid} cur={cur} shots={myShots || []} assets={assets || []} scripts={list || []} open={open} reload={loadProjectData} setTab={setTab} />
        </div>
      )
    }
    if (tab === 'post') {
      const g = gateChain(['script', 'plan', 'bible', 'seg', 'seam', 'shots', 'assets', 'prompts', 'team'])
      if (g) return g
      return (
        <div className="scr-tabpane po-pane-host">
          <PostWorkbench pid={pid} cur={cur} shots={myShots || []} assets={assets || []} pad2={pad2} setTab={setTab} reload={loadProjectData} />
        </div>
      )
    }
    if (tab === 'deliver') {
      const g = gateChain(['script', 'plan', 'bible', 'seg', 'seam', 'shots', 'assets', 'prompts', 'team', 'post'])
      if (g) return g
      return <DeliverBoard myShots={myShots} assets={assets} pad2={pad2} exportShots={exportShots} setTab={setTab} cur={cur} reload={loadProjectData} pid={pid} />
    }
    if (tab === 'plan') {
      const g = gateChain(['script'])
      if (g) return g
      return (
        <div className="scr-tabpane scr-planpane">
          <PlanHub pid={pid} project={project} cur={cur} list={list || []} myShots={myShots || []} title={title} content={content} plan={plan} save={save} setTab={setTab} reload={loadProjectData} now={now} />
        </div>
      )
    }
    if (tab === 'bible') {
      const g = gateChain(['script', 'plan'])
      if (g) return g
      return (
        <div className="scr-tabpane bbl-pane">
          <StoryBible pid={pid} project={project} cur={cur} list={list || []} plan={plan} assets={assets || []} pad2={pad2} setTab={setTab} reload={loadProjectData} open={open} />
        </div>
      )
    }
    return null
  }
  return renderTab()
}
