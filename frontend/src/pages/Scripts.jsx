import React, { useEffect, useRef, useState } from 'react'
import ScriptDoctor from '../components/ScriptDoctor.jsx'
import ScriptsTabContent from '../components/ScriptsTabContent.jsx'
import ScriptsHeader from '../components/ScriptsHeader.jsx'
import ScriptsModals from '../components/ScriptsModals.jsx'
import useScriptsStudio, { SCRIPTS_TABS, SCRIPTS_TAB_DEFAULT } from '../hooks/useScriptsStudio.js'
import '../tabOrder.css'

const pad2 = (n) => String(n).padStart(2, '0')
const TAB_ORDER_MAP_KEY = 'aistudio_scr_tab_order_by_pid'   // { pid: [tabKey,...] } 按项目分别记忆
const TAB_ORDER_LEGACY_KEY = 'aistudio_scr_tab_order'      // 旧版全局顺序，无专属记录时作为回退
const readOrderMap = () => {
  try { const m = JSON.parse(localStorage.getItem(TAB_ORDER_MAP_KEY) || 'null'); return (m && typeof m === 'object' && !Array.isArray(m)) ? m : {} } catch (e) { return {} }
}
const cleanOrder = (arr) => {
  if (!Array.isArray(arr)) return []
  const valid = new Set(SCRIPTS_TABS.map(([k]) => k))
  const out = []
  arr.forEach(k => { if (typeof k === 'string' && valid.has(k) && !out.includes(k)) out.push(k) })
  return out
}
const loadOrderFor = (pid) => {
  const own = pid ? (readOrderMap()[pid]) : null
  if (Array.isArray(own) && cleanOrder(own).length) return cleanOrder(own)
  try { const raw = JSON.parse(localStorage.getItem(TAB_ORDER_LEGACY_KEY) || 'null'); if (Array.isArray(raw) && cleanOrder(raw).length) return cleanOrder(raw) } catch (e) {}
  return [...SCRIPTS_TAB_DEFAULT]
}

export default function Scripts({ pid, now, query, projects, project, setProject, newProject, openWizard, settings }) {
  const studio = useScriptsStudio({ pid, now, query, settings })
  const [fs, setFs] = useState(false)
  const [docPop, setDocPop] = useState(false)
  const [tabOrder, setTabOrder] = useState(() => loadOrderFor(pid))
  const [tabSortOpen, setTabSortOpen] = useState(false)
  const [tabMsg, setTabMsg] = useState('')
  const tabSortRef = useRef(null)
  const tabFileRef = useRef(null)
  const tabLabel = Object.fromEntries(SCRIPTS_TABS.map(([k, lb]) => [k, lb]))
  const orderKeys = [...tabOrder.filter(k => tabLabel[k]), ...SCRIPTS_TAB_DEFAULT.filter(k => !tabOrder.includes(k))]
  const saveTabOrder = (arr) => {
    setTabOrder(arr)
    try { const map = readOrderMap(); map[pid] = arr; localStorage.setItem(TAB_ORDER_MAP_KEY, JSON.stringify(map)) } catch (e) {}
  }
  const moveTab = (k, dir) => { const a = [...orderKeys]; const i = a.indexOf(k), j = i + dir; if (i < 0 || j < 0 || j >= a.length) return; [a[i], a[j]] = [a[j], a[i]]; saveTabOrder(a); setTabMsg('') }
  const resetTabOrder = () => { saveTabOrder([...SCRIPTS_TAB_DEFAULT]); setTabMsg(`已恢复本项目默认顺序`) }
  const swapPlanScript = () => { const a = [...orderKeys]; const i = a.indexOf('plan'), j = a.indexOf('script'); if (i < 0 || j < 0) return; [a[i], a[j]] = [a[j], a[i]]; saveTabOrder(a); setTabMsg('') }
  /* 按项目分别记忆：切换项目时重新读取该项目自己的顺序（旧全局顺序作回退） */
  useEffect(() => { setTabOrder(loadOrderFor(pid)); setTabMsg('') }, [pid])
  /* 导出：当前项目顺序 + 本机所有项目的顺序配置（便于交接/多机同步） */
  const exportTabOrder = () => {
    try {
      const map = readOrderMap(); map[pid] = orderKeys
      const payload = { app: 'miseva', kind: 'scripts_tab_order', version: 1, current: pid, default: SCRIPTS_TAB_DEFAULT, byPid: map, labels: tabLabel, exportedAt: new Date().toISOString() }
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob); const a = document.createElement('a')
      const d = new Date(); const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`
      a.href = url; a.download = `miseva-tab-order-${stamp}.json`; document.body.appendChild(a); a.click(); a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1200)
      setTabMsg(`已导出页签顺序配置（${Object.keys(map).length} 个项目）`)
    } catch (e) { setTabMsg('导出失败：' + (e.message || e)) }
  }
  /* 导入：支持 { byPid: {pid:[...]} } 或 { order:[...] } / 纯数组（单项目顺序应用到当前项目） */
  const importTabOrderFile = async (file) => {
    if (!file) return
    try {
      const data = JSON.parse(await file.text())
      const map = readOrderMap(); let n = 0
      if (Array.isArray(data)) {
        const ord = cleanOrder(data); if (ord.length) { map[pid] = ord; n = 1 }
      } else if (data && typeof data === 'object') {
        const src = (data.byPid && typeof data.byPid === 'object' && !Array.isArray(data.byPid)) ? data.byPid : null
        if (src) {
          Object.entries(src).forEach(([k, v]) => { const ord = cleanOrder(v); if (k && ord.length) { map[k] = ord; n++ } })
        } else {
          const ord = cleanOrder(Array.isArray(data.order) ? data.order : (Array.isArray(data.tabs) ? data.tabs : []))
          if (ord.length) { map[pid] = ord; n = 1 }
        }
      }
      if (!n) { setTabMsg('导入失败：文件里没有可识别的页签顺序'); return }
      localStorage.setItem(TAB_ORDER_MAP_KEY, JSON.stringify(map))
      setTabOrder(loadOrderFor(pid))
      setTabMsg(`已导入 ${n} 个项目的页签顺序` + (map[pid] ? '（当前项目已应用）' : '（不含当前项目）'))
    } catch (e) { setTabMsg('导入失败：' + (e.message || '不是有效的 JSON 文件')) }
  }
  useEffect(() => {
    if (!tabSortOpen) return
    const h = (e) => { if (tabSortRef.current && !tabSortRef.current.contains(e.target)) setTabSortOpen(false) }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [tabSortOpen])

  useEffect(() => {
    document.body.classList.toggle('scr-fs-lock', fs)
    return () => { document.body.classList.remove('scr-fs-lock') }
  }, [fs])

  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      if (docPop) setDocPop(false)
      else if (fs) setFs(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [fs, docPop])

  if (!pid) return <div className="page"><div className="empty-tip">先在左侧新建或选择一个项目</div></div>

  const { askRemove, assets, busy, chars, content, cur, doneShots, exportShots, fileRef, flowSteps, hasCanvas, loadProjectData, msg, myShots, plan, save, setContent, setMsg, setTab, setTitle, tab, title, toCanvas, toCvBusy, toStoryboard, uploading } = studio
  const tabP = { askRemove, assets, busy, chars, content, cur, doneShots, exportShots, fileRef, flowSteps, hasCanvas, loadProjectData, msg, myShots, pad2, pid, plan, save, setContent, setMsg, setTab, setTitle, tab, title, toCanvas, toCvBusy, toStoryboard, uploading, project, now, list: studio.list, open: studio.open,
    create: studio.create, createNext: studio.createNext, askResplit: studio.askResplit, resplitting: studio.resplitting, needContent: studio.needContent,
    segments: studio.segments, linkMap: studio.linkMap, linkConfirmed: studio.linkConfirmed, linkBusy: studio.linkBusy, linkTip: studio.linkTip,
    cycleLink: studio.cycleLink, autoLinks: studio.autoLinks, setAllLinks: studio.setAllLinks, confirmLinks: studio.confirmLinks, refreshLinks: studio.refreshLinks,
    scriptHistOpen: studio.scriptHistOpen, setScriptHistOpen: studio.setScriptHistOpen, scriptHistList: studio.scriptHistList, scriptHistBusy: studio.scriptHistBusy, openScriptHistory: studio.openScriptHistory, restoreScriptHistory: studio.restoreScriptHistory }

  const doctor = <ScriptDoctor pid={pid} script={cur} scriptTitle={title} scriptContent={content} onApply={studio.applyDoctor} tab={tab} list={studio.list} open={studio.open} onTab={setTab} onReload={async () => { try { await studio.load() } catch (e) {} await studio.loadProjectData(); if (now) now() }} />
  const toggleFs = () => {
    setFs(v => {
      const next = !v
      if (next) setDocPop(false)
      return next
    })
  }

  return (
    <div className={'page scr-page' + (fs ? ' scr-fs' : '')}>
      <ScriptsHeader {...{ askRemove, content, create: studio.create, cur, doResplit: studio.doResplit, fileRef, list: studio.list, menuOpen: studio.menuOpen, menuRef: studio.menuRef, newProject, openWizard, onPickFile: studio.onPickFile, open: studio.open, pid, project, projects, resplitting: studio.resplitting, setMenuOpen: studio.setMenuOpen, setProject, setResplitAsk: studio.setResplitAsk, settings, tab, uploading, kbInfo: studio.kbInfo, fs, onToggleFs: toggleFs }} />

      <ScriptsModals {...{ content, cur, delTarget: studio.delTarget, doRemove: studio.doRemove, doResplit: studio.doResplit, list: studio.list, mergeDuplicates: studio.mergeDuplicates, notice: studio.notice, resplitAsk: studio.resplitAsk, resplitTip: studio.resplitTip, resplitting: studio.resplitting, setDelTarget: studio.setDelTarget, setNotice: studio.setNotice, setResplitAsk: studio.setResplitAsk, setResplitTip: studio.setResplitTip,
        scriptHistOpen: studio.scriptHistOpen, setScriptHistOpen: studio.setScriptHistOpen, scriptHistList: studio.scriptHistList, scriptHistBusy: studio.scriptHistBusy, restoreScriptHistory: studio.restoreScriptHistory }} />

      <div className="scr-tabs">
        {orderKeys.map(k => (
          <button key={k} className={'scr-tab' + (tab === k ? ' active' : '')} onClick={() => setTab(k)}>{tabLabel[k]}</button>
        ))}
        <span className="scr-tabs-grow" />
        <div className="scr-tab-sort-wrap" ref={tabSortRef}>
          <button className={'scr-tab-sort' + (tabSortOpen ? ' on' : '')} onClick={() => setTabSortOpen(v => !v)} title="调整项目内视图页签的命名 / 顺序（存在当前浏览器）">⇅ 排序</button>
          {tabSortOpen && (
            <div className="scr-tab-sort-pop" onClick={e => e.stopPropagation()}>
              <div className="scr-tab-sort-h"><b>项目内视图顺序</b><button onClick={() => setTabSortOpen(false)} title="关闭">×</button></div>
              <div className="scr-tab-sort-tip">默认对齐参考：概览 → 剧本 → 素材 → 项目分工 → 导演台 → 交付 → 创作方案（故事档案 / 镜头衔接 / 后期工作台为扩展项）。顺序按项目分别保存在当前浏览器，不影响其他项目与其它人；可导出配置同步到别的浏览器。</div>
              {orderKeys.map((k, i) => (
                <div className="scr-tab-sort-row" key={k}>
                  <span className="scr-tab-sort-no">{i + 1}</span><span>{tabLabel[k]}</span>
                  <span className="scr-tabs-grow" />
                  <button disabled={i === 0} onClick={() => moveTab(k, -1)} title="上移">↑</button>
                  <button disabled={i === orderKeys.length - 1} onClick={() => moveTab(k, 1)} title="下移">↓</button>
                </div>
              ))}
              <div className="scr-tab-sort-ops">
                <button onClick={swapPlanScript} title="快速调换「剧本」与「创作方案」的位置">剧本 ↔ 创作方案</button>
                <button onClick={resetTabOrder} title="恢复参考对齐的默认顺序">恢复默认顺序</button>
              </div>
              <div className="scr-tab-sort-ops">
                <button onClick={exportTabOrder} title="导出当前项目及本机各项目的页签顺序配置（JSON）">导出配置</button>
                <button onClick={() => tabFileRef.current && tabFileRef.current.click()} title="导入页签顺序配置：含 byPid 则按项目套用；单个顺序数组则应用到当前项目">导入配置</button>
                <input ref={tabFileRef} type="file" accept=".json,application/json" style={{ display: 'none' }} onChange={e => { const f = e.target.files && e.target.files[0]; if (f) importTabOrderFile(f); e.target.value = '' }} />
              </div>
              {tabMsg ? <div className="scr-tab-sort-msg">{tabMsg}</div> : null}
            </div>
          )}
        </div>
      </div>

      <div className="scr-body">
        <div className="scr-main panel">
          <ScriptsTabContent {...tabP} />
        </div>
        {fs ? (
          <>
            {/* 全屏模式：剧本医生用 JS 控制宽度滑出，推动左侧内容变窄（不遮罩、宽度保持 320px） */}
            <div className={'scr-doc-slide' + (docPop ? ' open' : '')} aria-hidden={!docPop}>
              <div className="scr-doc-slide-in">
                <button className="scr-doc-pop-x" onClick={() => setDocPop(false)} title="收起剧本医生">×</button>
                {doctor}
              </div>
            </div>
            {!docPop && <button className="scr-doc-pop" onClick={() => setDocPop(true)} title="展开剧本医生">剧本医生</button>}
          </>
        ) : doctor}
      </div>
    </div>
  )
}
