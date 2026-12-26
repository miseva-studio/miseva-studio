import React, { useEffect, useState } from 'react'
import { get, post } from '../api.js'
import { uiConfirm } from '../ui.js'
import AcademicDialog from './AcademicDialog.jsx'

/* 接口配置 · 12 本机服务与路径（状态实时刷新：ComfyUI / 超分 / 学术加速） */
export default function ApiConfigLocal(P) {
  const { loadSys, localUrl, msg, saveSetting, setLocalUrl, settings, sys } = P
  const [acOpen, setAcOpen] = useState(false)
  const up = sys?.upscale
  const curQ4Ctx = Number(settings?.qwen4?.ctx) || 262144
  const [q4Sel, setQ4Sel] = useState(String(curQ4Ctx))
  useEffect(() => { setQ4Sel(String(curQ4Ctx)) }, [curQ4Ctx])
  const Q4_OPTS = [
    ['32768', '32K（≈2.5 万字）'],
    ['65536', '64K（≈5 万字）'],
    ['131072', '128K（≈10 万字）'],
    ['262144', '256K（推荐 · ≈20 万字 · f16 KV）'],
    ['524288', '512K（≈40 万字 · 自动 q4_0 KV）'],
    ['1048576', '1M（≈80 万字 · 自动 q4_0 KV）'],
  ]
  const saveQ4Ctx = async () => {
    const ok = await saveSetting('qwen4', { ctx: Number(q4Sel) }, 'Qwen4 上下文已保存，已释放当前模型（下次调用按新上下文加载）')
    if (!ok) return
    try { await post('/api/local-ai/unload', {}) } catch (e) {}
    let st = null
    try { st = await get('/api/local-ai/status?t=' + Date.now()) } catch (e) {}
    if (st && st.qwen4) setQ4Sel(String(st.qwen4.ctx || q4Sel))
    loadSys && loadSys()
  }
  return (
    <>
      <div className="ac-section">
        <h3>本机服务</h3>
        <div className="ac-form-grid">
          <div><label>ComfyUI 内网地址</label><input value={localUrl} onChange={e => setLocalUrl(e.target.value)} /></div>
          <div><label>ComfyUI 公网地址</label><input value={sys?.comfy?.public_url || '无 6008 端口映射'} readOnly /></div>
          <div><label>ComfyUI 实时状态</label>
            <div className={'ac-live ' + (sys?.comfy?.online ? 'ok' : 'bad')}>
              <i className={'ac-led' + (sys?.comfy?.online ? ' on' : '')} />
              {!sys ? '检测中…' : sys.comfy?.online ? `在线${sys.comfy.version ? ' · v' + sys.comfy.version : ''}${sys.comfy.pid ? ' · PID ' + sys.comfy.pid : ''}` : '离线（停止后约 2~3 秒内更新）'}
            </div>
          </div>
          <div><label>学术加速（HF 镜像 / GitHub 加速源）</label>
            <div className="ac-acad-row">
              <span className={'ac-live ' + (sys?.academic_available === false ? 'bad' : (sys?.academic ? (sys?.academic_ok ? 'ok' : 'bad') : ''))}>
                <i className={'ac-led' + (sys?.academic && sys?.academic_available !== false ? ' on' : '')} />
                {sys?.academic_available === false ? '不可用' : sys?.academic ? (sys?.academic_ok ? '已开启' : '未就绪') : '未开启'}
              </span>
              <button className="btn small" onClick={() => setAcOpen(true)}>设置…</button>
            </div>
          </div>
          <div><label>数据目录</label><input value="/opt/aistudio/data（项目 / 素材 / 数据库）" readOnly /></div>
          <div><label>模型目录</label><input value="/opt/ComfyUI/models（公共库软链，不占系统盘）" readOnly /></div>
        </div>
        <div className="row-gap">
          <button className="btn primary" onClick={async () => { await saveSetting('comfyui', { ...(settings.comfyui || {}), url: localUrl }, 'ComfyUI 地址已保存'); loadSys() }}>保存地址</button>
          <button className="btn" disabled={!sys?.comfy?.online} onClick={() => window.open(sys.comfy.public_url || sys.comfy.url, '_blank')}>打开 ComfyUI</button>
          <button className="btn" onClick={async () => {
            if (!(await uiConfirm('重启引擎？将重启应用与 ComfyUI，正在进行的任务会中断。'))) return
            try { await post('/api/system/restart', {}) } catch (e) {}
            await new Promise(r => setTimeout(r, 2000))
            for (let i = 0; i < 60; i++) {
              await new Promise(r => setTimeout(r, 700))
              try { const r = await fetch('/api/health', { cache: 'no-store' }); if (r.ok) break } catch (e) {}
            }
            location.reload()
          }}>重启引擎</button>
        </div>
        {msg && <div className="ac-msg">{msg}</div>}
      </div>

      <div className="ac-section" style={{ marginTop: 12 }}>
        <h3>Qwen4 写作脑 · 上下文长度</h3>
        <div className="ac-inline">
          <select value={q4Sel} onChange={e => setQ4Sel(e.target.value)} style={{ maxWidth: 320 }}>
            {Q4_OPTS.map(([v, lb]) => <option key={v} value={v}>{lb}</option>)}
          </select>
          <button className="btn primary" disabled={Number(q4Sel) === curQ4Ctx} onClick={saveQ4Ctx}>保存并应用</button>
        </div>
        <div className="hint" style={{ marginTop: 8 }}>
          当前保存：{curQ4Ctx}（≈{Math.round(curQ4Ctx * 0.75 / 1000)} 千汉字）。保存后会释放已加载的 Qwen4，下次调用按新上下文加载：
          256K 及以下使用 f16 KV（无损）；512K / 1M 自动切换 q4_0 KV + FlashAttention（1M 实测占用 ~30.5GB 显存，建议 32GB 卡）。
        </div>
      </div>

      <div className="ac-section" style={{ marginTop: 12 }}>
        <h3>超分能力 <span className="ac-soft">{up ? up.summary : '检测中…'}</span></h3>
        <div className="ac-up-grid">
          {(up?.items || []).map(it => (
            <div key={it.id} className={'ac-up-item ' + (it.ok ? 'ok' : 'bad')}>
              <i className={'ac-led' + (it.ok ? ' on' : '')} />
              <div>
                <b>{it.label}</b>
                <span>{it.detail}</span>
              </div>
              <em>{it.ok ? '可用' : '缺失'}</em>
            </div>
          ))}
          {!up && <div className="hint">正在读取超分模型 / 节点 / 显卡状态…</div>}
        </div>
        <div className="hint" style={{ marginTop: 8 }}>实时检测：模型文件、自定义节点与显卡每次请求现扫；RTX VSR：{sys?.gpu ? (sys.gpu.rtx_vsr ? '支持' : (sys.gpu.rtx_vsr_note || '不支持')) : '检测中'}</div>
      </div>

      <AcademicDialog open={acOpen} sys={sys} onClose={() => setAcOpen(false)} onDone={loadSys} />
    </>
  )
}
