#!/bin/bash
set -eu
export PATH="/usr/local/bin:/root/miniconda3/bin:/usr/bin:/bin:${PATH:-}"
cd /opt/aistudio
mkdir -p logs data
exec 9>/tmp/aistudio-boot.lock
flock -n 9 || exit 0
cfg=/opt/aistudio/deploy/supervisor.ini
ctl=/root/miniconda3/bin/supervisorctl
sup=/usr/bin/supervisord
[ -x "$sup" ] || sup=/init/bin/supervisord
if ! "$ctl" -c "$cfg" pid >/dev/null 2>&1; then
  echo "$(date -Is) starting supervisor"
  nohup "$sup" -c "$cfg" </dev/null >>logs/start.out 2>&1 9>&- &
fi
for i in {1..45}; do
  if curl -fsS --max-time 2 http://127.0.0.1:6006/api/health >/dev/null 2>&1; then
    echo "$(date -Is) 6006 healthy"; exit 0
  fi
  if [ "$i" = 12 ]; then "$ctl" -c "$cfg" start aistudio || true; fi
  sleep 1
done
echo "$(date -Is) 6006 health check failed"; exit 1
