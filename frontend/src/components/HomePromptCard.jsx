import React, { useEffect, useRef, useState } from 'react'
import CreateSettings from './CreateSettings.jsx'
import SkillsPanel from './SkillsPanel.jsx'
import { useAutoGrow } from '../autoGrow.js'
import {
  TYPES, PLACEHOLDER, VIDEO_WFS, MUSIC_WFS, AUDIO_WFS, VIDEO_ASPECTS, IMAGE_ASPECTS, IMAGE_MPS, CT_TABS, secsFor,
} from '../homeConstants.js'

/* 首页 · 创作输入卡片：类型切换 / 参考图 / 主体 @ / 技能 / 创作设置 / 模型菜单 / 发送 */
export default function HomePromptCard(P) {
  const {
    prompt, setPrompt, refs, setRefs, type, mentions, setMentions, hoverM, setHoverM, editMention, setEditMention,
    fileRef, onPickFiles, gen, busy, curType, pickType, menuOpen, setMenuOpen, ctRef, optsRef, pop, setPop,
    modelOpen, setModelOpen, modelRef, imageModelLabel, setCtTab, imageCfg, setImageCfg, videoCfg, setVideoCfg, musicCfg,
    setMusicCfg, audioCfg, setAudioCfg, nav, curAgent, ctTab, pickImageModel, imgModel, localReady, apiImgModel,
    addCustomSkill, customSkills, insert, manageSkills, saveCustom, setManageSkills, setSkillQ, shownSkills, skillQ,
    loadExpertSkills, skillsBusy, skillsErr,
    atCat, setAtCat, atItems, addMention, createSubject, imgAll, imgLocal, imgApi, imgSelKey, imgCat, setImgCat, videoLocal, videoApi, videoAll, videoSelKey, videoModelLabel, pickVideoModel, vidCat, setVidCat,
  } = P

  const skillsP = { addCustomSkill, customSkills, insert, manageSkills, nav, saveCustom, setManageSkills, setPop, setSkillQ, shownSkills, skillQ, loadExpertSkills, skillsBusy, skillsErr }
  const amBtnRef = useRef(null)
  const amLeaveRef = useRef(null)
  const [amPos, setAmPos] = useState({})
  const clearAmLeave = () => { if (amLeaveRef.current) { clearTimeout(amLeaveRef.current); amLeaveRef.current = null } }
  const delayCloseAm = () => { clearAmLeave(); amLeaveRef.current = setTimeout(() => { setModelOpen(false); amLeaveRef.current = null }, 200) }
  useEffect(() => () => clearAmLeave(), [])
  const toggleAmMenu = () => {
    if (!modelOpen) {
      const r = amBtnRef.current ? amBtnRef.current.getBoundingClientRect() : null
      if (r) {
        const right = Math.max(8, Math.round(window.innerWidth - r.right))
        const below = window.innerHeight - r.bottom
        if (below >= 260) setAmPos({ '--am-top': Math.round(r.bottom + 8) + 'px', '--am-bottom': 'auto', '--am-right': right + 'px' })
        else setAmPos({ '--am-top': 'auto', '--am-bottom': Math.round(window.innerHeight - r.top + 8) + 'px', '--am-right': right + 'px' })
      }
    }
    setModelOpen(v => !v)
  }
  useEffect(() => {
    if (!modelOpen) return
    const close = () => setModelOpen(false)
    window.addEventListener('resize', close)
    window.addEventListener('scroll', close, true)
    return () => { window.removeEventListener('resize', close); window.removeEventListener('scroll', close, true) }
  }, [modelOpen])
  const pk = P.pickers
  const curExp = pk ? (pk.experts || []).find(e => e.id === pk.expertId) : null
  const curKb = pk ? (pk.kbs || []).find(k => k.id === pk.kbId) : null
  const isImgUrl = (s) => typeof s === 'string' && s.startsWith('data:image/')
  const ptaRef = useRef(null)
  useAutoGrow(ptaRef, prompt)
  const wfName = (id, list) => { const hit = (list || []).find(x => x[0] === id); return hit ? hit[1] : id }
  const renderCreateSettings = (only, section) => (
    <CreateSettings {...{ only, section, imgAll, imgLocal, imgApi, imgSelKey, imgCat, setImgCat, videoLocal, videoApi, videoAll, videoSelKey, pickVideoModel, vidCat, setVidCat, setPop, ctTab, setCtTab, imageCfg, setImageCfg, videoCfg, setVideoCfg, musicCfg, setMusicCfg, audioCfg, setAudioCfg, pickImageModel, secsFor, VIDEO_WFS, MUSIC_WFS, AUDIO_WFS, CT_TABS, IMAGE_ASPECTS, VIDEO_ASPECTS, IMAGE_MPS, imgModel, localReady, apiImgModel }} />
  )
  const renderSkills = () => <SkillsPanel {...skillsP} />

  return (
    <div className="prompt-card">
      <div className="prompt-row">
        {(type === 'image' || type === 'agent' || type === 'video' || type === 'music' || type === 'audio') && (
          <div className="ref-stack">
            {refs.map((r, i) => (
              <div className="ref-thumb" key={i} title={(r.url ? '参考图' : '附件') + (i + 1) + '：' + r.name}>
                {r.url ? <img src={r.url} /> : <div className="ref-file">📄<span>{r.name.slice(0, 8)}</span></div>}
                <button className="ref-del" title="移除" onClick={() => {
                  const rr = refs[i]
                  setRefs(refs.filter((_, x) => x !== i))
                  if (rr && rr.url) setMentions(prev => prev.filter(m => !(m.id.startsWith('ref') && m.thumb === rr.url)))
                }}>×</button>
              </div>
            ))}
            {refs.length < 3 && (
              <button className="upload-btn" title={type === 'agent' ? '上传参考图或文本文件（剧本 / 大纲）' : type === 'video' ? '上传参考图（视频参考素材，最多 3 张）' : type === 'music' ? '上传参考图（最多 3 张）' : type === 'audio' ? '上传参考图（最多 3 张）' : (refs.length ? '继续添加参考图（最多 3 张）' : '上传参考图（图生图 / 图片编辑）')} onClick={() => fileRef.current?.click()}>＋</button>
            )}
          </div>
        )}
        <input ref={fileRef} type="file" accept="image/*,.txt,.md,.markdown,.json,.csv,.srt" multiple style={{ display: 'none' }} onChange={e => { onPickFiles(e.target.files); e.target.value = '' }} />
        <div className="prompt-input-area">
          {type === 'agent' && mentions.map((m) => (
            <div key={m.id} className="mention-wrap" onMouseEnter={() => setHoverM(m.id)} onMouseLeave={() => setHoverM(null)}>
              <span className="mention-chip">
                {m.thumb ? <img src={m.thumb} /> : <i>@</i>}<span className="mc-name">@{m.name}</span>
                {!m.id.startsWith('ref') && (
                  <button className="mc-up" title="上传 / 替换主体图片" onClick={e => { e.stopPropagation(); setEditMention(m.id); fileRef.current?.click() }}>＋</button>
                )}
                <button className="mc-del" title="移除主体" onClick={() => setMentions(mentions.filter(x => x.id !== m.id))}>×</button>
              </span>
              {hoverM === m.id && m.thumb && (
                <div className="mention-preview">
                  <img src={m.thumb} />
                  <div className="mp-name">{m.name}</div>
                </div>
              )}
            </div>
          ))}
        <textarea ref={ptaRef} value={prompt} onChange={e => setPrompt(e.target.value)} rows={2}
          placeholder={refs.length && type === 'image' ? '描述你想怎么修改这张参考图…（Ctrl+Enter 生成）' : (PLACEHOLDER[type] || PLACEHOLDER.image)}
          onKeyDown={e => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) gen()
            if (e.key === '/' && type === 'agent' && !pk && !prompt) { e.preventDefault(); setPop('skill'); setMenuOpen(false) }
            if (e.key === '@' && type === 'agent') { setPop('at'); setMenuOpen(false) }
          }} />
        </div>
      </div>
      <div className="prompt-opts" ref={optsRef}>
        <div className="ct-wrap" ref={ctRef}>
          <span className={'opt accent ct-chip' + (menuOpen ? ' open' : '')} onClick={() => { setPop(null); setMenuOpen(v => !v) }}>
            <span className="ct-ic">{curType.ic}</span> {curType.label} <span className="ct-caret">▾</span>
          </span>
          {menuOpen && (
            <div className="ct-menu">
              <div className="ct-title">创作类型</div>
              {TYPES.map(t => (
                <div key={t.key} className={'ct-item' + (t.key === type ? ' active' : '') + (t.soon ? ' disabled' : '')} onClick={() => pickType(t)}>
                  <span className="ct-item-ic">{t.ic}</span>
                  <span>{t.label}</span>
                  {t.soon ? <span className="ct-soon">待接入</span> : (t.key === type && <span className="ct-tic">✓</span>)}
                </div>
              ))}
            </div>
          )}
        </div>

        {type === 'image' && (
          <>
            <span className={'opt' + (pop === 'model' ? ' accent' : '')} title="切换图片模型" onClick={() => {
              if (pop === 'model') { setPop(null); return }
              setMenuOpen(false)
              setImgCat('smart')
              setPop('model')
            }}>模型 · {imageModelLabel} ▾</span>
            <span className={'opt' + (pop === 'size' ? ' accent' : '')} title="尺寸比例与清晰度" onClick={() => { setMenuOpen(false); setPop(pop === 'size' ? null : 'size') }}>{imageCfg.aspect} · {imageCfg.mp}MP</span>
          </>
        )}

        {type === 'video' && (
          <>
            <span className={'opt' + (pop === 'model' ? ' accent' : '')} title="切换视频模型" onClick={() => {
              if (pop === 'model') { setPop(null); return }
              setMenuOpen(false)
              setVidCat('default')
              setPop('model')
            }}>模型 · {videoModelLabel} ▾</span>
            <span className={'opt' + (pop === 'size' ? ' accent' : '')} title="视频比例" onClick={() => { setPop(pop === 'size' ? null : 'size'); setMenuOpen(false) }}>{videoCfg.aspect} ▾</span>
            <span className={'opt' + (pop === 'seconds' ? ' accent' : '')} title="视频时长" onClick={() => { setPop(pop === 'seconds' ? null : 'seconds'); setMenuOpen(false) }}>{videoCfg.seconds} 秒 ▾</span>
          </>
        )}

        {type === 'music' && (
          <>
            <span className={'opt' + (pop === 'model' ? ' accent' : '')} title="切换音乐工作流" onClick={() => { setPop(pop === 'model' ? null : 'model'); setMenuOpen(false) }}>模型 · {wfName(musicCfg.wf, MUSIC_WFS)} ▾</span>
            <span className={'opt' + (pop === 'seconds' ? ' accent' : '')} title="音乐时长" onClick={() => { setPop(pop === 'seconds' ? null : 'seconds'); setMenuOpen(false) }}>{musicCfg.seconds} 秒 ▾</span>
          </>
        )}

        {type === 'audio' && (
          <>
            <span className={'opt' + (pop === 'model' ? ' accent' : '')} title="切换音频工作流" onClick={() => { setPop(pop === 'model' ? null : 'model'); setMenuOpen(false) }}>模型 · {wfName(audioCfg.wf, AUDIO_WFS)} ▾</span>
            <span className={'opt' + (pop === 'seconds' ? ' accent' : '')} title="音频时长" onClick={() => { setPop(pop === 'seconds' ? null : 'seconds'); setMenuOpen(false) }}>{audioCfg.seconds} 秒 ▾</span>
          </>
        )}

        {type === 'agent' && (
          <>
            {pk && (
              <>
                <div className="ct-wrap">
                  <span className={'opt pk-chip' + (curExp ? ' accent' : '') + (pop === 'expert' ? ' open' : '')}
                    title="选择专家：按该专家与其携带的技能进行对话"
                    onClick={() => { setMenuOpen(false); setPop(pop === 'expert' ? null : 'expert'); if (pk.refreshExperts) pk.refreshExperts() }}>
                    <span className="pk-ic">{curExp && curExp.avatar && !isImgUrl(curExp.avatar) ? curExp.avatar : '🧩'}</span>
                    <span className="pk-tx">{curExp ? curExp.name : '专家'}</span> <span className="ct-caret">▾</span>
                  </span>
                  {pop === 'expert' && (
                    <div className="ct-menu pk-menu">
                      <div className="ct-title">选择专家（携带该专家的技能进行对话）</div>
                      <div className={'pk-item' + (!curExp ? ' active' : '')} onClick={() => { pk.pickExpert(''); setPop(null) }}>
                        <span className="pk-ava">✦</span>
                        <span className="pk-main"><span className="pk-name">不使用专家</span><span className="pk-sub">使用默认助手</span></span>
                        {!curExp && <span className="ct-tic">✓</span>}
                      </div>
                      {(pk.experts || []).map(e => (
                        <div key={e.id} className={'pk-item' + (pk.expertId === e.id ? ' active' : '')} onClick={() => { pk.pickExpert(e.id); setPop(null) }}>
                          <span className="pk-ava">{isImgUrl(e.avatar) ? <img src={e.avatar} alt="" /> : (e.avatar || (e.name || '专').slice(0, 1))}</span>
                          <span className="pk-main">
                            <span className="pk-name">{e.name}</span>
                            <span className="pk-sub">{e.skills || 0} 个技能{e.descr ? ' · ' + e.descr : ''}</span>
                          </span>
                          {pk.expertId === e.id && <span className="ct-tic">✓</span>}
                        </div>
                      ))}
                      {!(pk.experts || []).length && (
                        <div className="agent-pop-empty col">
                          <span>还没有专家</span>
                          <button className="agent-pop-go" onClick={() => { setPop(null); location.hash = '#/skillpack?new=1' }}>＋ 去创建专家 →</button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
                <span className="pk-sep" />
                <div className="ct-wrap">
                  <span className={'opt pk-chip' + (curKb ? ' accent' : '') + (pop === 'kb' ? ' open' : '')}
                    title="选择项目库：对话时检索并引用该项目库内容"
                    onClick={() => { setMenuOpen(false); setPop(pop === 'kb' ? null : 'kb'); if (pk.refreshKbs) pk.refreshKbs() }}>
                    <span className="pk-ic">📚</span>
                    <span className="pk-tx">{curKb ? curKb.name : '项目库'}</span> <span className="ct-caret">▾</span>
                  </span>
                  {pop === 'kb' && (
                    <div className="ct-menu pk-menu">
                      <div className="ct-title">选择项目库（对话中检索引用）</div>
                      <div className={'pk-item' + (!curKb ? ' active' : '')} onClick={() => { pk.pickKb(''); setPop(null) }}>
                        <span className="pk-ava">✦</span>
                        <span className="pk-main"><span className="pk-name">不使用项目库</span><span className="pk-sub">不引用项目库内容</span></span>
                        {!curKb && <span className="ct-tic">✓</span>}
                      </div>
                      {(pk.kbs || []).map(k => (
                        <div key={k.id} className={'pk-item' + (pk.kbId === k.id ? ' active' : '')} onClick={() => { pk.pickKb(k.id); setPop(null) }}>
                          <span className="pk-ava">📚</span>
                          <span className="pk-main">
                            <span className="pk-name">{k.name}{k.project_id && k.project_id === pk.curPid ? <span className="pk-tag">本项目</span> : null}</span>
                            <span className="pk-sub">{k.docs || 0} 个文档{k.description ? ' · ' + k.description : ''}</span>
                          </span>
                          {pk.kbId === k.id && <span className="ct-tic">✓</span>}
                        </div>
                      ))}
                      {!(pk.kbs || []).length && (
                        <div className="agent-pop-empty col">
                          <span>还没有项目库</span>
                          <button className="agent-pop-go" onClick={() => { setPop(null); location.hash = '#/knowledge?new=1' }}>＋ 去创建项目库 →</button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </>
            )}
            {!pk && (
              <div className="ct-wrap">
                <span className={'opt' + (pop === 'skill' ? ' accent' : '')} onClick={() => { const next = pop === 'skill' ? null : 'skill'; setPop(next); if (next && loadExpertSkills) loadExpertSkills() }}>✂ 技能</span>
                {pop === 'skill' && renderSkills()}
              </div>
            )}
            <div className="ct-wrap">
              <span className={'opt' + (pop === 'at' ? ' accent' : '')} onClick={() => setPop(pop === 'at' ? null : 'at')}>@ 主体</span>
              {pop === 'at' && (
                <div className="ct-menu at-panel">
                  <div className="at-tabs">
                    {P.AT_CATS.map(c => (
                      <button key={c} className={'at-tab' + (atCat === c ? ' active' : '')} onClick={() => setAtCat(c)}>{c}</button>
                    ))}
                  </div>
                  <div className="at-list">
                    {atItems.length ? atItems.map((it) => (
                      <div key={it.id} className="at-item" onClick={() => addMention(it)}>
                        <span className="at-thumb">{it.thumb ? <img src={it.thumb} /> : (it.ic || '🖼')}</span>
                        <span className="at-name">{it.name}</span>
                        <span className="at-cat">{it.cat}</span>
                      </div>
                    )) : <div className="agent-pop-empty">这个分类下还没有主体</div>}
                  </div>
                  <div className="at-create" onClick={createSubject}><span className="at-plus">＋</span> 创建主体</div>
                </div>
              )}
            </div>
          </>
        )}

        {type === 'image' && pop === 'model' && renderCreateSettings('image', 'model')}
        {type === 'image' && pop === 'size' && renderCreateSettings('image', 'size')}
        {type === 'video' && pop === 'model' && renderCreateSettings('video', 'model')}
        {type === 'video' && pop === 'size' && renderCreateSettings('video', 'size')}
        {(type === 'video' || type === 'music' || type === 'audio') && pop === 'seconds' && renderCreateSettings(type, 'seconds')}
        {(type === 'music' || type === 'audio') && pop === 'model' && renderCreateSettings(type, 'model')}

        <div className="spacer" />
        {type === 'agent' && (
          <div className="am-wrap" ref={modelRef} onMouseEnter={clearAmLeave} onMouseLeave={delayCloseAm}>
            <span ref={amBtnRef} className={'opt am-chip' + (modelOpen ? ' accent' : '')} title="Agent 统一调用「接口配置 → AGENT 模式通用接口」（仅支持 API 模型）" onClick={toggleAmMenu}>
              <span className="am-ic">✦</span> {curAgent ? curAgent.model : '未配置 AGENT 接口'} <span className="ct-caret">▾</span>
            </span>
            {modelOpen && (
              <div className="am-menu am-fixed" style={amPos} onMouseEnter={clearAmLeave} onMouseLeave={() => { clearAmLeave(); setModelOpen(false) }}>
                <div className="am-title">AGENT 模式通用接口</div>
                {curAgent ? (
                  <div className="am-item active">
                    <span className="am-item-ic">✧</span>
                    <span className="am-item-name">{curAgent.model}</span>
                    <span className="am-item-sub">{curAgent.provider_name}</span>
                    <span className="am-check">✓</span>
                  </div>
                ) : <div className="am-empty">还没有设置 AGENT 模式通用接口，Agent 模式暂不可用。</div>}
                <div className="am-foot">所有 Agent / 助手 / 剧本医生 / 短剧助手统一且只能调用此 API 接口（不能使用本机 / 内网模型）</div>
                <button className="btn small primary" style={{ margin: '8px 10px' }} onClick={() => { setModelOpen(false); nav('settings') }}>去接口配置设置 →</button>
              </div>
            )}
          </div>
        )}
        <button className="gen-btn" disabled={busy} onClick={gen} title={type === 'agent' ? '发送' : '生成'}>
          {busy ? <span className="gen-spin" /> : (
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5" /><path d="M5.5 11.5 12 5l6.5 6.5" /></svg>
          )}
        </button>
      </div>
    </div>
  )
}
