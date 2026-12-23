import React, { useEffect, useRef, useState } from 'react'
import { get, post, patch, del } from '../api.js'
import { toast, uiConfirm } from '../ui.js'

const AVATAR_ICONS = ['🎬', '✍️', '🎭', '🎨', '⚡', '🧠', '📚', '🛠️', '🎯', '🤖', '🎥', '📝', '🔍', '💡', '🧩', '📖']
const SKILL_EMOJIS = ['🌤️', '🔍', '📝', '🎬', '🎨', '🧩', '✨', '⚡', '🧠', '📚', '🛠️', '🎯', '🤖', '🎥', '📖', '💡', '🔧', '📊', '🗺️', '🎭']
const URL_SOURCES = ['https://skills.sh/', 'https://clawhub.ai/', 'https://skillsmp.com/', 'https://github.com/']
const URL_EXAMPLES = ['https://skills.sh/vercel-labs/skills/find-skills', 'https://github.com/anthropics/skills/tree/main/skills/skill-creator']
const COPY_POLICIES = [['copy', '可复制'], ['readonly', '可复制（控制台只读）'], ['forbid', '禁止复制']]

const fmtSize = (n) => {
  const v = Number(n) || 0
  if (v < 1024) return v + ' B'
  if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB'
  return (v / 1024 / 1024).toFixed(1) + ' MB'
}
const isImg = (s) => typeof s === 'string' && s.startsWith('data:image/')
const stripFm = (md) => String(md || '').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
const composeMd = (s) => {
  const name = String(s.slug || 'skill').replace(/\n/g, ' ').trim()
  const desc = String(s.descr || '').replace(/\n/g, ' ').trim()
  const body = stripFm(s.skill_md_effective || s.skill_md) || `# ${s.name_cn || s.slug || '技能'}\n\n${s.brief_cn || s.descr || ''}\n`
  return `---\nname: ${name}\ndescription: ${desc}\n---\n\n${body}`
}
const emptySkill = () => ({ slug: '', descr: '', name_cn: '', name_en: '', brief_cn: '', brief_en: '', emoji: '', source: '专家Skill', skill_md: '', meta_extra: '' })
const srcName = (s) => (!s || s === '技能包') ? '专家Skill' : s

const IcPuzzle = () => <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M10 3a2 2 0 0 1 4 0v1h4a1 1 0 0 1 1 1v4h1a2 2 0 0 1 0 4h-1v5a1 1 0 0 1-1 1h-5v-1a2 2 0 0 0-4 0v1H5a1 1 0 0 1-1-1v-5H3a2 2 0 0 1 0-4h1V5a1 1 0 0 1 1-1h5V3z" /></svg>
const IcInfo = () => <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9" /><path d="M12 11v5" /><circle cx="12" cy="8" r=".6" fill="currentColor" /></svg>
const IcTrash = () => <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 7h16" /><path d="M9 7V4h6v3" /><path d="M6 7l1 13h10l1-13" /></svg>
const IcImg = () => <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="8.5" cy="9.5" r="1.5" /><path d="M21 16l-5-5-9 9" /></svg>
const IcFile = () => <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4" /></svg>
const IcBraces = () => <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M9 4c-2 0-2 2-2 4s0 3-2 4c2 1 2 2 2 4s0 4 2 4" /><path d="M15 4c2 0 2 2 2 4s0 3 2 4c-2 1-2 2-2 4s0 4-2 4" /></svg>

export default function Skills() {
  const [experts, setExperts] = useState([])
  const [activeId, setActiveId] = useState('')
  const [skills, setSkills] = useState([])
  const [view, setView] = useState('card')
  const [menuId, setMenuId] = useState('')
  const [expertD, setExpertD] = useState(null)
  const [expertBusy, setExpertBusy] = useState(false)
  const [seedBusy, setSeedBusy] = useState(false)
  const [polishBusy, setPolishBusy] = useState('')
  const [skillD, setSkillD] = useState(null)
  const [skillBusy, setSkillBusy] = useState(false)
  const [imp, setImp] = useState(null)
  const avaRef = useRef(null)
  const zipRef = useRef(null)
  const expert = experts.find(e => e.id === activeId) || null

  const loadSkills = async (eid) => {
    if (!eid) { setSkills([]); return }
    try { setSkills((await get('/api/experts/' + eid + '/skills')) || []) } catch (e) { toast('技能加载失败') }
  }
  const loadExperts = async (keepId, withSkills = true) => {
    try {
      const list = (await get('/api/experts')) || []
      setExperts(list)
      let id = keepId || activeId
      if (!list.some(x => x.id === id)) id = list[0] ? list[0].id : ''
      setActiveId(id)
      if (withSkills) await loadSkills(id)
    } catch (e) { toast('专家加载失败') }
  }
  useEffect(() => { loadExperts('') }, [])

  useEffect(() => {
    const close = (e) => { if (!(e.target.closest && e.target.closest('.sk-more, .sk-kmenu'))) setMenuId('') }
    if (menuId) document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [menuId])

  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      if (imp) { if (!imp.busy) setImp(null); return }
      if (skillD) { setSkillD(null); return }
      if (expertD) { if (!expertBusy) setExpertD(null) }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [imp, skillD, expertD, expertBusy])

  /* ---------- 专家 ---------- */
  const selectExpert = (e) => {
    setMenuId('')
    if (e.id === activeId) return
    setActiveId(e.id)
    loadSkills(e.id)
  }
  const openExpertCreate = () => {
    setExpertD({ isNew: true, name: '', avatar: '', descr: '', copy_policy: 'copy', allow_download: 1 })
  }
  /* 一键获取：从 GitHub 仓库拉取官方专家与 SKILL 导入本地 */
  const fetchSeed = async () => {
    if (seedBusy) return
    setSeedBusy(true)
    try {
      const r = await post('/api/experts/seed', { overwrite: false })
      await loadExperts(r.first_expert_id || activeId)
      const sk = Number(r.skills_added || 0)
      const ex = Number(r.experts_added || 0)
      const skip = Number(r.experts_skipped || 0) + Number(r.skills_skipped || 0)
      if (ex + sk === 0 && skip > 0) toast('专家与技能已存在，无需重复获取')
      else toast(`已获取 ${ex} 位专家、${sk} 个技能` + (skip ? `（已存在跳过 ${skip} 项）` : ''))
    } catch (e) { toast('获取失败：' + e.message) }
    finally { setSeedBusy(false) }
  }
  const openExpertEdit = (e) => {
    setMenuId('')
    setExpertD({
      isNew: false, id: e.id, name: e.name || '', avatar: e.avatar || '', descr: e.descr || '',
      copy_policy: e.copy_policy || 'copy', allow_download: e.allow_download ? 1 : 0,
    })
  }
  const onPickAvatar = (e) => {
    const f = (e.target.files || [])[0]
    e.target.value = ''
    if (!f) return
    if (f.size > 5 * 1024 * 1024) return toast('图片不超过 5 MB')
    const fr = new FileReader()
    fr.onload = () => setExpertD(d => (d ? { ...d, avatar: String(fr.result || '') } : d))
    fr.readAsDataURL(f)
  }
  /* 从聊天页「专家」下拉空态跳转过来：#/skillpack?new=1 直接打开创建专家弹窗 */
  useEffect(() => {
    const qs = location.hash.split('?')[1] || ''
    if (/(?:^|&)new=1(?:&|$)/.test(qs)) {
      openExpertCreate()
      try { history.replaceState(null, '', '#/skillpack') } catch (e) {}
    }
  }, [])
  const saveExpert = async () => {
    const d = expertD
    if (!d) return
    if (!(d.name || '').trim()) return toast('请填写专家名称')
    setExpertBusy(true)
    try {
      const body = { name: d.name.trim(), avatar: d.avatar || '', descr: d.descr || '', copy_policy: d.copy_policy, allow_download: d.allow_download ? 1 : 0 }
      let saved
      if (d.isNew) saved = await post('/api/experts', body)
      else saved = await patch('/api/experts/' + d.id, body)
      setExpertD(null)
      await loadExperts(saved.id)
      toast(d.isNew ? '已创建专家' : '已保存')
    } catch (e) { toast('保存失败：' + e.message) }
    finally { setExpertBusy(false) }
  }
  const removeExpert = async (e) => {
    setMenuId('')
    const ok = await uiConfirm(`确定删除专家「${e.name}」吗？其中的技能将一并删除。`, '删除')
    if (!ok) return
    try {
      await del('/api/experts/' + e.id)
      await loadExperts('')
      toast('已删除专家')
    } catch (err) { toast('删除失败') }
  }
  const polishExpert = async () => {
    if (!expertD) return
    setPolishBusy('expert')
    try {
      const r = await post('/api/skills/polish', { kind: 'expert_desc', text: expertD.descr || '', name: expertD.name || '' })
      if (r && r.text) setExpertD(d => (d ? { ...d, descr: r.text } : d))
      toast('已润色')
    } catch (e) { toast(e.message) }
    finally { setPolishBusy('') }
  }

  /* ---------- 技能 ---------- */
  const openSkillView = async (s) => {
    try {
      const full = await get('/api/skills/' + s.id)
      setSkillD({ mode: 'view', s: { ...emptySkill(), ...full }, files: full.files || [], fileSel: 'SKILL.md', tab: 'form', src: null, lang: 'zh', emojiOpen: false })
    } catch (e) { toast('打开失败') }
  }
  const openSkillCreate = () => {
    if (!activeId) return toast('请先创建专家')
    setSkillD({ mode: 'create', s: emptySkill(), files: [], fileSel: 'SKILL.md', tab: 'form', src: null, lang: 'zh', emojiOpen: false })
  }
  const toSkillEdit = () => setSkillD(d => (d ? { ...d, mode: 'edit', tab: 'form', src: null, lang: 'zh', emojiOpen: false } : d))
  const updSkill = (p) => setSkillD(d => (d ? { ...d, s: { ...d.s, ...p } } : d))
  const saveSkill = async () => {
    const d = skillD
    if (!d) return
    const s = d.s
    if (!(s.slug || '').trim()) return toast('请填写技能名称')
    if (!(s.descr || '').trim()) return toast('请填写技能描述')
    if ((s.meta_extra || '').trim()) {
      try { JSON.parse(s.meta_extra) } catch (e) { return toast('Metadata 需要是合法的 JSON') }
    }
    const body = {
      slug: s.slug, descr: s.descr, name_cn: s.name_cn || '', name_en: s.name_en || '',
      brief_cn: s.brief_cn || '', brief_en: s.brief_en || '', emoji: s.emoji || '',
      source: srcName(s.source), meta_extra: s.meta_extra || '',
    }
    if (d.tab === 'source') body.skill_md = d.src != null ? d.src : composeMd(s)
    else if (d.mode === 'create') body.skill_md = composeMd(s)
    setSkillBusy(true)
    try {
      if (d.mode === 'create') await post('/api/experts/' + activeId + '/skills', body)
      else await patch('/api/skills/' + s.id, body)
      setSkillD(null)
      await loadSkills(activeId)
      loadExperts(activeId, false)
      toast(d.mode === 'create' ? '已创建技能' : '已保存')
    } catch (e) { toast('保存失败：' + e.message) }
    finally { setSkillBusy(false) }
  }
  const removeSkill = async (s) => {
    const ok = await uiConfirm(`确定删除技能「${s.slug}」吗？`, '删除')
    if (!ok) return
    try {
      await del('/api/skills/' + s.id)
      await loadSkills(activeId)
      loadExperts(activeId, false)
      toast('已删除技能')
    } catch (e) { toast('删除失败') }
  }
  const polishSkill = async (kind) => {
    const d = skillD
    if (!d) return
    const s = d.s
    const lang = d.lang || 'zh'
    let text = ''
    if (kind === 'skill_desc') text = s.descr
    else if (kind === 'display_name') text = lang === 'en' ? s.name_en : s.name_cn
    else if (kind === 'brief') text = lang === 'en' ? s.brief_en : s.brief_cn
    const key = kind + ':' + lang
    setPolishBusy(key)
    try {
      const r = await post('/api/skills/polish', { kind, text: text || '', name: (s.slug || '') + (s.name_cn ? ' / ' + s.name_cn : ''), lang })
      if (r && r.text) {
        if (kind === 'skill_desc') updSkill({ descr: r.text })
        else if (kind === 'display_name') updSkill(lang === 'en' ? { name_en: r.text } : { name_cn: r.text })
        else if (kind === 'brief') updSkill(lang === 'en' ? { brief_en: r.text } : { brief_cn: r.text })
      }
      toast('已润色')
    } catch (e) { toast(e.message) }
    finally { setPolishBusy('') }
  }

  /* ---------- 导入 / 导出 ---------- */
  const openImport = () => {
    if (!activeId) return toast('请先创建专家')
    setImp({ tab: 'url', url: '', file: null, fileName: '', overwrite: false, busy: false })
  }
  const onPickZipFile = (f) => {
    if (!/\.zip$/i.test(f.name)) return toast('请选择 .zip 文件')
    if (f.size > 50 * 1024 * 1024) return toast('ZIP 文件不超过 50 MB')
    setImp(v => ({ ...v, file: f, fileName: f.name }))
  }
  const doImport = async () => {
    const v = imp
    if (!v) return
    if (v.tab === 'url' && !v.url.trim()) return toast('请输入技能 URL')
    if (v.tab === 'zip' && !v.file) return toast('请选择 ZIP 文件')
    setImp(x => ({ ...x, busy: true }))
    try {
      let body
      if (v.tab === 'url') body = { mode: 'url', url: v.url.trim(), overwrite: !!v.overwrite }
      else {
        const data = await new Promise((resolve, reject) => {
          const fr = new FileReader()
          fr.onload = () => resolve(String(fr.result || ''))
          fr.onerror = () => reject(new Error('读取失败'))
          fr.readAsDataURL(v.file)
        })
        body = { mode: 'zip', data, overwrite: !!v.overwrite }
      }
      const r = await post('/api/experts/' + activeId + '/skills/import', body)
      if (r && r.ok) {
        setImp(null)
        await loadSkills(activeId)
        loadExperts(activeId, false)
        toast(r.message || (r.count > 1 ? `已导入 ${r.count} 个技能` : (r.updated ? '已覆盖导入技能' : '已导入技能')))
      } else {
        toast((r && r.message) || '导入已跳过')
        setImp(x => ({ ...x, busy: false }))
      }
    } catch (e) { toast(e.message); setImp(x => ({ ...x, busy: false })) }
  }
  const exportExpert = () => {
    if (!activeId) return
    const a = document.createElement('a')
    a.href = '/api/experts/' + activeId + '/export'
    a.download = ((expert && expert.name) || 'skills') + '.zip'
    document.body.appendChild(a); a.click(); a.remove()
  }

  const sd = skillD && skillD.s
  const selFile = skillD && skillD.fileSel ? (skillD.files || []).find(f => f.name === skillD.fileSel) : null

  return (
    <div className="sk-page">
      <div className="sk-head">
        <h1>专家 Skill</h1>
        <p>创建专家并挂载可复用的技能（SKILL），对话时自动携带专家能力</p>
      </div>

      <div className="sk-card">
        {/* 左：专家列表 */}
        <aside className="sk-side">
          <div className="sk-side-head">
            <span>专家</span>
            <button className="sk-refresh" title="刷新" onClick={() => loadExperts(activeId)}>↻</button>
          </div>
          <button className="sk-create" onClick={openExpertCreate}>＋ 创建专家</button>
          <button className="sk-create sk-fetch" disabled={seedBusy} onClick={fetchSeed} title="从 GitHub 仓库一键获取官方专家与技能">{seedBusy ? '正在获取…' : '⚡ 获取专家'}</button>
          <div className="sk-exps">
            {experts.map(e => (
              <div key={e.id} className={'sk-exp' + (e.id === activeId ? ' on' : '')} onClick={() => selectExpert(e)}>
                <div className="sk-exp-top">
                  <span className="sk-exp-ava">{isImg(e.avatar) ? <img src={e.avatar} alt="" /> : (e.avatar || (e.name || '专').slice(0, 1))}</span>
                  <span className="sk-exp-name" title={e.name}>{e.name}</span>
                  <span className="sk-exp-code">{String(e.id || '').slice(0, 6).toUpperCase()}</span>
                  <button className={'sk-more' + (menuId === e.id ? ' on' : '')} title="更多" onClick={ev => { ev.stopPropagation(); setMenuId(menuId === e.id ? '' : e.id) }}>⋯</button>
                </div>
                <div className="sk-exp-desc">{e.descr || '暂无描述'}</div>
                <div className="sk-exp-foot">
                  <span>创建者：我</span>
                  <span className="sk-exp-count">{e.skills || 0} 个技能</span>
                </div>
                {menuId === e.id && (
                  <div className="sk-kmenu" onClick={ev => ev.stopPropagation()}>
                    <button onClick={() => openExpertEdit(e)}>编辑专家</button>
                    <button className="danger" onClick={() => removeExpert(e)}>删除</button>
                  </div>
                )}
              </div>
            ))}
            {!experts.length && (
              <div className="sk-empty-side">还没有专家<br />
                <button className="sk-empty-fetch" disabled={seedBusy} onClick={fetchSeed}>{seedBusy ? '正在获取…' : '⚡ 一键获取官方专家与技能'}</button>
              </div>
            )}
          </div>
        </aside>

        {/* 右：技能 */}
        <section className="sk-main">
          {expert ? (
            <>
              <div className="sk-bar">
                <div className="sk-crumb">
                  <span className="sk-crumb-ic"><IcPuzzle /></span>
                  <span className="sk-crumb-name">{expert.name}</span>
                  <span className="sk-crumb-n">共 {skills.length} 个技能</span>
                </div>
                <div className="sk-actions">
                  <div className="sk-viewtoggle">
                    <button className={view === 'card' ? 'on' : ''} onClick={() => setView('card')}>▦ 卡片</button>
                    <button className={view === 'table' ? 'on' : ''} onClick={() => setView('table')}>☰ 表格</button>
                  </div>
                  <button className="sk-icobtn" title="刷新" onClick={() => loadSkills(activeId)}>↻</button>
                  <button className="sk-btn sk-btn-pinko" onClick={exportExpert}>⤓ 导出 ZIP</button>
                  <button className="sk-btn sk-btn-pinko" onClick={() => toast('技能市场即将开放')}>🏪 技能市场</button>
                  <button className="sk-btn sk-btn-pinko" onClick={openImport}>⤒ 导入技能</button>
                  <button className="sk-btn sk-btn-pink" onClick={openSkillCreate}>＋ 添加技能</button>
                </div>
              </div>

              {view === 'card' ? (
                skills.length ? (
                  <div className="sk-grid">
                    {skills.map(s => (
                      <div key={s.id} className="sk-item" onClick={() => openSkillView(s)}>
                        <div className="sk-item-head">
                          <span className="sk-item-ic">{s.emoji || <IcPuzzle />}</span>
                          <div className="sk-item-title">
                            <div className="sk-item-name" title={s.slug}>{s.slug}</div>
                            <span className="sk-item-tag" title={s.slug}>{s.name_cn || s.slug}</span>
                          </div>
                        </div>
                        <div className="sk-item-desc" title={s.descr || ''}>{s.descr || '暂无描述'}</div>
                        <div className="sk-item-foot">
                          <button className="sk-item-view" onClick={ev => { ev.stopPropagation(); openSkillView(s) }}><IcInfo /> 查看详情</button>
                          <button className="sk-item-del" title="删除技能" onClick={ev => { ev.stopPropagation(); removeSkill(s) }}><IcTrash /></button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="sk-empty">这个专家还没有技能，点右上「添加技能」或「导入技能」开始</div>
                )
              ) : (
                <div className="sk-table-wrap">
                  <table className="sk-table">
                    <thead><tr><th>名称</th><th>描述</th><th>Emoji</th><th>来源</th><th>操作</th></tr></thead>
                    <tbody>
                      {skills.map(s => (
                        <tr key={s.id}>
                          <td><div className="sk-tname">{s.slug}</div><div className="sk-tsub">{s.name_cn || ''}</div></td>
                          <td className="sk-tdesc">{s.descr || '暂无描述'}</td>
                          <td>{s.emoji || '—'}</td>
                          <td>{srcName(s.source)}</td>
                          <td className="sk-tops">
                            <button title="查看详情" onClick={() => openSkillView(s)}><IcInfo /></button>
                            <button title="删除" className="danger" onClick={() => removeSkill(s)}><IcTrash /></button>
                          </td>
                        </tr>
                      ))}
                      {!skills.length && <tr><td colSpan={5} className="sk-tempty">暂无技能</td></tr>}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          ) : (
            <div className="sk-empty">先创建或选择一个专家</div>
          )}
        </section>
      </div>

      {/* 专家编辑/创建抽屉（图二） */}
      {expertD && (
        <>
          <div className="sk-mask" onClick={() => { if (!expertBusy) setExpertD(null) }} />
          <div className="sk-drawer sk-expert-drawer">
            <div className="sk-drawer-head">
              <span className="sk-x" onClick={() => { if (!expertBusy) setExpertD(null) }}>×</span>
              <span className="sk-drawer-t">{expertD.isNew ? '创建专家' : '编辑专家'}</span>
            </div>
            <div className="sk-drawer-body">
              <div className="sk-fld">
                <label>头像</label>
                <div className="sk-ava-box">
                  <div className="sk-ava-row">
                    <span className="sk-ava-preview">{isImg(expertD.avatar) ? <img src={expertD.avatar} alt="" /> : (expertD.avatar || '🧩')}</span>
                    <div className="sk-ava-right">
                      <div className="sk-ava-btns">
                        <button className="sk-ava-btn" onClick={() => avaRef.current && avaRef.current.click()}><IcImg /> 更换</button>
                        <button className="sk-ava-btn" onClick={() => setExpertD(d => ({ ...d, avatar: '' }))}>移除</button>
                      </div>
                      <div className="sk-hint">可选 PNG、JPEG、WebP 或 GIF，不超过 5 MB。未设置时沿用配色图标。</div>
                    </div>
                  </div>
                  <div className="sk-ava-sub">示例图标</div>
                  <div className="sk-ava-grid">
                    {AVATAR_ICONS.map(ic => (
                      <button key={ic} className={'sk-ava-ic' + (expertD.avatar === ic ? ' on' : '')} onClick={() => setExpertD(d => ({ ...d, avatar: ic }))}>{ic}</button>
                    ))}
                  </div>
                  <input ref={avaRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" style={{ display: 'none' }} onChange={onPickAvatar} />
                </div>
              </div>
              <div className="sk-fld">
                <label>专家名称</label>
                <input className="sk-input" placeholder="例如：短剧创作专家" value={expertD.name} onChange={e => setExpertD(d => ({ ...d, name: e.target.value }))} />
              </div>
              <div className="sk-fld">
                <label>描述</label>
                <textarea className="sk-ta" rows={4} placeholder="描述这个专家擅长什么、适合什么场景" value={expertD.descr} onChange={e => setExpertD(d => ({ ...d, descr: e.target.value }))} />
                <div className="sk-ai-row">
                  <span>可用 AI 根据名称生成，或润色当前内容</span>
                  <button className="sk-ai" disabled={polishBusy === 'expert'} onClick={polishExpert}>✨ {polishBusy === 'expert' ? '润色中…' : 'AI 润色'}</button>
                </div>
              </div>
              <div className="sk-fld">
                <label>复制策略 <span className="sk-q" title="其他用户复制这个专家时的权限">?</span></label>
                <div className="sk-radios">
                  {COPY_POLICIES.map(([k, t]) => (
                    <label key={k} className={'sk-radio' + (expertD.copy_policy === k ? ' on' : '')}>
                      <input type="radio" name="sk-cp" checked={expertD.copy_policy === k} onChange={() => setExpertD(d => ({ ...d, copy_policy: k }))} /> {t}
                    </label>
                  ))}
                </div>
              </div>
              <div className="sk-fld">
                <label>允许下载 <span className="sk-q" title="允许其他用户下载该专家的技能文件">?</span></label>
                <button className={'sk-switch' + (expertD.allow_download ? ' on' : '')} title="允许下载" onClick={() => setExpertD(d => ({ ...d, allow_download: d.allow_download ? 0 : 1 }))}><span /></button>
              </div>
            </div>
            <div className="sk-drawer-foot">
              <button className="sk-btn sk-btn-ghost" disabled={expertBusy} onClick={() => setExpertD(null)}>取消</button>
              <button className="sk-btn sk-btn-pink" disabled={expertBusy} onClick={saveExpert}>{expertBusy ? '保存中…' : '保存'}</button>
            </div>
          </div>
        </>
      )}

      {/* 查看技能抽屉（图三） */}
      {skillD && skillD.mode === 'view' && sd && (
        <>
          <div className="sk-mask" onClick={() => setSkillD(null)} />
          <div className="sk-drawer sk-skill-view">
            <div className="sk-drawer-head">
              <span className="sk-x" onClick={() => setSkillD(null)}>×</span>
              <span className="sk-drawer-t">查看技能</span>
            </div>
            <div className="sk-sv-body">
              <aside className="sk-files">
                <div className="sk-files-head"><span>技能文件</span><span className="sk-files-ic"><IcBraces /></span></div>
                {(skillD.files || []).map(f => (
                  <button key={f.name} title={f.name} className={'sk-file' + (skillD.fileSel === f.name ? ' on' : '')} onClick={() => setSkillD(d => ({ ...d, fileSel: f.name }))}>
                    <span className="sk-file-ic">{f.name.endsWith('.json') ? <IcBraces /> : <IcFile />}</span>
                    <span className="sk-file-name">{f.name}</span>
                    <span className="sk-file-size">{fmtSize(f.size)}</span>
                  </button>
                ))}
              </aside>
              <div className="sk-sv-main">
                {skillD.fileSel && skillD.fileSel !== 'SKILL.md' && selFile ? (
                  <pre className="sk-sv-file">{selFile.content || ''}</pre>
                ) : (
                  <>
                    <div className="sk-fld"><label>名称</label><input className="sk-input ro" readOnly value={sd.slug || ''} /></div>
                    <div className="sk-fld"><label>描述</label><textarea className="sk-ta ro" readOnly rows={4} value={sd.descr || ''} /></div>
                    <div className="sk-i18n-card">
                      <div className="sk-i18n-head">
                        <div>
                          <div className="sk-i18n-t">界面展示</div>
                          <div className="sk-i18n-sub">按界面语言分别填写；未填时回退到技能名称与描述。</div>
                        </div>
                        <div className="sk-seg2">
                          <button className={skillD.lang === 'zh' ? 'on' : ''} onClick={() => setSkillD(d => ({ ...d, lang: 'zh' }))}>中文</button>
                          <button className={skillD.lang === 'en' ? 'on' : ''} onClick={() => setSkillD(d => ({ ...d, lang: 'en' }))}>English</button>
                        </div>
                      </div>
                      <div className="sk-fld"><label>展示名称</label><input className="sk-input ro" readOnly value={(skillD.lang === 'zh' ? sd.name_cn : sd.name_en) || ''} /></div>
                      <div className="sk-fld"><label>简短描述</label><textarea className="sk-ta ro" readOnly rows={3} value={(skillD.lang === 'zh' ? sd.brief_cn : sd.brief_en) || ''} /></div>
                    </div>
                    <div className="sk-fld"><label>Emoji</label><div className="sk-input ro sk-emoji-show">{sd.emoji || '—'}</div></div>
                    <div className="sk-fld"><label>来源</label><input className="sk-input ro" readOnly value={srcName(sd.source)} /></div>
                  </>
                )}
              </div>
            </div>
            <div className="sk-drawer-foot">
              <button className="sk-btn sk-btn-ghost" onClick={() => setSkillD(null)}>关闭</button>
              <button className="sk-btn sk-btn-pink" onClick={toSkillEdit}>编辑技能</button>
            </div>
          </div>
        </>
      )}

      {/* 创建/编辑技能抽屉（图五） */}
      {skillD && skillD.mode !== 'view' && sd && (
        <>
          <div className="sk-mask" onClick={() => { if (!skillBusy) setSkillD(null) }} />
          <div className="sk-drawer sk-skill-edit">
            <div className="sk-drawer-head sk-edit-head">
              <span className="sk-x" onClick={() => { if (!skillBusy) setSkillD(null) }}>×</span>
              <span className="sk-drawer-t">{skillD.mode === 'create' ? '创建技能' : '编辑技能'}</span>
              <div className="sk-seg2 sk-edit-tabs">
                <button className={skillD.tab === 'form' ? 'on' : ''} onClick={() => setSkillD(d => ({ ...d, tab: 'form' }))}>表单</button>
                <button className={skillD.tab === 'source' ? 'on' : ''} onClick={() => setSkillD(d => ({ ...d, tab: 'source' }))}>源码</button>
              </div>
            </div>
            <div className="sk-edit-body">
              {skillD.tab === 'form' ? (
                <>
                  <div className="sk-fld">
                    <label><i className="sk-req">*</i> 名称</label>
                    <input className="sk-input" placeholder="例如：天气查询 / weather-query" value={sd.slug} onChange={e => updSkill({ slug: e.target.value })} />
                  </div>
                  <div className="sk-fld">
                    <label><i className="sk-req">*</i> 描述</label>
                    <textarea className="sk-ta" rows={3} placeholder="简要描述这个技能在何种情境下会被使用" value={sd.descr} onChange={e => updSkill({ descr: e.target.value })} />
                    <div className="sk-ai-row">
                      <span>可用 AI 根据名称生成，或润色当前内容</span>
                      <button className="sk-ai" disabled={polishBusy === 'skill_desc:zh'} onClick={() => polishSkill('skill_desc')}>✨ {polishBusy === 'skill_desc:zh' ? '润色中…' : 'AI 润色'}</button>
                    </div>
                  </div>
                  <div className="sk-i18n-card">
                    <div className="sk-i18n-head">
                      <div>
                        <div className="sk-i18n-t">界面展示</div>
                        <div className="sk-i18n-sub">按界面语言分别填写；未填时回退到技能名称与描述。</div>
                      </div>
                      <div className="sk-seg2">
                        <button className={skillD.lang === 'zh' ? 'on' : ''} onClick={() => setSkillD(d => ({ ...d, lang: 'zh' }))}>中文</button>
                        <button className={skillD.lang === 'en' ? 'on' : ''} onClick={() => setSkillD(d => ({ ...d, lang: 'en' }))}>English</button>
                      </div>
                    </div>
                    <div className="sk-fld">
                      <label>展示名称</label>
                      <input className="sk-input" value={(skillD.lang === 'zh' ? sd.name_cn : sd.name_en) || ''} onChange={e => updSkill(skillD.lang === 'zh' ? { name_cn: e.target.value } : { name_en: e.target.value })} />
                      <div className="sk-ai-row">
                        <span>可用 AI 根据名称生成，或润色当前内容</span>
                        <button className="sk-ai" disabled={!!polishBusy} onClick={() => polishSkill('display_name')}>✨ {polishBusy === 'display_name:' + skillD.lang ? '润色中…' : 'AI 润色'}</button>
                      </div>
                    </div>
                    <div className="sk-fld">
                      <label>简短描述</label>
                      <textarea className="sk-ta" rows={4} value={(skillD.lang === 'zh' ? sd.brief_cn : sd.brief_en) || ''} onChange={e => updSkill(skillD.lang === 'zh' ? { brief_cn: e.target.value } : { brief_en: e.target.value })} />
                      <div className="sk-ai-row">
                        <span>可用 AI 根据名称生成，或润色当前内容</span>
                        <button className="sk-ai" disabled={!!polishBusy} onClick={() => polishSkill('brief')}>✨ {polishBusy === 'brief:' + skillD.lang ? '润色中…' : 'AI 润色'}</button>
                      </div>
                    </div>
                  </div>
                  <div className="sk-fld">
                    <label>Emoji</label>
                    <div className="sk-emoji-wrap">
                      <button className="sk-emoji-btn" onClick={() => setSkillD(d => ({ ...d, emojiOpen: !d.emojiOpen }))}>
                        <span className="sk-emoji-sp">✨</span>{sd.emoji ? sd.emoji : '选择 Emoji'}
                      </button>
                      {skillD.emojiOpen && (
                        <div className="sk-emoji-grid">
                          {SKILL_EMOJIS.map(em => (
                            <button key={em} className={sd.emoji === em ? 'on' : ''} onClick={() => setSkillD(d => ({ ...d, s: { ...d.s, emoji: em }, emojiOpen: false }))}>{em}</button>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="sk-hint">从列表中选择技能卡片图标。</div>
                  </div>
                  <div className="sk-fld">
                    <label>Metadata</label>
                    <textarea className="sk-ta sk-mono" rows={3} placeholder='可选，JSON 格式，写入 _meta.json，例如 {"tags":["脚本","分镜"]}' value={sd.meta_extra || ''} onChange={e => updSkill({ meta_extra: e.target.value })} />
                  </div>
                </>
              ) : (
                <div className="sk-src-wrap">
                  <div className="sk-hint">直接编辑 SKILL.md（包含 frontmatter 与正文）</div>
                  <textarea className="sk-ta sk-src sk-mono" spellCheck={false} value={skillD.src != null ? skillD.src : composeMd(sd)} onChange={e => setSkillD(d => ({ ...d, src: e.target.value }))} />
                </div>
              )}
            </div>
            <div className="sk-drawer-foot">
              <button className="sk-btn sk-btn-ghost" disabled={skillBusy} onClick={() => setSkillD(null)}>取消</button>
              <button className="sk-btn sk-btn-pink" disabled={skillBusy} onClick={saveSkill}>{skillBusy ? '保存中…' : (skillD.mode === 'create' ? '创建' : '保存')}</button>
            </div>
          </div>
        </>
      )}

      {/* 导入技能弹窗（图四） */}
      {imp && (
        <>
          <div className="sk-mask sk-mask-mid" onClick={() => { if (!imp.busy) setImp(null) }} />
          <div className="sk-imp">
            <div className="sk-imp-head">
              <span className="sk-drawer-t">导入技能</span>
              <button className="sk-x" disabled={imp.busy} onClick={() => setImp(null)}>×</button>
            </div>
            <div className="sk-imp-tabs">
              <button className={imp.tab === 'url' ? 'on' : ''} onClick={() => setImp(v => ({ ...v, tab: 'url' }))}>从 URL 导入</button>
              <button className={imp.tab === 'zip' ? 'on' : ''} onClick={() => setImp(v => ({ ...v, tab: 'zip' }))}>从本地 ZIP 导入</button>
            </div>
            {imp.tab === 'url' ? (
              <>
                <div className="sk-imp-tip">
                  <div className="sk-imp-tip-t">内置技能 URL 来源（服务端适配器还可扩展）：</div>
                  <div className="sk-imp-chips">
                    {URL_SOURCES.map(u => <button key={u} onClick={() => setImp(v => ({ ...v, url: u }))}>{u}</button>)}
                  </div>
                  <div className="sk-imp-tip-t sk-mt10">URL 示例：</div>
                  <div className="sk-imp-ex">
                    {URL_EXAMPLES.map(u => <button key={u} onClick={() => setImp(v => ({ ...v, url: u }))}>{u}</button>)}
                  </div>
                </div>
                <input className="sk-input sk-imp-input" placeholder="输入技能URL" value={imp.url} onChange={e => setImp(v => ({ ...v, url: e.target.value }))} />
              </>
            ) : (
              <>
                <div className="sk-zip-drop" onClick={() => zipRef.current && zipRef.current.click()} onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); const f = (e.dataTransfer.files || [])[0]; if (f) onPickZipFile(f) }}>
                  {imp.fileName ? (
                    <>
                      <div className="sk-zip-name">📦 {imp.fileName}</div>
                      <div className="sk-zip-sub">点击可重新选择文件</div>
                    </>
                  ) : (
                    <>
                      <div className="sk-zip-name">点击选择或拖拽 ZIP 文件到此处</div>
                      <div className="sk-zip-sub">ZIP 内需包含 SKILL.md（可在根目录或单个子目录中）</div>
                    </>
                  )}
                </div>
                <input ref={zipRef} type="file" accept=".zip,application/zip" style={{ display: 'none' }} onChange={e => { const f = (e.target.files || [])[0]; e.target.value = ''; if (f) onPickZipFile(f) }} />
              </>
            )}
            <label className="sk-check">
              <input type="checkbox" checked={!!imp.overwrite} onChange={e => setImp(v => ({ ...v, overwrite: e.target.checked }))} /> 遇到重名技能时覆盖
            </label>
            <div className="sk-imp-foot">
              <button className="sk-btn sk-btn-ghost" disabled={imp.busy} onClick={() => setImp(null)}>取消</button>
              <button className="sk-btn sk-btn-pink" disabled={imp.busy || (imp.tab === 'url' ? !imp.url.trim() : !imp.file)} onClick={doImport}>{imp.busy ? '导入中…' : '导入技能'}</button>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
