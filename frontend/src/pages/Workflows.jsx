import React from 'react'
import useWorkflows from '../hooks/useWorkflows.js'
import WorkflowListPanel from '../components/WorkflowListPanel.jsx'
import WorkflowRunPanel from '../components/WorkflowRunPanel.jsx'

export default function Workflows({ pid, ensureProject, now, query }) {
  const wf = useWorkflows({ pid, ensureProject, now, query })
  return (
    <div className="page two-col wf-page">
      <WorkflowListPanel {...wf} />
      <WorkflowRunPanel {...wf} />
    </div>
  )
}
