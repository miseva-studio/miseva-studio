export const ASPECTS = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3']
export const MPS = [1, 2, 4, 8]
export const COUNTS = [1, 2, 3, 5]
export const SLOTS = 6

export const EXAMPLES = [
  ['人像写真', '超写实真人商业摄影，年轻女性，柔和侧光，浅灰色无缝背景，半身构图，高清细节，自然肤色', '卡通，低清，文字，水印，畸形'],
  ['武侠夜景', '雨夜古建筑天台，黑衣剑客执剑而立，冷蓝色电影光，武侠电影质感，广角，胶片颗粒', '现代建筑，文字，水印，模糊'],
  ['短剧分镜', '现代都市夜景天台，男女主角对视，霓虹灯倒影，电影分镜构图，35mm 镜头，高动态范围', '多人，变形，低清'],
  ['产品静物', '高端护肤品瓶身静物摄影，水珠与大理石台面，柔光箱布光，极简高级感，8k 细节', '文字，logo，杂乱背景'],
  ['赛博朋克', '赛博朋克霓虹街道，全息广告牌，雨夜反光路面，远景人物剪影，电影级调色', '白天，低饱和，文字'],
]

export function compressImage(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader()
    fr.onerror = () => reject(new Error('读取图片失败'))
    fr.onload = () => {
      const img = new Image()
      img.onerror = () => reject(new Error('图片解析失败'))
      img.onload = () => {
        const max = 1280
        let { width: w, height: h } = img
        if (Math.max(w, h) > max) { const k = max / Math.max(w, h); w = Math.round(w * k); h = Math.round(h * k) }
        const cv = document.createElement('canvas'); cv.width = w; cv.height = h
        cv.getContext('2d').drawImage(img, 0, 0, w, h)
        resolve(cv.toDataURL('image/jpeg', 0.9))
      }
      img.src = fr.result
    }
    fr.readAsDataURL(file)
  })
}
