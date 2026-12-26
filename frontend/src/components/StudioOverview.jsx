import React, { useEffect, useState } from 'react'
import { get } from '../api.js'
import { stripEpTitle } from '../hooks/useScriptsStudio.js'
import '../autoBoard.css'
import '../studioOverview.css'

/* 短剧工作室 · 概览：纯只读展示（不放任何编辑 / 生成 / 解析 / 跳转操作）。
   数据全部来自已有接口：剧本列表 + 全项目分镜 + 段落 + 素材 + 创作方案 / 故事档案 / 项目分工 / 后期概览。 */
const ASTAGES = [
  { k: 'script', t: '剧本' },
  { k: 'assets', t: '素材' },
  { k: 'prompt', t: '提示词' },
  { k: 'video', t: '视频' },
  { k: 'deliver', t: '交付' },
]
const AB_ST_TEXT = { ok: '完成', run: '进行中', warn: '需要看一眼', bad: '失败', idle: '未开始' }
const abParse = (v) => { try { return typeof v === 'string' ? JSON.parse(v || '{}') : (v || {}) } catch (e) { return {} } }

const WORK_TYPES = { domestic: '国内剧', overseas: '海外剧', narration: '解说故事类', other: '其他' }
const LANGS = { zh: '中文普通话', en: '英语', ja: '日语', ko: '韩语', yue: '粤语', inherit: '沿用原文' }
const FORMATS = { t2va: '文生视频 T2VA', i2va: '图生视频 I2VA', fl2va: '首尾帧 FL2VA', ref2va: '图片+音频多参 REF2VA' }
const ACTIONS = { none: '不加动作指导', auto: '按段自动判断', R1: 'R1 写实克制', R2: 'R2 商业高燃', R3: 'R3 玄幻大招' }
const SEAMS = { auto: '智能', hard: '全部硬切', custom: '自定义' }
const BIBLE_ROWS = [['人物', 'people'], ['人物关系', 'relations'], ['地点 / 场景', 'locations'], ['道具', 'props'],
  ['世界规则', 'worldRules'], ['伏笔线索', 'threads'], ['人物认知', 'knows'], ['关键事件', 'events']]
const KIND_GROUP = (k) => {
  const x = String(k || '').toLowerCase()
  if (x === 'video') return 'video'
  if (x === 'audio') return 'audio'
  if (x === 'chr' || x === 'character') return 'chr'
  if (x === 'scn' || x === 'scene') return 'scn'
  if (x === 'prp' || x === 'prop') return 'prp'
  if (x === 'image' || x === 'img') return 'image'
  return 'other'
}
const KIND_LABEL = { image: '图片', chr: '角色卡', scn: '场景卡', prp: '道具卡', video: '视频', audio: '音频', other: '其他' }

const fmtTime = (t) => {
  if (!t) return '—'
  const d = new Date(Number(t) < 1e12 ? Number(t) * 1000 : Number(t))
  const p = (x) => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
const parseDur = (s) => { const m = String(s || '').match(/[\d.]+/); return m ? parseFloat(m[0]) : 0 }
const fmtDur = (sec) => {
  const n = Number(sec) || 0
  if (n <= 0) return '—'
  if (n < 60) return (Math.round(n * 10) / 10) + ' 秒'
  return Math.floor(n / 60) + ' 分 ' + Math.round(n % 60) + ' 秒'
}
const wordsOf = (s) => String(s || '').replace(/\s/g, '').length

/* 逐段五阶段状态（与后端数据同源，只读） */
function abCells(seg, shot, assets) {
  const p = shot ? abParse(shot.params) : {}
  const slots = shot ? abParse(shot.slots) : {}
  const out = {}
  out.script = String(seg.content || '').trim() ? { st: 'ok', note: '已有本段正文' } : { st: 'warn', note: '本段还没有正文' }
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
  const pr = shot ? String(shot.prompt || '').trim() : ''
  out.prompt = !shot || !pr ? { st: 'idle', note: '还没有提示词' }
    : shot.prompt_stale ? { st: 'warn', note: '提示词待更新：' + shot.prompt_stale }
    : shot.prompt_locked ? { st: 'ok', note: '提示词已锁定' }
    : !String(shot.prompt_cn || '').trim() ? { st: 'warn', note: '有提示词，中文对照还没做' }
    : { st: 'ok', note: '提示词齐全' }
  const st = shot ? String(shot.status || '') : ''
  out.video = !shot ? { st: 'idle', note: '还没出片' }
    : st === 'generating' ? { st: 'run', note: '正在生成视频' }
    : st === 'failed' ? { st: 'bad', note: '视频生成失败' }
    : p.chosenTakeId ? (shot.video_stale ? { st: 'warn', note: '视频需更新（已采用成片）' } : { st: 'ok', note: '已采用成片' })
    : st === 'done' ? (shot.video_stale ? { st: 'warn', note: '视频需更新：' + shot.video_stale } : { st: 'ok', note: '已出片' })
    : shot.video_stale ? { st: 'warn', note: '视频需更新' }
    : { st: 'idle', note: '还没出片' }
  const rv = p.review || 'pending'
  out.deliver = rv === 'accepted' ? { st: 'ok', note: '已通过' }
    : rv === 'rework' ? { st: 'bad', note: '需返工，修改后重新出片' }
    : p.chosenTakeId ? { st: 'warn', note: '成片等你审片' }
    : { st: 'idle', note: '出片后在这里审片' }
  return out
}

const StatRow = ({ lb, ok, total, warn }) => (
  <div className="ov-kv">
    <span className="ov-kv-lb">{lb}</span>
    <b className={'ov-kv-val' + (total > 0 && ok >= total ? ' ok' : '')}>{ok}<i> / {total}</i></b>
    {warn ? <em className="ov-kv-warn" title={warn}>{warn}</em> : null}
  </div>
)

export default function StudioOverview({ pid, project, cur, list = [], myShots = [], allShots = [], segments = [], assets = [], chars = 0, content = '', title = '', flowSteps = [], linkConfirmedByScript = {}, doneShots = 0, pad2 }) {
  const sid = (cur && cur.id) || ''
  const [extra, setExtra] = useState({ plan: null, bible: null, team: null, post: null, loaded: false })
  const [only, setOnly] = useState('')

  useEffect(() => {
    let alive = true
    const safe = async (url) => { try { return await get(url) } catch (e) { return null } }
    ;(async () => {
      const [pl, bb, tm, po] = await Promise.all([
        pid ? safe(`/api/projects/${encodeURIComponent(pid)}/plan`) : null,
        pid ? safe(`/api/projects/${encodeURIComponent(pid)}/bible`) : null,
        pid ? safe(`/api/projects/${encodeURIComponent(pid)}/team`) : null,
        sid ? safe(`/api/scripts/${encodeURIComponent(sid)}/post`) : null,
      ])
      if (!alive) return
      setExtra({
        plan: pl && typeof pl === 'object' ? pl : null,
        bible: (bb && bb.bible) || null,
        team: tm || null,
        post: po || null,
        loaded: true,
      })
    })()
    return () => { alive = false }
  }, [pid, sid])

  useEffect(() => { setOnly('') }, [sid])

  const epIdx = (list || []).findIndex(x => x && cur && x.id === cur.id)
  const epNo = epIdx >= 0 ? epIdx + 1 : 1
  const shotsAll = allShots && allShots.length ? allShots : myShots
  const curSegments = (segments || []).filter(g => cur && g.script_id === cur.id).sort((a, b) => (a.idx || 0) - (b.idx || 0))

  /* 本集（当前集）统计 */
  const info = myShots.map(s => { const p = abParse(s.params); return { s, p, rv: p.review || 'pending', chosen: !!(p && p.chosenTakeId) } })
  const nShot = myShots.length
  const accepted = info.filter(x => x.rv === 'accepted').length
  const rework = info.filter(x => x.rv === 'rework').length
  const pending = Math.max(0, nShot - accepted - rework)
  const chosenN = info.filter(x => x.chosen).length
  const doneN = info.filter(x => x.s.status === 'done' || x.chosen).length
  const promptN = myShots.filter(s => String(s.prompt || '').trim()).length
  const promptStaleN = myShots.filter(s => s.prompt_stale).length
  const promptLockN = myShots.filter(s => s.prompt_locked).length
  const videoStaleN = myShots.filter(s => s.video_stale).length
  const durSum = myShots.reduce((a, s) => a + parseDur(s.duration), 0)

  /* 后期概览（配音 / 字幕 / 配乐 / 环境音） */
  const postShots = (extra.post && extra.post.shots) || []
  const postN = postShots.length || nShot
  const voicedN = postShots.filter(x => (Number(x.voiced_count) || 0) > 0).length
  const dialogN = postShots.filter(x => (Number(x.dialogue_count) || 0) > 0).length
  const subN = postShots.filter(x => x.subtitle_mode !== 'off' && (Number(x.subtitle_count) || 0) > 0).length
  const musicN = postShots.filter(x => x.music_on).length
  const ambN = postShots.filter(x => x.ambience_on).length

  /* 素材按类型 */
  const assetGrp = { image: 0, chr: 0, scn: 0, prp: 0, video: 0, audio: 0, other: 0 }
  ;(assets || []).forEach(a => { assetGrp[KIND_GROUP(a.kind)]++ })
  const assetMissing = (assets || []).filter(a => a && a.exists === false).length

  /* 故事档案 */
  const bible = extra.bible || {}
  const bibleRows = BIBLE_ROWS.map(([lb, k]) => [lb, Array.isArray(bible[k]) ? bible[k].length : 0])
  const bibleTotal = bibleRows.reduce((a, x) => a + x[1], 0)

  /* 创作方案 */
  const plan = extra.plan || {}
  const planRows = [
    ['作品类型', WORK_TYPES[plan.workType] || (plan.workType ? String(plan.workType) : '')],
    ['画幅', plan.aspect || ''],
    ['语言', LANGS[plan.language] || plan.language || ''],
    ['生成格式', FORMATS[plan.format] || plan.format || ''],
    ['视听美学', (plan.aesthetic && plan.aesthetic !== 'free') ? plan.aesthetic : '自由风格'],
    ['视频模型', plan.videoModel || ''],
    ['提示词模型', plan.promptModel || ''],
    ['动作指导', ACTIONS[plan.action] || plan.action || ''],
    ['衔接方式', SEAMS[plan.seam] || plan.seam || ''],
  ]

  /* 项目分工 */
  const teamStats = (extra.team && extra.team.stats) || null

  /* 分集概览（全项目） */
  const epRows = (list || []).map((sc, i) => {
    const segs = (segments || []).filter(g => g.script_id === sc.id)
    const shs = (shotsAll || []).filter(s => s.script_id === sc.id)
    const st = shs.map(s => abParse(s.params))
    const acc = st.filter(p => p && p.review === 'accepted').length
    const dn = shs.filter((s, j) => s.status === 'done' || (st[j] && st[j].chosenTakeId)).length
    return {
      id: sc.id, no: i + 1, title: stripEpTitle(sc.title) || '未命名', cur: !!(cur && sc.id === cur.id),
      words: wordsOf(sc.content), segs: segs.length,
      seam: segs.length > 1 ? (linkConfirmedByScript && linkConfirmedByScript[sc.id] ? '已确认' : '待确认') : (segs.length === 1 ? '无需衔接' : '未分段'),
      shots: shs.length, done: dn, acc,
    }
  })
  const totalWords = epRows.reduce((a, r) => a + r.words, 0)
  const totalSegs = epRows.reduce((a, r) => a + r.segs, 0)
  const totalShots = epRows.reduce((a, r) => a + r.shots, 0)
  const totalDone = epRows.reduce((a, r) => a + r.done, 0)
  const totalAcc = epRows.reduce((a, r) => a + r.acc, 0)

  /* 逐段制作看板（只读） */
  const rows = curSegments.map((g, i) => {
    const shot = myShots.find(s => s.segment_id === g.id) || myShots[i] || null
    return { seg: g, shot, cells: abCells(g, shot, assets) }
  })
  const rowTotal = rows.length
  const doneOf = (k) => rows.filter(r => r.cells[k].st === 'ok').length
  const shown = only ? rows.filter(r => r.cells[only].st !== 'ok') : rows
  const pct = (a, b) => (b > 0 ? Math.round((a / b) * 100) : 0)

  const kindChip = (k) => assetGrp[k] > 0 ? `${KIND_LABEL[k]} ${assetGrp[k]}` : null
  const assetChips = ['image', 'chr', 'scn', 'prp', 'video', 'audio', 'other'].map(kindChip).filter(Boolean)

  return (
    <div className="scr-tabpane ov-page">
      {/* 1) 项目头部 */}
      <div className="ov-hero">
        <div className="ov-hero-l">
          <div className="ov-hero-name">{project?.name || '未命名项目'}<span className="ov-chip">短剧项目</span></div>
          {project?.description ? <div className="ov-hero-desc">{project.description}</div> : null}
          <div className="ov-hero-meta">
            <span>第 <b>{epNo}</b> 集 · {stripEpTitle(title) || '未命名'}</span>
            <span>全项目 <b>{list.length}</b> 集</span>
            <span>创建 {fmtTime(project?.created_at)}</span>
            <span>更新 {fmtTime(project?.updated_at)}</span>
          </div>
        </div>
        <div className="ov-hero-r">
          <div className="ov-hero-prog-t"><span>本集成片进度</span><b>{doneN} / {nShot}</b></div>
          <div className="ov-bar"><i style={{ width: pct(doneN, nShot) + '%' }} /></div>
          <div className="ov-hero-prog-s">审核通过 {accepted} · 待审核 {pending} · 需返工 {rework} · 已采用 {chosenN}</div>
        </div>
      </div>

      {/* 2) 四个核心数字 */}
      <div className="ov-kpis">
        <div className="ov-kpi"><span>本集剧本字数</span><b>{chars}</b><i>全项目 {totalWords} 字 · {list.length} 集</i></div>
        <div className="ov-kpi"><span>本集分镜</span><b>{nShot}</b><i>{curSegments.length} 段 · 合计 {fmtDur(durSum)}</i></div>
        <div className="ov-kpi"><span>已出成片</span><b>{doneN}<small> / {nShot}</small></b><i>已采用 {chosenN} · 已出画面 {pct(doneN, nShot)}%</i></div>
        <div className="ov-kpi"><span>审核通过</span><b>{accepted}<small> / {nShot}</small></b><i>待审核 {pending} · 需返工 {rework}</i></div>
      </div>

      {/* 3) 流程步骤（只读） */}
      {(flowSteps || []).length ? (
        <div className="scr-flow" title="按流程顺序显示本集各步骤完成情况（只读）">
          {flowSteps.map((s, i) => (
            <div key={s.k} className={'scr-step' + (s.ok ? ' ok' : '') + (s.cur ? ' cur' : '')}>
              <span className="scr-step-no">{s.ok ? '✓' : i + 1}</span>
              <span>{s.t}</span>
            </div>
          ))}
        </div>
      ) : null}

      {/* 4) 明细卡 */}
      <div className="ov-grid">
        <section className="ov-card">
          <h4>本集制作进度</h4>
          <StatRow lb="提示词已写" ok={promptN} total={nShot} warn={promptStaleN ? `待更新 ${promptStaleN}` : (promptLockN ? `锁稿 ${promptLockN}` : '')} />
          <StatRow lb="已出成片 / 画面" ok={doneN} total={nShot} warn={videoStaleN ? `视频待更新 ${videoStaleN}` : ''} />
          <StatRow lb="已采用成片" ok={chosenN} total={nShot} />
          <StatRow lb="审核通过" ok={accepted} total={nShot} warn={rework ? `返工 ${rework}` : (pending ? `待审 ${pending}` : '')} />
          <div className="ov-mini">
            <span>段落 {curSegments.length}</span>
            <span>分镜时长 {fmtDur(durSum)}</span>
            {promptLockN ? <span>锁稿 {promptLockN}</span> : null}
          </div>
        </section>

        <section className="ov-card">
          <h4>声音与后期 <em>{extra.post ? '' : '读取中…'}</em></h4>
          <StatRow lb="有台词" ok={dialogN} total={postN} />
          <StatRow lb="已配音" ok={voicedN} total={postN} />
          <StatRow lb="有字幕" ok={subN} total={postN} />
          <StatRow lb="配乐开启" ok={musicN} total={postN} />
          <StatRow lb="环境音开启" ok={ambN} total={postN} />
          <div className="ov-mini">
            <span>配音口径：整集 {Number((extra.post && extra.post.total_duration) || 0) || '—'} 秒</span>
          </div>
        </section>

        <section className="ov-card">
          <h4>素材 <em>{assets.length} 项</em></h4>
          {assetChips.length ? (
            <div className="ov-chips">
              {assetChips.map(t => <span className="ov-tag" key={t}>{t}</span>)}
              {assetMissing ? <span className="ov-tag bad">文件缺失 {assetMissing}</span> : null}
            </div>
          ) : <div className="ov-empty">当前项目还没有素材</div>}
          <div className="ov-mini">
            <span>素材随项目共用：可被任意一集的段落绑定</span>
          </div>
        </section>

        <section className="ov-card">
          <h4>故事档案 <em>{bibleTotal} 条</em></h4>
          {bibleTotal ? (
            <div className="ov-chips">
              {bibleRows.filter(x => x[1] > 0).map(([lb, n]) => <span className="ov-tag" key={lb}>{lb} {n}</span>)}
            </div>
          ) : <div className="ov-empty">{extra.loaded ? '还没有抽取故事档案（到「故事档案」页抽取）' : '读取中…'}</div>}
        </section>

        <section className="ov-card">
          <h4>创作方案</h4>
          <div className="ov-kvs">
            {planRows.map(([lb, v]) => (
              <div className="ov-kvs-row" key={lb}><span>{lb}</span><b className={v ? '' : 'dim'}>{v || '未设置'}</b></div>
            ))}
          </div>
        </section>

        <section className="ov-card">
          <h4>项目分工 <em>{(teamStats && teamStats.total) || 0} 项任务</em></h4>
          {teamStats && teamStats.total ? (
            <>
              <div className="ov-chips">
                <span className="ov-tag">已派单 {teamStats.dispatched || 0}</span>
                <span className="ov-tag">已提交 {teamStats.submitted || 0}</span>
                <span className="ov-tag ok">已通过 {teamStats.accepted || 0}</span>
                {teamStats.rework ? <span className="ov-tag bad">返工 {teamStats.rework}</span> : null}
                {teamStats.cancelled ? <span className="ov-tag">取消 {teamStats.cancelled || 0}</span> : null}
              </div>
              <div className="ov-mini"><span>任务按项目分工派单与验收</span></div>
            </>
          ) : <div className="ov-empty">{extra.loaded ? '还没有创建项目分工任务' : '读取中…'}</div>}
        </section>
      </div>

      {/* 5) 分集概览 */}
      <section className="ov-card ov-eps">
        <h4>分集概览 · 共 {list.length} 集 <em>全项目：{totalWords} 字 · {totalSegs} 段 · {totalShots} 镜 · {totalDone} 成片 · {totalAcc} 通过</em></h4>
        {epRows.length ? (
          <div className="ov-table-wrap">
            <table className="ov-table">
              <thead>
                <tr>
                  <th>集</th><th>标题</th><th className="num">字数</th><th className="num">段落</th><th>衔接</th><th className="num">分镜</th><th className="num">成片</th><th className="num">审核通过</th>
                </tr>
              </thead>
              <tbody>
                {epRows.map(r => (
                  <tr key={r.id} className={r.cur ? 'cur' : ''}>
                    <td><b>第{r.no}集</b>{r.cur ? <span className="ov-cur-tag">当前</span> : null}</td>
                    <td className="ov-ep-title" title={r.title}>{r.title}</td>
                    <td className="num">{r.words}</td>
                    <td className="num">{r.segs}</td>
                    <td className={'ov-seam' + (r.seam === '已确认' || r.seam === '无需衔接' ? ' ok' : r.seam === '待确认' ? ' warn' : '')}>{r.seam}</td>
                    <td className="num">{r.shots}</td>
                    <td className="num">{r.done}</td>
                    <td className="num">{r.acc}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <div className="ov-empty">当前项目还没有剧本（到「剧本」页上传或新建）</div>}
      </section>

      {/* 6) 本集逐段状态（只读矩阵） */}
      <section className="ov-card">
        <div className="ab-head">
          <div className="ab-guide">
            <span className="ab-guide-dot" />
            <b>本集逐段状态</b>
            <span className="ab-guide-hint">按阶段显示每一段做到哪一步（只读，点阶段可只看未完成的段）</span>
          </div>
          <div className="ab-stages">
            {ASTAGES.map(x => {
              const d = doneOf(x.k); const on = only === x.k
              return (
                <button key={x.k} type="button" className={'ab-stage' + (on ? ' on' : '') + (d === rowTotal && rowTotal ? ' full' : '')}
                  onClick={() => setOnly(on ? '' : x.k)} title={`只看「${x.t}」未完成的段`}>
                  <span>{x.t}</span><b>{d}/{rowTotal}</b>
                </button>
              )
            })}
            {only && <button type="button" className="ab-clear" onClick={() => setOnly('')}>显示全部</button>}
          </div>
        </div>
        {shown.length ? (
          <div className="ab-table">
            <div className="ab-row ab-th">
              <div className="ab-c-seg">片段</div>
              {ASTAGES.map(x => <div key={x.k} className="ab-c-st">{x.t}</div>)}
            </div>
            {shown.map(({ seg, shot, cells }) => (
              <div key={seg.id} className="ab-row">
                <div className="ab-c-seg ov-seg">
                  <b>片段 {pad2 ? pad2(seg.idx || 0) : String(seg.idx || 0).padStart(2, '0')}</b>
                  <span>{seg.title || (shot && shot.title) || '未命名'}</span>
                </div>
                {ASTAGES.map(x => {
                  const c = cells[x.k]
                  return (
                    <div key={x.k} className={'ab-c-st ab-cell ov-cell ab-' + c.st} title={`${x.t}：${AB_ST_TEXT[c.st] || ''} · ${c.note}`}>
                      <i className="ab-dot" aria-hidden="true" /><span>{c.note}</span>
                    </div>
                  )
                })}
              </div>
            ))}
          </div>
        ) : (
          <div className="ab-empty">{rowTotal ? `「${(ASTAGES.find(x => x.k === only) || {}).t}」全部完成` : (list.length ? '本集还没有段落（在「剧本」页点「一键解析剧本」后生成）' : '还没有剧本与段落')}</div>
        )}
      </section>
    </div>
  )
}
