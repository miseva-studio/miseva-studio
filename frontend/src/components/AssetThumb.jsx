import React from 'react'
import { catOf } from '../assetsConstants.js'

export default function Thumb({ a, small }) {
  const cat = catOf(a)
  if (a.exists === false) return <div className="lib-thumb-ph bad">文件异常</div>
  if (cat === 'image') return <img className="lib-thumb-el" src={a.url} alt="" loading="lazy" />
  if (cat === 'video') return <video className="lib-thumb-el" src={a.url + '#t=0.1'} preload="metadata" muted playsInline />
  if (cat === 'audio') return <div className="lib-thumb-ph audio"><span>♪</span><em>音频素材</em></div>
  return <div className="lib-thumb-ph"><span>📄</span></div>
}
