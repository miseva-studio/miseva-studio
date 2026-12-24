import React from 'react'
import ParticleBg from '../ParticleBg.jsx'
import StudioSection from '../components/StudioSection.jsx'
import HomePromptCard from '../components/HomePromptCard.jsx'
import HomeFeed from '../components/HomeFeed.jsx'
import useHome from '../hooks/useHome.js'

export default function Home({ pid, project, settings, ensureProject, now, reloadSettings, projects, setProject, newProject, openWizard }) {
  const home = useHome({ pid, settings, ensureProject, now })
  const studioProjects = Array.isArray(projects) ? projects : []
  const studioP = {
    goStudio: home.goStudio, nav: home.nav, newProject, pid, project, setProject, settings,
    skills: home.skills, studioProjects, studios: home.studios,
  }
  return (
    <div className="page home2">
      <ParticleBg />
      {home.toast && <div className="toast">{home.toast}</div>}

      <div className="hero-greet">你好，今天想要创作什么？</div>

      <div className="mode-switch">
        <button className="ms-btn active">生成</button>
        <button className="ms-btn" onClick={() => home.nav('canvas')}>画布</button>
      </div>

      <HomePromptCard {...home} />

      <StudioSection {...studioP} />

      <HomeFeed {...home} projects={studioProjects} pid={pid} setProject={setProject} now={now} openWizard={openWizard} />
    </div>
  )
}
