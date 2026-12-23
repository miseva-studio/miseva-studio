#!/usr/bin/env bash
# 一键质量校验：语法编译 → 后端测试 → 前端构建 → 线上接口冒烟
set -e
PY=/root/miniconda3/bin/python
cd /opt/aistudio/backend
echo "== 1/4 py_compile"
$PY -m py_compile app/*.py app/routers/*.py
echo "== 2/4 pytest"
$PY -m pytest -q --disable-warnings
echo "== 3/4 frontend build"
cd /opt/aistudio/frontend
npm run build 2>&1 | tail -3
echo "== 4/4 smoke"
bash /opt/aistudio/deploy/smoke.sh
echo "== ALL PASSED"
