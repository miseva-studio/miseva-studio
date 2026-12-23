#!/usr/bin/env bash
# 确保公共模型软链接存在（零下载），然后由 supervisor 管理的 ComfyUI 使用
python3 /opt/aistudio/deploy/link_models.py 2>/dev/null || /root/miniconda3/bin/python /opt/aistudio/deploy/link_models.py
