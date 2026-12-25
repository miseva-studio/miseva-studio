import React, { useEffect, useState } from 'react'
import ScriptDoctor from '../components/ScriptDoctor.jsx'
import ScriptsTabContent from '../components/ScriptsTabContent.jsx'
import ScriptsHeader from '../components/ScriptsHeader.jsx'
import ScriptsModals from '../components/ScriptsModals.jsx'
import TabSortButton from '../components/TabSortButton.jsx'
import useScriptsStudio, { SCRIPTS_TABS, SCRIPTS_TAB_DEFAULT } from '../hooks/useScriptsStudio.js'
import { loadTabOrder, saveTabOrder as saveScopeOrder } from '../tabOrderStore.js'
import '../tabOrder.css'

const pad2 = (n) => String(n).padStart(2, '0')
const loadOrderFor = (pid) => loadTabOrder('scripts', pid, SCRIPTS_TAB_DEFAULT)
const SCRIPTS_ORDER_TIP = '默认按创作流程排序：概览 → 剧本 → 创作方案 → 故事档案 → 镜头衔接 → 素材 → 导演台 → 项目分工 → 后期工作台 → 交付。顺序按项目分别保存在当前浏览器，不影响其他项目与其它人；可导出配置同步到别的浏览器。'

export default function Scripts({ pid, now, query, projects, project, setProject, newProject, openWizard, settings }) {
  const studio = useScriptsStudio({ pid, now, query, settings })
  const [fs, setFs] = useState(false)
  const [docPop, setDocPop] = useState(false)
  const [tabOrder, setTabOrder] = useState(() => loadOrderFor(pid))
  const tabLabel = Object.fromEntries(SCRIPTS_TABS.map(([k, lb]) => [k, lb]))
  const orderKeys = [...tabOrder.filter(k => tabLabel[k]), ...SCRIPTS_TAB_DEFAULT.filter(k => !tabOrder.includes(k))]
  const saveTabOrder = (arr) => { setTabOrder(arr); saveScopeOrder('scripts', pid, arr) }
  const swapPlanScript = () => { const a = [...orderKeys]; const i = a.indexOf('plan'), j = a.indexOf('script'); if (i < 0 || j < 0) return; [a[i], a[j]] = [a[j], a[i]]; saveTabOrder(a) }
  /* 按项目分别记忆：切换项目时重新读取该项目自己的顺序（旧全局顺序作回退） */
  useEffect(() => { setTabOrder(loadOrderFor(pid)) }, [pid])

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
    segments: studio.segments, linkMap: studio.linkMap, linkConfirmed: studio.linkConfirmed, linkConfirmedByScript: studio.linkConfirmedByScript, linkBusy: studio.linkBusy, linkTip: studio.linkTip,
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
        <TabSortButton scope="scripts" pid={pid} order={tabOrder} defaults={SCRIPTS_TAB_DEFAULT} labels={tabLabel} onChange={setTabOrder}
          defaultsByScope={{ scripts: SCRIPTS_TAB_DEFAULT }} labelsByScope={{ scripts: tabLabel }} title="项目内视图顺序" tip={SCRIPTS_ORDER_TIP}
          label="⇅ 排序" wrapClass="scr-tab-sort-wrap" btnClass="scr-tab-sort"
          extraOps={[{ label: '剧本 ↔ 创作方案', title: '快速调换「剧本」与「创作方案」的位置', onClick: swapPlanScript }]} />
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
