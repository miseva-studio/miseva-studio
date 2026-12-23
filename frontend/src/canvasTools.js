/* Canvas v2 · 即梦 / LibTV 工具预设与风格库（纯常量 + 轻量工具函数） */

/* 即梦「预设」6 项：基于当前图按模板生成（走智能改图通道） */
export const PRESET_LIST = [
  { k: 'topview', ic: '◈', label: '场景俯视图', p: '生成该场景的垂直俯视图（鸟瞰视角），清晰展示空间布局、家具与通道陈设，保持原有建筑与物件风格一致，线条干净，无文字。' },
  { k: 'story', ic: '▤', label: '连续分镜图', p: '基于参考图生成连续分镜图（6 格电影分镜），同一角色、服装与场景，镜头由远到近逐步推进，景别变化清晰，分镜之间留白，无文字。' },
  { k: 'ninegrid', ic: '⊞', label: '多机位九宫格', p: '生成同一场景的多机位九宫格（3×3），包含远景、全景、中景、近景、特写、俯拍、仰拍、侧面、过肩九个机位，角色与场景风格统一，无文字。' },
  { k: 'charmulti', ic: '◎', label: '角色多视图', p: '生成同一角色的角色多视图设定：正面、侧面、背面、45°侧脸半身像，统一比例、服装与配饰细节，纯色干净背景，无文字。' },
  { k: 'facemulti', ic: '☺', label: '面部多视图', p: '生成同一角色的面部多视图设定：正面、左侧、右侧、45°侧脸、俯视、仰视特写，五官与发型保持一致，统一光照，纯色背景，无文字。' },
  { k: 'product3', ic: '⬡', label: '产品三视图', p: '生成该产品的三视图：正面、侧面、背面，统一尺寸比例、材质与光影，纯色干净背景，细节清晰，无文字。' },
]

/* 即梦「更多工具」：能直接落地的 13 项 */
export const MORE_TOOLS = [
  { k: 'angles', ic: '◎', label: '多角度', desc: '生成同角色的多角度设定图' },
  { k: 'layers', ic: '▤', label: '图层分离', desc: '拆分前景透明图层 + 蒙版' },
  { k: 'marketing', ic: '⌂', label: '营销', desc: '电商主图 / 促销海报 / 种草图 / Banner' },
  { k: 'erase', ic: '✎', label: '消除笔', desc: '涂抹想消除的区域后重绘' },
  { k: 'crop', ic: '◫', label: '裁剪与旋转', desc: '旋转 / 镜像 / 按比例裁剪' },
  { k: 'grid', ic: '⊞', label: '宫格切分', desc: '切成 2×2 / 3×3 / 4×4 小图' },
  { k: 'fuse', ic: '❖', label: '多图融合', desc: '把相连的另一张图融合进来', p: '把参考图中的多张图片自然融合为一张画面：主体、场景与光影协调统一，边缘过渡自然，无拼接痕迹。' },
  { k: 'relight', ic: '☀', label: '智能打光', desc: '重新设计画面光线氛围', p: '为画面重新设计电影级打光：主光方向明确，轮廓光与氛围光层次分明，阴影柔和自然，增强立体感与质感，不改变主体与构图。' },
  { k: 'grade', ic: '◐', label: '图片调色', desc: '电影级调色与色彩氛围', p: '对画面进行电影级调色：统一色彩风格，提升层次与通透度，色彩过渡自然，保持主体肤色与细节真实。' },
  { k: 'portrait', ic: '✦', label: '人像质感', desc: '提升皮肤与五官精致度质感', p: '优化人像质感：保留真实皮肤纹理与毛孔，肤色通透哑光、自然红润，五官更加清晰立体，发丝分明，光线柔和，不改变人物身份与长相。' },
  { k: 'expression', ic: '☺', label: '表情调节', desc: '调整人物表情（喜怒哀乐）', p: '调整人物表情为自然微笑：嘴角微微上扬，眼神柔和有神，面部肌肉自然放松，保持人物身份与长相不变。' },
  { k: 'facial', ic: '◉', label: '人像质感调节', desc: '磨皮 / 精致五官 / 保留真实纹理', p: '对人像进行质感调节：柔和磨皮但保留真实毛孔与细微纹理，淡化瑕疵，眼神更亮，整体自然清透。' },
  { k: 'multi', ic: '⛶', label: '智能多尺寸', desc: '一次生成 1:1 / 16:9 / 9:16 三版', multi: true },
]

/* LibTV「风格 / 配色 / 构图」三卡 */
export const STYLE_LIST = [
  { label: '电影感', p: '电影级画质，戏剧化光影，胶片颗粒，高动态范围' },
  { label: '写实摄影', p: '写实摄影风格，真实光影与质感，高细节，专业相机拍摄' },
  { label: '武侠电影', p: '武侠电影质感，冷调光影，雨夜氛围，胶片颗粒，广角镜头' },
  { label: '日系动漫', p: '日系动漫插画风格，干净线条，通透光影，丰富细节' },
  { label: '国风工笔', p: '国风工笔重彩，细腻线条，古典雅致配色，绢本质感' },
  { label: '赛博朋克', p: '赛博朋克风格，霓虹光影，雨夜反光，高科技低生活质感' },
  { label: '3D 渲染', p: '3D 渲染质感，C4D / Octane 风格，柔和棚拍光，材质细腻' },
  { label: '水彩手绘', p: '水彩手绘风格，晕染边缘，纸张纹理，清新通透' },
]
export const COLOR_LIST = [
  { label: '青橙电影', p: '青橙电影配色，冷暖高对比，电影调色' },
  { label: '莫兰迪', p: '莫兰迪低饱和配色，柔和灰调，高级感' },
  { label: '黑白', p: '黑白影调，高对比黑白摄影，层次分明' },
  { label: '赛博霓虹', p: '赛博霓虹配色，紫青粉高饱和，夜景反光' },
  { label: '暖调复古', p: '暖调复古色调，柔和泛黄胶片感' },
  { label: '冷调蓝青', p: '冷调蓝青配色，清冷通透，电影冷调' },
  { label: '日系清透', p: '日系清透配色，高明度低对比，自然柔和' },
]
export const COMP_LIST = [
  { label: '中心构图', p: '中心构图，主体居中，对称稳定' },
  { label: '三分法', p: '三分法构图，主体位于黄金分割点，画面均衡' },
  { label: '引导线', p: '引导线构图，画面线条自然引向主体' },
  { label: '框架构图', p: '框架构图，前景元素框住主体，层次分明' },
  { label: '留白构图', p: '大面积留白构图，极简高级，主体突出' },
  { label: '低角度仰拍', p: '低角度仰拍构图，主体更具压迫感与气势' },
  { label: '高角度俯拍', p: '高角度俯拍视角，完整展示空间与人物关系' },
]

/* Cinema Kit · 相机 / 配色 / 风格（参数化，选择后拼成提示词前缀） */
export const CINEMA = {
  camera: [
    { label: '自动', p: '' },
    { label: '电影胶片', p: '电影胶片拍摄，35mm 胶片质感，细腻颗粒，宽银幕电影画面' },
    { label: '黑白纪实', p: '黑白纪实摄影，高对比灰阶，粗颗粒，街头纪实感' },
    { label: '现代数字', p: '现代数字电影机拍摄，干净锐利，高动态范围，细腻画面' },
    { label: 'Y2K 卡片机', p: 'Y2K 卡片机拍摄，低清复古数码感，轻微噪点与闪光灯质感' },
  ],
  lens: [
    { label: '自动', p: '' },
    { label: '干净锐利', p: '干净锐利镜头，画面通透，边缘清晰' },
    { label: '银幕电影', p: '银幕电影镜头，宽银幕构图，轻微变形宽银幕炫光' },
    { label: '鱼眼广角', p: '鱼眼广角镜头，夸张透视，画面边缘弯曲' },
    { label: '漏光镜头', p: '漏光镜头，复古镜头光晕与边缘漏光，氛围感强' },
  ],
  focal: [
    { label: '自动', p: '' },
    { label: '24 mm', p: '24mm 广角镜头，空间感强' },
    { label: '35 mm', p: '35mm 人文镜头，自然视角，电影感' },
    { label: '85 mm', p: '85mm 人像镜头，浅景深，主体突出' },
    { label: '135 mm', p: '135mm 长焦镜头，空间压缩，背景虚化柔美' },
  ],
  aperture: [
    { label: '自动', p: '' },
    { label: 'f1.4 浅景深', p: 'f1.4 大光圈，浅景深，背景柔美虚化，焦外奶油感' },
    { label: 'f4 中景深', p: 'f4 光圈，中等景深，主体与环境兼顾' },
    { label: 'f11 深景深', p: 'f11 小光圈，深景深，前后景全部清晰' },
  ],
  color: COLOR_LIST,
  style: STYLE_LIST,
}

/* 把 Cinema Kit / 风格卡拼成提示词前缀 */
export const cinemaTokens = (c) => {
  if (!c) return ''
  const out = []
  const pick = (arr, label) => { const x = (arr || []).find(i => i.label === label); return x ? x.p : '' }
  out.push(pick(CINEMA.camera, c.camera))
  out.push(pick(CINEMA.lens, c.lens))
  out.push(pick(CINEMA.focal, c.focal))
  out.push(pick(CINEMA.aperture, c.aperture))
  out.push(pick(COLOR_LIST, c.color))
  out.push(pick(STYLE_LIST, c.style))
  return out.filter(Boolean).join('，')
}

/* 客户端图片工具：加载图片到 canvas */
const loadImg = (url) => new Promise((res, rej) => {
  const im = new Image()
  im.crossOrigin = 'anonymous'
  im.onload = () => res(im)
  im.onerror = () => rej(new Error('图片加载失败'))
  im.src = url
})

/* 裁剪：ratio = '1:1' | '4:3' | '3:4' | '16:9' | '9:16' | 'free'；rotate = 0|90|180|270；flip = bool */
export const cropImageToDataUrl = async (url, { ratio = 'free', rotate = 0, flip = false } = {}) => {
  const im = await loadImg(url)
  const sw = im.naturalWidth || im.width, sh = im.naturalHeight || im.height
  const rad = (rotate % 360) * Math.PI / 180
  const rw = Math.abs(Math.cos(rad)) * sw + Math.abs(Math.sin(rad)) * sh
  const rh = Math.abs(Math.sin(rad)) * sw + Math.abs(Math.cos(rad)) * sh
  const cv = document.createElement('canvas'); cv.width = Math.round(rw); cv.height = Math.round(rh)
  const ctx = cv.getContext('2d')
  ctx.translate(rw / 2, rh / 2)
  ctx.rotate(rad)
  if (flip) ctx.scale(-1, 1)
  ctx.drawImage(im, -sw / 2, -sh / 2)
  let [ow, oh] = [cv.width, cv.height]
  if (ratio && ratio !== 'free') {
    const parts = ratio.split(':')
    if (parts.length === 2) {
      const r = Number(parts[0]) / Number(parts[1])
      if (r > ow / oh) { ow = oh * r } else { oh = ow / r }
    }
  }
  const ox = Math.round((cv.width - ow) / 2), oy = Math.round((cv.height - oh) / 2)
  const out = document.createElement('canvas'); out.width = Math.round(ow); out.height = Math.round(oh)
  out.getContext('2d').drawImage(cv, ox, oy, ow, oh, 0, 0, out.width, out.height)
  return { data: out.toDataURL('image/png'), w: out.width, h: out.height }
}

/* 宫格切分：rows × cols → dataURL 数组 */
export const splitImageToDataUrls = async (url, rows, cols) => {
  const im = await loadImg(url)
  const sw = im.naturalWidth || im.width, sh = im.naturalHeight || im.height
  const cw = Math.floor(sw / cols), ch = Math.floor(sh / rows)
  const out = []
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cv = document.createElement('canvas'); cv.width = cw; cv.height = ch
      cv.getContext('2d').drawImage(im, c * cw, r * ch, cw, ch, 0, 0, cw, ch)
      out.push({ data: cv.toDataURL('image/png'), idx: r * cols + c + 1 })
    }
  }
  return out
}
