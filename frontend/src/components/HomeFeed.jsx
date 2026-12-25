import React, { useEffect, useRef, useState } from 'react'
import { FEED_TABS } from '../homeConstants.js'
import { post, patch, del } from '../api.js'
import { uiTypeConfirm } from '../ui.js'

/* 翻页动画：7 张密排文字书页 + 最后 1 张合上去即封面的书页 */
const FLIP_PAGES = [0, 1, 2, 3, 4, 5, 6]
const flipSheet = (cover) => (
  <span className="proj-pages">
    <i className="proj-under" />
    {FLIP_PAGES.map(i => <i key={i} className="proj-pg" style={{ ['--i']: i }} />)}
    <i className="proj-pg is-cover" style={{ ['--i']: 7 }}>
      {cover ? <img src={cover} alt="" loading="lazy" /> : null}
    </i>
  </span>
)

/* 图片压缩为 dataURL（封面 3:4 竖版，最长边 1200） */
function readCover(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader()
    fr.onerror = () => reject(new Error('读取图片失败'))
    fr.onload = () => {
      const img = new Image()
      img.onerror = () => reject(new Error('图片解析失败'))
      img.onload = () => {
        const max = 1200
        let w = img.width, h = img.height
        if (Math.max(w, h) > max) { const k = max / Math.max(w, h); w = Math.round(w * k); h = Math.round(h * k) }
        const cv = document.createElement('canvas')
        cv.width = w; cv.height = h
        cv.getContext('2d').drawImage(img, 0, 0, w, h)
        resolve(cv.toDataURL('image/jpeg', 0.9))
      }
      img.src = fr.result
    }
    fr.readAsDataURL(file)
  })
}

/* 首页 · 最近作品流 / 项目封面墙 */
export default function HomeFeed(P) {
  const { filtered, q, setQ, setTab, tab, projects = [], pid, setProject, now, openWizard } = P
  const [busy, setBusy] = useState('')
  const [menuId, setMenuId] = useState('')
  const [flip, setFlip] = useState(null)
  const flipTimer = useRef(null)
  const upRef = useRef(null)
  const upPid = useRef('')
  useEffect(() => {
    if (!menuId) return
    const h = (e) => { if (!(e.target.closest && e.target.closest('.proj-more, .proj-menu'))) setMenuId('') }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [menuId])
  const isProj = tab === 'projects'
  const kw = q.trim().toLowerCase()
  const projList = isProj ? projects.filter(p => !kw || (p.name || '').toLowerCase().includes(kw)) : []
  const list = isProj ? projList : filtered

  const pickCover = (e, p) => {
    e.stopPropagation()
    upPid.current = p.id
    upRef.current?.click()
  }
  const onCoverFile = async (e) => {
    const f = (e.target.files || [])[0]
    e.target.value = ''
    if (!f || !upPid.current) return
    setBusy(upPid.current)
    try {
      const data = await readCover(f)
      const r = await post('/api/uploads/image', { data, name: f.name || 'cover.jpg' })
      if (r && r.url) {
        await patch('/api/projects/' + encodeURIComponent(upPid.current), { cover: r.url })
        now && now()
      }
    } catch (err) {}
    setBusy('')
  }
  const stopFlip = () => {
    if (flipTimer.current) { clearTimeout(flipTimer.current); flipTimer.current = null }
    setFlip(null)
  }
  const startFlip = (e, p) => {
    /* 每次进入卡片翻一次；移开到别的卡片/移出卡片后再次进入才会重新翻页；菜单展开时不翻 */
    if (menuId) return
    if (flipTimer.current) { clearTimeout(flipTimer.current); flipTimer.current = null }
    const cover = e.currentTarget.querySelector('.proj-cover')
    if (!cover) return
    const r = cover.getBoundingClientRect()
    setFlip({ key: Date.now() + '-' + Math.random(), id: p.id, cover: p.cover || '', name: p.name || '未命名项目', rect: { left: r.left, top: r.top, width: r.width, height: r.height } })
  }
  const endFlip = () => {
    if (flipTimer.current) clearTimeout(flipTimer.current)
    flipTimer.current = setTimeout(() => setFlip(null), 60)
  }
  const flipKey = flip && flip.key
  useEffect(() => {
    if (!flipKey) return
    /* 翻页期间页面滚动/缩放时，浮层位置跟随卡片实时同步，不脱节 */
    let raf = 0
    const sync = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const el = document.querySelector('.proj-card.flipping .proj-cover')
        if (!el) return
        const r = el.getBoundingClientRect()
        setFlip(f => {
          if (!f) return f
          const o = f.rect
          if (o.left === r.left && o.top === r.top && o.width === r.width && o.height === r.height) return f
          return { ...f, rect: { left: r.left, top: r.top, width: r.width, height: r.height } }
        })
      })
    }
    window.addEventListener('scroll', sync, true)
    window.addEventListener('resize', sync)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('scroll', sync, true)
      window.removeEventListener('resize', sync)
    }
  }, [flipKey])
  /* 切到其它标签或项目被删除/过滤导致卡片消失时，立即撤掉浮层，避免残留 */
  useEffect(() => {
    if (!flip) return
    if (!isProj || !projects.some(p => p.id === flip.id)) stopFlip()
  }, [flipKey, isProj, projects])
  const togglePin = async (p) => {
    setMenuId('')
    stopFlip()
    try {
      await patch('/api/projects/' + encodeURIComponent(p.id), { pinned: p.pinned ? 0 : 1 })
      now && now()
    } catch (err) {}
  }
  const clearCover = async (p) => {
    setMenuId('')
    stopFlip()
    try {
      await patch('/api/projects/' + encodeURIComponent(p.id), { cover: '' })
      now && now()
    } catch (err) {}
  }
  const openProject = (p) => {
    if (setProject) setProject(p.id)
    location.hash = '#/project?mod=script'
  }
  const delProject = async (p) => {
    setMenuId('')
    stopFlip()
    const label = p.kind === 'novel' ? '删除小说' : '删除剧本'
    const pname = p.name || '未命名项目'
    const ok = await uiTypeConfirm(`确定彻底${label}「${pname}」吗？关联项目库（文档 / 文件夹 / 历史版本）、剧本 / 分镜 / 素材文件 / 画布 / 任务，以及该项目和关联项目库的全部会话记录与消息将一并删除，不可恢复。`, pname, label)
    if (!ok) return
    try {
      const r = await del(`/api/projects/${encodeURIComponent(p.id)}?confirm_name=${encodeURIComponent(pname)}`)
      const killed = (r && r.deleted_kb_ids) || []
      try {
        const curKb = localStorage.getItem('aistudio_chat_kb') || ''
        if (curKb && killed.includes(curKb)) localStorage.removeItem('aistudio_chat_kb')
      } catch (e) {}
      if (pid === p.id && setProject) setProject('')
      now && now()
    } catch (err) { alert('删除失败：' + (err.message || err)) }
  }

  return (
    <>
      <div className="feed-head">
        <div className="feed-tabs">
          {FEED_TABS.map(([k, label]) => (
            <button key={k} className={'feed-tab' + (tab === k ? ' active' : '')} onClick={() => setTab(k)}>{label}</button>
          ))}
        </div>
        <input className="feed-search" placeholder={isProj ? '搜索项目' : '搜索作品 / 提示词'} value={q} onChange={e => setQ(e.target.value)} />
      </div>

      <div className="feed-title">{isProj ? '最近项目' : '最近作品'} <span className="count">{list.length}</span></div>

      {isProj ? (
        <div className="proj-grid">
          <input ref={upRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={onCoverFile} />
          {projList.map(p => (
            <div className={'proj-card' + (flip && flip.id === p.id ? ' flipping' : '')} key={p.id} onClick={() => openProject(p)} onMouseEnter={e => startFlip(e, p)} onMouseLeave={endFlip}>
              <div className="proj-cover">
                <span className={'proj-badge ' + (p.kind === 'novel' ? 'novel' : 'script')}>{p.kind === 'novel' ? '小说' : '剧本'}</span>
                {p.cover
                  ? <div className="proj-book has-cover"><img className="proj-face" src={p.cover} alt={p.name || '封面'} loading="lazy" /></div>
                  : <div className="proj-book"><span className="proj-book-t proj-face">{p.name || '未命名项目'}</span></div>}
              </div>
              <button className={'proj-more' + (menuId === p.id ? ' on' : '')} title="更多" onClick={e => { e.stopPropagation(); if (menuId === p.id) { setMenuId('') } else { stopFlip(); setMenuId(p.id) } }}>⋯</button>
              {menuId === p.id && (
                <div className="proj-menu" onClick={e => e.stopPropagation()}>
                  <button className="proj-mi" onClick={e => { e.stopPropagation(); togglePin(p) }}>{p.pinned ? '取消置顶' : '置顶'}</button>
                  <button className="proj-mi" onClick={e => { e.stopPropagation(); setMenuId(''); pickCover(e, p) }}>{p.cover ? '修改封面' : '上传封面'}</button>
                  {p.cover && <button className="proj-mi danger" onClick={e => { e.stopPropagation(); clearCover(p) }}>删除封面</button>}
                  <button className="proj-mi danger" onClick={e => { e.stopPropagation(); delProject(p) }}>{p.kind === 'novel' ? '删除小说' : '删除剧本'}</button>
                </div>
              )}
              <div className="proj-name">{p.name || '未命名项目'}</div>
              <div className="proj-meta">
                {[p.scripts ? `${p.scripts} 集` : '', p.shots ? `${p.shots} 镜` : '', p.assets ? `${p.assets} 素材` : ''].filter(Boolean).join(' · ') || '暂无内容'}
              </div>
            </div>
          ))}
          {openWizard && !kw && (
            <div className="proj-card proj-new" onClick={openWizard} title="新建项目（上传原文 / AI 编剧 / 整曲 MV / 续卷交接）">
              <div className="proj-new-plus">＋</div>
              <div className="proj-name">新建项目</div>
              <div className="proj-meta">上传原文 · AI 编剧 · 整曲 MV · 续卷交接</div>
            </div>
          )}
          {!projList.length && (
            <div className="feed-empty">
              <div>{kw ? '没有匹配的项目' : '还没有项目'}</div>
              <div className="hint">{kw ? '换个关键词试试' : '选一个入口：上传原文 / AI 编剧 / 整曲 MV / 续卷交接'}</div>
              {openWizard && !kw && <button className="btn small primary" onClick={openWizard}>＋ 新建项目</button>}
            </div>
          )}
        </div>
      ) : (
        <div className="feed-grid">
          {filtered.map(a => (
            <div className="feed-card" key={a.id} onClick={() => window.open(a.url, '_blank')}>
              {(a.kind || 'image') === 'image' && <img src={a.url} loading="lazy" />}
              {a.kind === 'video' && <video src={a.url} muted preload="metadata" />}
              {a.kind === 'audio' && <div className="feed-audio">🎵 音频</div>}
              <div className="feed-prompt">{a.prompt || a.name}</div>
            </div>
          ))}
          {!filtered.length && (
            <div className="feed-empty">
              <div>还没有作品</div>
              <div className="hint">在上方输入框写下第一句提示词，点发送按钮生成</div>
            </div>
          )}
        </div>
      )}
      {flip && !menuId && (
        <div className="proj-flip" key={flip.key} style={{ left: flip.rect.left, top: flip.rect.top, width: flip.rect.width, height: flip.rect.height }}>
          <div className="proj-book">{flipSheet(flip.cover)}</div>
        </div>
      )}
    </>
  )
}
