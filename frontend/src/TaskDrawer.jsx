import React, { useEffect, useRef, useState } from 'react'
import { del, post } from './api.js'
import { uiAlert } from './ui.js'

const TYPE_LABEL = { image: '图片', video: '视频', prompt: '提示词', script: '剧本', asset: '资产', polish: '润色', workflow: '工作流', chat: 'AI 对话', llm: '大模型', canvas: '画布' }
const KIND_LABEL = {
  chat: 'AI 对话', storyboard: '剧本', resplit: '剧本', segments: '剧本', segments_all: '剧本', transitions: '剧本',
  shot_prompt: '提示词', prompt_fix: '提示词', prompt_translate: '提示词',
  asset_extract: '资产', asset_optimize: '资产', polish: '润色', take: '视频',
}
const typeLabel = (t) => {
  if (!t) return '任务'
  const k = (t.payload || {}).kind
  if (t.type === 'llm' && KIND_LABEL[k]) return KIND_LABEL[k]
  return TYPE_LABEL[t.type] || t.type || '任务'
}
const STATUS_TEXT = { pending: '排队', running: '进行中', done: '已完成', failed: '失败', cancelled: '已停止' }
const TITLES = { pending: '排队', running: '进行中', done: '已完成', failed: '失败', cancelled: '已停止', all: '全部任务' }
const EMPTY = { pending: '没有排队的任务', running: '没有进行中的任务', done: '没有已完成的任务', failed: '没有失败的任务', cancelled: '没有已停止的任务', all: '暂无任务' }
const PAGE_OF = { image: '#/images', video: '#/video', workflow: '#/workflows', prompt: '#/scripts', script: '#/scripts', asset: '#/scripts' }

const fmtTime = (t) => {
  if (!t) return '—'
  const d = new Date(t * 1000)
  const p = (v) => String(v).padStart(2, '0')
  return `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

const taskName = (t) => {
  const p = t.payload || {}, r = t.result || {}
  const s = p.prompt || r.prompt || p.name || p.title || p.workflow || p.wid || p.shot_id || ''
  return String(s).trim() || typeLabel(t)
}

const taskSource = (t) => {
  const p = t.payload || {}, r = t.result || {}
  if (p.source || r.source) return p.source || r.source
  if (p.provider_id || r.provider) return '云端'
  return '本机'
}

const taskDetail = (t) => {
  const p = t.payload || {}, r = t.result || {}
  if (t.status === 'failed') return t.error || '执行失败'
  if (t.status === 'done') {
    const a = Array.isArray(r.assets) ? r.assets[0] : null
    const path = r.path || r.url || r.message || (a && (a.path || a.url || a.filename)) || ''
    if (path) return '已完成：' + String(path)
    if (r.asset_id) return '已生成素材 ' + r.asset_id
    return '执行完成'
  }
  const tip = p.prompt ? '：' + String(p.prompt).slice(0, 40) : ''
  if (t.status === 'running') return '正在执行' + tip
  return '等待调度' + tip
}

const resultUrl = (t) => {
  const r = t.result || {}
  const clean = (u) => String(u).replace(/^\/+/, '')
  if (r.url) return r.url
  if (r.path) return '/media/' + clean(r.path).replace(/^media\//, '')
  const a = Array.isArray(r.assets) ? r.assets[0] : null
  if (a) {
    if (a.url) return a.url
    if (a.path) return '/media/' + clean(a.path)
  }
  return ''
}

export default function TaskDrawer({ filter, tasks, projects, onClose, onRefresh }) {
  const [big, setBig] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const [detail, setDetail] = useState(null)
  const [busyId, setBusyId] = useState('')
  const [confirmId, setConfirmId] = useState('')
  const armTimer = useRef(null)
  const [off, setOff] = useState(0)
  const [side, setSide] = useState(0)

  useEffect(() => { setBig(false); setShowAll(false); setDetail(null); setConfirmId('') }, [filter])
  useEffect(() => () => clearTimeout(armTimer.current), [])
  useEffect(() => {
    if (!filter) return
    const meter = () => {
      const f = document.querySelector('.footer')
      const sb = document.querySelector('.sidebar')
      setOff(f ? Math.round(f.getBoundingClientRect().height) : 0)
      setSide(sb ? Math.round(sb.getBoundingClientRect().width) : 0)
    }
    meter()
    window.addEventListener('resize', meter)
    let ro = null
    const sbEl = document.querySelector('.sidebar')
    if (sbEl && window.ResizeObserver) { ro = new ResizeObserver(meter); ro.observe(sbEl) }
    const t1 = setTimeout(meter, 120), t2 = setTimeout(meter, 400)
    return () => { window.removeEventListener('resize', meter); if (ro) ro.disconnect(); clearTimeout(t1); clearTimeout(t2) }
  }, [filter])
  useEffect(() => {
    if (!filter) return
    const h = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [filter, onClose])

  if (!filter) return null

  const pMap = {}
  for (const p of (projects || [])) pMap[p.id] = p.name

  const effective = showAll ? 'all' : filter
  const all = effective === 'all' ? (tasks || []) : (tasks || []).filter(t => t.status === effective)
  const shown = effective === 'done' && !showAll ? all.slice(0, 15) : all
  const suffix = effective === 'done' && !showAll && all.length > 15 ? `（显示最近 15 条）` : ''

  const armRemove = (t) => {
    if (confirmId !== t.id) {
      setConfirmId(t.id)
      clearTimeout(armTimer.current)
      armTimer.current = setTimeout(() => setConfirmId(''), 3500)
      return
    }
    clearTimeout(armTimer.current)
    setConfirmId('')
    remove(t)
  }

  const cancel = async (t) => {
    setBusyId(t.id)
    try {
      await post('/api/tasks/' + t.id + '/cancel', {})
      if (detail && detail.id === t.id) setDetail(null)
      if (onRefresh) await onRefresh()
    } catch (e) { uiAlert(e.message || '停止失败') } finally { setBusyId('') }
  }

  const remove = async (t) => {
    setBusyId(t.id)
    try {
      await del('/api/tasks/' + t.id)
      if (detail && detail.id === t.id) setDetail(null)
      if (onRefresh) await onRefresh()
    } catch (e) {
      uiAlert(e.message || '删除失败')
    } finally {
      setBusyId('')
    }
  }

  const openTask = (t) => {
    if (onClose) onClose()
    location.hash = PAGE_OF[t.type] || '#/home'
  }

  const viewResult = (t) => {
    const u = resultUrl(t)
    if (u) window.open(u, '_blank')
    else setDetail(t)
  }

  return (
    <>
      <div className="td-mask" style={{ bottom: off + 'px', left: side + 'px' }} onClick={onClose} />
      <section className={'task-drawer' + (big ? ' big' : '')} style={{ '--td-offset': off + 'px', '--td-left': side + 'px' }} role="dialog" aria-label="任务列表">
        <div className="td-grip" onClick={() => setBig(v => !v)} title="点击调整高度"><span /></div>
        <div className="td-head">
          <div className="td-title">{TITLES[effective]} <b>· {all.length}</b>{suffix && <span className="td-limit">{suffix}</span>}</div>
          <div className="td-actions">
            <button onClick={() => setBig(v => !v)}>{big ? '还原' : '放大'}</button>
            <button onClick={() => { if (onClose) onClose(); location.hash = '#/tasks' }}>到任务中心看全部 →</button>
            <button onClick={onClose}>收起</button>
          </div>
        </div>
        <div className="td-body">
          <table className="td-table">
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
              {shown.map(t => (
                <tr key={t.id}>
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
                        : <button onClick={() => setDetail(t)}>查看任务详情</button>}
                      <button onClick={() => openTask(t)}>打开任务</button>
                      {(t.status === 'running' || t.status === 'pending') && <button className="stop-btn" disabled={busyId === t.id} onClick={() => cancel(t)}>停止</button>}
                      {!t.virtual && <button disabled={busyId === t.id} className={confirmId === t.id ? 'del-armed' : ''} onClick={() => armRemove(t)}>{busyId === t.id ? '删除中…' : (confirmId === t.id ? '再次点击：确认删除记录' : '删除记录')}</button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!shown.length && <div className="td-empty">{EMPTY[effective] || '暂无任务'}</div>}
        </div>
      </section>

      {detail && (
        <div className="td-detail-mask" onClick={() => setDetail(null)}>
          <div className="td-detail" onClick={e => e.stopPropagation()}>
            <div className="td-detail-head">
              <b>任务详情</b>
              <button onClick={() => setDetail(null)}>关闭</button>
            </div>
            <div className="td-detail-grid">
              <div><span>任务类型</span><b>{typeLabel(detail)}</b></div>
              <div><span>状态</span><b className={'td-state ' + detail.status}>{STATUS_TEXT[detail.status] || detail.status}</b></div>
              <div><span>进度</span><b>{detail.status === 'done' ? 100 : (detail.progress || 0)}%</b></div>
              <div><span>创建时间</span><b>{fmtTime(detail.created_at)}</b></div>
              <div><span>任务 ID</span><b className="mono">{detail.id}</b></div>
              <div><span>所属项目</span><b>{detail.project_id ? (pMap[detail.project_id] || detail.project_id) : '—'}</b></div>
            </div>
            {detail.error && <div className="td-detail-err"><span>错误信息</span><pre>{detail.error}</pre></div>}
            <div className="td-detail-sec"><span>任务名称 / 参数</span><pre>{JSON.stringify(detail.payload || {}, null, 2)}</pre></div>
            <div className="td-detail-sec"><span>执行结果</span><pre>{JSON.stringify(detail.result || {}, null, 2)}</pre></div>
            <div className="td-detail-foot">
              <button onClick={() => openTask(detail)}>打开任务</button>
              {(detail.status === 'running' || detail.status === 'pending') && <button className="stop-btn" disabled={busyId === detail.id} onClick={() => cancel(detail)}>停止</button>}
              <button className={'danger' + (confirmId === detail.id ? ' del-armed' : '')} onClick={() => armRemove(detail)}>{confirmId === detail.id ? '再次点击：确认删除记录' : '删除记录'}</button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
