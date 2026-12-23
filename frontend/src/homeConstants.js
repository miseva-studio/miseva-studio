export const FEED_TABS = [['projects', '项目'], ['image', '图片'], ['video', '视频'], ['audio', '音频']]

export const TYPES = [
  { key: 'agent', ic: '🪄', label: 'Agent 模式' },
  { key: 'image', ic: '🖼', label: '图片生成' },
  { key: 'video', ic: '🎬', label: '视频生成' },
  { key: 'music', ic: '🎵', label: '音乐生成' },
  { key: 'audio', ic: '🔊', label: '音频生成' },
  { key: 'digital', ic: '🧑', label: '数字人', soon: true },
  { key: 'motion', ic: '🤸', label: '动作模仿', soon: true },
  { key: '3d', ic: '🧊', label: '3D 生成', soon: true },
]

export const PLACEHOLDER = {
  agent: '输入想法、剧本或上传参考，支持 / 使用技能，@ 添加主体，和 Agent 一起创作…',
  image: '描述你想生成的画面…（Ctrl+Enter 生成）',
  video: '描述你想要的视频画面，例如：雨夜天台，黑衣剑客执剑而立，镜头缓慢推进…',
  music: '描述你想要的音乐，例如：cinematic orchestral, gentle piano, rain ambience（英文更稳）',
  audio: '描述你想要的音效，例如：雨声、脚步声、关门声、人群嘈杂…',
}

export const VIDEO_WFS = [['pika-h3-flex-t2v', 'Pika Flex · 文生视频', 'MiniMax H3 + Flex LoRA，带同步音频']]
export const MUSIC_WFS = [['cinecore-a02-acestep15', 'ACE-Step 1.5 · 配乐', '纯音乐配乐，8 步 turbo'], ['cinecore-a04-sa3-music', 'Stable Audio 3 · 短配乐', '短配乐与氛围音乐']]
export const AUDIO_WFS = [['cinecore-a03-sa3-sfx', 'Stable Audio 3 · 音效', '环境音与音效，小模型快出'], ['cinecore-a04-sa3-music', 'Stable Audio 3 · 短配乐', '短配乐与氛围音乐']]
/* 音乐 + 音频合并为一个模式：配乐与音效工作流统一列表 */
export const MUSIC_AUDIO_WFS = [
  ['cinecore-a02-acestep15', 'ACE-Step 1.5 · 配乐'],
  ['cinecore-a04-sa3-music', 'Stable Audio 3 · 短配乐'],
  ['cinecore-a03-sa3-sfx', 'Stable Audio 3 · 音效'],
]
export const IMAGE_ASPECTS = ['智能', '1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3']
export const VIDEO_ASPECTS = ['16:9', '9:16', '1:1', '4:3', '3:4']
export const IMAGE_MPS = [['1', '1 MP'], ['2', '2 MP'], ['4', '4 MP']]

export const CT_TABS = [['image', '图片'], ['video', '视频'], ['music', '音乐'], ['audio', '音频']]

export const DEFAULT_SKILLS = [
  { ic: '🎯', name: 'Goal 描述你的目标', desc: '描述你的目标，Agent 帮你拆解并规划步骤', text: '我的目标是：', official: true },
  { ic: '🎬', name: '视频反解', desc: '拆解参考视频的镜头语言、光影、节奏与运镜', text: '帮我反解这个视频的镜头语言、光影与节奏：', official: true },
  { ic: '✂️', name: '创作分镜', desc: '把剧本拆成分镜表与每镜提示词', text: '帮我把以下内容拆成分镜表，并给出每镜 AI 生图提示词：', official: true },
  { ic: '🎞', name: '剧情短片', desc: '短剧标准工作流：大纲 → 分镜 → 出图', text: '帮我按短剧标准流程策划一个剧情短片：', official: true },
  { ic: '🛍', name: '电商套图', desc: '商品多角度与场景套图方案', text: '帮我策划一套电商商品套图（多角度 + 场景）：', official: true },
  { ic: '✨', name: '出图提示词优化', desc: '把简单描述扩写成高质量 AI 生图提示词', text: '帮我优化成高质量 AI 生图提示词：', official: true },
  { ic: '🧬', name: '工作流推荐', desc: '从 43 套工作流里选出最合适的方案', text: '根据这个需求推荐最合适的工作流：', official: true },
]

export function secsFor(wf) {
  if (wf === 'cinecore-a02-acestep15') return [10, 30, 60, 120]
  if (wf === 'pika-h3-flex-t2v') return [5, 8, 10, 15]
  return [5, 10, 20, 30, 60]
}

export function calcSize(aspect, mp) {
  const a = { '1:1': [1, 1], '16:9': [16, 9], '9:16': [9, 16], '4:3': [4, 3], '3:4': [3, 4], '3:2': [3, 2], '2:3': [2, 3], '智能': [1, 1] }[aspect] || [1, 1]
  const area = (Number(mp) || 2) * 1024 * 1024
  const w = Math.max(256, Math.round(Math.sqrt(area * a[0] / a[1]) / 16) * 16)
  const h = Math.max(256, Math.round(Math.sqrt(area * a[1] / a[0]) / 16) * 16)
  return `${w}x${h}`
}
