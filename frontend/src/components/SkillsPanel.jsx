import React from 'react'

export default function SkillsPanel(P) {
  const { addCustomSkill, customSkills, insert, manageSkills, nav, saveCustom, setManageSkills, setPop, setSkillQ, shownSkills, skillQ } = P
  return (
    <div className="ct-menu sk-panel">
      <div className="sk-search-row">
        <input autoFocus placeholder="搜索技能" value={skillQ} onChange={e => setSkillQ(e.target.value)} />
        <a onClick={() => nav('workflows')}>更多技能 ›</a>
      </div>
      <div className="sk-list">
        {shownSkills.map((s, i) => (
          <div key={i} className="sk-item" onClick={() => { insert(s.text); setPop(null); setSkillQ('') }}>
            <span className="sk-ic">{s.ic}</span>
            <div className="sk-body">
              <div className="sk-name">{s.name} {s.official && <span className="sk-tag">官方</span>}{!s.official && <span className="sk-tag custom">自定义</span>}</div>
              {s.desc && <div className="sk-desc">{s.desc}</div>}
            </div>
            {manageSkills && !s.official && <button className="mini-del" onClick={e => { e.stopPropagation(); saveCustom(customSkills.filter(x => x.name !== s.name)) }}>×</button>}
          </div>
        ))}
        {!shownSkills.length && <div className="agent-pop-empty">没有匹配的技能</div>}
      </div>
      <div className="sk-foot">
        <div className="sk-foot-row" onClick={addCustomSkill}><span>＋</span><span>新建技能</span><span className="sk-arrow">›</span></div>
        <div className="sk-foot-row" onClick={() => setManageSkills(v => !v)}><span>☰</span><span>{manageSkills ? '完成管理' : '管理技能'}</span></div>
      </div>
    </div>
  )
}
