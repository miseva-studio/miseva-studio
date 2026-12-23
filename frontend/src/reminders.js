/* 提醒开关（规则与预设 → 10 提醒与自检）：settings.rules.reminders 同步到 localStorage，组件同步读取 */
export function syncReminders(rules) {
  try { localStorage.setItem('aistudio_reminders', JSON.stringify((rules && rules.reminders) || {})) } catch (e) {}
}

export function remOn(key) {
  try {
    const m = JSON.parse(localStorage.getItem('aistudio_reminders') || '{}')
    return m[key] !== false
  } catch (e) { return true }
}
