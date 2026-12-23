export const EMPTY = { id: '', name: '', kind: 'llm', base_url: '', api_key: '', models: '', enabled: 1 }

export const COMFY_DEFAULT = {
  url: 'http://127.0.0.1:6008', enabled: false, mode: 'qwen_image',
  unet: 'qwen_image_2512_fp8_e4m3fn.safetensors',
  clip: 'qwen_2.5_vl_7b_fp8_scaled.safetensors',
  vae: 'qwen_image_vae.safetensors',
  lora: '', lora_strength: 1.0, steps: 30, cfg: 3.0, checkpoint: '',
}
