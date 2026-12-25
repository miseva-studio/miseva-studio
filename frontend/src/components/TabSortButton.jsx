import React, { useEffect, useRef, useState } from 'react'
import { get } from '../api.js'
import { effectiveOrder, saveTabOrder, readOrderMap, cleanOrder, buildExportPayload, importTabOrderPayload } from '../tabOrderStore.js'
import { toast } from '../ui.js'
import '../tabOrder.css'

/* 通用「页签排序」按钮 + 弹层：上移 / 下移 / 恢复默认 / 导出配置 / 导入配置；顺序按项目分别保存在当前浏览器。
   用法：父组件先 useTabOrder(scope, pid, defaults) 得到 order/keys/setOrder，再渲染此按钮并传入 order/onChange。 */
const pad2 = (n) => String(n).padStart(2, '0')
/* 记住上次勾选的复制目标（按作用域） */
const copySelKey = (scope) => 'aistudio_taborder_copy_sel_' + scope
const readCopySel = (scope) => {
  try {
    const raw = localStorage.getItem(copySelKey(scope))
    if (raw === null) return null
    const a = JSON.parse(raw)
    return Array.isArray(a) ? a.filter(x => typeof x === 'string') : null
  } catch (e) { return null }
}
const writeCopySel = (scope, arr) => { try { localStorage.setItem(copySelKey(scope), JSON.stringify(Array.isArray(arr) ? arr : [])) } catch (e) {} }
const projHasContent = (p) => (Number(p && p.shots) || 0) + (Number(p && p.scripts) || 0) + (Number(p && p.assets) || 0) > 0

export default function TabSortButton({
  scope, pid, order, defaults, labels = {}, onChange, onImported,
  title = '调整页签顺序', tip = '顺序按项目分别保存在当前浏览器；可导出配置同步到别的浏览器。',
  label = '⇅', wrapClass = '', btnClass = '', popClass = '', extraOps = [], defaultsByScope = {}, labelsByScope = {},
}) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState({})
  const [msg, setMsg] = useState('')
  const [copyOpen, setCopyOpen] = useState(false)
  const [projects, setProjects] = useState(null)
  const [copySel, setCopySel] = useState([])
  const [copyBusy, setCopyBusy] = useState(false)
  const ref = useRef(null)
  const fileRef = useRef(null)
  const keys = effectiveOrder(order || [], defaults)
  /* 弹层用 fixed 定位锚定按钮：避免被横向滚动容器（如 .scr-tabs overflow:auto）裁掉、被其他层遮住 */
  const computePos = () => {
    const el = ref.current && ref.current.querySelector('.tabord-btn')
    if (!el) return
    const r = el.getBoundingClientRect()
    const vw = window.innerWidth, vh = window.innerHeight
    const st = { '--tb-top': 'auto', '--tb-bottom': 'auto', '--tb-left': 'auto', '--tb-right': 'auto', '--tb-maxh': Math.max(220, vh - 16) + 'px' }
    if (el.closest('.psys-rail, .cxe-rail')) {
      st['--tb-left'] = Math.round(r.right + 6) + 'px'
      st['--tb-top'] = Math.max(8, Math.min(Math.round(r.top), Math.max(8, vh - 380))) + 'px'
    } else {
      st['--tb-right'] = Math.max(8, Math.round(vw - r.right)) + 'px'
      const below = vh - r.bottom - 6, above = r.top - 6
      if (below >= 380 || below >= above) { st['--tb-top'] = Math.round(r.bottom + 6) + 'px'; st['--tb-maxh'] = Math.max(220, below) + 'px' }
      else { st['--tb-bottom'] = Math.round(vh - r.top + 6) + 'px'; st['--tb-maxh'] = Math.max(220, above) + 'px' }
    }
    setPos(st)
  }
  const toggleOpen = () => { if (!open) computePos(); setOpen(v => !v) }
  useEffect(() => {
    if (!open) return
    const h = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false) }
    const onView = () => setOpen(false)
    document.addEventListener('mousedown', h)
    window.addEventListener('resize', onView)
    window.addEventListener('scroll', onView, true)
    return () => { document.removeEventListener('mousedown', h); window.removeEventListener('resize', onView); window.removeEventListener('scroll', onView, true) }
  }, [open])
  /* 切换项目：清掉复制面板里的旧项目列表 */
  useEffect(() => { setCopyOpen(false); setProjects(null); setCopySel([]) }, [scope, pid])

  const apply = (arr) => { onChange && onChange(arr); saveTabOrder(scope, pid, arr) }
  const move = (k, dir) => {
    const a = [...keys]
    const i = a.indexOf(k), j = i + dir
    if (i < 0 || j < 0 || j >= a.length) return
    ;[a[i], a[j]] = [a[j], a[i]]
    apply(a); setMsg('')
  }
  const reset = () => { apply([...defaults]); setMsg('已恢复默认顺序') }

  const doExport = (onlyCurrent = false) => {
    try {
      const allDefaults = { ...defaultsByScope, [scope]: defaults }
      const allLabels = { ...labelsByScope, [scope]: labels }
      const payload = buildExportPayload(pid, allDefaults, allLabels, { [scope]: keys }, { onlyCurrent })
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob); const a = document.createElement('a')
      const d = new Date(); const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`
      a.href = url; a.download = `miseva-tab-order-${onlyCurrent ? 'current-' : ''}${stamp}.json`; document.body.appendChild(a); a.click(); a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1200)
      setMsg(onlyCurrent ? '已导出当前项目页签顺序' : '已导出页签顺序配置（含各项目）')
    } catch (e) { setMsg('导出失败：' + (e.message || e)) }
  }

  const doImport = async (file) => {
    if (!file) return
    try {
      const data = JSON.parse(await file.text())
      const r = importTabOrderPayload(data, pid, { defaultsByScope: { ...defaultsByScope, [scope]: defaults } })
      if (!r.ok) { setMsg(r.msg || '导入失败：文件里没有可识别的页签顺序'); return }
      const own = pid ? readOrderMap(scope)[pid] : null
      if (Array.isArray(own)) onChange && onChange(cleanOrder(own, defaults))
      setMsg(`已导入 ${r.count} 条页签顺序` + (own ? '（当前项目已应用）' : '（不含当前项目）'))
      toast(`已导入页签顺序配置（${r.count} 条）`)
      if (onImported) onImported(r)
    } catch (e) { setMsg('导入失败：' + (e.message || '不是有效的 JSON 文件')) }
  }

  /* 把当前项目顺序复制到另一个项目（写入目标项目的 {pid: [...]}；不改变当前项目） */
  const loadProjects = async () => {
    if (copyBusy) return
    setCopyBusy(true)
    try {
      const r = await get('/api/projects')
      const raw = Array.isArray(r) ? r : ((r && (r.projects || r.items)) || [])
      const list = raw.filter(p => p && p.id && p.id !== pid)
      setProjects(list)
      const saved = readCopySel(scope)
      const valid = saved ? saved.filter(id => list.some(p => p.id === id)) : null
      const init = valid !== null ? valid : (list[0] ? [list[0].id] : [])
      setCopySel(init)
      if (saved !== null && valid.join('|') !== saved.join('|')) writeCopySel(scope, init)
    } catch (e) { setProjects([]); setMsg('读取项目列表失败：' + (e.message || e)) }
    finally { setCopyBusy(false) }
  }
  const toggleCopy = () => {
    const next = !copyOpen
    setCopyOpen(next); setMsg('')
    if (next && !projects) loadProjects()
  }
  const applyCopySel = (arr) => { setCopySel(arr); writeCopySel(scope, arr) }
  const toggleCopyItem = (id) => {
    const next = copySel.includes(id) ? copySel.filter(x => x !== id) : [...copySel, id]
    applyCopySel(next)
  }
  const toggleAllCopy = () => {
    const all = (projects || []).map(p => p.id)
    applyCopySel(copySel.length === all.length ? [] : all)
  }
  const selectContentCopy = () => {
    const ids = (projects || []).filter(projHasContent).map(p => p.id)
    applyCopySel(ids)
    setMsg(ids.length ? `已勾选 ${ids.length} 个带内容的项目` : '其它项目里没有带内容（剧本 / 分镜 / 素材）的项目')
  }
  const doCopy = () => {
    if (!pid) { setMsg('请先选择当前项目'); return }
    const targets = (projects || []).filter(p => copySel.includes(p.id) && p.id !== pid)
    if (!targets.length) { setMsg('请至少勾选一个其它项目'); return }
    try {
      targets.forEach(p => saveTabOrder(scope, p.id, keys))
      writeCopySel(scope, targets.map(p => p.id))
      const names = targets.map(p => p.name || p.id)
      const tip = names.length <= 3 ? names.join('、') : `${names.slice(0, 3).join('、')}…`
      setMsg(targets.length === 1
        ? `已把当前顺序复制到「${names[0]}」（${keys.length} 个页签）`
        : `已把当前顺序复制到 ${targets.length} 个项目：${tip}（共 ${keys.length} 个页签）`)
      toast(targets.length === 1 ? `已复制页签顺序到「${names[0]}」` : `已复制页签顺序到 ${targets.length} 个项目`)
      setCopyOpen(false); setCopySel([])
    } catch (e) { setMsg('复制失败：' + (e.message || e)) }
  }

  return (
    <span className={'tabord-wrap ' + (wrapClass || '')} ref={ref}>
      <button type="button" className={'tabord-btn ' + (btnClass || '') + (open ? ' on' : '')} title={title} onClick={toggleOpen}>{label}</button>
      {open && (
        <div className={'tabord-pop tabord-fixed ' + (popClass || '')} style={pos} onClick={e => e.stopPropagation()}>
          <div className="tabord-h"><b>{title}</b><button type="button" onClick={() => setOpen(false)} title="关闭">×</button></div>
          {tip ? <div className="tabord-tip">{tip}</div> : null}
          {keys.map((k, i) => (
            <div className="tabord-row" key={k}>
              <span className="tabord-no">{i + 1}</span><span>{labels[k] || k}</span><span className="tabord-grow" />
              <button type="button" disabled={i === 0} onClick={() => move(k, -1)} title="上移">↑</button>
              <button type="button" disabled={i === keys.length - 1} onClick={() => move(k, 1)} title="下移">↓</button>
            </div>
          ))}
          {extraOps.length ? (
            <div className="tabord-ops">
              {extraOps.map((o, i) => <button type="button" key={i} onClick={o.onClick} title={o.title || ''}>{o.label}</button>)}
            </div>
          ) : null}
          <div className="tabord-ops">
            <button type="button" onClick={toggleCopy} title="把当前项目的页签顺序复制到另一个项目（只改目标项目，不动当前项目）">{copyOpen ? '收起复制' : '复制到其它项目'}</button>
          </div>
          {copyOpen && (
            <div className="tabord-copy">
              {copyBusy && !projects ? <span className="tabord-tip">正在读取项目列表…</span> : null}
              {!copyBusy && projects && !projects.length ? <span className="tabord-tip">没有其它项目可复制</span> : null}
              {projects && projects.length ? (
                <>
                  <div className="tabord-copy-list">
                    {projects.map(p => {
                      const has = projHasContent(p)
                      const nS = Number(p.scripts) || 0, nH = Number(p.shots) || 0, nA = Number(p.assets) || 0
                      const stat = `剧${nS} · 镜${nH} · 素${nA}`
                      return (
                        <label className={'tabord-copy-item' + (has ? ' has' : '')} key={p.id} title={`${p.name || p.id} · ${stat}${has ? '（有内容）' : '（空项目）'}`}>
                          <input type="checkbox" checked={copySel.includes(p.id)} onChange={() => toggleCopyItem(p.id)} />
                          <span className="tabord-copy-name">{p.name || p.id}</span>
                          <span className="tabord-copy-stat">{stat}</span>
                        </label>
                      )
                    })}
                  </div>
                  <div className="tabord-copy-ops">
                    <button type="button" onClick={toggleAllCopy} title="一键勾选 / 取消勾选全部其它项目">{copySel.length === projects.length ? '取消全选' : '全选'}</button>
                    <button type="button" onClick={selectContentCopy} title="只勾选有内容（有剧本 / 分镜 / 素材）的其它项目">只选有内容</button>
                    <button type="button" disabled={!copySel.length || !!copyBusy} onClick={doCopy} title="把当前页签顺序复制到所选项目（会记住上次勾选）">应用{copySel.length > 1 ? `（${copySel.length} 个）` : ''}</button>
                  </div>
                </>
              ) : null}
            </div>
          )}
          <div className="tabord-ops">
            <button type="button" onClick={reset} title="恢复默认顺序">恢复默认</button>
            <button type="button" onClick={() => doExport(false)} title="导出页签顺序配置（JSON，含本机各项目的顺序）">导出全部</button>
            <button type="button" onClick={() => doExport(true)} title={`仅导出当前项目（${pid || '未选项目'}）的页签顺序，不带其它项目 id，适合交接`}>仅当前</button>
            <button type="button" onClick={() => fileRef.current && fileRef.current.click()} title="导入页签顺序配置：含 byPid 按项目套用；单个顺序数组应用到当前项目">导入配置</button>
            <input ref={fileRef} type="file" accept=".json,application/json" style={{ display: 'none' }}
              onChange={e => { const f = e.target.files && e.target.files[0]; if (f) doImport(f); e.target.value = '' }} />
          </div>
          {msg ? <div className="tabord-msg">{msg}</div> : null}
        </div>
      )}
    </span>
  )
}
