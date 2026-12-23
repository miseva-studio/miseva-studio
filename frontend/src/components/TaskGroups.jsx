import React from 'react'
import { STATUS_TEXT, TABS, TYPE_LABEL, fmtFull, fmtTime, taskDetail, taskName, taskSource, typeLabel } from '../tasksConstants.js'

/* 任务中心 · 任务列表卡片：筛选条 / 分组 / 表格行 / 展开详情 */
export default function TaskGroups(P) {
  const {
    armRemove, clearFinished, confirmClear, confirmId, counts, exp, filtered, gotoEngine, groups, load, openGroups,
    openTask, pMap, pf, projects, q, setExp, setPf, setQ, setStatus, setTf, status, stopTask, sys, tasks, tf,
    toggleGroup, viewResult,
  } = P

  const renderRows = (list) => (
    <table className="td-table tc-inner-table">
      <thead>
        <tr>
          <th className="td-c-type">任务类型</th>
          <th className="td-c-name">任务名称</th>
          <th className="td-c-prog">进度</th>
          <th className="td-c-state">队列 / 状态</th>
          <th className="td-c-ops">操作</th>
        </tr>
      </thead>
      <tbody>
        {list.map(t => (
          <React.Fragment key={t.id}>
            <tr>
              <td className="td-type" title={typeLabel(t)}>{typeLabel(t)}</td>
              <td>
                <div className={'td-name' + (t.status === 'failed' ? ' fail' : '')} title={taskName(t)}>{taskName(t)}</div>
                <div className={'td-sub' + (t.status === 'failed' ? ' fail' : '')} title={t.status === 'failed' ? (t.error || '') : ''}>
                  {t.status === 'failed' ? (t.error || fmtTime(t.created_at)) : fmtTime(t.created_at)}
                </div>
              </td>
              <td>
                <div className={'td-prog' + (t.status === 'failed' ? ' fail' : '')}>{t.status === 'failed' ? '失败' : `${t.progress ?? 0}%`}</div>
                <div className="td-bar">
                  <span className={'st-' + t.status} style={{ width: (t.status === 'failed' ? 28 : Math.max(t.status === 'done' ? 100 : 3, Math.min(100, t.progress || 0))) + '%' }} />
                </div>
              </td>
              <td>
                <div className={'td-state ' + t.status}>{STATUS_TEXT[t.status] || t.status}</div>
                <div className="td-state-sub" title={taskDetail(t)}>{taskSource(t)} · {taskDetail(t)}</div>
              </td>
              <td>
                <div className="td-ops">
                  {t.status === 'done'
                    ? <button onClick={() => viewResult(t)}>查看结果</button>
                    : <button onClick={() => setExp(exp === t.id ? '' : t.id)}>查看任务详情</button>}
                  <button onClick={() => openTask(t)}>打开任务</button>
                  {(t.status === 'running' || t.status === 'pending') && <button className="stop-btn" onClick={() => stopTask(t)}>停止</button>}
                  {!t.virtual && <button className={confirmId === t.id ? 'del-armed' : ''} onClick={() => armRemove(t)}>{confirmId === t.id ? '再次点击：确认删除记录' : '删除记录'}</button>}
                </div>
              </td>
            </tr>
            {exp === t.id && (
              <tr className="tc-expandrow">
                <td colSpan={5}>
                  <div className="tc-expand">
                    <div className="tc-expand-grid">
                      <div><span>任务 ID</span><b>{t.id}</b></div>
                      <div><span>创建时间</span><b>{fmtFull(t.created_at)}</b></div>
                      <div><span>来源</span><b>{taskSource(t)}</b></div>
                      <div><span>所属项目</span><b>{t.project_id ? (pMap[t.project_id] || t.project_id) : '未关联项目'}</b></div>
                    </div>
                    {t.error && <div className="tc-expand-sec"><span>错误信息</span><pre className="err">{t.error}</pre></div>}
                    <div className="tc-expand-sec"><span>任务参数</span><pre>{JSON.stringify(t.payload || {}, null, 2)}</pre></div>
                    <div className="tc-expand-sec"><span>执行结果</span><pre>{JSON.stringify(t.result || {}, null, 2)}</pre></div>
                  </div>
                </td>
              </tr>
            )}
          </React.Fragment>
        ))}
      </tbody>
    </table>
  )

  return (
    <div className="tc-card">
      <div className="tc-row tc-row-wrap">
        <div className="tc-title-wrap">
          <b className="tc-title">任务列表</b>
          <span className="tc-muted">历史自动保存 · 点击展开详情</span>
        </div>
        <div className="tc-head-right">
          <span className="tc-meta">{sys?.gpu?.total_gb ? `GPU ${sys.gpu.total_gb}G` : '本机无显卡'} · {sys?.comfy?.online ? 'ComfyUI 在线' : '外部 API'} · 运行 {counts.running} · 排队 {counts.pending} · 完成 {counts.done} · 失败 {counts.failed}</span>
          <div className="tc-btns">
            <button onClick={gotoEngine}>调度中心 →</button>
            <button onClick={load}>刷新</button>
            <button className={confirmClear ? 'del-armed' : ''} onClick={clearFinished}>{confirmClear ? '再次点击：确认清理' : '清理已结束任务'}</button>
          </div>
        </div>
      </div>

      <div className="tc-filter-row">
        <div className="tc-tabs">
          {TABS.map(([k, lb]) => (
            <button key={k} className={'tc-tab' + (status === k ? ' active' : '')} onClick={() => setStatus(k)}>
              {lb} {k === 'all' ? tasks.length : (counts[k] ?? 0)}
            </button>
          ))}
        </div>
        <div className="tc-selects">
          <select value={pf} onChange={e => setPf(e.target.value)}>
            <option value="">全部项目</option>
            {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            <option value="__none__">未关联项目</option>
          </select>
          <select value={tf} onChange={e => setTf(e.target.value)}>
            <option value="">全部任务类型</option>
            {Object.entries(TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
      </div>
      <input className="tc-search" value={q} onChange={e => setQ(e.target.value)} placeholder="搜索任务名称、类型或项目" />

      <div className="tc-groups">
        {groups.map(g => {
          const open = openGroups.has(g.key)
          return (
            <div className="tc-group" key={g.key}>
              <div className="tc-group-head" onClick={() => toggleGroup(g.key)}>
                <span className="tc-arrow">{open ? '⌄' : '›'}</span>
                <span className="tc-group-name" title={g.name}>{g.name}</span>
                <span className="tc-group-badges">
                  {g.counts.running > 0 && <span className="tc-gb running">进行中 {g.counts.running}</span>}
                  {g.counts.pending > 0 && <span className="tc-gb pending">排队 {g.counts.pending}</span>}
                  {g.counts.done > 0 && <span className="tc-gb done">完成 {g.counts.done}</span>}
                  {g.counts.failed > 0 && <span className="tc-gb failed">失败 {g.counts.failed}</span>}
                  {g.counts.cancelled > 0 && <span className="tc-gb failed">已停止 {g.counts.cancelled}</span>}
                  <span className="tc-gb total">共 {g.tasks.length} 项</span>
                </span>
              </div>
              {open && <div className="tc-group-body">{renderRows(g.tasks)}</div>}
            </div>
          )
        })}
        {!groups.length && <div className="tc-empty">{tasks.length ? '没有找到符合条件的任务' : '暂无任务记录'}</div>}
      </div>
      <div className="tc-shown">已显示全部 {filtered.length} 条记录</div>
    </div>
  )
}
