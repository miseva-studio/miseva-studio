import React from 'react'
import useTasks from '../hooks/useTasks.js'
import TasksRunCard from '../components/TasksRunCard.jsx'
import TaskGroups from '../components/TaskGroups.jsx'
import TasksEngineDetail from '../components/TasksEngineDetail.jsx'

export default function Tasks({ sys, reloadTasks }) {
  const tm = useTasks({ sys, reloadTasks })
  return (
    <div className="page tc-page">
      <TasksRunCard {...{ counts: tm.counts, load: tm.load, openComfy: tm.openComfy, restart: tm.restart, restarting: tm.restarting, sys }} />
      <TaskGroups {...tm} sys={sys} />
      <TasksEngineDetail {...{ engineRef: tm.engineRef, setShowEngine: tm.setShowEngine, showEngine: tm.showEngine, sys }} />
    </div>
  )
}
