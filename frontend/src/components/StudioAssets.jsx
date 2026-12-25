import React, { useEffect, useMemo, useRef, useState } from 'react'
import { post, patch, del } from '../api.js'
import { toast, uiConfirm } from '../ui.js'
import AssetLightbox from './AssetLightbox.jsx'

/* 短剧工作室 · 制作素材（项目资产）：按当前集提取资产清单（LLM 素材清单分析）/ 优化提示词 / 生成资产图 */
const CATS = [['all', '全部'], ['CHR', '人物'], ['SCN', '场景'], ['PRP', '道具'], ['VFX', '视觉特效'], ['AUD', '音色素材'], ['OTHER', '其他']]
const CAT_LABEL = { CHR: '人物', SCN: '场景', PRP: '道具', VFX: '视觉特效', AUD: '音色素材', OTHER: '其他' }
const GEN_KINDS = ['CHR', 'SCN', 'PRP', 'VFX']
const LAYOUT_OPTS = ['三视图', '多视图', '半身像', '表情组']

const catOf = (a) => {
  const k = String((a && a.kind) || '').toUpperCase()
  if (k === 'CHR' || k === 'SCN' || k === 'PRP' || k === 'VFX') return k
  if (['AUD', 'SND', 'AUDIO', 'MUSIC', 'VOICE'].includes(k)) return 'AUD'
  const p = String((a && (a.path || a.name)) || '').toLowerCase()
  if (/\.(mp3|wav|m4a|flac|ogg)$/.test(p)) return 'AUD'
  return 'OTHER'
}
const mediaOf = (a) => {
  const k = String((a && a.kind) || '').toLowerCase()
  const p = String((a && (a.path || a.name)) || '').toLowerCase()
  if (['audio', 'aud', 'snd', 'music', 'voice'].includes(k) || /\.(mp3|wav|m4a|flac|ogg)$/.test(p)) return 'audio'
  if (k === 'video' || /\.(mp4|mov|mkv|webm)$/.test(p)) return 'video'
  return 'image'
}
const isImgAsset = (a) => !!(a && a.path && !/\.(mp4|mov|mkv|webm|mp3|wav|m4a|flac|ogg|pdf|docx?|xlsx?)$/i.test(a.path || ''))
const isReady = (a) => {
  const st = (a.meta && a.meta.status) || ''
  if (st === 'generating') return false
  if (GEN_KINDS.includes(catOf(a))) return isImgAsset(a) && a.exists !== false
  return !!(a.path && a.exists !== false)
}
const readLS = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d } catch (e) { return d } }
const writeLS = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch (e) {} }

const ImgIcon = () => (
  <svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <circle cx="8.5" cy="9.5" r="1.6" />
    <path d="M4 17l5-4.5 4 3.5 3-2.5 4 3.5" />
  </svg>
)
const LockIcon = ({ open }) => (
  <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="5" y="11" width="14" height="9" rx="2" />
    {open ? <path d="M8 11V8a4 4 0 0 1 7.5-2" /> : <path d="M8 11V8a4 4 0 0 1 8 0v3" />}
  </svg>
)
const AudioIcon = () => (
  <svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9 18V6l10-2v12" />
    <circle cx="6.5" cy="18" r="2.5" />
    <circle cx="16.5" cy="16" r="2.5" />
  </svg>
)
const VideoIcon = () => (
  <svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="5" width="14" height="14" rx="2.5" />
    <path d="M17 10.5l4-2.5v8l-4-2.5z" />
  </svg>
)

export default function StudioAssets({ pid, cur, shots, assets, reload, setTab }) {
  const list = Array.isArray(assets) ? assets : []
  const [cat, setCat] = useState('all')
  const [q, setQ] = useState('')
  const [sel, setSel] = useState(() => new Set())
  const seenRef = useRef(new Set())
  const [busy, setBusy] = useState('')
  const [menuId, setMenuId] = useState('')
  const [edit, setEdit] = useState(null)
  const [edName, setEdName] = useState('')
  const [edPrompt, setEdPrompt] = useState('')
  const [edDesc, setEdDesc] = useState('')
  const [edNeg, setEdNeg] = useState('')
  const [preview, setPreview] = useState(null)
  const [viewer, setViewer] = useState(null)      // { kind: 'prompt' | 'intro' | 'profile', asset }
  const [voiceFor, setVoiceFor] = useState(null)  // 选音色弹窗
  const [layoutFor, setLayoutFor] = useState(null)// 角色卡版式弹窗
  const [versionFor, setVersionFor] = useState(null)// 资产版本弹窗
  const [replaceFor, setReplaceFor] = useState(null)
  const fileRef = useRef(null)
  const reloadRef = useRef(reload)
  reloadRef.current = reload

  const toggleLock = async (a) => {
    const cur = !!((a.meta || {}).locked)
    try {
      await patch('/api/assets/' + a.id, { locked: !cur })
      toast(!cur ? `已锁定「${a.name || '资产'}」当前图（重新生成不会替换）` : `已解除锁定「${a.name || '资产'}」`)
      if (reload) await reload()
    } catch (e) { toast('操作失败：' + (e.message || e)) }
  }
  const setVoice = async (a, voiceName, voiceId) => {
    try {
      await patch('/api/assets/' + a.id, { voice: voiceName || '', voiceId: voiceId || '' })
      setVoiceFor(null)
      toast(voiceName ? `已为「${a.name || '角色'}」绑定音色：${voiceName}` : `已清除「${a.name || '角色'}」的音色`)
      if (reload) await reload()
    } catch (e) { toast('设置失败：' + (e.message || e)) }
  }
  const setLayout = async (a, label) => {
    try {
      await patch('/api/assets/' + a.id, { layout: label })
      setLayoutFor(null)
      toast(`已设置「${a.name || '角色'}」角色卡版式：${label}`)
      if (reload) await reload()
    } catch (e) { toast('设置失败：' + (e.message || e)) }
  }
  const makeVariant = async (a) => {
    setMenuId('')
    try {
      const r = await post('/api/assets/' + a.id + '/variant', {})
      toast(`已创建叙事变体：${(r && r.name) || ''}`)
      if (reload) await reload()
    } catch (e) { toast('创建变体失败：' + (e.message || e)) }
  }

  /* 新出现的资产默认勾选；已删除的取消勾选 */
  useEffect(() => {
    setSel(prev => {
      const ids = new Set(list.map(a => a.id))
      const next = new Set([...prev].filter(id => ids.has(id)))
      const seen = seenRef.current
      list.forEach(a => {
        if (!seen.has(a.id)) { seen.add(a.id); next.add(a.id) }
      })
      return next
    })
  }, [assets])

  /* 有任务在生成中：定时刷新列表 */
  const anyGen = list.some(a => (a.meta && a.meta.status) === 'generating')
  useEffect(() => {
    if (!anyGen) return
    const t = setInterval(() => { if (reloadRef.current) reloadRef.current() }, 2600)
    return () => clearInterval(t)
  }, [anyGen])

  useEffect(() => {
    if (!menuId) return
    const close = (e) => { if (!(e.target.closest && e.target.closest('.sta-more-wrap'))) setMenuId('') }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [menuId])

  const counts = useMemo(() => {
    const m = { all: list.length }
    list.forEach(a => { const c = catOf(a); m[c] = (m[c] || 0) + 1 })
    return m
  }, [assets])

  const kw = q.trim().toLowerCase()
  const shown = list.filter(a => {
    if (cat !== 'all' && catOf(a) !== cat) return false
    if (!kw) return true
    const m = a.meta || {}
    return [a.name, m.desc, a.prompt, m.ep].some(s => String(s || '').toLowerCase().includes(kw))
  })

  const readyN = list.filter(isReady).length
  const genKinds = list.filter(a => GEN_KINDS.includes(catOf(a)))
  const pendingN = genKinds.filter(a => !isReady(a)).length
  const failedList = list.filter(a => (a.meta && a.meta.status) === 'failed' && GEN_KINDS.includes(catOf(a)))
  const audList = list.filter(a => catOf(a) === 'AUD')
  const audN = audList.length
  const selCount = list.filter(a => sel.has(a.id)).length
  const curTitle = cur ? String(cur.title || '').trim() : ''

  const toggleSel = (id) => setSel(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n })

  const doExtract = async () => {
    if (!cur || !cur.id) { toast('请先选择当前集'); return }
    setBusy('extract')
    try {
      const r = await post(`/api/projects/${pid}/assets/extract`, { script_id: cur.id })
      toast(`已提取资产清单：新增 ${r.added} 项，更新 ${r.updated} 项`)
      if (reload) await reload()
    } catch (e) { toast(e.message || '提取失败') }
    finally { setBusy('') }
  }

  const doOptimize = async () => {
    const ids = list.filter(a => sel.has(a.id) && GEN_KINDS.includes(catOf(a))).map(a => a.id)
    const targets = ids.length ? ids : genKinds.map(a => a.id)
    if (!targets.length) { toast('还没有可优化的资产，请先提取资产清单'); return }
    setBusy('optimize')
    try {
      const r = await post(`/api/projects/${pid}/assets/optimize`, { ids: targets })
      toast(`已优化 ${r.updated} 项资产提示词`)
      if (reload) await reload()
    } catch (e) { toast(e.message || '优化失败') }
    finally { setBusy('') }
  }

  const optOne = async (a) => {
    setMenuId('')
    setBusy('opt:' + a.id)
    try {
      const r = await post(`/api/projects/${pid}/assets/optimize`, { ids: [a.id] })
      toast(`已优化「${a.name || '资产'}」的描述`)
      if (reload) await reload()
    } catch (e) { toast(e.message || '优化失败') }
    finally { setBusy('') }
  }

  const submitGen = async (arr, tag) => {
    const todo = (arr || []).filter(a => GEN_KINDS.includes(catOf(a)) && !((a.meta && a.meta.status) === 'generating'))
    if (!todo.length) { toast('没有需要生成的资产'); return }
    setBusy(tag)
    let ok = 0, firstErr = ''
    for (const a of todo) {
      try { await post(`/api/projects/${pid}/assets/${a.id}/generate`, {}); ok += 1 }
      catch (e) { if (!firstErr) firstErr = e.message || '' }
    }
    setBusy('')
    if (ok) toast(`已提交 ${ok} 项资产生成任务`)
    if (firstErr) toast('生成失败：' + firstErr)
    if (reload) await reload()
  }
  const genAll = () => submitGen(genKinds, 'genAll')
  const genSel = () => {
    const arr = list.filter(a => sel.has(a.id))
    if (!arr.length) { toast('请先勾选要生成的资产'); return }
    submitGen(arr, 'genSel')
  }
  const retryFailed = () => submitGen(failedList, 'retry')

  const oneGen = async (a) => {
    try {
      await post(`/api/projects/${pid}/assets/${a.id}/generate`, {})
      toast(`已提交「${a.name || '资产'}」生成任务`)
      if (reload) await reload()
    } catch (e) { toast(e.message || '生成失败') }
  }

  const openEdit = (a) => {
    setMenuId('')
    setEdit(a)
    setEdName(a.name || '')
    setEdPrompt(a.prompt || '')
    setEdDesc((a.meta && a.meta.desc) || '')
    setEdNeg((a.meta && a.meta.negative) || '')
  }
  const saveEdit = async () => {
    if (!edit) return
    try {
      await patch('/api/assets/' + edit.id, { name: edName, prompt: edPrompt, desc: edDesc, negative: edNeg })
      toast('已保存')
      setEdit(null)
      if (reload) await reload()
    } catch (e) { toast('保存失败：' + (e.message || '')) }
  }
  const removeAsset = async (a) => {
    setMenuId('')
    const ok = await uiConfirm(`确定把资产「${a.name || '未命名'}」移出清单吗？`, '移出清单')
    if (!ok) return
    try { await del('/api/assets/' + a.id); toast('已移出清单'); if (reload) await reload() } catch (e) { toast('移出失败：' + (e.message || '')) }
  }

  const pickReplace = (a) => {
    setMenuId('')
    setReplaceFor(a.id)
    setTimeout(() => { if (fileRef.current) { fileRef.current.value = ''; fileRef.current.click() } }, 0)
  }
  const onReplaceFile = async (e) => {
    const f = e.target.files && e.target.files[0]
    const aid = replaceFor
    setReplaceFor(null)
    if (!f || !aid) return
    const a = list.find(x => x.id === aid)
    if (!a) return
    setBusy('replace:' + aid)
    try {
      const fd = new FormData()
      fd.append('file', f)
      const r = await fetch('/api/assets/' + encodeURIComponent(aid) + '/replace-file', { method: 'POST', body: fd })
      if (!r.ok) {
        let msg = r.statusText
        try { const j = await r.json(); msg = j.detail || msg } catch (err) {}
        throw new Error(msg)
      }
      toast(`已替换「${a.name || '资产'}」素材（原卡 / 提示词 / 镜位关联保留）`)
      if (reload) await reload()
    } catch (err) { toast('替换失败：' + (err.message || err)) }
    finally { setBusy('') }
  }

  return (
    <div className="sta-wrap">
      <div className="sta-top">
        <div className="sta-top-row">
          <div className="sta-title">项目资产</div>
          <div className="sta-counts">就绪 {readyN} · 待生成 {pendingN} · 共 {list.length} 项{audN ? `（含 ${audN} 项音色素材）` : ''}</div>
          <div className="sta-actions">
            <button className="sta-btn primary" disabled={busy === 'extract' || !cur} onClick={doExtract} title="用「接口配置 → 写作与分镜 → 素材清单分析」配置的模型分析当前集剧本/分镜，提取人物、场景、道具、特效、音色清单">
              {busy === 'extract' ? '分析中…' : '① 提取资产清单（当前集）'}
            </button>
            <button className="sta-btn" disabled={busy === 'optimize'} onClick={doOptimize} title="用「提示词优化与修正」配置的模型优化资产卡提示词">
              {busy === 'optimize' ? '优化中…' : '② 优化资产卡提示词'}
            </button>
            <button className="sta-btn accent" disabled={busy === 'genAll'} onClick={genAll}>
              {busy === 'genAll' ? '提交中…' : '③ 生成所有资产'}
            </button>
            <button className="sta-btn" disabled={!failedList.length} onClick={retryFailed}>重试失败项{failedList.length ? `（${failedList.length}）` : ''}</button>
            <span className="sta-ratio">场景图 16:9 · 跟随项目</span>
            <button className="sta-btn" onClick={() => { try { localStorage.setItem('aistudio_step_assets_ack_' + pid, '1') } catch (e) {} if (setTab) setTab('director') }}>进入导演台按段生成 →</button>
          </div>
        </div>
        <div className="sta-subbar">
          <span>{readyN}/{list.length} 项就绪 · 待生成 {pendingN} 项</span>
          <span className="sta-sep" />
          <span>按需生成 · 已选 {selCount} 项</span>
          <button className="sta-mini" disabled={busy === 'genSel'} onClick={genSel}>{busy === 'genSel' ? '提交中…' : '生成所选'}</button>
          <span className="sta-cur">当前集：{curTitle || '未选择'}{curTitle ? ` · ${(shots || []).length} 镜` : ''}</span>
        </div>
      </div>

      <input ref={fileRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={onReplaceFile} />

      <div className="sta-body">
        <aside className="sta-side">
          <input className="sta-search" placeholder="搜索素材名称" value={q} onChange={e => setQ(e.target.value)} />
          {CATS.map(([k, label]) => {
            const n = k === 'all' ? counts.all : (counts[k] || 0)
            if (k !== 'all' && !n) return null
            return (
              <button key={k} className={'sta-cat' + (cat === k ? ' on' : '')} onClick={() => setCat(k)}>
                <span>{label}</span><span className="sta-cat-n">{n}</span>
              </button>
            )
          })}
        </aside>

        <div className="sta-main">
          {!shown.length ? (
            <div className="sta-empty">
              {list.length ? '没有符合筛选条件的资产' : (<>这个项目还没有资产清单<br />选择当前集后点击右上「① 提取资产清单（当前集）」，会自动分析本集需要的人物 / 场景 / 道具 / 视觉特效 / 音色素材</>)}
            </div>
          ) : (
            <div className="sta-grid">
              {shown.map(a => {
                const c = catOf(a)
                const m = a.meta || {}
                const ready = isReady(a)
                const st = m.status || ''
                const img = isImgAsset(a) && a.url
                const isChr = c === 'CHR'
                const voiceName = m.voice || ''
                const isLocked = !!m.locked
                const layoutChosen = m.layout || ''
                const moreItems = (
                  <>
                    <button onClick={() => { setMenuId(''); setViewer({ kind: 'prompt', asset: a }) }}>查看提示词</button>
                    <button onClick={() => { setMenuId(''); setViewer({ kind: 'intro', asset: a }) }}>素材介绍</button>
                    {GEN_KINDS.includes(c) ? <button disabled={busy === 'opt:' + a.id} onClick={() => optOne(a)}>{busy === 'opt:' + a.id ? '优化中…' : '优化描述'}</button> : null}
                    {isChr ? <button onClick={() => { setMenuId(''); setViewer({ kind: 'profile', asset: a }) }}>角色档案</button> : null}
                    {isChr ? <button onClick={() => { setMenuId(''); setLayoutFor(a) }}>角色卡版式{layoutChosen ? ` · ${layoutChosen}` : ''}</button> : null}
                    {GEN_KINDS.includes(c) ? <button onClick={() => pickReplace(a)}>替换素材</button> : null}
                    <button onClick={() => { setMenuId(''); setVersionFor(a) }}>选择资产版本{(Array.isArray(m.versions) && m.versions.length) ? `（${m.versions.length} 个历史）` : ''}</button>
                    {isChr ? <button onClick={() => makeVariant(a)}>叙事变体（复制为新变体）</button> : null}
                    <button className="danger" onClick={() => removeAsset(a)}>移出清单</button>
                  </>
                )
                return (
                  <div key={a.id} className={'sta-card cat-' + c + (sel.has(a.id) ? ' on' : '')}>
                    <div className="sta-card-h">
                      <input type="checkbox" checked={sel.has(a.id)} onChange={() => toggleSel(a.id)} title="选择用于按需生成" />
                      <span className="sta-card-t" title={a.name}>{CAT_LABEL[c]} | {a.name || '未命名'} | {m.version || 'v1'}</span>
                    </div>
                    <div className="sta-tags">
                      {st === 'generating' ? <span className="sta-tag warn">生成中…</span>
                        : (st === 'failed' ? <span className="sta-tag err">生成失败</span>
                          : <span className={'sta-tag ' + (ready ? 'ok' : 'warn')}>{ready ? '就绪' : (GEN_KINDS.includes(c) ? '缺卡' : (c === 'AUD' ? '待配置' : '其它素材'))}</span>)}
                      {m.optimized ? <span className="sta-tag warn">{ready && GEN_KINDS.includes(c) ? '描述可能与图不一致' : '描述已优化'}</span> : null}
                      {c === 'SCN' ? <span className="sta-tag aspect">场景图 {m.aspect || '16:9'}</span> : null}
                      {c === 'CHR' && layoutChosen ? <span className="sta-tag aspect">{layoutChosen}</span> : null}
                      {voiceName ? <span className="sta-tag ok">♪ {voiceName}</span> : null}
                    </div>
                    <div className="sta-thumb">
                      {img ? <img src={a.url} alt="" loading="lazy" onClick={() => setPreview(a)} title="点击查看大图" />
                        : <span className={'sta-noimg md-' + mediaOf(a)}>{mediaOf(a) === 'audio' ? <AudioIcon /> : (mediaOf(a) === 'video' ? <VideoIcon /> : <ImgIcon />)}</span>}
                      {st === 'generating' ? <div className="sta-genmask">生成中…</div> : null}
                      {ready && GEN_KINDS.includes(c) ? (
                        <button className={'sta-lock' + (isLocked ? ' on' : '')} onClick={e => { e.stopPropagation(); toggleLock(a) }} title={isLocked ? '已锁定（版本固定）：重新生成/清空/替换会先要求解锁，点击解除' : '锁定当前图（版本固定，防止被重新生成替换）'}>
                          <LockIcon open={isLocked} />
                        </button>
                      ) : null}
                    </div>
                    <div className="sta-card-f">
                      {GEN_KINDS.includes(c) ? (
                        <button className="sta-fbtn gen" disabled={st === 'generating'} onClick={() => oneGen(a)}>
                          {st === 'generating' ? '生成中…' : (ready ? '↻ 重新生成' : '✦ 生成')}
                        </button>
                      ) : <span className="sta-fbtn-static">{c === 'AUD' ? '♪ 音色素材' : '其它素材'}</span>}
                      {isChr ? (
                        <button className="sta-fbtn voice" onClick={() => setVoiceFor(a)} title={voiceName ? `已选音色：${voiceName}，点击更换` : '为角色选择音色素材'}>{voiceName ? '♪ 换音色' : '♪ 选音色'}</button>
                      ) : null}
                      <div className="sta-more-wrap">
                        <button className="sta-fbtn more" onClick={() => setMenuId(menuId === a.id ? '' : a.id)}>··· 更多</button>
                        {menuId === a.id && <div className="sta-menu">{moreItems}</div>}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      {/* 提示词 / 素材介绍 / 角色档案 查看弹窗 */}
      {viewer && (
        <>
          <div className="sta-modal-mask" onClick={() => setViewer(null)} />
          <div className="sta-modal">
            <div className="sta-modal-t">
              {viewer.kind === 'prompt' ? '查看提示词' : viewer.kind === 'intro' ? '素材介绍' : '角色档案'} · {CAT_LABEL[catOf(viewer.asset)]}｜{viewer.asset.name || ''}
            </div>
            {viewer.kind === 'prompt' ? (
              <div className="sta-view-pre">{(viewer.asset.prompt || '').trim() || '（暂无提示词，可先点「优化描述」或在「编辑提示词」里生成）'}</div>
            ) : viewer.kind === 'intro' ? (
              <div className="sta-view-pre">{((viewer.asset.meta || {}).desc || '').trim() || '（暂无素材介绍/描述）'}</div>
            ) : (
              <div className="sta-view-list">
                <div><b>名称</b><span>{viewer.asset.name || '—'}</span></div>
                <div><b>版本</b><span>{(viewer.asset.meta || {}).version || 'v1'}</span></div>
                <div><b>描述</b><span>{((viewer.asset.meta || {}).desc || '—')}</span></div>
                <div><b>音色</b><span>{((viewer.asset.meta || {}).voice || '未选择')}</span></div>
                <div><b>角色卡版式</b><span>{((viewer.asset.meta || {}).layout || '默认三视图')}</span></div>
                <div><b>出图提示词</b><span className="pre">{(viewer.asset.prompt || '—')}</span></div>
              </div>
            )}
            <div className="sta-modal-foot">
              {viewer.kind === 'prompt' ? <button className="sta-btn" onClick={() => { try { navigator.clipboard.writeText(viewer.asset.prompt || ''); toast('已复制提示词') } catch (e) { toast('复制失败') } }}>复制提示词</button> : null}
              <button className="sta-btn accent" onClick={() => setViewer(null)}>关闭</button>
            </div>
          </div>
        </>
      )}

      {/* 选音色弹窗 */}
      {voiceFor && (
        <>
          <div className="sta-modal-mask" onClick={() => setVoiceFor(null)} />
          <div className="sta-modal">
            <div className="sta-modal-t">选音色 · {voiceFor.name || '角色'}</div>
            {audN ? (
              <div className="sta-voice-list">
                {audList.map(v => {
                  const curV = ((voiceFor.meta || {}).voice || '') === v.name
                  return (
                    <button key={v.id} className={'sta-voice-item' + (curV ? ' on' : '')} onClick={() => setVoice(voiceFor, v.name, v.id)}>
                      <span className="sta-voice-n">♪ {v.name || '音色'}</span>
                      <span className="sta-voice-d">{v.prompt || (v.meta && v.meta.desc) || ''}</span>
                    </button>
                  )
                })}
              </div>
            ) : (
              <div className="sta-empty" style={{ padding: '18px 10px' }}>项目里还没有音色素材（先在「① 提取资产清单」里生成，或到素材库添加音色文件）</div>
            )}
            <div className="sta-modal-foot">
              {((voiceFor.meta || {}).voice) ? <button className="sta-btn" onClick={() => setVoice(voiceFor, '', '')}>清除已选音色</button> : null}
              <button className="sta-btn accent" onClick={() => setVoiceFor(null)}>关闭</button>
            </div>
          </div>
        </>
      )}

      {/* 角色卡版式弹窗 */}
      {layoutFor && (
        <>
          <div className="sta-modal-mask" onClick={() => setLayoutFor(null)} />
          <div className="sta-modal">
            <div className="sta-modal-t">角色卡版式 · {layoutFor.name || '角色'}</div>
            <div className="sta-voice-list">
              {LAYOUT_OPTS.map(op => (
                <button key={op} className={'sta-voice-item' + (((layoutFor.meta || {}).layout || '') === op ? ' on' : '')} onClick={() => setLayout(layoutFor, op)}>
                  <span className="sta-voice-n">{op}</span>
                  <span className="sta-voice-d">{op === '三视图' ? '正面 / 侧面 / 背面，一卡多用' : op === '多视图' ? '含表情与细节视角' : op === '半身像' ? '近景半身定妆' : '表情组：喜 / 怒 / 哀 / 惊'}</span>
                </button>
              ))}
            </div>
            <div className="sta-modal-foot">
              <button className="sta-btn accent" onClick={() => setLayoutFor(null)}>关闭</button>
            </div>
          </div>
        </>
      )}

      {/* 资产版本弹窗 */}
      {versionFor && (() => {
        const vf = list.find(x => x && x.id === versionFor.id) || versionFor
        const vm = vf.meta || {}
        const vers = Array.isArray(vm.versions) ? vm.versions.filter(v => v && v.path) : []
        const lockedV = !!vm.locked
        const switchTo = async (p) => {
          try {
            await post('/api/assets/' + encodeURIComponent(vf.id) + '/switch-version', { path: p })
            toast('已切换资产卡版本；用到它的段已标记提示词待更新')
            setVersionFor(null)
            if (reload) await reload()
          } catch (e) { toast('切换失败：' + (e.message || e)) }
        }
        return (
          <>
            <div className="sta-modal-mask" onClick={() => setVersionFor(null)} />
            <div className="sta-modal">
              <div className="sta-modal-t">资产版本 · {vf.name || ''}</div>
              {lockedV ? <div className="sta-empty" style={{ padding: '6px 0 10px' }}>该资产卡已锁定（版本固定），解除锁定后才能切换版本</div> : null}
              <div className="sta-voice-list">
                <div className="sta-voice-item on">
                  <span className="sta-voice-n">当前图 · {vm.version || 'v1'}{vm.model ? ' · ' + vm.model : ''}</span>
                  <span className="sta-voice-d">{(vf.path || '').split('/').pop() || '（无图）'}</span>
                </div>
                {vers.map((v, i) => (
                  <button key={(v.path || '') + i} className="sta-voice-item" disabled={lockedV} onClick={() => switchTo(v.path)} title="切换为这个历史版本">
                    <span className="sta-voice-n">历史版本 {i + 1}{v.model ? ' · ' + v.model : ''}</span>
                    <span className="sta-voice-d">{(v.path || '').split('/').pop() || ''} · 点击切换</span>
                  </button>
                ))}
                {!vers.length && <div className="sta-empty" style={{ padding: '10px 4px' }}>还没有历史版本（重新生成或替换素材后，旧图会自动保留为历史版本）</div>}
              </div>
              <div className="sta-modal-foot">
                <button className="sta-btn accent" onClick={() => setVersionFor(null)}>关闭</button>
              </div>
            </div>
          </>
        )
      })()}

      {edit && (
        <>
          <div className="sta-modal-mask" onClick={() => setEdit(null)} />
          <div className="sta-modal">
            <div className="sta-modal-t">编辑资产 · {CAT_LABEL[catOf(edit)]}｜{edit.name || ''}</div>
            <div className="sta-fld"><label>名称</label><input className="sta-in" value={edName} onChange={e => setEdName(e.target.value)} /></div>
            <div className="sta-fld"><label>描述</label><input className="sta-in" value={edDesc} onChange={e => setEdDesc(e.target.value)} /></div>
            <div className="sta-fld"><label>出图提示词</label><textarea className="sta-ta" rows={5} value={edPrompt} onChange={e => setEdPrompt(e.target.value)} /></div>
            <div className="sta-fld"><label>负面提示词（可选）</label><textarea className="sta-ta" rows={2} value={edNeg} onChange={e => setEdNeg(e.target.value)} placeholder="不想要的内容 / 画质瑕疵，如：deformed hands, blurry" /></div>
            <div className="sta-modal-foot">
              <button className="sta-btn" onClick={() => setEdit(null)}>取消</button>
              <button className="sta-btn accent" onClick={saveEdit}>保存</button>
            </div>
          </div>
        </>
      )}

      {preview && (
        <AssetLightbox asset={preview} onClose={() => setPreview(null)} onRegen={() => { const p = preview; setPreview(null); oneGen(p) }} />
      )}
    </div>
  )
}
