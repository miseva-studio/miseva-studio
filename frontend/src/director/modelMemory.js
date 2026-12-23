/* 模型显存推荐：按显卡分档 + 文件体积估算峰值（参考影核 CineCore 规则）。
   仅用于给下拉选项/当前选中项上色与提示，不阻止用户选择。 */

const UNET = [
  { min: 44, t: ['int8', 'pruned_int8', 'pruned_bf16', 'bf16'] },
  { min: 32, t: ['pruned_int8', 'pruned_nvfp4_int8', 'pruned_nvfp4', 'int8', 'pruned_bf16'] },
  { arch: 'blackwell', t: ['pruned_nvfp4_int8', 'pruned_nvfp4', 'pruned_int8'] },
  { t: ['pruned_int8', 'int8'] },
]
const CLIP = [
  { min: 76, t: ['bf16', 'int8'] },
  { min: 40, t: ['int8', 'nvfp4'] },
  { arch: 'blackwell', t: ['nvfp4', 'int8', 'int4'] },
  { t: ['int8', 'nvfp4', 'int4'] },
]

export function quantOf(name) {
  const n = String(name || '').toLowerCase()
  if (/nvfp4.*int8|int8.*nvfp4/.test(n)) return 'nvfp4_int8'
  if (/nvfp4/.test(n)) return 'nvfp4'
  if (/w4a8/.test(n)) return 'w4a8'
  if (/fp8/.test(n)) return 'fp8'
  if (/int4/.test(n)) return 'int4'
  if (/int8|convrot/.test(n)) return 'int8'
  if (/bf16|fp16/.test(n)) return 'bf16'
  return ''
}

function tierKey(kind, name, info) {
  const q = quantOf(name)
  if (!q) return ''
  if (kind === 'encoder') return q
  const st = info?.structure || info?.catalogStructure || ''
  const pruned = st === 'pruned' || /(?:^|[_-])(?:pruned|b(?:15|20|25|30)-49)(?:[_.-]|$)/i.test(String(name || ''))
  return (pruned ? 'pruned_' : '') + q
}

function rules(kind, gpu) {
  const list = kind === 'encoder' ? CLIP : UNET
  const total = Math.round(Number(gpu?.totalGB) || 0)
  const found = list.find(r => (r.min != null ? total >= r.min : r.arch ? gpu?.arch === r.arch : true))
  return (found || list[list.length - 1]).t
}

export function tier(kind, name, info, gpu) {
  if (!['model', 'encoder'].includes(kind) || !gpu || !Number.isFinite(Number(gpu.totalGB))) return null
  const key = tierKey(kind, name, info)
  if (!key) return null
  const gname = (String(gpu.name || '').replace(/^NVIDIA\s+(GeForce\s+)?/i, '') || '当前显卡') + ' · ' + Math.round(gpu.totalGB) + 'GB' + (gpu.estimated ? '（估算）' : '')
  const awqEncoder = kind === 'encoder' && /awq/i.test(String(name || ''))
  if (!awqEncoder && /nvfp4/.test(key) && gpu.arch && gpu.arch !== 'blackwell') return { grade: 'invalid', reason: 'NVFP4 需要 Blackwell 原生算子，' + gname + ' 加载会失败', rank: -1 }
  if (/w4a8/.test(key) && gpu.arch === 'ampere') return { grade: 'invalid', reason: 'W4A8 需要 Ada 及以上，' + gname + ' 没有对应算子', rank: -1 }
  const order = rules(kind, gpu)
  const rank = order.indexOf(key)
  const awqNote = awqEncoder && gpu.arch && gpu.arch !== 'blackwell' ? '（AWQ 编码器无 Blackwell 硬限制，按兼容/仿真运行）' : ''
  if (rank === 0) return { grade: 'valid', top: true, rank, reason: '显存推荐：' + gname + ' 优先用这一档' + awqNote }
  if (rank > 0) return { grade: 'valid', rank, reason: gname + ' 可用档（推荐顺序第 ' + (rank + 1) + '）' + awqNote }
  return { grade: 'caution', rank: 99, reason: gname + ' 不在推荐档里：仍可选，长时长或高分辨率更容易爆显存' + awqNote }
}

export function recommend(kind, name, info, companion, gpu, plan, pixels = 0) {
  if (info?.compatible === false) return { grade: 'invalid', blocked: true, reason: info.incompatReason || '与当前工作流或加载器不兼容' }
  const live = gpu?.available && Number.isFinite(Number(gpu.totalGB))
  const card = live ? { ...gpu, estimated: false } : (plan && Number.isFinite(Number(plan.totalGB)) ? { ...plan, available: true, estimated: true } : null)
  if (!card) return { grade: 'caution', reason: '显存未检测，也没有开卡记录：开一次显卡后按那张卡标颜色' }
  const t = tier(kind, name, info, card)
  if (t?.grade === 'invalid') return t
  const gb = Number.isFinite(Number(info?.bytes)) ? Number(info.bytes) / 1024 ** 3 : Number(info?.gb)
  const cap = Math.max(0, Number(card.totalGB) - 1)
  const note = card.estimated ? '（按上次开卡的显卡估算）' : ''
  const finish = res => info?.unverified ? { ...res, grade: 'caution', top: false, unverified: true, reason: '待确认；' + (res.reason || '') } : res
  if (!Number.isFinite(gb)) return finish(t ? { ...t, reason: t.reason + note } : { grade: 'caution', reason: '没有文件大小信息，无法估算显存' + note })
  const comp = Number(companion?.bytes) ? Number(companion.bytes) / 1024 ** 3 : Number(companion?.gb) || 0
  const peak = Math.max(gb, comp) * 1.1 + 2 + Math.max(0, pixels) / 1e6 * 2
  const fits = peak <= cap
  const size = (fits ? '放得进显存' : '放不进显存，部分权重会挪到内存：能跑，但更慢') + '；估算峰值 ' + peak.toFixed(1) + ' GB / 显卡可用约 ' + cap.toFixed(1) + ' GB'
  if (t) return finish({ ...t, grade: t.grade === 'valid' && fits ? 'valid' : 'caution', reason: t.reason + '；' + size + note })
  return finish({ grade: fits ? 'valid' : 'caution', top: false, reason: '未识别量化档（如 GGUF），按文件体积估算；' + size + note })
}

export function modelLabel(item, kind = 'model') {
  const gb = Number.isFinite(Number(item?.gb)) ? Number(item.gb).toFixed(1) + ' GiB · ' : ''
  const st = item?.structure === 'full' ? '● ' : item?.structure === 'pruned' ? '◆ ' : item?.structure === 'universal' ? '■ ' : ''
  const base = String(item?.base || item?.name || '').replace(/\.(safetensors|gguf|pth)$/i, '').replaceAll('_', ' ')
  const short = base.length > 58 ? base.slice(0, 55) + '…' : base
  const tag = item?.purpose ? ' · ' + item.purpose : ''
  return st + gb + short + tag
}
