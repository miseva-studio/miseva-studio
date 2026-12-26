import React from 'react'
import { COUNTS, EXAMPLES, SLOTS } from '../imageStudioConstants.js'

/* 图片工坊 · 左主列：素材库槽位 / 文生图·图生图 / 按模型适配的参数 / 提示词 / 提交 */
export default function ImageStudioMain(P) {
  const {
    clearRefs, count, curCaps, err, fileRef, genMode, negative, onFiles, params, pickSlot, prompt, refs, removeRef,
    setCount, setExtra, setField, setGenMode, setNegative, setPrompt, submit,
  } = P
  const caps = curCaps || {}
  const isI2i = genMode === 'i2i'
  const maxRefs = Math.max(1, Number(caps.refsMax || 1))
  const refCount = refs.filter(Boolean).length
  const aspectOpts = (caps.aspects || []).map(a => (typeof a === 'string' ? { v: a, label: a } : a))
  const levels = caps.levels || []
  const sizes = caps.sizes || []
  const items = caps.items || []
  const usedRefs = isI2i ? Math.min(refCount, maxRefs) : 0
  const extras = params.extras || {}

  return (
    <div className="is-main">
      <div className="is-slotbar">
        <span className="is-slotbar-title">本期素材库 <span className="count">{refCount}/{SLOTS}</span>
          <em className="is-slotbar-tag">{isI2i ? `图生图 · 使用前 ${usedRefs} / ${maxRefs} 张` : '文生图不使用素材'}</em>
        </span>
        <div className="row-gap" style={{ marginTop: 0 }}>
          <button className="btn small" onClick={clearRefs}>清空素材库</button>
          <button className="btn small" onClick={() => location.hash = '#/assets'}>素材库</button>
          <button className="btn small primary" onClick={() => pickSlot(refs.findIndex(r => !r) < 0 ? 0 : refs.findIndex(r => !r))}>＋ 上传</button>
        </div>
      </div>

      <div className="is-slots">
        {Array.from({ length: SLOTS }).map((_, i) => {
          const over = isI2i && i >= maxRefs
          return (
            <div key={i} className={'is-slot' + (refs[i] ? ' filled' : '') + (over ? ' over' : '')}
              title={over ? `当前模型图生图最多使用 ${maxRefs} 张参考图` : (i === 0 ? '图1 · 底图' : `图${i + 1}${isI2i ? ' · 参考' : ''}`)}
              onClick={() => refs[i] ? null : pickSlot(i)}>
              {refs[i] ? (
                <>
                  <img src={refs[i].url} />
                  <span className="is-slot-no">{i === 0 ? '图1 · 底图' : '图' + (i + 1)}</span>
                  <button className="is-slot-del" onClick={e => { e.stopPropagation(); removeRef(i) }}>×</button>
                </>
              ) : (
                <>
                  <div className="is-slot-ic">🖼</div>
                  <span className="is-slot-no">图{i + 1}{i === 0 ? ' · 底图' : ''}</span>
                </>
              )}
            </div>
          )
        })}
      </div>
      <input ref={fileRef} type="file" accept="image/*" multiple style={{ display: 'none' }} onChange={onFiles} />

      <div className="is-controls">
        <div className="is-toggle">
          <button className={genMode === 't2i' ? 'active' : ''} onClick={() => setGenMode('t2i')}>✦ 文生图</button>
          <button className={genMode === 'i2i' ? 'active' : ''} onClick={() => setGenMode('i2i')} disabled={Number(caps.refsMax) === 0}>🖼 图生图</button>
        </div>
        <span className="is-adapt" title="设置项按当前所选模型的实际能力适配">⚙ {caps.familyLabel || '图片模型'} · 参数已按模型适配</span>
        <select className="is-example" value="" onChange={e => {
          const ex = EXAMPLES.find(x => x[0] === e.target.value)
          if (ex) { setPrompt(ex[1]); if (caps.negative) setNegative(ex[2]) }
        }}>
          <option value="">选择示例…</option>
          {EXAMPLES.map(x => <option key={x[0]} value={x[0]}>{x[0]}</option>)}
        </select>
        <button className="btn small" onClick={() => { setPrompt(''); setNegative('') }}>清空提示词</button>
      </div>

      {isI2i && (
        <div className="is-i2i-tip">
          🖼 图生图：<b>图1</b> 作为底图{maxRefs > 1 ? `，可再加最多 ${maxRefs - 1} 张参考图（已用 ${usedRefs}/${maxRefs}）` : `（当前模型最多使用 ${maxRefs} 张参考图）`}
          {caps.refsNote ? `；${caps.refsNote}` : ''}。
        </div>
      )}

      <div className="is-params">
        {caps.sizeKind === 'preset' && sizes.length > 0 && (
          <label className="is-field"><span>画幅</span>
            <select value={params.size} onChange={e => setField('size', e.target.value)}>
              {sizes.map(s => <option key={s.v} value={s.v}>{s.label}</option>)}
            </select>
          </label>
        )}
        {caps.sizeKind !== 'preset' && aspectOpts.length > 0 && (
          <label className="is-field"><span>{isI2i ? '输出比例' : '比例'}</span>
            <select value={params.aspect} onChange={e => setField('aspect', e.target.value)}>
              {aspectOpts.map(a => <option key={a.v} value={a.v}>{a.label || a.v}</option>)}
            </select>
          </label>
        )}
        {caps.sizeKind === 'aspect-mp' && levels.length > 0 && (
          <label className="is-field"><span>{isI2i ? '输出像素' : '像素'}</span>
            <select value={params.mp} onChange={e => setField('mp', Number(e.target.value))}>
              {levels.map(l => <option key={l.v} value={l.v}>{l.label}</option>)}
            </select>
          </label>
        )}
        {caps.sizeKind === 'aspect-level' && levels.length > 0 && (
          <label className="is-field"><span>{isI2i ? '输出分辨率' : '分辨率'}</span>
            <select value={params.level} onChange={e => setField('level', e.target.value)}>
              {levels.map(l => <option key={l.v} value={l.v}>{l.label}</option>)}
            </select>
          </label>
        )}
        {caps.steps && (
          <label className="is-field"><span>步数</span>
            <input type="number" min={caps.stepsMin || 4} max={caps.stepsMax || 60} value={params.steps} onChange={e => setField('steps', e.target.value)} />
          </label>
        )}
        {caps.cfg && (
          <label className="is-field"><span>CFG</span>
            <input type="number" step="0.1" min={caps.cfgMin || 1} max={caps.cfgMax || 20} value={params.cfg} onChange={e => setField('cfg', e.target.value)} />
          </label>
        )}
        {isI2i && caps.denoise && (
          <label className="is-field"><span>重绘幅度</span>
            <input type="number" step="0.05" min="0.1" max="0.95" value={params.denoise} onChange={e => setField('denoise', e.target.value)} />
            <em className="is-field-tip">越小越贴近底图</em>
          </label>
        )}
        {items.map(it => (
          <label key={it.key} className="is-field"><span>{it.label}</span>
            <select value={extras[it.key] != null ? extras[it.key] : ''} onChange={e => setExtra(it.key, e.target.value)}>
              {(it.options || []).map(o => <option key={String(o.v)} value={o.v}>{o.label}</option>)}
            </select>
          </label>
        ))}
      </div>
      {(caps.notes || []).length > 0 && <div className="is-caps-note">ⓘ {caps.notes.join('；')}</div>}

      <div className="is-prompt">
        <div className="is-prompt-label">提示词</div>
        <textarea value={prompt} onChange={e => setPrompt(e.target.value)} rows={7}
          placeholder={isI2i ? '描述想把参考图改成什么：保留哪些主体，改成什么风格 / 场景 / 光线 / 细节…' : '描述画面主体、构图、光线、风格、画质…&#10;例如：超写实真人商业摄影，半身构图，柔和侧光，浅灰色背景，高清细节'} />
        {caps.negative && (
          <>
            <div className="is-prompt-label">负面提示词</div>
            <textarea className="neg" value={negative} onChange={e => setNegative(e.target.value)} rows={2}
              placeholder="不想出现的内容，可留空" />
          </>
        )}
      </div>

      {err && <div className="err-line">{err}</div>}
      <div className="is-footer">
        <div className="is-count">
          <span className="hint">张数</span>
          {COUNTS.map(c => (
            <button key={c} className={'is-count-btn' + (count === c ? ' active' : '')} onClick={() => setCount(c)}>{c}</button>
          ))}
        </div>
        <button className="btn primary is-gen" onClick={submit}>生成 {count} 张</button>
      </div>
    </div>
  )
}
