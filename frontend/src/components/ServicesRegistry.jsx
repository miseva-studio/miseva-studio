import React, { useEffect, useState } from 'react'
import { get } from '../api.js'
import { toast } from '../ui.js'
import '../servicesRegistry.css'

/* 服务与接口 · 服务注册表：只读展示 /api/services（guides / uses / services / qwen4Status）。
   密钥零回显；「刷新」= 实时探测（ComfyUI / Local AI / GPU），「快速查看」= 只读本地配置不探测。 */
const USE_LABEL = { write: '写作', image: '图片', video: '视频', audio: '音频', system: '系统' }

/* 服务卡片 → 配置子页（ApiConfig 的 sub 键）：每类服务直达能改它的面板 */
const gotoFor = (id, s) => {
  if (id === 'local-ai') return { tab: 'writer', label: '去「写作与分镜」配置用途', extra: { tab: 'local', label: '本机服务与路径' } }
  if (id === 'comfy-qwen') return { tab: 'image', label: '去「图片生成与编辑」', extra: { tab: 'local', label: '本机服务与路径' } }
  if (id === 'comfy-video') return { tab: 'video', label: '去「视频生成」', extra: { tab: 'local', label: '本机服务与路径' } }
  if (id === 'comfy-audio') return { tab: 'audio', label: '去「音频与配乐」', extra: { tab: 'local', label: '本机服务与路径' } }
  if (s && s.provider) {
    const extra = s.use === 'write' ? { tab: 'writer', label: '写作与分镜' }
      : s.use === 'image' ? { tab: 'image', label: '图片生成与编辑' }
      : s.use === 'video' ? { tab: 'video', label: '视频生成' }
      : { tab: 'audio', label: '音频与配乐' }
    return { tab: 'providers', label: '去「服务商与密钥」', extra }
  }
  return null
}

const fmtTime = (ms) => {
  if (!ms) return '—'
  const d = new Date(ms < 1e12 ? ms * 1000 : ms)
  const p = (x) => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export default function ServicesRegistry({ onGoto }) {
  const [data, setData] = useState(null)
  const [busy, setBusy] = useState(false)
  const [expBusy, setExpBusy] = useState('')
  const [err, setErr] = useState('')
  const load = async (probe = 1) => {
    setBusy(true); setErr('')
    try {
      const r = await get('/api/services' + (probe ? '' : '?probe=0'))
      setData(r || null)
    } catch (e) { setErr(String(e.message || e)) }
    finally { setBusy(false) }
  }
  useEffect(() => { load(1) }, [])
  /* 导出清单：probe=0 只看本地配置秒开；probe=1 实时探测 ComfyUI / Local AI / 显卡后导出（密钥已脱敏） */
  const exportList = async (probe = 0) => {
    if (expBusy) return
    setExpBusy(probe ? '1' : '0')
    try {
      const r = await get('/api/services/export?probe=' + (probe ? '1' : '0'))
      const blob = new Blob([JSON.stringify(r, null, 2)], { type: 'application/json;charset=utf-8' })
      const url = URL.createObjectURL(blob); const a = document.createElement('a')
      const d = new Date(); const p = (x) => String(x).padStart(2, '0')
      a.href = url; a.download = `miseva-services-${probe ? 'live-' : ''}${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.json`
      document.body.appendChild(a); a.click(); a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1200)
      const n = Object.keys((r && r.registry && r.registry.services) || {}).length
      toast(`已导出${probe ? '实时探测' : ''}服务清单 JSON（${n} 个服务 · 密钥零回显）`)
    } catch (e) { toast('导出清单失败：' + (e.message || e)) }
    finally { setExpBusy('') }
  }

  if (err) return (
    <div className="ac-section">
      <div className="sr-err">读取服务注册表失败：{err}</div>
      <button className="sr-btn" onClick={() => load(1)}>重试</button>
    </div>
  )
  if (!data) return <div className="ac-section"><div className="sr-empty">正在读取服务注册表…</div></div>

  const sv = data.services || {}
  const ids = Object.keys(sv)
  const q = data.qwen4Status || {}
  const uses = data.uses || {}

  return (
    <div className="ac-section sr-wrap">
      <div className="sr-bar">
        <span className="sr-chip">服务 <b>{data.counts?.total ?? ids.length}</b></span>
        <span className="sr-chip ok">已配置 <b>{data.counts?.configured ?? 0}</b></span>
        <span className="sr-chip ok">当前可用 <b>{data.counts?.up ?? 0}</b></span>
        <span className="sr-chip ghost">探测：{data.probe ? '实时' : '未探测（本地配置）'}</span>
        <span className="sr-chip ghost">读取于 {fmtTime(data.at)}</span>
        <span className="sr-grow" />
        <button className="sr-btn pri" disabled={busy} onClick={() => load(1)} title="实时探测 ComfyUI / Local AI / 显卡并刷新状态">{busy ? '刷新中…' : '刷新'}</button>
        <button className="sr-btn" disabled={busy} onClick={() => load(0)} title="跳过网络与显卡探测，只看本地配置，秒开">快速查看</button>
        <button className="sr-btn" disabled={busy || !!expBusy} onClick={() => exportList(0)} title="导出服务注册表 JSON 清单（附件下载；仅配置摘要与状态，密钥已脱敏、零回显；快速查看不探测）">{expBusy === '0' ? '导出中…' : '导出清单 JSON'}</button>
        <button className="sr-btn" disabled={busy || !!expBusy} onClick={() => exportList(1)} title="实时探测 ComfyUI / Local AI / 显卡后导出清单（可能稍慢；密钥同样脱敏零回显）">{expBusy === '1' ? '探测并导出中…' : '导出实时清单'}</button>
      </div>

      <div className="sr-guides">
        {(data.guides || []).map(g => (
          <div className="sr-guide" key={g.id}><b>{g.title}</b><span>{g.text}</span></div>
        ))}
      </div>

      <div className="sr-uses">
        <h4>当前用途映射</h4>
        <div className="sr-use-grid">
          <div><span>写作 · AGENT 模式</span><b>{uses.write?.label || '未选'}</b></div>
          <div><span>写作 · 分镜 / 拆解</span><b>{uses.storyboard?.label || '未选'}</b></div>
          <div><span>图片生成</span><b>{uses.image?.label || '未选'}</b></div>
          <div><span>视频生成</span><b>{uses.video?.label || '未选'}</b></div>
          <div><span>音频 / 配乐</span><b>{uses.audio?.label || '未选'}</b></div>
          <div><span>本机 Qwen4 写作脑</span><b>{q.model || 'qwen4-local'} · {q.phase || '—'}{q.visionReady ? ' · 含视觉' : ''}{q.ctx ? ' · ctx ' + q.ctx : ''}</b></div>
        </div>
      </div>

      <div className="sr-list">
        {ids.map(id => {
          const s = sv[id] || {}
          const st = s.state || {}
          const ok = !!st.up
          const cfg = !!st.configured
          const goto = gotoFor(id, s)
          return (
            <div className={'sr-card' + (ok ? ' up' : (cfg ? ' cfg' : ''))} key={id}>
              <div className="sr-card-h">
                <span className={'sr-dot ' + (ok ? 'ok' : (cfg ? 'warn' : 'no'))} title={ok ? '当前可用' : (cfg ? '已配置 / 未探测到在线' : '未配置或未启用')} />
                <b>{s.name}</b>
                <code>{id}</code>
                <span className="sr-tag">{USE_LABEL[s.use] || s.use || '其他'}</span>
                <span className="sr-tag">{s.compute === 'local' ? '本机' : '在线'}</span>
                {s.preset ? <span className="sr-tag ghost">{s.preset}</span> : null}
                {s.enabled === false ? <span className="sr-tag bad">已停用</span> : null}
                {(s.roles || []).map(r => <span className="sr-tag role" key={r}>用途：{r}</span>)}
                <span className="sr-grow" />
                <span className={'sr-state ' + (ok ? 'ok' : (cfg ? 'warn' : 'no'))}>{ok ? '可用' : (cfg ? '已配置' : '未配置')}</span>
              </div>
              <div className="sr-row"><span className="sr-k">字段</span><span className="sr-v">{s.fields}</span></div>
              <div className="sr-row"><span className="sr-k">输入 → 输出</span><span className="sr-v">{(s.inputs || []).join(' / ')} → {(s.outputs || []).join(' / ')}</span></div>
              <div className="sr-row"><span className="sr-k">边界与限制</span><span className="sr-v">{s.limits}</span></div>
              {s.lastTest ? (
                <div className="sr-row"><span className="sr-k">最近测试</span>
                  <span className={'sr-v ' + (s.lastTest.ok ? 'ok' : 'bad')}>{s.lastTest.ok ? '通过' : '失败'} · {fmtTime(s.lastTest.at)}{s.lastTest.msg ? ' · ' + s.lastTest.msg : ''}</span>
                </div>
              ) : null}
              {s.qwen4Status ? (
                <div className="sr-q4">
                  <div className="sr-q4-t">Qwen4 写作脑状态</div>
                  <div className="sr-q4-grid">
                    <span>阶段 <b>{s.qwen4Status.phase || '—'}</b></span>
                    <span>运行中 <b>{s.qwen4Status.active ? '是' : '否'}</b></span>
                    <span>常驻 <b>{s.qwen4Status.warmResident ? '是' : '否'}</b></span>
                    <span>视觉 <b>{s.qwen4Status.visionReady ? '已挂载' : '未挂载'}</b></span>
                    <span>权重 <b>{s.qwen4Status.hasInstalledWeights ? (s.qwen4Status.installedQuants || []).join('、') : '未找到'}</b></span>
                    <span>上下文 <b>{s.qwen4Status.ctx || 0} tokens · 端口 {s.qwen4Status.port || '—'}</b></span>
                    <span>模型 <b>{s.qwen4Status.model || 'qwen4-local'}</b></span>
                    <span>零内存策略 <b>{s.qwen4Status.zeroRamPolicy ? '是' : '否'}</b></span>
                  </div>
                  {s.qwen4Status.reason ? <div className="sr-q4-reason">原因：{s.qwen4Status.reason}</div> : null}
                </div>
              ) : null}
              {onGoto && goto ? (
                <div className="sr-actions">
                  <button className="sr-btn sm" onClick={() => onGoto(goto.tab)} title="跳到此服务的配置面板">{goto.label} →</button>
                  {goto.extra ? <button className="sr-btn sm" onClick={() => onGoto(goto.extra.tab)}>{goto.extra.label} →</button> : null}
                </div>
              ) : null}
            </div>
          )
        })}
      </div>

      <div className="sr-note">密钥零回显：此处只显示「已配置 / 未配置」，不输出密钥明文；要修改服务商或重测连通性，请到左侧「模型服务商与密钥」。</div>
    </div>
  )
}
