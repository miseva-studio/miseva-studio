import React from 'react'

export default function StudioSection(P) {
  const { goStudio, nav, newProject, pid, project, setProject, settings, skills, studioProjects, studios } = P
  return (
    <>
      <div className="skill-row">
        {skills.map(([label, fn]) => (
          <button className="skill-chip" key={label} onClick={fn}>{label}</button>
        ))}
        <button className="skill-chip more" onClick={() => nav('workflows')}>更多技能 ›</button>
      </div>

      <div className="studio-gap" />
      <div className="studio-grid">
        <div className="banner-card" onClick={() => nav('workflows')}>
          <div className="banner-bg" />
          <div className="banner-tx">
            <div className="banner-t1">{settings?.app?.name || '觅映'}</div>
            <div className="banner-t2">43 套工作流已上线</div>
            <div className="banner-t3">Qwen-Image · MOSS · MiniMax H3 · Pika Flex · ACE-Step</div>
          </div>
          <div className="banner-dots"><i className="on" /><i /><i /></div>
        </div>
        <div className="studio-cards">
          {studios.map(([ic, name, desc, to, tag, img]) => (
            <div className="studio-card" key={name} onClick={() => goStudio(to)}>
              <img className="sc-thumb" src={'/studio/' + (img || 'images') + '.webp'} alt={name} loading="lazy" />
              <div className="sc-body">
                <div className="sc-title">{name} {tag === 'new' && <span className="badge new">NEW</span>}{tag === 'hot' && <span className="badge hot">HOT</span>}</div>
                <div className="sc-desc">{desc}</div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </>
  )
}
