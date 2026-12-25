import React from 'react'
import { get, post } from '../api.js'

/* 接口配置 · 01 总览：系统状态卡片 / 访问口令 / 本机能力 / 能力一览 */
export default function ApiConfigOverview(P) {
  const { access, setAccess, comfyOn, localAi, setLocalAi, must, mustOk, msg, setMsg, setSub, sys, wfs, abilities } = P
  return (
    <>
      <div className="ac-cards">
        <div className="ac-card"><div className="ac-card-t">⚡ ComfyUI</div><div className={'ac-card-v ' + (comfyOn ? 'ok' : 'bad')}>{comfyOn ? '在线' : '离线'}</div></div>
        <div className="ac-card"><div className="ac-card-t">▣ 显卡</div><div className="ac-card-v">{sys?.gpu?.name?.replace('NVIDIA GeForce ', '') || '—'}</div><div className="hint">{sys?.gpu ? `${sys.gpu.used_gb} / ${sys.gpu.total_gb} GiB` : ''}</div></div>
        <div className="ac-card"><div className="ac-card-t">☰ 队列</div><div className="ac-card-v">{sys?.queue?.running ?? 0} 运行 · {sys?.queue?.pending ?? 0} 排队</div></div>
        <div className="ac-card"><div className="ac-card-t">▤ 本机组件</div><div className="ac-card-v">{comfyOn ? 3 : 2} / 3</div><div className="hint">工作台 · ComfyUI · 学术加速</div></div>
        <div className="ac-card"><div className="ac-card-t">🧬 工作流</div><div className="ac-card-v">{wfs.filter(w => w.runnable).length} / {wfs.length} 可用</div></div>
      </div>

      <div className="ac-section">
        <h3>访问口令与安全 <span className="hint">开启后所有接口需先登录口令；模型服务商 API Key 已用 Fernet 加密存库（密钥在 data/.enc_key，请勿泄露该文件）</span></h3>
        <div className="ac-actions" style={{ alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <input type="password" placeholder={access.enabled ? '输入新口令（留空保持原口令）' : '设置访问口令'} value={access.password || ''}
            onChange={e => setAccess(a => ({ ...a, password: e.target.value }))} style={{ width: 220 }} />
          <button className="btn" onClick={async () => {
            try {
              await post('/api/access/set', { enabled: true, password: access.password || '' })
              setAccess(a => ({ ...a, enabled: true, password: '' }))
              setMsg('访问口令已开启，当前浏览器已自动登录')
            } catch (e) { setMsg('设置失败：' + (e.message || e)) }
          }}>开启 / 修改口令</button>
          {access.enabled && <button className="btn" onClick={async () => {
            try { await post('/api/access/set', { enabled: false }); setAccess(a => ({ ...a, enabled: false })); setMsg('访问口令已关闭') }
            catch (e) { setMsg('关闭失败：' + (e.message || e)) }
          }}>关闭口令</button>}
          <span className="hint">{access.enabled ? '当前：已开启' : '当前：未开启（公网可直接访问）'}</span>
        </div>
      </div>

      <div className="ac-section">
        <h3>本机能力 <span className="hint">本地 GPU 模型（Qwen3-4B 写作/拆段、Qwen3-VL-4B 识图、Qwen4 写作脑；权重复用公共模型库，不占本地硬盘）</span></h3>
        <div className="ac-local-grid">
          <div className={'ac-local-item' + (localAi && localAi.ok ? ' ok' : ' bad')}>
            <b>Qwen4 写作脑（本机受管）</b>
            <span>{localAi && localAi.ok ? (localAi.qwen4?.running ? '运行中 · 按需加载 · ' + (localAi.qwen4.ctx || 8192) + ' 上下文' : (localAi.qwen4?.loading ? '加载中…（首次约 15 秒）' : (localAi.qwen4?.error ? '未就绪：' + localAi.qwen4.error : '已就绪（空闲或 ComfyUI 出图时自动让出显存）'))) : '服务未启动'}</span>
          </div>
          <div className={'ac-local-item' + (localAi && localAi.ok ? ' ok' : ' bad')}>
            <b>本机写作 · Qwen3-4B</b>
            <span>{localAi && localAi.ok ? (localAi.text_loaded ? '运行中 · 显存 ' + localAi.vram_gb + 'GB' : '已就绪（空闲或 ComfyUI 出图时自动让出显存，首次调用约几秒加载）') : '服务未启动'}</span>
          </div>
          <div className={'ac-local-item' + (localAi && localAi.ok ? ' ok' : ' bad')}>
            <b>本机识图 · Qwen3-VL-4B</b>
            <span>{localAi && localAi.ok ? (localAi.vision_loaded ? '运行中 · 显存 ' + localAi.vram_gb + 'GB' : '已就绪（空闲或 ComfyUI 出图时自动让出显存，首次调用约几秒加载）') : '服务未启动'}</span>
          </div>
        </div>
        <div className="hint" style={{ marginTop: 6 }}>已自动注册到「模型服务商与密钥」：可在写作与分镜里选择「本机写作 · Qwen3-4B」「本机识图 · Qwen3-VL-4B」或「Qwen4 写作脑（本机受管）」；AGENT 模式只能使用公网 API 模型，不能选择本机 / 内网模型。空闲或 ComfyUI 出图时自动释放显存。</div>
        <div className="ac-actions"><button className="btn" onClick={async () => { try { await post('/api/local-ai/unload', {}) } catch (e) {} const r = await get('/api/local-ai/status'); setLocalAi(r) }}>释放本机模型显存</button></div>
      </div>

      <div className="ac-sec-title">
        <b>能力一览</b>
        <span className={'ac-badge ' + (mustOk === must.length ? 'ok' : 'warn')}>必备 {mustOk} / {must.length} 就绪</span>
      </div>
      <table className="ac-table">
        <thead><tr><th style={{ width: 200 }}>能力</th><th>默认接口</th><th style={{ width: 200 }}>备用</th><th style={{ width: 150 }}>状态</th><th style={{ width: 110 }} /></tr></thead>
        <tbody>
          {abilities.map(a => (
            <tr key={a.name}>
              <td><b>{a.name}</b></td>
              <td>{a.def}</td>
              <td className="hint">{a.alt}</td>
              <td><span className={'ac-status ' + (a.ok ? 'ok' : 'warn')}>{a.ok ? '● 就绪' : '⚠ 未设默认'}</span></td>
              <td><button className="btn small" onClick={() => setSub(a.tab)}>{a.btn}</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  )
}
