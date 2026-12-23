import React from 'react'
import { ASPECTS, COUNTS, EXAMPLES, MPS, SLOTS } from '../imageStudioConstants.js'

/* 图片工坊 · 左主列：素材库槽位 / 文生图·图生图 / 参数 / 提示词 / 提交 */
export default function ImageStudioMain(P) {
  const {
    aspect, clearRefs, count, err, fileRef, genMode, mp, negative, onFiles, pickSlot, prompt, refs, removeRef, setAspect,
    setCount, setGenMode, setMp, setNegative, setPrompt, setSteps, steps, submit,
  } = P
  return (
    <div className="is-main">
      <div className="is-slotbar">
        <span className="is-slotbar-title">本期素材库 <span className="count">{refs.filter(Boolean).length}/{SLOTS}</span></span>
        <div className="row-gap" style={{ marginTop: 0 }}>
          <button className="btn small" onClick={clearRefs}>清空素材库</button>
          <button className="btn small" onClick={() => location.hash = '#/assets'}>素材库</button>
          <button className="btn small primary" onClick={() => pickSlot(refs.findIndex(r => !r) < 0 ? 0 : refs.findIndex(r => !r))}>＋ 上传</button>
        </div>
      </div>

      <div className="is-slots">
        {Array.from({ length: SLOTS }).map((_, i) => (
          <div key={i} className={'is-slot' + (refs[i] ? ' filled' : '')} onClick={() => refs[i] ? null : pickSlot(i)}>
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
        ))}
      </div>
      <input ref={fileRef} type="file" accept="image/*" multiple style={{ display: 'none' }} onChange={onFiles} />

      <div className="is-controls">
        <div className="is-toggle">
          <button className={genMode === 't2i' ? 'active' : ''} onClick={() => setGenMode('t2i')}>✦ 文生图</button>
          <button className={genMode === 'i2i' ? 'active' : ''} onClick={() => setGenMode('i2i')}>🖼 图生图</button>
        </div>
        <label className="is-field"><span>比例</span>
          <select value={aspect} onChange={e => setAspect(e.target.value)}>
            {ASPECTS.map(a => <option key={a}>{a}</option>)}
          </select>
        </label>
        <label className="is-field"><span>像素</span>
          <select value={mp} onChange={e => setMp(Number(e.target.value))}>
            {MPS.map(m => <option key={m} value={m}>{m} MP</option>)}
          </select>
        </label>
        <label className="is-field"><span>步数</span>
          <input type="number" min="4" max="60" value={steps} onChange={e => setSteps(e.target.value)} />
        </label>
        <select className="is-example" value="" onChange={e => {
          const ex = EXAMPLES.find(x => x[0] === e.target.value)
          if (ex) { setPrompt(ex[1]); setNegative(ex[2]); setGenMode('t2i') }
        }}>
          <option value="">选择示例…</option>
          {EXAMPLES.map(x => <option key={x[0]} value={x[0]}>{x[0]}</option>)}
        </select>
        <button className="btn small" onClick={() => { setPrompt(''); setNegative('') }}>清空提示词</button>
      </div>

      <div className="is-prompt">
        <div className="is-prompt-label">提示词</div>
        <textarea value={prompt} onChange={e => setPrompt(e.target.value)} rows={7}
          placeholder="描述画面主体、构图、光线、风格、画质…&#10;例如：超写实真人商业摄影，半身构图，柔和侧光，浅灰色背景，高清细节" />
        <div className="is-prompt-label">负面提示词</div>
        <textarea className="neg" value={negative} onChange={e => setNegative(e.target.value)} rows={2}
          placeholder="不想出现的内容，可留空" />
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
