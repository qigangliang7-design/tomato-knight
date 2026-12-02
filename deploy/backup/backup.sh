#!/bin/sh
set -eu
umask 077
: "${RESTIC_REPOSITORY:?set backup repository}"
: "${RESTIC_PASSWORD:?set encryption password}"
# Initialize the dedicated repository explicitly before starting this service.
while true; do
  when=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  if pg_dump -Fc -f /tmp/growth.dump && restic backup /tmp/growth.dump --tag little-growth --host little-growth && restic forget --tag little-growth --host little-growth --keep-daily 7 --keep-weekly 4 --keep-monthly 3 --prune && restic check; then
    printf '{"configured":true,"success":true,"checkedAt":"%s"}\n' "$when" > /status/status.json.tmp
  else
    printf '{"configured":true,"success":false,"checkedAt":"%s","message":"备份失败，请检查服务器备份日志"}\n' "$when" > /status/status.json.tmp
  fi
  chmod 644 /status/status.json.tmp
  mv /status/status.json.tmp /status/status.json
  rm -f /tmp/growth.dump
  sleep 86400
done
