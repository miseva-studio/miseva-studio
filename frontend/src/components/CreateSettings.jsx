import React from 'react'

/* 创作设置面板（按模式拆分）：
   - 图片 · 模型：左侧 模型·智能/本地模型/算力模型；右侧显示该类别模型
   - 图片 · 尺寸比例：比例 + 清晰度
   - 视频 · 模型：左侧 默认/本地/算力；右侧显示该类别视频模型
   - 视频 · 比例 / 时长；音乐、音频 · 工作流 / 时长 */
export default function CreateSettings(props) {
  const {
    only, section, imgAll = [], imgLocal = [], imgApi = [], imgSelKey = 'auto', imgCat, setImgCat,
    videoLocal = [], videoApi = [], videoAll = [], videoSelKey = '', pickVideoModel, vidCat, setVidCat,
    setPop, imageCfg, setImageCfg, videoCfg, setVideoCfg, musicCfg, setMusicCfg, audioCfg, setAudioCfg,
    pickImageModel, secsFor, VIDEO_WFS, MUSIC_WFS, AUDIO_WFS, MUSIC_AUDIO_WFS, IMAGE_ASPECTS, VIDEO_ASPECTS, IMAGE_MPS,
  } = props
  const closePop = () => { if (setPop) setPop(null) }
  const goAddModel = (tab) => { closePop(); try { location.hash = '#/settings?tab=' + (tab || 'image') } catch (e) {} }

  /* ---------- 图片 · 模型面板：左侧选类别，右侧显示该类别模型 ---------- */
  if (only === 'image' && section === 'model') {
    const cat = imgCat || 'smart'
    const list = cat === 'local' ? imgLocal : cat === 'api' ? imgApi : imgAll
    const item = (m) => (
      <div key={m.key} className={'cs-mitem' + (imgSelKey === m.key ? ' active' : '') + (m.ok === false ? ' off' : '')} onClick={() => pickImageModel(m.key)}>
        <span className="cs-mitem-tx"><b>{m.name}</b></span>
        {imgSelKey === m.key && <span className="cs-mitem-ck">✓</span>}
      </div>
    )
    return (
      <div className="ct-menu cs-panel cs-mpanel" onMouseLeave={closePop}>
        <div className="cs-mnav">
          <button className={'cs-mnav-i' + (cat === 'smart' ? ' on' : '')} onClick={() => setImgCat('smart')}>
            <span className="cs-mnav-ic">✦</span>
            <span className="cs-mnav-tx"><b>模型 · 智能</b><em>自动选择可用通道</em></span>
          </button>
          <button className={'cs-mnav-i' + (cat === 'local' ? ' on' : '')} onClick={() => setImgCat('local')}>
            <span className="cs-mnav-ic">🖥</span>
            <span className="cs-mnav-tx"><b>本地模型</b><em>ComfyUI · 免费</em></span>
          </button>
          <button className={'cs-mnav-i' + (cat === 'api' ? ' on' : '')} onClick={() => setImgCat('api')}>
            <span className="cs-mnav-ic">☁</span>
            <span className="cs-mnav-tx"><b>算力模型</b><em>API · 按量计费</em></span>
          </button>
        </div>
        <div className="cs-mlist">
          {list.map(item)}
          {!list.length && (
            <div className="cs-mempty">
              <span>{cat === 'api' ? '还没有算力模型' : cat === 'local' ? '还没有本地模型' : '还没有可用模型'}</span>
              <button className="cs-madd" onClick={() => goAddModel('image')}>＋ 添加模型</button>
            </div>
          )}
        </div>
      </div>
    )
  }

  /* ---------- 图片 · 尺寸比例面板 ---------- */
  if (only === 'image' && section === 'size') {
    return (
      <div className="ct-menu cs-panel cs-spanel" onMouseLeave={closePop}>
        <div className="cs-label">比例</div>
        <div className="cs-grid">
          {IMAGE_ASPECTS.map(a => (
            <button key={a} className={'cs-ratio' + (imageCfg.aspect === a ? ' active' : '')} onClick={() => setImageCfg(c => ({ ...c, aspect: a }))}>
              <span className={'cs-ratio-ic ' + (a === '智能' ? 'auto' : a.replace(':', '-'))} />
              <span>{a}</span>
            </button>
          ))}
        </div>
        <div className="cs-label">清晰度</div>
        <div className="cs-chips">
          {IMAGE_MPS.map(([v, label]) => (
            <button key={v} className={'cs-chip' + (imageCfg.mp === Number(v) ? ' active' : '')} onClick={() => setImageCfg(c => ({ ...c, mp: Number(v) }))}>{label}</button>
          ))}
        </div>
      </div>
    )
  }

  /* ---------- 视频 · 模型面板：左侧 默认/本地/算力，右侧显示该类别模型 ---------- */
  if (only === 'video' && section === 'model') {
    const cat = vidCat || 'default'
    const list = cat === 'local' ? videoLocal : cat === 'api' ? videoApi : videoAll
    return (
      <div className="ct-menu cs-panel cs-mpanel" onMouseLeave={closePop}>
        <div className="cs-mnav">
          <button className={'cs-mnav-i' + (cat === 'default' ? ' on' : '')} onClick={() => setVidCat('default')}>
            <span className="cs-mnav-ic">✦</span>
            <span className="cs-mnav-tx"><b>默认</b><em>全部可用视频模型</em></span>
          </button>
          <button className={'cs-mnav-i' + (cat === 'local' ? ' on' : '')} onClick={() => setVidCat('local')}>
            <span className="cs-mnav-ic">🖥</span>
            <span className="cs-mnav-tx"><b>本地模型</b><em>ComfyUI · 免费</em></span>
          </button>
          <button className={'cs-mnav-i' + (cat === 'api' ? ' on' : '')} onClick={() => setVidCat('api')}>
            <span className="cs-mnav-ic">☁</span>
            <span className="cs-mnav-tx"><b>算力模型</b><em>API · 按量计费</em></span>
          </button>
        </div>
        <div className="cs-mlist">
          {list.map(m => (
            <div key={m.key} className={'cs-mitem' + (videoSelKey === m.key ? ' active' : '')} onClick={() => pickVideoModel(m.key)}>
              <span className="cs-mitem-tx"><b>{m.name}</b></span>
              {videoSelKey === m.key && <span className="cs-mitem-ck">✓</span>}
            </div>
          ))}
          {!list.length && (
            <div className="cs-mempty">
              <span>{cat === 'api' ? '还没有算力模型' : cat === 'local' ? '还没有本地模型' : '还没有可用模型'}</span>
              <button className="cs-madd" onClick={() => goAddModel('video')}>＋ 添加模型</button>
            </div>
          )}
        </div>
      </div>
    )
  }

  /* ---------- 音乐 / 音频：模型（工作流）列表（各自独立模型） ---------- */
  if ((only === 'music' || only === 'audio') && section === 'model') {
    const defs = only === 'music' ? MUSIC_WFS : AUDIO_WFS
    const cur = only === 'music' ? musicCfg.wf : audioCfg.wf
    const pick = (id) => {
      const secs = secsFor(id)
      if (only === 'music') setMusicCfg(c => ({ wf: id, seconds: secs.includes(c.seconds) ? c.seconds : (secs.includes(30) ? 30 : secs[0]) }))
      else setAudioCfg(c => ({ wf: id, seconds: secs.includes(c.seconds) ? c.seconds : secs[0] }))
    }
    return (
      <div className="ct-menu cs-panel cs-mpanel cs-wfpanel" onMouseLeave={closePop}>
        <div className="cs-mlist">
          {defs.map(([id, name]) => (
            <div key={id} className={'cs-mitem' + (cur === id ? ' active' : '')} onClick={() => pick(id)}>
              <span className="cs-mitem-tx"><b>{name}</b></span>
              {cur === id && <span className="cs-mitem-ck">✓</span>}
            </div>
          ))}
        </div>
      </div>
    )
  }

  /* ---------- 视频：比例面板 ---------- */
  if (only === 'video' && section === 'size') {
    return (
      <div className="ct-menu cs-panel cs-spanel" onMouseLeave={closePop}>
        <div className="cs-label">比例</div>
        <div className="cs-grid">
          {VIDEO_ASPECTS.map(a => (
            <button key={a} className={'cs-ratio' + (videoCfg.aspect === a ? ' active' : '')} onClick={() => setVideoCfg(c => ({ ...c, aspect: a }))}>
              <span className={'cs-ratio-ic ' + (a === '智能' ? 'auto' : a.replace(':', '-'))} />
              <span>{a}</span>
            </button>
          ))}
        </div>
      </div>
    )
  }

  /* ---------- 视频 / 音乐 / 音频：时长面板 ---------- */
  if ((only === 'video' || only === 'music' || only === 'audio') && section === 'seconds') {
    const cur = only === 'video' ? videoCfg : only === 'music' ? musicCfg : audioCfg
    const set = only === 'video' ? setVideoCfg : only === 'music' ? setMusicCfg : setAudioCfg
    return (
      <div className="ct-menu cs-panel cs-spanel" onMouseLeave={closePop}>
        <div className="cs-label">时长</div>
        <div className="cs-chips">
          {secsFor(cur.wf).map(s => (
            <button key={s} className={'cs-chip' + (cur.seconds === s ? ' active' : '')} onClick={() => set(c => ({ ...c, seconds: s }))}>{s} 秒</button>
          ))}
        </div>
      </div>
    )
  }
  return null
}
