import React from 'react'

export default function ImagePanel(P) {
  const { activeImg, comfy, comfyOn, imgP, imgSel, loadSys, modelOpts, msg, providers, saveSetting, setComfy, setImgSel, sys } = P
  return (
    <>

          <>
            <div className="ac-section">
              <div className="ac-default">
                <div>
                  <div className="hint">本地出图通道（免费）</div>
                  <div className="ac-def-name">ComfyUI · Qwen-Image 2512</div>
                  <div className="ac-tags">
                    <span className={'ac-status ' + (comfyOn ? 'ok' : 'bad')}>{comfyOn ? '● 在线' : '● 离线'}</span>
                    <span>{sys?.comfy?.url}</span>
                    <span>{comfy.enabled ? '已启用' : '未启用'}</span>
                  </div>
                </div>
                <div className="row-gap" style={{ marginTop: 0 }}>
                  <button className="btn" onClick={loadSys}>刷新状态</button>
                  <button className="btn primary" onClick={() => saveSetting('comfyui', comfy, '本地出图配置已保存')}>保存</button>
                </div>
              </div>
              <div className="ac-form-grid">
                <div><label>启用本地出图</label>
                  <select value={comfy.enabled ? '1' : '0'} onChange={e => setComfy({ ...comfy, enabled: e.target.value === '1' })}>
                    <option value="1">开启</option><option value="0">关闭</option>
                  </select>
                </div>
                <div><label>工作流模式</label>
                  <select value={comfy.mode} onChange={e => setComfy({ ...comfy, mode: e.target.value })}>
                    <option value="qwen_image">Qwen-Image 2512</option><option value="checkpoint">经典 Checkpoint</option>
                  </select>
                </div>
                {comfy.mode === 'checkpoint' ? (
                  <div className="full"><label>底模 checkpoint</label><input value={comfy.checkpoint || ''} onChange={e => setComfy({ ...comfy, checkpoint: e.target.value })} /></div>
                ) : (
                  <>
                    <div><label>主模型 UNet</label><input value={comfy.unet || ''} onChange={e => setComfy({ ...comfy, unet: e.target.value })} /></div>
                    <div><label>文本编码器 CLIP</label><input value={comfy.clip || ''} onChange={e => setComfy({ ...comfy, clip: e.target.value })} /></div>
                    <div><label>VAE</label><input value={comfy.vae || ''} onChange={e => setComfy({ ...comfy, vae: e.target.value })} /></div>
                    <div><label>LoRA（可空）</label><input value={comfy.lora || ''} onChange={e => setComfy({ ...comfy, lora: e.target.value })} /></div>
                    <div><label>步数 steps</label><input type="number" value={comfy.steps ?? 30} onChange={e => setComfy({ ...comfy, steps: Number(e.target.value) })} /></div>
                    <div><label>CFG</label><input type="number" step="0.1" value={comfy.cfg ?? 3.0} onChange={e => setComfy({ ...comfy, cfg: Number(e.target.value) })} /></div>
                  </>
                )}
              </div>
              {msg && <div className="ac-msg">{msg}</div>}
            </div>

            <div className="ac-section">
              <h3>API 图片服务（按量计费）</h3>
              <div className="hint" style={{ marginBottom: 10 }}>当前：{activeImg.model ? `${imgP?.name || ''} · ${activeImg.model}` : '未设默认'}。要新增或改 Key，去「11 模型服务商与密钥」把类型选为「图片」。</div>
              <div className="ac-form-grid">
                <div><label>服务商</label>
                  <select value={imgSel.provider_id || ''} onChange={e => {
                    const p = providers.find(x => x.id === e.target.value)
                    setImgSel({ provider_id: e.target.value, model: p?.models?.[0] || '' })
                  }}>
                    <option value="">未选择</option>
                    {providers.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </div>
                <div><label>模型</label>
                  <select value={imgSel.model || ''} onChange={e => setImgSel({ ...imgSel, model: e.target.value })}>
                    {modelOpts(imgSel.provider_id).map(m => <option key={m}>{m}</option>)}
                  </select>
                </div>
              </div>
              <div className="row-gap">
                <button className="btn primary" onClick={() => saveSetting('active_image', imgSel, '图片模型已保存')}>保存图片模型</button>
                <button className="btn" onClick={() => { location.hash = '#/images' }}>打开图片工坊 →</button>
              </div>
            </div>
          </>
        )
    </>
  )
}
