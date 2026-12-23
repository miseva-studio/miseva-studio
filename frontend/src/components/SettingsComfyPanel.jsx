import React from 'react'
import { COMFY_DEFAULT } from '../settingsConstants.js'

/* 设置页 · 本地模型 ComfyUI 配置 */
export default function SettingsComfyPanel(P) {
  const { comfy, saveSetting, setComfy } = P
  return (
    <section className="panel">
      <h3>本地模型 · ComfyUI（Qwen-Image）</h3>
      <div className="hint">权重全部来自 AutoDL 公共模型库（/opt/aistudio/deploy/link-models.sh 软链接进 ComfyUI，不占系统盘、不下载）；ComfyUI 运行在 127.0.0.1:8188，随应用自启。</div>
      <div className="form-grid">
        <div><label>ComfyUI 地址</label><input value={comfy.url} onChange={e => setComfy({ ...comfy, url: e.target.value })} /></div>
        <div><label>启用本地出图</label>
          <select value={comfy.enabled ? '1' : '0'} onChange={e => setComfy({ ...comfy, enabled: e.target.value === '1' })}>
            <option value="0">关闭</option><option value="1">开启</option>
          </select>
        </div>
        <div><label>工作流模式</label>
          <select value={comfy.mode} onChange={e => setComfy({ ...comfy, mode: e.target.value })}>
            <option value="qwen_image">Qwen-Image 2512（推荐）</option>
            <option value="checkpoint">经典 Checkpoint 文生图</option>
          </select>
        </div>
        {comfy.mode === 'checkpoint' ? (
          <div><label>底模文件名 (checkpoint)</label><input value={comfy.checkpoint} onChange={e => setComfy({ ...comfy, checkpoint: e.target.value })} placeholder="sd_xl_base_1.0.safetensors" /></div>
        ) : (
          <>
            <div><label>主模型 UNet</label><input value={comfy.unet} onChange={e => setComfy({ ...comfy, unet: e.target.value })} /></div>
            <div><label>文本编码器 CLIP</label><input value={comfy.clip} onChange={e => setComfy({ ...comfy, clip: e.target.value })} /></div>
            <div><label>VAE</label><input value={comfy.vae} onChange={e => setComfy({ ...comfy, vae: e.target.value })} /></div>
            <div><label>LoRA（可空）</label><input value={comfy.lora} onChange={e => setComfy({ ...comfy, lora: e.target.value })} placeholder="放 models/loras 下后填文件名" /></div>
            <div><label>LoRA 强度</label><input type="number" step="0.1" value={comfy.lora_strength} onChange={e => setComfy({ ...comfy, lora_strength: Number(e.target.value) })} /></div>
            <div><label>步数 steps</label><input type="number" value={comfy.steps} onChange={e => setComfy({ ...comfy, steps: Number(e.target.value) })} /></div>
            <div><label>CFG</label><input type="number" step="0.1" value={comfy.cfg} onChange={e => setComfy({ ...comfy, cfg: Number(e.target.value) })} /></div>
          </>
        )}
      </div>
      <div className="row-gap">
        <button className="btn primary" onClick={() => saveSetting('comfyui', comfy, 'ComfyUI 配置')}>保存</button>
        <button className="btn" onClick={() => setComfy({ ...COMFY_DEFAULT, enabled: true })}>填入默认值</button>
      </div>
    </section>
  )
}
