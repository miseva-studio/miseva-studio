import React from 'react'

/* 提示词彩色视图（@ 模式）：把原生 token 渲染成彩色芯片 / 分段标题，原文仍是保存与提交的格式 */
const HEADS = {
  subject_definitions: '主体定义', summary: '摘要', retention_analysis: '保留分析',
  detailed_description: '镜头描述', integrated_multimodal_description: '画面描述',
  overall_soundscape: '环境声音', non_diegetic_music: '背景音乐',
  Scene: '场景', Camera: '运镜', Style: '风格', cutoff: '镜头截断',
  Sound: '声音', SFX: '音效', Music: '音乐', Duration: '时长',
  '场景': '场景', '画面': '画面', '运镜': '运镜', '人物': '人物', '动作': '动作',
  '对白': '对白', '音效': '音效', '声音': '声音', '音乐': '音乐', '环境': '环境',
  '风格': '风格', '主体': '主体', '道具': '道具', '特效': '特效', '特写': '特写', '镜头': '镜头',
}
const KINDS = ['CHR', 'SCN', 'PRP', 'VFX', 'AUD', 'VID', 'FRAME', 'SND']
const LANGS = ['English', 'Chinese', 'Japanese', 'Korean', 'Spanish', 'French', 'German', 'Portuguese', 'Arabic', 'Russian', 'Thai', 'Vietnamese', 'Indonesian']
const LANG_ZH = { Chinese: '中文', English: '英语', Spanish: '西班牙语', Portuguese: '葡萄牙语', French: '法语', German: '德语', Japanese: '日语', Korean: '韩语', Indonesian: '印尼语', Thai: '泰语', Vietnamese: '越南语', Arabic: '阿拉伯语', Russian: '俄语' }
const MEDIA_KIND = { Picture: 'img', Audio: 'aud', Video: 'vid' }
const MEDIA_ZH = { Picture: '图', Audio: '音频', Video: '视频' }

const TOKEN_RE = new RegExp([
  '(?<media><(?<mkind>Picture|Audio|Video)\\s+(?<mnum>\\d+)>)',
  '(?<subject><Subject\\s+(?<snum>\\d+)>)',
  '(?<bsubj>\\[Subject\\s+(?<bsubjnum>\\d+)\\])',
  '(?<shot>\\[Shot\\s+(?<shotnum>\\d+)\\])',
  '(?<speaker>\\(S(?<spnum>\\d+)\\))',
  '(?<dialogue><d>(?<dbody>[\\s\\S]*?)<\\/d>)',
  '(?<trans><scenetrans>)',
  '(?<dlang>\\[d\\]\\[(?<dlangname>[A-Za-z]+)\\])',
  '(?<dmark>\\[d\\](?!\\[))',
  '(?<lang>\\[(?<langname>' + LANGS.join('|') + ')\\])',
  '(?<kind>\\[(?<kindname>' + KINDS.join('|') + ')\\])',
  '(?<kind2><(?<kindname2>' + KINDS.join('|') + ')>)',
  '(?<bracket>\\[(?<bname>Scene|Camera|Style|cutoff|Sound|SFX|Music|Duration)\\])',
  '(?<cnb>【(?<cnbname>[^】]{1,8})】)',
  '(?<head>(?<headkey>subject_definitions|summary|retention_analysis|detailed_description|integrated_multimodal_description|overall_soundscape|non_diegetic_music)\\s*:)',
  '(?<cnhead>^场景[^\\n]{0,80})',
].join('|'), 'gim')

const clip = (s, max = 14) => {
  const t = String(s || '').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/（[^）]*）|\s+/g, ' ').trim()
  if (!t) return ''
  return t.length <= max ? t : t.slice(0, Math.max(1, max - 1)) + '…'
}
const langZh = (l) => LANG_ZH[l] || LANG_ZH[String(l || '').toLowerCase().replace(/^./, (c) => c.toUpperCase())] || l || '中文'

export default function PromptRichView({ text, refs = [], assetMap = {}, onHoverAsset, onLeaveAsset }) {
  const src = String(text || '')
  const out = []
  const byKind = { img: [], aud: [], vid: [] }
  for (const r of refs || []) {
    if (r && byKind[r.kind]) byKind[r.kind].push(r)
  }
  const hover = (e, item) => {
    if (!onHoverAsset || !item) return
    const a = assetMap[item.assetId]
    if (!a || !a.url) return
    const rect = e.currentTarget.getBoundingClientRect()
    onHoverAsset({ url: a.url, name: item.name || '', rect: { right: rect.right, left: rect.left, top: rect.top } })
  }
  const mediaChip = (kindName, n, idx) => {
    const k = MEDIA_KIND[kindName] || 'img'
    const num = Number(n) || 0
    const item = byKind[k][num - 1] || null
    const missing = !item
    const cls = 'prv-chip ref-' + (k === 'img' ? 'picture' : k === 'aud' ? 'audio' : 'video') + (missing ? ' is-missing' : '')
    const label = '@' + MEDIA_ZH[kindName] + ' ' + num + (item ? (clip(item.name) ? ' · ' + clip(item.name) : '') : ' · 未绑定')
    const a = item ? assetMap[item.assetId] : null
    const title = item ? `${item.name || ''}（本段参考 ${MEDIA_ZH[kindName]} ${num}）` : `本段没有绑定 ${num} 号${MEDIA_ZH[kindName] === '图' ? '图片' : MEDIA_ZH[kindName]}参考；在资产卡绑定或修改提示词编号`
    return (
      <span key={'m' + idx + '_' + num} className={cls} title={title}
        onMouseEnter={k === 'img' && a && a.url ? (e) => hover(e, item) : undefined}
        onMouseLeave={k === 'img' ? () => onLeaveAsset && onLeaveAsset() : undefined}>
        {k === 'img' && a && a.url ? <img src={a.url} alt="" draggable={false} /> : (k === 'aud' ? <i className="prv-ic">♪</i> : k === 'vid' ? <i className="prv-ic">▶</i> : null)}
        <span>{label}</span>
      </span>
    )
  }
  const chip = (cls, label, title, key) => <span key={key} className={'prv-chip ' + cls} title={title || label}>{label}</span>

  let last = 0
  let idx = 0
  for (const m of src.matchAll(TOKEN_RE)) {
    if (m.index > last) out.push(<span key={'t' + idx++}>{src.slice(last, m.index)}</span>)
    const g = m.groups || {}
    const key = 'k' + idx++
    if (g.media) out.push(mediaChip(g.mkind, g.mnum, idx))
    else if (g.subject) out.push(chip('ref-subject', '@主体 ' + (g.snum || ''), '主体 ' + (g.snum || ''), key))
    else if (g.bsubj) out.push(chip('ref-subject', '@主体 ' + (g.bsubjnum || ''), '主体 ' + (g.bsubjnum || ''), key))
    else if (g.shot) out.push(chip('ref-shot', '@镜头 ' + (g.shotnum || ''), '镜头 ' + (g.shotnum || ''), key))
    else if (g.speaker) out.push(chip('ref-speaker', '@说话人 ' + (g.spnum || ''), '说话人 ' + (g.spnum || ''), key))
    else if (g.dialogue) {
      const body = String(g.dbody || '')
      const lm = /^\s*\[([^\]]+)\]/.exec(body)
      const lang = lm ? lm[1] : 'Chinese'
      const rest = clip(lm ? body.slice(lm[0].length) : body, 60)
      out.push(chip('ref-dialogue', langZh(lang) + '对白' + (rest ? '：' + rest : ''), body.trim(), key))
    } else if (g.trans) out.push(chip('ref-shot', '场景过渡', '场景过渡标记', key))
    else if (g.dlang) out.push(chip('ref-dialogue', '对白 · ' + langZh(g.dlangname), '对白语言：' + (g.dlangname || ''), key))
    else if (g.dmark) out.push(chip('ref-dialogue', '对白', '对白', key))
    else if (g.lang) out.push(chip('ref-dialogue', langZh(g.langname), '对白语言：' + (g.langname || ''), key))
    else if (g.kind) out.push(chip('prv-kind kind-' + String(g.kindname || '').toUpperCase(), g.kindname, '素材类型：' + (g.kindname || ''), key))
    else if (g.kind2) out.push(chip('prv-kind kind-' + String(g.kindname2 || '').toUpperCase(), g.kindname2, '素材类型：' + (g.kindname2 || ''), key))
    else if (g.bracket) {
      const nm = g.bname || ''
      out.push(chip('prv-tag', HEADS[nm] || nm, nm, key))
    } else if (g.cnb) {
      const nm = g.cnbname || ''
      out.push(chip('prv-tag', HEADS[nm] || nm, nm, key))
    } else if (g.head) {
      out.push(<span key={key} className="prv-head">{HEADS[g.headkey] || g.headkey}</span>)
    } else if (g.cnhead) {
      out.push(<span key={key} className="prv-head prv-head-line">{g.cnhead}</span>)
    } else out.push(<span key={key}>{m[0]}</span>)
    last = m.index + m[0].length
  }
  if (last < src.length) out.push(<span key={'t' + idx}>{src.slice(last)}</span>)
  return <div className="prv-wrap">{out}</div>
}
