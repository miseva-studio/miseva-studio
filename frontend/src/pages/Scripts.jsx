import React, { useEffect, useRef, useState } from 'react'
import ScriptDoctor from '../components/ScriptDoctor.jsx'
import ScriptsTabContent from '../components/ScriptsTabContent.jsx'
import ScriptsHeader from '../components/ScriptsHeader.jsx'
import ScriptsModals from '../components/ScriptsModals.jsx'
import useScriptsStudio, { SCRIPTS_TABS, SCRIPTS_TAB_DEFAULT } from '../hooks/useScriptsStudio.js'
import '../tabOrder.css'

const pad2 = (n) => String(n).padStart(2, '0')

export default function Scripts({ pid, now, query, projects, project, setProject, newProject, openWizard, settings }) {
  const studio = useScriptsStudio({ pid, now, query, settings })
  const [fs, setFs] = useState(false)
  const [docPop, setDocPop] = useState(false)
  const [tabOrder, setTabOrder] = useState(() => {
    try { const raw = JSON.parse(localStorage.getItem('aistudio_scr_tab_order') || 'null'); if (Array.isArray(raw)) return raw } catch (e) {}
    return SCRIPTS_TAB_DEFAULT
  })
  const [tabSortOpen, setTabSortOpen] = useState(false)
  const tabSortRef = useRef(null)
  const tabLabel = Object.fromEntries(SCRIPTS_TABS.map(([k, lb]) => [k, lb]))
  const orderKeys = [...tabOrder.filter(k => tabLabel[k]), ...SCRIPTS_TAB_DEFAULT.filter(k => !tabOrder.includes(k))]
  const saveTabOrder = (arr) => { setTabOrder(arr); try { localStorage.setItem('aistudio_scr_tab_order', JSON.stringify(arr)) } catch (e) {} }
  const moveTab = (k, dir) => { const a = [...orderKeys]; const i = a.indexOf(k), j = i + dir; if (i < 0 || j < 0 || j >= a.length) return; [a[i], a[j]] = [a[j], a[i]]; saveTabOrder(a) }
  const resetTabOrder = () => saveTabOrder([...SCRIPTS_TAB_DEFAULT])
  const swapPlanScript = () => { const a = [...orderKeys]; const i = a.indexOf('plan'), j = a.indexOf('script'); if (i < 0 || j < 0) return; [a[i], a[j]] = [a[j], a[i]]; saveTabOrder(a) }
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
              <div className="scr-tab-sort-tip">默认对齐参考：概览 → 剧本 → 素材 → 项目分工 → 导演台 → 交付 → 创作方案（故事档案 / 镜头衔接 / 后期工作台为扩展项）。顺序只保存在当前浏览器，不影响其他页签与其它人。</div>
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
