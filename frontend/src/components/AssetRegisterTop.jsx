import React from 'react'
import { KINDS } from '../assetsConstants.js'

/* 素材库 · 顶部：登记入库 */
export default function AssetRegisterTop(P) {
  const {
    busy, crossRef, doRegister, fileRef, msg, msgBad, pickFile, projects, rKind, rName, rPath, rProj,
    setCrossRef, setRKind, setRName, setRPath, setRProj,
  } = P
  return (
    <div className="lib-card lib-topbar">
      <div className="lib-title-row">
        <h2>全部素材</h2>
        <button className={'lib-toggle' + (crossRef ? ' on' : '')} onClick={() => setCrossRef(v => !v)}
          title={crossRef ? '当前显示所有项目与共享素材，点击仅看当前项目' : '当前仅显示当前项目与共享素材，点击显示所有项目'}>
          跨项目引用
        </button>
        <button className="lib-help" data-tip="图片、人物、场景、道具、音频与视频都可登记；工具箱能从在册视频提取尾帧和音轨。段资产仍按制作要求绑定。">?</button>
      </div>

      <div className="lib-form">
        <label className="lib-field lib-f-proj">
          <span>所属项目</span>
          <select value={rProj} onChange={e => setRProj(e.target.value)}>
            <option value="">共享素材（无所属项目）</option>
            {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <label className="lib-field lib-f-type">
          <span>类型</span>
          <select value={rKind} onChange={e => setRKind(e.target.value)}>
            {KINDS.map(x => (
              <option key={x.k} value={x.k}>{x.k} · {x.name}{x.hint ? `（${x.hint}）` : ''}</option>
            ))}
          </select>
        </label>
        <label className="lib-field lib-f-name">
          <span>名称</span>
          <input value={rName} onChange={e => setRName(e.target.value)} placeholder="资产名（如 金发女主-view1）" />
        </label>
        <label className="lib-field lib-f-path">
          <span>本机路径</span>
          <input value={rPath} onChange={e => setRPath(e.target.value)} placeholder="输入本机媒体文件完整路径，或用右侧选文件上传" />
        </label>
        <label className="lib-field lib-f-file">
          <span>或选文件落本机</span>
          <input ref={fileRef} className="lib-file" type="file" onChange={e => pickFile(e.target.files?.[0])} />
        </label>
        <button className="btn primary lib-reg-btn" disabled={busy} onClick={doRegister}>{busy ? '登记中…' : '登记入库'}</button>
      </div>
      <div className="lib-hint">本软件上传限制：JPG / PNG / WebP（本机还支持 BMP）/ GIF，单个不超过 25 MB。音频 WAV / MP3 / M4A / FLAC，单个不超过 25 MB。MP4 / MOV / MKV / WebM，单个不超过 150 MB。</div>
      {msg && <div className={'lib-msg' + (msgBad ? ' bad' : '')}>{msg}</div>}
    </div>
  )
}
