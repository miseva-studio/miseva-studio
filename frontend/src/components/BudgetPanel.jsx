import React, { useCallback, useEffect, useState } from 'react'
import { get, post } from '../api.js'
import { toast, uiConfirm } from '../ui.js'
import '../maintenance.css'

/* 接口配置 · 预算与费用：本地估算台账（API 图片 / 云端视频）+ 月/日预算上限 + 预算闸门 */
const fmtY = (v) => (v == null ? '—' : '¥' + Number(v || 0).toFixed(2))
const fmtT = (ms) => { try { return new Date(ms * 1000).toLocaleString() } catch (e) { return '' } }

export default function BudgetPanel() {
  const [sum, setSum] = useState(null)
  const [ledger, setLedger] = useState([])
  const [form, setForm] = useState(null)
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')

  const load = useCallback(async () => {
    try {
      const [s, l] = await Promise.all([get('/api/budget/summary'), get('/api/budget/ledger?limit=80')])
      setSum(s); setLedger((l && l.items) || [])
      setForm({ monthlyCap: s.settings.monthlyCap, dailyCap: s.settings.dailyCap, warnAt: s.settings.warnAt, priceImage: s.settings.priceImage, priceVideo: s.settings.priceVideo, gate: !!s.settings.gate })
      setErr('')
    } catch (e) { setErr('读取预算失败：' + (e.message || e)) }
  }, [])
  useEffect(() => { load() }, [load])

  const save = async () => {
    if (busy) return
    setBusy('save')
    try {
      await post('/api/budget/settings', {
        monthlyCap: Number(form.monthlyCap) || 0, dailyCap: Number(form.dailyCap) || 0,
        warnAt: Number(form.warnAt) || 80, priceImage: Number(form.priceImage) || 0, priceVideo: Number(form.priceVideo) || 0,
        gate: !!form.gate,
      })
      toast('预算设置已保存')
      await load()
    } catch (e) { toast('保存失败：' + (e.message || e)) }
    setBusy('')
  }
  const clear = async () => {
    if (!(await uiConfirm('清空费用台账？只清历史记账记录，不影响项目、素材或设置。'))) return
    setBusy('clear')
    try { await post('/api/budget/ledger/clear', {}); toast('已清空台账'); await load() } catch (e) { toast('清空失败：' + (e.message || e)) }
    setBusy('')
  }

  if (err) return <div className="ac-section"><div className="ac-msg">{err}</div></div>
  if (!sum || !form) return <div className="ac-section"><div className="hint">读取预算…</div></div>
  const st = sum.status
  return (
    <>
      <div className="ac-section">
        <div className="bg-cards">
          <div className={'bg-card st-' + st}>
            <div className="bg-lb">本月已计（估算）</div>
            <div className="bg-val">{fmtY(sum.month)}</div>
            <div className="bg-sub">{sum.month_count} 笔{sum.settings.monthlyCap > 0 ? ` · 上限 ${fmtY(sum.settings.monthlyCap)} · 剩余 ${fmtY(sum.remaining_month)}` : ' · 未设上限'}</div>
          </div>
          <div className={'bg-card st-' + st}>
            <div className="bg-lb">今日已计（估算）</div>
            <div className="bg-val">{fmtY(sum.today)}</div>
            <div className="bg-sub">{sum.today_count} 笔{sum.settings.dailyCap > 0 ? ` · 上限 ${fmtY(sum.settings.dailyCap)} · 剩余 ${fmtY(sum.remaining_day)}` : ' · 未设上限'}</div>
          </div>
          <div className={'bg-card st-' + st}>
            <div className="bg-lb">预算状态</div>
            <div className="bg-val">{st === 'over' ? '已超预算' : st === 'warn' ? '接近上限' : '正常'}</div>
            <div className="bg-sub">闸门：{sum.settings.gate ? '开启（云端出片前拦截）' : '关闭（只记账不拦截）'} · 告警线 {sum.settings.warnAt}%</div>
          </div>
        </div>
        <div className="bg-hint">口径：台账为本地估算（按下方单价：图片按张、云端视频按 5 秒为 1 个单位 × 时长折算，可自行调整），不是云厂商真实账单；开启闸门后，超出月/日上限的云端图片/视频提交会被拦截。本机 ComfyUI 出图不出片不计费。</div>
      </div>

      <div className="ac-section">
        <h3>预算与单价设置</h3>
        <div className="ac-form-grid">
          <div><label>每月上限（元，0=不限）</label><input type="number" min="0" step="1" value={form.monthlyCap} onChange={e => setForm(f => ({ ...f, monthlyCap: e.target.value }))} /></div>
          <div><label>每日上限（元，0=不限）</label><input type="number" min="0" step="1" value={form.dailyCap} onChange={e => setForm(f => ({ ...f, dailyCap: e.target.value }))} /></div>
          <div><label>告警线（% 达到时提示）</label><input type="number" min="1" max="100" value={form.warnAt} onChange={e => setForm(f => ({ ...f, warnAt: e.target.value }))} /></div>
          <div><label>API 图片单价（元/张）</label><input type="number" min="0" step="0.01" value={form.priceImage} onChange={e => setForm(f => ({ ...f, priceImage: e.target.value }))} /></div>
          <div><label>云端视频单价（元/5秒）</label><input type="number" min="0" step="0.1" value={form.priceVideo} onChange={e => setForm(f => ({ ...f, priceVideo: e.target.value }))} /></div>
          <div><label>预算闸门</label>
            <select value={form.gate ? '1' : '0'} onChange={e => setForm(f => ({ ...f, gate: e.target.value === '1' }))}>
              <option value="0">关闭（只记账）</option><option value="1">开启（超限拦截云端提交）</option>
            </select>
          </div>
        </div>
        <div className="row-gap" style={{ marginTop: 10 }}>
          <button className="btn primary" disabled={busy === 'save'} onClick={save}>{busy === 'save' ? '保存中…' : '保存预算设置'}</button>
          <button className="btn" onClick={load}>刷新</button>
        </div>
      </div>

      <div className="ac-section">
        <h3>费用台账 <span className="hint">最近 {ledger.length} 笔（来自 API 图片生成成功、云端视频提交）</span>
          {ledger.length > 0 && <button className="btn small" style={{ marginLeft: 8 }} disabled={!!busy} onClick={clear}>清空台账</button>}
        </h3>
        {!ledger.length ? <div className="hint">暂无记录：使用云端 API 出图 / 出视频后会自动记账。</div> : (
          <div className="bg-table">
            <div className="bg-tr bg-th"><span>时间</span><span>类型</span><span>模型</span><span>金额</span><span>依据</span><span>备注</span></div>
            {ledger.map(r => (
              <div className="bg-tr" key={r.id}>
                <span>{fmtT(r.created_at)}</span>
                <span>{r.kind === 'image' ? 'API 图片' : r.kind === 'video' ? '云端视频' : r.kind}</span>
                <span title={r.model}>{r.model || '—'}</span>
                <span className="bg-amt">¥{Number(r.amount || 0).toFixed(2)}</span>
                <span>{r.basis === 'estimate' ? '估算' : r.basis === 'unknown' ? '仅计数' : r.basis}</span>
                <span title={r.note}>{r.note || '—'}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  )
}
