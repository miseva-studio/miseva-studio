export const pad2 = (n) => String(n).padStart(2, '0')
export const KIND_LABEL = { CHR: '角色', SCN: '场景', PRP: '道具', FRAME: '帧', VID: '视频', AUD: '音频', SND: '音效', VFX: '特效', IMG: '图片' }
export const kindName = (k) => KIND_LABEL[k] || '其他'
export const durationSec = (s) => {
  const m = String(s && s.duration || '').match(/(\d+(?:\.\d+)?)/)
  return m ? parseFloat(m[1]) : 3
}
export const isVideo = (a) => {
  const ext = String((a && (a.path || a.url)) || '').split('?')[0].split('.').pop().toLowerCase()
  return ['mp4', 'mov', 'mkv', 'webm'].includes(ext) || a?.category === 'video' || a?.kind === 'VID'
}
export const fmtDur = (n) => `${n}s`

export function exportScript(script, list, epNo) {
  const lines = [`第 ${epNo} 集：${script.title || '故事板'}`, '']
  ;(list || []).forEach((s, i) => {
    lines.push(`【片段 ${pad2(i + 1)}】${s.title || ''}  ${s.shot_size || ''} · ${s.duration || ''}`)
    if (s.scene) lines.push(`场景：${s.scene}`)
    if (s.description) lines.push(`画面：${s.description}`)
    if (s.dialogue) lines.push(`台词：${s.dialogue}`)
    if (s.camera) lines.push(`运镜：${s.camera}`)
    if (s.prompt) lines.push(`提示词：${s.prompt}`)
    lines.push('')
  })
  const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `第${epNo}集-分镜.txt`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
