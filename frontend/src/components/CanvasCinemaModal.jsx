import React, { useState } from 'react'
import { CINEMA } from '../canvasTools.js'

const ROWS = [
  { key: 'camera', t: '机型', h: '模拟不同相机的成像风格' },
  { key: 'lens', t: '镜头', h: '镜头特性与光学氛围' },
  { key: 'focal', t: '焦段', h: '决定视角与空间透视' },
  { key: 'aperture', t: '光圈', h: '控制景深与虚化程度' },
  { key: 'color', t: '配色', h: '整体色彩倾向' },
  { key: 'style', t: '风格', h: '画面风格与画质取向' },
]

/* Cinema Kit 弹层：相机（机型/镜头/焦段/光圈）+ 配色 + 风格，确认后作为提示词前缀参与生成 */
export default function CanvasCinemaModal({ value, onClose, onApply }) {
  const [val, setVal] = useState(() => {
    const v = { camera: '自动', lens: '自动', focal: '自动', aperture: '自动', color: '', style: '' }
    if (value) Object.keys(v).forEach(k => { if (value[k] !== undefined && value[k] !== null) v[k] = value[k] })
    return v
  })
  const pick = (key, label) => setVal(p => ({ ...p, [key]: p[key] === label && key !== 'color' && key !== 'style' ? '自动' : (p[key] === label ? '' : label) }))
  return (
    <div className="cxe-mask" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="cxe-cinema-box" onMouseDown={e => e.stopPropagation()}>
        <div className="cxe-cinema-head">
          <div>
            <div className="cxe-cinema-t">🎥 Cinema Kit</div>
            <div className="cxe-cinema-s">参数化相机与画面风格，确认后自动拼入提示词前缀</div>
          </div>
          <button className="cxe-cinema-x" onClick={onClose} title="关闭">×</button>
        </div>
        <div className="cxe-cinema-body">
          {ROWS.map(r => (
            <div className="cxe-cinema-row" key={r.key}>
              <div className="cxe-cinema-lb">
                <b>{r.t}</b>
                <span>{r.h}</span>
              </div>
              <div className="cxe-cinema-opts">
                {CINEMA[r.key].map(o => {
                  const active = val[r.key] === o.label
                  return (
                    <button key={o.label} className={'cxe-cinema-chip' + (active ? ' on' : '')}
                      title={o.p || '不指定'} onClick={() => pick(r.key, o.label)}>
                      {o.label}
                    </button>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
        <div className="cxe-cinema-foot">
          <button className="cvs-back" onClick={() => setVal({ camera: '自动', lens: '自动', focal: '自动', aperture: '自动', color: '', style: '' })}>重置</button>
          <div className="cxe-gp-spacer" />
          <button className="cvs-back" onClick={onClose}>取消</button>
          <button className="cxe-cinema-ok" onClick={() => onApply(val)}>确认应用</button>
        </div>
      </div>
    </div>
  )
}
