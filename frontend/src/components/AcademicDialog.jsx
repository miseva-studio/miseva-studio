import React, { useState } from 'react'
import { post } from '../api.js'
import { toast } from '../ui.js'

/* 学术加速弹窗（仿影核 controlDialog：标题 + 说明 + 开启/关闭按钮，确认后才提交） */
export default function AcademicDialog({ open, sys, onClose, onDone }) {
  const [busy, setBusy] = useState(false)
  if (!open) return null
  const enabled = !!sys?.academic
  const available = sys?.academic_available !== false
  const scope = sys?.academic_scope || '仅用于版本管理内的 GitHub / Hugging Face 更新下载；不加速生成'
  const toggle = async () => {
    if (busy) return
    setBusy(true)
    try {
      const r = await post('/api/academic-network', { enabled: !enabled })
      if (r && r.error) throw new Error(r.error)
      toast(!enabled ? '已开启学术加速' : '已关闭学术加速')
      if (onDone) await onDone()
      if (onClose) onClose()
    } catch (e) { toast('学术加速设置失败：' + (e.message || e)) }
    finally { setBusy(false) }
  }
  return (
    <div className="scr-notice-mask" onClick={onClose} style={{ zIndex: 990 }}>
      <div className="scr-notice acad-dialog" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="学术加速">
        <div className="scr-notice-t">学术加速</div>
        <div className="scr-notice-sub">默认开启，{scope}；其他下载方式不受此开关控制，不影响写作接口和本机生成。{!available ? ' 当前机器未提供此加速通道。' : ''}</div>
        <div className="acad-state">
          当前状态：
          <b className={available && enabled ? 'ok' : ''}>{!available ? '不可用' : enabled ? '已开启' : '已关闭'}</b>
          {sys?.hf_endpoint ? <span> · HF 镜像：{String(sys.hf_endpoint).replace(/^https?:\/\//, '')}</span> : null}
        </div>
        <div className="scr-notice-btns">
          <button className="sbx-btn" onClick={onClose}>关闭</button>
          <button className="sbx-btn primary" disabled={busy || !available} onClick={toggle}>{busy ? '保存中…' : (enabled ? '关闭学术加速' : '开启学术加速')}</button>
        </div>
      </div>
    </div>
  )
}
