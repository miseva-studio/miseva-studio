import React from 'react'
import useSettings from '../hooks/useSettings.js'
import SettingsProvidersPanel from '../components/SettingsProvidersPanel.jsx'
import SettingsActiveModelsPanel from '../components/SettingsActiveModelsPanel.jsx'
import SettingsComfyPanel from '../components/SettingsComfyPanel.jsx'
import SettingsAppPanel from '../components/SettingsAppPanel.jsx'

export default function Settings({ settings, reloadSettings }) {
  const st = useSettings({ settings, reloadSettings })
  return (
    <div className="page settings-page">
      <h2>设置</h2>
      <SettingsProvidersPanel {...st} />
      <SettingsActiveModelsPanel {...st} />
      <SettingsComfyPanel {...st} />
      <SettingsAppPanel {...st} />
    </div>
  )
}
