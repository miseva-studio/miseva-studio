import React from 'react'

/* 首页 Agent 技能面板：直接引用「专家SKILL」页里各专家挂载的技能（/api/skills） */
export default function SkillsPanel(P) {
  const { insert, nav, setPop, setSkillQ, shownSkills, skillQ, loadExpertSkills, skillsBusy, skillsErr } = P
  const pick = (s) => {
    insert(s.text)
    try { if (s.expert_id) localStorage.setItem('aistudio_chat_expert', s.expert_id) } catch (e) {}
    setPop(null); setSkillQ('')
  }
  const goSkillpack = () => { setPop(null); nav('skillpack') }
  return (
    <div className="ct-menu sk-panel">
      <div className="sk-search-row">
        <input autoFocus placeholder="搜索专家技能" value={skillQ} onChange={e => setSkillQ(e.target.value)} />
        <a onClick={goSkillpack}>专家SKILL ›</a>
      </div>
      <div className="sk-list">
        {shownSkills.map((s, i) => (
          <div key={s.id || i} className="sk-item" onClick={() => pick(s)} title={s.expert_name ? `来自专家：${s.expert_name}` : ''}>
            <span className="sk-ic">{s.ic}</span>
            <div className="sk-body">
              <div className="sk-name">{s.name} {s.expert_name && <span className="sk-tag">{s.expert_name}</span>}</div>
              {s.desc && <div className="sk-desc">{s.desc}</div>}
            </div>
          </div>
        ))}
        {!shownSkills.length && (skillsBusy
          ? <div className="agent-pop-empty">正在读取专家技能…</div>
          : <div className="agent-pop-empty col">
              <span>{skillsErr || '还没有专家技能（技能在 专家SKILL 页创建并挂载到专家）'}</span>
              <button className="agent-pop-go" onClick={goSkillpack}>＋ 去专家SKILL添加 →</button>
            </div>)}
      </div>
      <div className="sk-foot">
        <div className="sk-foot-row" onClick={() => loadExpertSkills && loadExpertSkills()}><span>↻</span><span>{skillsBusy ? '刷新中…' : '刷新专家技能'}</span><span className="sk-arrow">›</span></div>
        <div className="sk-foot-row" onClick={goSkillpack}><span>🧩</span><span>管理专家与技能</span><span className="sk-arrow">›</span></div>
      </div>
    </div>
  )
}
