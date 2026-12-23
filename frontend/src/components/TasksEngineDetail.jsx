import React from 'react'

/* 任务中心 · 引擎调度明细 */
export default function TasksEngineDetail(P) {
  const { engineRef, setShowEngine, showEngine, sys } = P
  return (
    <div className="tc-card tc-engine-detail" ref={engineRef}>
      <div className="tc-acc-head" onClick={() => setShowEngine(v => !v)}>
        <span className="tc-arrow">{showEngine ? '⌄' : '›'}</span> 引擎调度明细
      </div>
      {showEngine && (
        <div className="tc-engine-grid">
          <div><span>GPU</span><b>{sys?.gpu ? `${sys.gpu.name} · ${sys.gpu.used_gb}/${sys.gpu.total_gb}G` : '检测中'}</b></div>
          <div><span>驱动 / CUDA / 算力</span><b>{sys?.gpu ? `${sys.gpu.driver || '—'} · ${sys.gpu.cuda || '—'} · ${sys.gpu.compute || '—'}` : '—'}</b></div>
          <div><span>RTX 超分</span><b>{sys?.gpu ? (sys.gpu.rtx_vsr ? '支持' : `不支持${sys.gpu.rtx_vsr_note ? '（' + sys.gpu.rtx_vsr_note + '）' : ''}`) : '—'}</b></div>
          <div><span>超分能力</span><b>{sys?.upscale ? (`${sys.upscale.summary}` + ((sys.upscale.missing || []).length ? ' · 缺：' + sys.upscale.missing.join('、') : ' · 模型/节点齐全')) : '—'}</b></div>
          <div><span>内存</span><b>{sys?.mem ? `${sys.mem.used_gb}/${sys.mem.total_gb} GB（可用 ${sys.mem.available_gb} GB）` : '—'}</b></div>
          <div><span>存储空间</span><b>{sys?.disk ? `${sys.disk.used_pct}% 已用 · ${sys.disk.free_gb} GB 可用 / ${sys.disk.total_gb} GB` : '—'}</b></div>
          <div><span>ComfyUI</span><b>{sys?.comfy ? `${sys.comfy.online ? '在线' : '离线'} · ${sys.comfy.url || '—'}${sys.comfy.version ? ' · v' + sys.comfy.version : ''}` : '—'}</b></div>
          <div><span>实时队列</span><b>{sys?.queue ? `${sys.queue.running} 运行 · ${sys.queue.pending} 排队（${sys.queue.source === 'comfy' ? 'ComfyUI 实时队列' : '本应用任务'}）` : '—'}</b></div>
          <div><span>模型与接口</span><b>{sys?.models ? `必备配置 ${sys.models.ready}/${sys.models.total} · 供应商 ${sys.models.providers ?? '—'} 个` : '—'}</b></div>
          <div><span>学术加速</span><b>{sys?.academic_available === false ? '不可用（机器未提供此加速通道）' : sys?.academic ? (sys.academic_ok ? '已开启' : '未就绪') : '未开启'} · HF: {(sys?.hf_endpoint || 'https://hf-mirror.com')}</b></div>
        </div>
      )}
    </div>
  )
}
