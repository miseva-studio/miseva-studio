import React, { useCallback, useEffect, useState } from 'react'
import { get, post } from '../api.js'
import { toast, uiConfirm } from '../ui.js'
import '../maintenance.css'

/* 接口配置 · 备份 · 回滚 · 清理：数据自动备份/下载/恢复、升级前快照与一键回滚、存储空间扫描清理 */
const fmtBytes = (b) => {
  const n = Number(b) || 0
  if (n >= 1073741824) return (n / 1073741824).toFixed(2) + ' GB'
  if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB'
  if (n >= 1024) return Math.round(n / 1024) + ' KB'
  return n + ' B'
}
const fmtTime = (ms) => { try { return ms ? new Date(ms).toLocaleString() : '—' } catch (e) { return '—' } }

export default function MaintenancePanel() {
  const [bk, setBk] = useState(null)
  const [bkSet, setBkSet] = useState(null)
  const [sp, setSp] = useState(null)
  const [scan, setScan] = useState(null)
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')

  const load = useCallback(async () => {
    try {
      const [l, s] = await Promise.all([get('/api/backup/list'), get('/api/space/status')])
      setBk(l); setSp(s)
      setBkSet(l.settings || {})
      setErr('')
    } catch (e) { setErr('读取失败：' + (e.message || e)) }
  }, [])
  useEffect(() => { load() }, [load])

  const saveSet = async () => {
    if (busy) return
    setBusy('set')
    try {
      await post('/api/backup/settings', { auto: !!bkSet.auto, intervalH: Number(bkSet.intervalH) || 24, keep: Number(bkSet.keep) || 5, includeMedia: !!bkSet.includeMedia })
      toast('自动备份设置已保存'); await load()
    } catch (e) { toast('保存失败：' + (e.message || e)) }
    setBusy('')
  }
  const runBackup = async (media) => {
    if (busy) return
    if (media && !(await uiConfirm('备份包含成片与素材（体积可能较大、需要一些时间），继续？'))) return
    setBusy(media ? 'media' : 'data')
    try {
      const r = await post('/api/backup/run', { include_media: !!media })
      const names = (r.created || []).map(x => x.name + '（' + fmtBytes(x.bytes) + '）').join('、')
      toast('备份完成：' + (names || '无'))
      await load()
    } catch (e) { toast('备份失败：' + (e.message || e)) }
    setBusy('')
  }
  const restore = async (name) => {
    if (busy) return
    if (!(await uiConfirm(`用备份「${name}」恢复数据库与密钥？\n当前数据库会先另存为 pre-restore 备份，恢复后服务自动重启；素材/成片文件不在此包内（不变）。`, '确认恢复'))) return
    setBusy('restore')
    try {
      await post('/api/backup/restore', { name })
      toast('已恢复数据库，服务正在重启…')
      setTimeout(() => location.reload(), 4500)
    } catch (e) { toast('恢复失败：' + (e.message || e)) }
    setBusy('')
  }
  const rollback = async (id, label) => {
    if (busy) return
    if (!(await uiConfirm(`回滚程序文件到升级前版本「${label}」？\n只还原程序文件并重启服务，不动 data/ 数据库、素材、成片。`, '确认回滚'))) return
    setBusy('rollback')
    try {
      await post('/api/update/rollback', { id })
      toast('已回滚程序文件，服务正在重启…')
      setTimeout(() => location.reload(), 4500)
    } catch (e) { toast('回滚失败：' + (e.message || e)) }
    setBusy('')
  }
  const doScan = async () => {
    if (busy) return
    setBusy('scan')
    try { setScan(await get('/api/space/scan')) } catch (e) { toast('扫描失败：' + (e.message || e)) }
    setBusy('')
  }
  const doClean = async (kinds) => {
    if (busy) return
    const names = kinds.map(k => ({ orphan: '孤儿文件', tmp: '临时文件', thumb: '缩略图缓存' }[k] || k)).join(' / ')
    if (!(await uiConfirm(`清理 ${names}？\n只删除未被素材库/采用成片/资产卡引用的文件与可重建缓存，不影响项目数据。`, '确认清理'))) return
    setBusy('clean')
    try {
      const r = await post('/api/space/clean', { kinds })
      toast(`已清理 ${r.removed} 个文件，释放 ${fmtBytes(r.freed_bytes)}`)
      setScan(null); await load()
    } catch (e) { toast('清理失败：' + (e.message || e)) }
    setBusy('')
  }

  if (err) return <div className="ac-section"><div className="ac-msg">{err}</div></div>
  if (!bk || !bkSet || !sp) return <div className="ac-section"><div className="hint">读取中…</div></div>
  const dataB = bk.data || [], mediaB = bk.media || [], upB = bk.upgrade || [], dbSnaps = bk.db_snapshots || []
  const st = bkSet.lastAt ? timeAgo(bkSet.lastAt) : '尚未备份'

  return (
    <>
      {/* 自动备份 */}
      <div className="ac-section">
        <h3>数据备份 <span className="hint">轻包 = 数据库一致快照 + 密钥 + 顶层配置；含成片/素材的大包单独打</span></h3>
        <div className="mt-grid">
          <label className="mt-switch"><input type="checkbox" checked={!!bkSet.auto} onChange={e => setBkSet(s => ({ ...s, auto: e.target.checked }))} /><span>自动备份（轻包）</span></label>
          <label className="mt-field"><span>间隔（小时）</span><input type="number" min="1" max="720" value={bkSet.intervalH} onChange={e => setBkSet(s => ({ ...s, intervalH: e.target.value }))} /></label>
          <label className="mt-field"><span>保留份数</span><input type="number" min="1" max="50" value={bkSet.keep} onChange={e => setBkSet(s => ({ ...s, keep: e.target.value }))} /></label>
          <label className="mt-switch"><input type="checkbox" checked={!!bkSet.includeMedia} onChange={e => setBkSet(s => ({ ...s, includeMedia: e.target.checked }))} /><span>手动备份时默认带成片/素材</span></label>
          <button className="btn small" disabled={busy === 'set'} onClick={saveSet}>保存设置</button>
        </div>
        <div className="mt-meta">上次备份：{st}{bkSet.lastError ? ` · 上次异常：${bkSet.lastError}` : ''} · 云端实例请定期把备份包「下载到本机」，只留在实例盘上不算异地备份。</div>
        <div className="row-gap" style={{ marginTop: 8 }}>
          <button className="btn primary" disabled={!!busy} onClick={() => runBackup(false)}>{busy === 'data' || busy === 'media' ? '备份中…' : '立即备份（轻包）'}</button>
          <button className="btn" disabled={!!busy} onClick={() => runBackup(true)}>立即备份（含成片/素材）</button>
          <button className="btn" onClick={load}>刷新列表</button>
        </div>
      </div>

      {/* 备份列表 */}
      <div className="ac-section">
        <h3>已有备份 <span className="hint">数据包可下载到本机，也可用于恢复数据库（恢复后服务自动重启）</span></h3>
        {!dataB.length && !mediaB.length && !dbSnaps.length ? <div className="hint">暂无备份：点上方「立即备份」创建第一份。</div> : (
          <div className="mt-list">
            {dataB.map(b => (
              <div className="mt-row" key={b.name}>
                <span className="mt-tag ok">数据</span>
                <span className="mt-name" title={b.name}>{b.name}</span>
                <span className="mt-sub">{fmtBytes(b.bytes)} · {fmtTime(b.created_at)}</span>
                <span className="mt-ops">
                  <a className="btn small" href={`/api/backup/download/${encodeURIComponent(b.name)}`} download>下载到本机</a>
                  <button className="btn small" disabled={!!busy} onClick={() => restore(b.name)}>恢复数据库</button>
                </span>
              </div>
            ))}
            {mediaB.map(b => (
              <div className="mt-row" key={b.name}>
                <span className="mt-tag media">成片/素材</span>
                <span className="mt-name" title={b.name}>{b.name}</span>
                <span className="mt-sub">{fmtBytes(b.bytes)} · {fmtTime(b.created_at)}</span>
                <span className="mt-ops"><a className="btn small" href={`/api/backup/download/${encodeURIComponent(b.name)}`} download>下载到本机</a></span>
              </div>
            ))}
            {dbSnaps.map(b => (
              <div className="mt-row" key={b.name}>
                <span className="mt-tag">数据库快照</span>
                <span className="mt-name" title={b.name}>{b.name}</span>
                <span className="mt-sub">{fmtBytes(b.bytes)} · {fmtTime(b.created_at)}</span>
                <span className="mt-ops">
                  <a className="btn small" href={`/api/backup/download/${encodeURIComponent(b.name)}`} download>下载到本机</a>
                  <button className="btn small" disabled={!!busy} onClick={() => restore(b.name)}>恢复数据库</button>
                </span>
              </div>
            ))}
          </div>
        )}
        {dbSnaps.length > 0 && !dataB.length && !mediaB.length ? <div className="mt-meta">上面是系统每日自动保存的数据库快照（不含素材/成片文件，不包含 .enc_key；同一实例恢复不会丢失已存密钥，换机恢复请优先用「立即备份」生成的轻包）。</div> : null}
      </div>

      {/* 升级回滚 */}
      <div className="ac-section">
        <h3>升级回滚 <span className="hint">每次「应用与更新」升级前会自动快照程序文件；回滚只还原程序，不动数据</span></h3>
        {!upB.length ? <div className="hint">暂无升级快照：通过「应用与更新」升级后会自动生成。</div> : (
          <div className="mt-list">
            {upB.map(u => (
              <div className="mt-row" key={u.id}>
                <span className="mt-tag">升级前</span>
                <span className="mt-name" title={u.id}>v{u.from || '?'} → v{u.to || '?'} · {u.title || '升级'}</span>
                <span className="mt-sub">{u.files} 个文件 · {fmtBytes(u.bytes)} · {fmtTime(u.at)}</span>
                <span className="mt-ops"><button className="btn small" disabled={!!busy} onClick={() => rollback(u.id, `v${u.from || '?'}`)}>回滚到此版本</button></span>
              </div>
            ))}
          </div>
        )}
        <div className="mt-meta">终端备用：<code>python3 /opt/aistudio/deploy/app-rollback.py --list</code>（面板升级失败时也能用）；回滚后若需再升级，到「应用与更新」重新检查即可。</div>
      </div>

      {/* 存储清理 */}
      <div className="ac-section">
        <h3>存储空间 <span className="hint">data 目录共 {fmtBytes(sp.total_bytes)}{sp.disk ? ` · 磁盘剩余 ${fmtBytes(sp.disk.free)} / 共 ${fmtBytes(sp.disk.total)}` : ''}</span></h3>
        <div className="mt-tops">
          {(sp.tops || []).slice(0, 8).map(t => (
            <span key={t.name} className="mt-top" title={t.name}><b>{t.name}</b> {fmtBytes(t.bytes)}</span>
          ))}
        </div>
        <div className="row-gap" style={{ marginTop: 8 }}>
          <button className="btn" disabled={!!busy} onClick={doScan}>{busy === 'scan' ? '扫描中…' : '扫描可清理项'}</button>
          <button className="btn" disabled={!!busy} onClick={() => doClean(['tmp'])}>清理临时文件</button>
          <button className="btn" disabled={!!busy} onClick={() => doClean(['thumb'])}>清理缩略图缓存</button>
          <button className="btn" disabled={!!busy} onClick={() => doClean(['orphan'])}>清理孤儿文件</button>
        </div>
        {scan && (
          <div className="mt-scan">
            <div className="mt-meta">扫描结果：共 {scan.count} 项 · {fmtBytes(scan.total_bytes)}（孤儿 {scan.by_kind?.orphan ? fmtBytes(scan.by_kind.orphan) : '0 B'} · 临时 {scan.by_kind?.tmp ? fmtBytes(scan.by_kind.tmp) : '0 B'} · 缩略图 {scan.by_kind?.thumb ? fmtBytes(scan.by_kind.thumb) : '0 B'}）</div>
            {(scan.candidates || []).slice(0, 24).map(c => (
              <div className="mt-scan-row" key={c.rel} title={c.reason}>
                <span className={'mt-tag ' + (c.kind === 'orphan' ? 'bad' : '')}>{c.kind === 'orphan' ? '孤儿' : c.kind === 'tmp' ? '临时' : '缩略图'}</span>
                <span className="mt-name">{c.rel}</span>
                <span className="mt-sub">{fmtBytes(c.bytes)}</span>
              </div>
            ))}
            {(scan.candidates || []).length > 24 && <div className="mt-meta">…还有 {(scan.candidates.length - 24)} 项未列出（清理会一并处理所选类型）</div>}
            {!scan.count && <div className="hint">很干净：没有可清理项。</div>}
          </div>
        )}
        <div className="mt-meta">孤儿文件 = assets 目录里不在素材库、不被采用成片、不被资产卡引用的文件（10 分钟内新文件不判定）；缩略图缓存可随时重建；不会清理数据库、备份、字体。</div>
      </div>
    </>
  )
}

function timeAgo(ms) {
  try {
    const s = Math.max(0, (Date.now() - Number(ms)) / 1000)
    if (s < 60) return '刚刚'
    if (s < 3600) return Math.round(s / 60) + ' 分钟前'
    if (s < 86400) return Math.round(s / 3600) + ' 小时前'
    return new Date(Number(ms)).toLocaleString()
  } catch (e) { return '—' }
}
