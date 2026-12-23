#!/usr/bin/env bash
set -e
exec "${AISTUDIO_PYTHON:-/root/miniconda3/bin/python}" /opt/aistudio/deploy/local_ai_server.py --port "${LOCAL_AI_PORT:-6010}"
