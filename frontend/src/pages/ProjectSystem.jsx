import React, { useState } from 'react'
import OutlineEditor from '../components/OutlineEditor.jsx'
import StoryboardPanel from '../components/StoryboardPanel.jsx'
import HistoryPanel from '../components/HistoryPanel.jsx'
import LibraryModal from '../components/LibraryModal.jsx'
import ProjectChat from '../components/ProjectChat.jsx'
import SegmentsPanel from '../components/SegmentsPanel.jsx'
import AssetsPanel from '../components/AssetsPanel.jsx'
import EditPanel from '../components/EditPanel.jsx'
import ScriptDir from '../components/ScriptDir.jsx'
import ProjectRail from '../components/ProjectRail.jsx'
import DeliveryCenter from '../components/DeliveryCenter.jsx'
import LinkPreviewModal from '../components/LinkPreviewModal.jsx'
import ScriptDeleteModal from '../components/ScriptDeleteModal.jsx'
import ProjectScriptPane from '../components/ProjectScriptPane.jsx'
import useProjectSystem from '../hooks/useProjectSystem.js'

export default function ProjectSystem({ pid, project, settings, now, query }) {
  const sys = useProjectSystem({ pid, project, settings, now, query })
  const [dcOpen, setDcOpen] = useState(false)

  if (!pid) return <div className="page"><div className="empty-tip">先在左侧新建或选择一个项目</div></div>

  const { mode, setMode, msg, onScrollBar, busy, uploading, upRef, onUploadScript, outlineTip, outlineBusy, saveOutline, outlineP,
    linkOpen, linkMap, linkConfirmed, confirmedScripts, linkBusy, linkTip, openLinks, closeLinks, cycleLink, autoLinks, setAllLinks, confirmLinks,
    shots, sbScript, setSbScript, epLabel, parseAssets, assetMap, genShot, history, histOpen, setHistOpen, restoreHist, fmtFull, loadHistory,
    scriptP, chatP, segP, assetsP, editP, dirP, railP, delTarget, setDelTarget, doDelete, Icon, ICONS, openCanvas, canvasLabel,
  } = sys
  return (
    <div className="psys">
      <input ref={upRef} type="file" accept=".txt,.md,.markdown,.docx,.text,.fountain" style={{ display: 'none' }} onChange={onUploadScript} />
      {/* 图标导航栏 */}
      <ProjectRail {...railP} pid={pid} onDelivery={() => setDcOpen(true)} />

      {/* 剧本模式的目录列 */}
      {mode === 'script' && <ScriptDir {...dirP} />}

      {/* 主区域 */}
      <section className={'psys-main' + (mode === 'script' ? ' psys-script-fit' : '')} onScroll={onScrollBar}>
        {mode === 'script' && <ProjectScriptPane {...scriptP} />}
        {mode === 'segments' && <SegmentsPanel {...segP} />}
        {mode === 'outline' && (
          <>
            <div className="psys-head">
              <div>
                <h2 className="psys-title">项目大纲 · {project?.name || '未命名项目'}</h2>
                <div className="psys-sub">故事梗概 · 世界观 · 人物 · 剧情主线{outlineTip ? ' · ' + outlineTip : ''}</div>
              </div>
              <div className="psys-head-actions">
                <button className="psys-ghost-btn" onClick={openCanvas} title="没发过画布会自动把整个项目发送到画布，再打开项目画布">{canvasLabel} →</button>
                <button className="psys-parse-btn" disabled={outlineBusy} onClick={() => saveOutline(false)}>{outlineBusy ? '保存中…' : '保存大纲'}</button>
              </div>
            </div>
            {msg && <div className="psys-msg">{msg}</div>}
            <OutlineEditor {...outlineP} />
          </>
        )}
        {mode === 'assets' && (<>{msg && <div className="psys-msg">{msg}</div>}<AssetsPanel {...assetsP} /></>)}
        {mode === 'storyboard' && (<>{msg && <div className="psys-msg">{msg}</div>}<StoryboardPanel {...{ shots, sbScript, setSbScript, scripts: scriptP.scripts, epLabel, parseAssets, openCanvas, canvasLabel, setMode, assetMap, genShot }} /></>)}
        {mode === 'edit' && (<>{msg && <div className="psys-msg">{msg}</div>}<EditPanel {...editP} /></>)}
        {mode === 'history' && (<>{msg && <div className="psys-msg">{msg}</div>}<HistoryPanel {...{ history, histOpen, setHistOpen, fmtFull, restoreHist, loadHistory, openCanvas, canvasLabel }} /></>)}
      </section>

      {/* 右侧短剧助手 */}
      <ProjectChat {...chatP} />

      {linkOpen && (
        <LinkPreviewModal
          segments={segP.segments} linkMap={linkMap} linkConfirmed={linkConfirmed} linkBusy={linkBusy} linkTip={linkTip}
          episodes={(segP.scripts || []).map((sc, i) => ({ id: sc.id, label: '第' + (i + 1) + '集', title: sc.title || '' }))}
          confirmedScripts={confirmedScripts || {}}
          onClose={closeLinks} onConfirm={confirmLinks} onCycle={cycleLink} onAuto={autoLinks} onSetAll={setAllLinks} onRefresh={openLinks} onParseAssets={parseAssets}
        />
      )}
      {delTarget && <ScriptDeleteModal delTarget={delTarget} onCancel={() => setDelTarget(null)} onConfirm={doDelete} />}
      <LibraryModal {...{ libOpen: chatP.libOpen, setLibOpen: chatP.setLibOpen, libScope: chatP.libScope, switchLibScope: chatP.switchLibScope, libTab: chatP.libTab, setLibTab: chatP.setLibTab, libQ: chatP.libQ, setLibQ: chatP.setLibQ, libSel: chatP.libSel, setLibSel: chatP.setLibSel, toggleLib: chatP.toggleLib, libShown: chatP.libShown, libLoading: chatP.libLoading, libKind: chatP.libKind, confirmLib: chatP.confirmLib }} />
      {dcOpen && <DeliveryCenter pid={pid} open={dcOpen} onClose={() => setDcOpen(false)} />}
    </div>
  )
}
