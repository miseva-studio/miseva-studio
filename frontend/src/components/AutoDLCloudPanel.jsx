import React, { useEffect, useState } from 'react'
import { get, post, del } from '../api.js'
import { uiConfirm } from '../ui.js'
import '../autodlCloud.css'

const STATUS_LABEL = {
  running: ['运行中', 'ok'],
  starting: ['启动中', 'warn'],
  stopping: ['关机中', 'warn'],
  stopped: ['已关机', 'off'],
  shutdown: ['已关机', 'off'],
  released: ['已释放', 'off'],
  error: ['异常', 'bad'],
  failed: ['失败', 'bad'],
}

const fmtTime = (s) => {
  if (!s) return '—'
  const d = new Date(s)
  if (isNaN(d.getTime()) || d.getFullYear() < 2000) return '—'
  return d.toLocaleString('zh-CN', { hour12: false })
}

const money = (v) => {
  if (v === null || v === undefined || v === '') return ''
  const n = Number(v)
  if (!isFinite(n)) return String(v)
  return n >= 100 ? (n / 100).toFixed(2) + ' 元/时' : n + ' 元/时'
}

export default function AutoDLCloudPanel() {
  const [configured, setConfigured] = useState(null)
  const [token, setToken] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState('')
  const [list, setList] = useState([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [snap, setSnap] = useState(null)
  const [showPw, setShowPw] = useState(false)
  const PAGE_SIZE = 10

  const load = async (p = 1, quiet = false) => {
    setBusy('load')
    if (!quiet) setMsg('')
    try {
      const r = await get(`/api/autodl/instances?page_index=${p}&page_size=${PAGE_SIZE}`)
      setList(Array.isArray(r.list) ? r.list : [])
      setTotal(Number(r.result_total || r.total || 0))
      setPage(p)
    } catch (e) {
      if (!quiet) setMsg('加载实例失败：' + (e.message || e))
    }
    setBusy('')
  }

  useEffect(() => {
    (async () => {
      try {
        const s = await get('/api/autodl/status')
        setConfigured(!!s.configured)
        if (s.configured) await load(1)
      } catch (e) { setConfigured(false) }
    })()
  }, [])

  const saveToken = async () => {
    if (!token.trim()) { setMsg('请填写 AutoDL 开发者 Token'); return }
    setBusy('token'); setMsg('正在校验 Token…')
    try {
      await post('/api/autodl/token', { token: token.trim() })
      setToken(''); setConfigured(true); setMsg('Token 已保存并校验通过')
      await load(1, true)
    } catch (e) { setMsg('保存失败：' + (e.message || e)) }
    setBusy('')
  }

  const clearToken = async () => {
    if (!(await uiConfirm('清除已保存的 AutoDL 开发者 Token？'))) return
    try {
      await del('/api/autodl/token')
      setConfigured(false); setList([]); setTotal(0); setSnap(null); setMsg('已清除 Token')
    } catch (e) { setMsg('清除失败：' + (e.message || e)) }
  }

  const openSnap = async (uuid) => {
    if (snap && snap.__uuid === uuid) { setSnap(null); return }
    setBusy('snap:' + uuid); setMsg('')
    try {
      const r = await get(`/api/autodl/instances/${encodeURIComponent(uuid)}/snapshot`)
      setSnap({ ...(r || {}), __uuid: uuid })
      setShowPw(false)
    } catch (e) { setMsg('读取实例详情失败：' + (e.message || e)) }
    setBusy('')
  }

  const power = async (it, on) => {
    const uuid = it.uuid
    const name = it.name || uuid
    const ok = await uiConfirm(
      on ? `确认开机实例「${name}」？\n按量计费从开机开始计时，直到关机。` : `确认关机实例「${name}」？\n关机后服务将不可访问，计算费用停止。`,
      on ? '确认开机' : '确认关机'
    )
    if (!ok) return
    setBusy((on ? 'on:' : 'off:') + uuid)
    setMsg(on ? '正在发送开机指令…' : '正在发送关机指令…')
    try {
      await post(`/api/autodl/instances/${encodeURIComponent(uuid)}/${on ? 'power_on' : 'power_off'}`, {})
      setMsg(on ? '开机指令已发送，状态同步中…' : '关机指令已发送，状态同步中…')
      setTimeout(() => { load(page, true) }, 2500)
    } catch (e) { setMsg((on ? '开机失败：' : '关机失败：') + (e.message || e)) }
    setBusy('')
  }

  const copy = async (text, label) => {
    try {
      await navigator.clipboard.writeText(text)
      setMsg(`已复制${label || ''}`)
    } catch (e) { setMsg('复制失败，请手动选择复制') }
  }

  return (
    <div className="ac-section acd-wrap">
      <h3>AutoDL 实例</h3>
      <div className="acd-token">
        <label>开发者 Token</label>
        <input
          type="password"
          value={token}
          onChange={e => setToken(e.target.value)}
          placeholder={configured ? '已保存（重新填写可替换）' : 'AutoDL 控制台 → 账号 → 设置 → 开发者Token'}
        />
        <button className="btn primary" disabled={busy === 'token'} onClick={saveToken}>{busy === 'token' ? '校验中…' : '保存并校验'}</button>
        {configured && <button className="btn" onClick={clearToken}>清除 Token</button>}
      </div>
      <div className="hint">Token 只保存在本机数据库（加密），用于调用 AutoDL 应用实例 API（查询 / 开机 / 关机）。获取位置：AutoDL 控制台 → 账号 → 设置 → 开发者Token；文档见 autodl.art/docs/app_api。</div>
      {msg && <div className="ac-msg">{msg}</div>}

      {configured && (
        <>
          <div className="acd-bar">
            <span>{total} 个应用实例</span>
            <button className="btn small" disabled={busy === 'load'} onClick={() => load(page)}>{busy === 'load' ? '刷新中…' : '刷新列表'}</button>
          </div>
          {!list.length && <div className="hint">{busy === 'load' ? '加载中…' : '暂无应用实例（在 AutoDL 控制台创建 / 部署应用后点刷新）。'}</div>}
          <div className="acd-list">
            {list.map(it => {
              const st = String(it.status || '').toLowerCase()
              const [lb, tone] = STATUS_LABEL[st] || [it.status || '未知', '']
              const running = st === 'running'
              const appName = (it.cg_application_info || {}).application_name || ''
              const open = snap && snap.__uuid === it.uuid
              return (
                <div className="acd-item" key={it.uuid}>
                  <div className="acd-head">
                    <div className="acd-name">
                      {it.name || '(未命名)'}
                      <span className="acd-uuid">{it.uuid}</span>
                      <span className={'acd-st ' + tone}>{lb}</span>
                    </div>
                    <div className="acd-ops">
                      <button className="btn small" disabled={busy === 'snap:' + it.uuid} onClick={() => openSnap(it.uuid)}>{open ? '收起详情' : (busy === 'snap:' + it.uuid ? '读取中…' : '详情')}</button>
                      {running
                        ? <button className="btn small danger" disabled={busy === 'off:' + it.uuid} onClick={() => power(it, false)}>{busy === 'off:' + it.uuid ? '关机中…' : '关机'}</button>
                        : <button className="btn small primary" disabled={busy === 'on:' + it.uuid} onClick={() => power(it, true)}>{busy === 'on:' + it.uuid ? '开机中…' : '开机'}</button>}
                    </div>
                  </div>
                  <div className="acd-meta">
                    {appName && <span>{appName}</span>}
                    <span>{it.region_name || it.region_sign || '未知区域'}</span>
                    <span>GPU {it.gpu_spec_uuid || '—'} × {it.req_gpu_amount ?? 1}</span>
                    <span>{it.charge_type === 'payg' ? '按量计费' : (it.charge_type || '计费未知')}</span>
                    <span>创建 {fmtTime(it.created_at)}</span>
                  </div>
                  {open && (
                    <div className="acd-detail">
                      <div className="acd-kv"><span>GPU</span><b>{snap.snapshot_gpu_alias_name || '—'}</b></div>
                      <div className="acd-kv"><span>状态</span><b>{snap.usage_info?.valid === false && !running ? '已关机' : (lb || st || '—')}</b></div>
                      <div className="acd-kv"><span>按量价格</span><b>{money(snap.payg_price) || '—'}{snap.origin_pay_price && snap.payg_price !== snap.origin_pay_price ? `（原价 ${money(snap.origin_pay_price)}）` : ''}</b></div>
                      <div className="acd-kv"><span>SSH</span><b>{snap.ssh_command || '—'}{snap.ssh_command && <button className="btn small acd-inline-btn" onClick={() => copy(snap.ssh_command, ' SSH 命令')}>复制</button>}</b></div>
                      <div className="acd-kv"><span>SSH 密码</span><b>{snap.root_password ? (showPw ? snap.root_password : '••••••••') : '—'} {snap.root_password && <button className="btn small acd-inline-btn" onClick={() => setShowPw(v => !v)}>{showPw ? '隐藏' : '显示'}</button>}{snap.root_password && <button className="btn small acd-inline-btn" onClick={() => copy(snap.root_password, ' SSH 密码')}>复制</button>}</b></div>
                      <div className="acd-kv"><span>工作台 6006</span><b>{snap.service_6006_domain ? <a href={'http://' + snap.service_6006_domain} target="_blank" rel="noreferrer">{snap.service_6006_domain}</a> : '—'}</b></div>
                      <div className="acd-kv"><span>服务 6008</span><b>{snap.service_6008_domain ? <a href={'http://' + snap.service_6008_domain} target="_blank" rel="noreferrer">{snap.service_6008_domain}</a> : '—'}</b></div>
                      <div className="acd-kv"><span>资源占用</span><b>CPU {snap.usage_info?.cpu_usage_percent ?? '—'}% · 内存 {snap.usage_info?.mem_usage_percent ?? '—'}% · 系统盘已用 {(Number(snap.root_fs_used_size || snap.usage_info?.root_fs_used_size || 0) / 1073741824).toFixed(1)} GB</b></div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
          {total > PAGE_SIZE && (
            <div className="acd-pager">
              <button className="btn small" disabled={page <= 1 || busy === 'load'} onClick={() => load(page - 1)}>上一页</button>
              <span>第 {page} / {Math.max(1, Math.ceil(total / PAGE_SIZE))} 页</span>
              <button className="btn small" disabled={page >= Math.ceil(total / PAGE_SIZE) || busy === 'load'} onClick={() => load(page + 1)}>下一页</button>
            </div>
          )}
          <div className="hint">提示：按量计费以开关机时间为准（开机即计费、关机停止）；连续关机 60 天系统会自动释放实例；系统盘按日计费（30GB 起 0.10 元/日，与是否开机无关）。释放实例请到 AutoDL 控制台操作（本页只提供开机 / 关机）。</div>
        </>
      )}
    </div>
  )
}
