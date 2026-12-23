#!/bin/bash
set -e
cd /opt/aistudio
mkdir -p logs
exec >>logs/boot.log 2>&1
echo "$(date -Is) AutoDL boot entry"
nohup /bin/bash /opt/aistudio/deploy/start.sh </dev/null >>logs/boot.log 2>&1 &
