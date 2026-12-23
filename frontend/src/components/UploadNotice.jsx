import React from 'react'

/* 上传剧本后的重复/问题提示条 */
export default function UploadNotice(P) {
  const { upNotice, busy, onMerge, onResplit, onKeep } = P
  return (
    <div className="psys-upnotice">
      <div className="psys-upnotice-t">⚠ 检测到剧本可能有问题（{upNotice.filename}）</div>
      {(upNotice.dups || []).map(d => (
        <div key={d.script_id} className="psys-upnotice-i">与已有分集「{d.title || '未命名'}」高度重复（相似度 {Math.round((d.similarity || 0) * 100)}%{d.contained ? '，整篇被包含' : ''}），可能是同一份剧本上传到了不同集。</div>
      ))}
      {upNotice.repeated > 0 && <div className="psys-upnotice-i">正文中检测到 {upNotice.repeated} 处重复段落，可能是重复粘贴或混入重复分集。</div>}
      {(upNotice.checkIssues || []).map((x, i) => (
        <div key={(x.id || x.code || 'ck') + i} className="psys-upnotice-i">检查提醒 {x.code || ''}：{x.message || ''}</div>
      ))}
      <div className="psys-upnotice-btns">
        {(upNotice.dups || []).length > 0 && <button className="psys-ghost-btn" onClick={onMerge}>合并去重（删除重复分集）</button>}
        <button className="psys-parse-btn" disabled={busy === 'resplit'} onClick={onResplit}>{busy === 'resplit' ? 'AI 分集中…' : '重新分集到剧本里'}</button>
        <button className="psys-ghost-btn" onClick={onKeep}>保留不动</button>
      </div>
    </div>
  )
}
