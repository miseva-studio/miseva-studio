import React from 'react'
import StoryboardList from '../components/StoryboardList.jsx'
import StoryboardEditor from '../components/StoryboardEditor.jsx'
import useStoryboard from '../hooks/useStoryboard.js'

export default function Storyboard({ pid, now, query }) {
  const sb = useStoryboard({ pid, now, query })

  if (!pid) return <div className="page"><div className="empty-tip">先在左侧新建或选择一个项目</div></div>

  /* ================= 列表视图 ================= */
  if (!sb.editSid) return <StoryboardList {...sb.listP} />

  /* ================= 编辑视图 ================= */
  if (sb.missingScript) {
    return (
      <div className="page sbx-page">
        <div className="sbx-empty">
          <div>这一集不存在或已删除</div>
          <button className="sbx-btn" onClick={sb.editorP.backList}>← 返回分镜列表</button>
        </div>
      </div>
    )
  }
  return <StoryboardEditor {...sb.editorP} />
}
