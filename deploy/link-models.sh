#!/usr/bin/env bash
# 把 AutoDL 公共模型库里的权重软链接进 ComfyUI，不下载任何模型
set -e
PUB="${AUTODL_PUBLIC_MODELS:-/.autodl-model/data}"
COMFY="${COMFY_DIR:-/opt/ComfyUI}"
mkdir -p "$COMFY/models/diffusion_models" "$COMFY/models/text_encoders" "$COMFY/models/vae" "$COMFY/models/loras"

link() { # link <target-in-public> <comfy-relative-path>
  local src="$1" dst="$COMFY/$2"
  if [ -e "$src" ] || [ -f "$src" ]; then
    ln -sfn "$src" "$dst"
    echo "linked $dst -> $src"
  else
    echo "MISSING public model: $src"
  fi
}

# Qwen-Image 2512（fp8 单文件）
link "$PUB/Comfy-Org/Qwen-Image_ComfyUI/split_files/diffusion_models/qwen_image_2512_fp8_e4m3fn.safetensors" "models/diffusion_models/qwen_image_2512_fp8_e4m3fn.safetensors"
link "$PUB/b8/98/22/b89822a44279e6d83c06a5061d7b1ca6" "models/text_encoders/qwen_2.5_vl_7b_fp8_scaled.safetensors"
link "$PUB/5f/09/a1/5f09a128b4c05c9998b9f218dc137b7b" "models/vae/qwen_image_vae.safetensors"
