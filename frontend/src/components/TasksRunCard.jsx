import React from 'react'

/* 任务中心 · 运行状态卡片 */
export default function TasksRunCard(P) {
  const { counts, load, openComfy, restart, restarting, sys } = P
  return (
    <div className="tc-card">
      <div className="tc-row">
        <b className="tc-title">单机 / 单卡运行状态</b>
        <div className="tc-badges">
          <span className={'tc-badge ' + (sys?.comfy?.online ? 'ok' : 'err')}>{!sys ? '检测中' : sys.comfy?.online ? 'ComfyUI 在线' : 'ComfyUI 未连接'}</span>
          <span className="tc-badge">{sys?.gpu ? (sys.gpu.total_gb > 0 ? `GPU ${sys.gpu.name}` : '无 GPU / 仅 CPU') : 'GPU 检测中'}</span>
          <span className={'tc-badge ' + (sys?.comfy?.online ? 'ok' : 'warn')}>{sys?.comfy?.online ? '可本地出图/视频' : '仅外部 API 可用'}</span>
        </div>
      </div>
      <div className="tc-chips">
        <span className="tc-chip">本机显存：{sys?.gpu ? `${sys.gpu.used_gb}/${sys.gpu.total_gb}G` : '—'}</span>
        <span className="tc-chip">队列来源：{sys?.queue?.source === 'comfy' ? 'ComfyUI 实时队列' : '本应用任务'}</span>
        <span className="tc-chip">任务：运行 {counts.running} · 排队 {counts.pending} · 完成 {counts.done} · 失败 {counts.failed}</span>
      </div>
      <div className="tc-entry">
        <div className="tc-entry-head">
          <b>本机 / 单实例入口</b>
          <span className="tc-pill">{sys?.gpu?.total_gb ? `${sys.gpu.total_gb}G 显存` : '无 GPU 卡位'}</span>
        </div>
        <div className="tc-entry-line">ComfyUI：{sys?.comfy?.url || '—'} · {sys?.comfy?.online ? `在线${sys.comfy.pid ? ` · PID ${sys.comfy.pid}` : ''}` : '未启动'}{sys?.comfy?.version ? ` · v${sys.comfy.version}` : ''}</div>
        <div className="tc-entry-line">应用服务 PID {sys?.app?.pid || '—'} · {counts.running ? `当前运行 ${counts.running} 个任务` : '当前无运行任务'}</div>
      </div>
      <div className="tc-engine-bar">
        <div className="tc-engine-left">
          <b>引擎控制</b>
          <span className="tc-pill">{sys?.comfy?.online ? '在线' : '离线'}</span>
          <span className="tc-muted">ComfyUI + 应用服务 · 重启将中断进行中的任务</span>
        </div>
        <div className="tc-engine-btns">
          <button onClick={openComfy}>打开 ComfyUI</button>
          <button disabled={restarting} onClick={restart}>{restarting ? '重启中…' : '重启引擎'}</button>
          <button onClick={load}>刷新状态</button>
        </div>
      </div>
    </div>
  )
}
