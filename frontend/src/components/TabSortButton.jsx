import React, { useEffect, useRef, useState } from 'react'
import { effectiveOrder, saveTabOrder, loadTabOrder, readOrderMap, cleanOrder, buildExportPayload, importTabOrderPayload } from '../tabOrderStore.js'
import { toast } from '../ui.js'
import '../tabOrder.css'

/* 通用「页签排序」按钮 + 弹层：上移 / 下移 / 恢复默认 / 导出配置 / 导入配置；顺序按项目分别保存在当前浏览器。
   用法：父组件先 useTabOrder(scope, pid, defaults) 得到 order/keys/setOrder，再渲染此按钮并传入 order/onChange。 */
const pad2 = (n) => String(n).padStart(2, '0')

export default function TabSortButton({
  scope, pid, order, defaults, labels = {}, onChange,
  title = '调整页签顺序', tip = '顺序按项目分别保存在当前浏览器；可导出配置同步到别的浏览器。',
  label = '⇅', wrapClass = '', btnClass = '', popClass = '', extraOps = [], defaultsByScope = {}, labelsByScope = {},
}) {
  const [open, setOpen] = useState(false)
  const [msg, setMsg] = useState('')
  const ref = useRef(null)
  const fileRef = useRef(null)
  const keys = effectiveOrder(order || [], defaults)
  useEffect(() => {
    if (!open) return
    const h = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [open])

  const apply = (arr) => { onChange && onChange(arr); saveTabOrder(scope, pid, arr) }
  const move = (k, dir) => {
    const a = [...keys]
    const i = a.indexOf(k), j = i + dir
    if (i < 0 || j < 0 || j >= a.length) return
    ;[a[i], a[j]] = [a[j], a[i]]
    apply(a); setMsg('')
  }
  const reset = () => { apply([...defaults]); setMsg('已恢复默认顺序') }

  const doExport = (onlyCurrent = false) => {
    try {
      const allDefaults = { ...defaultsByScope, [scope]: defaults }
      const allLabels = { ...labelsByScope, [scope]: labels }
      const payload = buildExportPayload(pid, allDefaults, allLabels, { [scope]: keys }, { onlyCurrent })
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob); const a = document.createElement('a')
      const d = new Date(); const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`
      a.href = url; a.download = `miseva-tab-order-${onlyCurrent ? 'current-' : ''}${stamp}.json`; document.body.appendChild(a); a.click(); a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1200)
      setMsg(onlyCurrent ? '已导出当前项目页签顺序' : '已导出页签顺序配置（含各项目）')
    } catch (e) { setMsg('导出失败：' + (e.message || e)) }
  }

  const doImport = async (file) => {
    if (!file) return
    try {
      const data = JSON.parse(await file.text())
      const r = importTabOrderPayload(data, pid, { defaultsByScope: { ...defaultsByScope, [scope]: defaults } })
      if (!r.ok) { setMsg(r.msg || '导入失败：文件里没有可识别的页签顺序'); return }
      const own = pid ? readOrderMap(scope)[pid] : null
      if (Array.isArray(own)) onChange && onChange(cleanOrder(own, defaults))
      setMsg(`已导入 ${r.count} 条页签顺序` + (own ? '（当前项目已应用）' : '（不含当前项目）'))
      toast(`已导入页签顺序配置（${r.count} 条）`)
    } catch (e) { setMsg('导入失败：' + (e.message || '不是有效的 JSON 文件')) }
  }

  return (
    <span className={'tabord-wrap ' + (wrapClass || '')} ref={ref}>
      <button type="button" className={'tabord-btn ' + (btnClass || '') + (open ? ' on' : '')} title={title} onClick={() => setOpen(v => !v)}>{label}</button>
      {open && (
        <div className={'tabord-pop ' + (popClass || '')} onClick={e => e.stopPropagation()}>
          <div className="tabord-h"><b>{title}</b><button type="button" onClick={() => setOpen(false)} title="关闭">×</button></div>
          {tip ? <div className="tabord-tip">{tip}</div> : null}
          {keys.map((k, i) => (
            <div className="tabord-row" key={k}>
              <span className="tabord-no">{i + 1}</span><span>{labels[k] || k}</span><span className="tabord-grow" />
              <button type="button" disabled={i === 0} onClick={() => move(k, -1)} title="上移">↑</button>
              <button type="button" disabled={i === keys.length - 1} onClick={() => move(k, 1)} title="下移">↓</button>
            </div>
          ))}
          {extraOps.length ? (
            <div className="tabord-ops">
              {extraOps.map((o, i) => <button type="button" key={i} onClick={o.onClick} title={o.title || ''}>{o.label}</button>)}
            </div>
          ) : null}
          <div className="tabord-ops">
            <button type="button" onClick={reset} title="恢复默认顺序">恢复默认</button>
            <button type="button" onClick={() => doExport(false)} title="导出页签顺序配置（JSON，含本机各项目的顺序）">导出全部</button>
            <button type="button" onClick={() => doExport(true)} title={`仅导出当前项目（${pid || '未选项目'}）的页签顺序，不带其它项目 id，适合交接`}>仅当前</button>
            <button type="button" onClick={() => fileRef.current && fileRef.current.click()} title="导入页签顺序配置：含 byPid 按项目套用；单个顺序数组应用到当前项目">导入配置</button>
            <input ref={fileRef} type="file" accept=".json,application/json" style={{ display: 'none' }}
              onChange={e => { const f = e.target.files && e.target.files[0]; if (f) doImport(f); e.target.value = '' }} />
          </div>
          {msg ? <div className="tabord-msg">{msg}</div> : null}
        </div>
      )}
    </span>
  )
}
