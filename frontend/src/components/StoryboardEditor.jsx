import React from 'react'
import Assistant from './StoryboardAssistant.jsx'

export default function StoryboardEditor(P) {
  const { applyAssistant, asset, assetMap, backList, batchGenAll, busy, cur, curSec, draft, durationSec, epIdx, exportScript, fmtDur, gen, insertAsset, isVideo, kindName, libGroups, libQ, list, pad2, pid, projectAssets, projectName, refAssets, script, openCanvas, canvasLabel, setCurIdx, setDraft, setLibQ, toast, toastTip } = P
  return (

    <div className="page sbx-page sbx-editor-page">
      {toast && <div className="sbx-toast">{toast}</div>}
      <div className="sbx-top">
        <button className="sbx-back" onClick={backList}>← 返回列表</button>
        <div className="sbx-ep-title">第 {epIdx + 1} 集：{script.title || '故事板'}</div>
        <div className="sbx-top-right">
          <span className="sbx-sub">片段 {cur ? pad2(cur.idx) : '--'} / {pad2(list.length)} · {list.filter(s => s.status === 'done').length}/{list.length} 已出画面</span>
          <button className="sbx-btn" onClick={() => exportScript(script, list, epIdx + 1)}>导出</button>
          <button className="sbx-btn" onClick={openCanvas} title="没发过画布会自动把整个项目发送到画布（项目 → 各集 → 各分段：素材连线 + 分镜）；已发送过则直接打开项目画布">{canvasLabel || '在画布里编辑'}</button>
        </div>
      </div>

      {!list.length ? (
        <div className="sbx-empty">
          <div>这一集还没有分镜</div>
          <span className="sbx-sub">去「剧本」页选中这一集，点「一键生成分镜」</span>
          <button className="sbx-btn" onClick={backList}>← 返回列表</button>
        </div>
      ) : (
        <div className="sbx-body">
          {/* 资产库 */}
          <aside className="sbx-lib">
            <div className="sbx-lib-head">
              <b>资产库</b>
              <button className="sbx-lib-add" title="去素材库" onClick={() => { location.hash = '#/assets' }}>＋</button>
            </div>
            <input className="sbx-lib-search" value={libQ} onChange={e => setLibQ(e.target.value)} placeholder="搜索资产库" />
            <div className="sbx-lib-groups">
              {libGroups.map(g => (
                <div key={g.k} className="sbx-lib-group">
                  <div className="sbx-lib-gt">{kindName(g.k)} <span>{g.items.length}</span></div>
                  {g.items.map(a => (
                    <button key={a.id} className="sbx-lib-item" title={'点击引用到当前镜头：' + (a.name || '')} onClick={() => insertAsset(a)}>
                      <span className="sbx-lib-thumb">
                        {a.url && !isVideo(a) ? <img src={a.url} alt="" loading="lazy" /> : <i>{isVideo(a) ? '▶' : '♪'}</i>}
                      </span>
                      <span className="sbx-lib-name">{a.name || a.path || a.id}</span>
                    </button>
                  ))}
                </div>
              ))}
              {!libGroups.length && <div className="sbx-lib-empty">还没有资产，点击右上角 ＋ 去素材库登记角色、场景、道具</div>}
            </div>
          </aside>

          {/* 中间编辑区 */}
          <section className="sbx-mid">
            <div className="sbx-main">
              <div className="sbx-prompt-col">
                <div className="sbx-frag-head">
                  <b>片段 {pad2(cur.idx)}</b>
                  <span className="sbx-chip">{cur.shot_size || '未设景别'}</span>
                  <span className="sbx-chip">{cur.duration || fmtDur(curSec)}</span>
                  {cur.scene && <span className="sbx-chip" title={cur.scene}>{cur.scene}</span>}
                </div>
                <div className="sbx-refs">
                  {asset && (
                    <span className="sbx-ref">
                      {isVideo(asset) ? <video src={asset.url} muted /> : <img src={asset.url} alt="" />}
                    </span>
                  )}
                  {refAssets.slice(0, 2).map(a => (
                    <span key={a.id} className="sbx-ref" title={a.name} onClick={() => insertAsset(a)}>
                      {isVideo(a) ? <video src={a.url} muted /> : <img src={a.url} alt="" />}
                    </span>
                  ))}
                  <button className="sbx-ref sbx-ref-add" title="去素材库添加" onClick={() => { location.hash = '#/assets' }}>＋</button>
                </div>
                {cur.title && <div className="sbx-shot-title">{cur.title}</div>}
                <textarea className="sbx-prompt" value={draft} onChange={e => setDraft(e.target.value)}
                  placeholder="描述这一镜的画面、人物、光线和运镜… 修改后会自动保存" />
                {cur.dialogue && <div className="sbx-dialogue"><b>台词</b>{cur.dialogue}</div>}
                <div className="sbx-tools">
                  <button className="sbx-tool-btn" title="把当前资产引用到提示词" onClick={() => { const a = refAssets[0] || projectAssets[0]; if (a) insertAsset(a); else toastTip('还没有资产，请先去素材库添加') }}>▣ 引用</button>
                  <button className="sbx-tool-btn" onClick={() => toastTip('提示词会自动保存')}>✓ 已保存</button>
                  <span className="sbx-tool-dur">◎ {curSec}s</span>
                  <button className="sbx-gen-btn" disabled={busy[cur.id] || cur.status === 'generating'} onClick={() => gen(cur, true)}>
                    {cur.status === 'generating' || busy[cur.id] ? '生成中…' : (asset ? '重新生成画面' : '生成画面')}
                  </button>
                </div>
              </div>

              <div className="sbx-preview-col">
                <div className="sbx-preview-box">
                  {asset ? (
                    isVideo(asset)
                      ? <video className="sbx-preview-media" src={asset.url} controls playsInline />
                      : <img className="sbx-preview-media" src={asset.url} alt="" />
                  ) : (
                    <div className="sbx-preview-ph">
                      <span>{cur.status === 'generating' ? '正在生成画面…' : (cur.status === 'failed' ? '上次生成失败' : '待生成画面')}</span>
                      <button className="sbx-btn primary" disabled={busy[cur.id] || cur.status === 'generating'} onClick={() => gen(cur, true)}>
                        {cur.status === 'generating' || busy[cur.id] ? '生成中…' : '生成画面'}
                      </button>
                    </div>
                  )}
                  <span className="sbx-pv-badge">{cur.status === 'generating' ? '生成中' : asset ? '已完成' : cur.status === 'failed' ? '失败' : '待生成'}</span>
                  <button className="sbx-render-btn" disabled={busy[cur.id] || cur.status === 'generating'} onClick={() => gen(cur, true)}>渲染成片</button>
                  <div className="sbx-player">
                    <span>▶</span>
                    <div className="sbx-player-bar"><i /></div>
                    <span>00:00 / 00:{pad2(Math.round(curSec))}</span>
                  </div>
                </div>
                <div className="sbx-preview-meta">
                  <span>{cur.title || '未命名镜头'}</span>
                  <span>{cur.camera ? '运镜：' + cur.camera : ''}</span>
                </div>
              </div>
            </div>

            <div className="sbx-strip-tools">
              <button onClick={batchGenAll}>☷ 批量生成画面</button>
              <button onClick={() => toastTip('发布预剪：后续版本接入一键合成')}>▷ 发布预剪</button>
              <button onClick={batchGenAll}>✦ 智能预演</button>
              <button onClick={() => toastTip('3D 预演：后续版本接入')}>◈ 3D 预演</button>
              <span className="sbx-strip-sp" />
              <button onClick={() => toastTip('字幕功能后续版本接入')}>CC 添加字幕</button>
              <button onClick={() => toastTip('配乐请到「视频」或工作流库选择 AI 配乐')}>♫ 生成配乐</button>
              <button onClick={() => toastTip('多轨编辑器后续版本接入')}>▤ 多轨编辑器</button>
            </div>
            <div className="sbx-strip">
              {list.map((s, i) => {
                const a = s.asset_id ? assetMap[s.asset_id] : null
                return (
                  <button key={s.id} className={'sbx-strip-card' + (cur && s.id === cur.id ? ' active' : '')} onClick={() => setCurIdx(i)}>
                    <span className="sbx-strip-thumb">
                      {a && a.url ? (isVideo(a) ? <video src={a.url} muted /> : <img src={a.url} alt="" />) : <i>{s.status === 'generating' ? '…' : '▶'}</i>}
                    </span>
                    <span className="sbx-strip-name">片段 {pad2(s.idx)} · {durationSec(s)}s</span>
                    <span className={'sbx-strip-st' + (s.status === 'done' ? ' ok' : s.status === 'failed' ? ' bad' : '')}>{s.status === 'done' ? '已完成' : s.status === 'generating' ? '生成中' : s.status === 'failed' ? '失败' : '待生成'}</span>
                  </button>
                )
              })}
              <button className="sbx-strip-add" onClick={() => { location.hash = '#/scripts' }} title="去剧本页调整分镜">＋</button>
            </div>
          </section>

          {/* 短剧助手 */}
          <Assistant pid={pid} projectName={projectName} curShot={cur} onApply={applyAssistant} />
        </div>
      )}
    </div>
  )
}
