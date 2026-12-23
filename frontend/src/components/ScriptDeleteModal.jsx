import React, { useEffect, useState } from 'react'

/* 删除某一集剧本的确认弹层：必须输入该集完整名称才能确认删除 */
export default function ScriptDeleteModal(P) {
  const { delTarget, onCancel, onConfirm } = P
  const fullName = (delTarget && delTarget.s && (delTarget.s.title || '未命名')) || '未命名'
  const [v, setV] = useState('')
  useEffect(() => { setV('') }, [delTarget])
  const ok = v.trim() === fullName
  return (
    <div className="scr-notice-mask" onClick={onCancel}>
      <div className="scr-notice" onClick={e => e.stopPropagation()}>
        <div className="scr-notice-t">确认删除</div>
        <div className="scr-notice-sub">将删除：第 {delTarget.ep} 集 · {fullName}（该集分镜也会一并删除）</div>
        <div className="scr-notice-sub" style={{ marginTop: 6 }}>请输入完整名称「{fullName}」以确认：</div>
        <input
          className="delproj-input"
          style={{ width: '100%', boxSizing: 'border-box', marginTop: 8 }}
          autoFocus
          value={v}
          placeholder={fullName}
          onChange={e => setV(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && ok) onConfirm() }}
        />
        <div className="scr-notice-btns">
          <button className="sbx-btn" onClick={onCancel}>取消</button>
          <button className="sbx-btn danger" disabled={!ok} onClick={() => ok && onConfirm()}>确认删除</button>
        </div>
      </div>
    </div>
  )
}
