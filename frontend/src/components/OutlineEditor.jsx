import React from 'react'

export default function OutlineEditor({ outline, setOutline, queueOutlineSave }) {
    const field = (k, label, ph, rows) => (
      <div className="psys-out-box" key={k}>
        <div className="psys-out-lb">{label}</div>
        <textarea className="psys-out-ta" rows={rows} placeholder={ph} value={outline[k] || ''}
          onChange={e => { const v = e.target.value; setOutline(o => ({ ...o, [k]: v })); queueOutlineSave() }} />
      </div>
    )
    return (
      <div className="psys-out">
        <div className="psys-card">
          <div className="psys-card-h">项目大纲</div>
          {field('synopsis', '故事梗概', '一句话故事 / 故事简介：主角是谁、目标是什么、核心冲突与结局走向…', 5)}
          {field('worldview', '世界观设定', '时代背景、地理与势力、规则体系（修炼等级 / 异能设定 / 门规禁忌）、伏笔…', 6)}
          {field('characters', '人物小传', '主要人物：姓名｜身份｜性格｜动机｜人物弧光（每行一个）…', 6)}
          {field('outline', '剧情大纲 / 分集主线', '按阶段或分集列出主线：\n1. ……\n2. ……', 8)}
          {field('notes', '备注与灵感', '灵感片段、参考作品、待办事项…', 4)}
        </div>
      </div>
    )
  }
