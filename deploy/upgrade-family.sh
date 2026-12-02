#!/usr/bin/env bash
# Run as the existing admin user, from the extracted release.
set -Eeuo pipefail
umask 077
release=$(cd "$(dirname "$0")/.." && pwd -P)
live="$HOME/little-growth-cloud/little-growth"
[[ -f "$live/.env" && -f "$live/compose.yaml" && "$live" != "$release" ]] || { echo '请从新解压目录运行，保留原项目及 .env。'; exit 1; }
sudo -v
docker_cmd() { sudo docker "$@"; }
compose() { docker_cmd compose -p little-growth --project-directory "$live" -f "$live/compose.yaml" "$@"; }
stage() { docker_cmd compose -p little-growth --env-file "$live/.env" -f "$release/compose.yaml" "$@"; }
dbexec() { compose exec -T db "$@"; }
old_container=$(compose ps -q app)
[[ -n "$old_container" && -n "$(compose ps -q db)" ]] || { echo '未找到运行中的原网站，停止升级。'; exit 1; }
backup=$(mktemp -d "$HOME/growth-backup-XXXXXXXX")
check_db="growth_verify_$(date +%s)_$$"
old_image=$(docker_cmd inspect --format '{{.Image}}' "$old_container")
docker_cmd tag "$old_image" "little-growth-before:$(basename "$backup")"
echo "本次备份目录：$backup"
tar -czf "$backup/old-project.tar.gz" --exclude=node_modules --exclude=.data --exclude=dist -C "$live" .
# Build while the family can still use the old app.
stage build app
paused=0
created=0
switched=0
cleanup() {
  result=$?
  trap - EXIT
  set +e
  if (( created )); then dbexec dropdb -U growth "$check_db"; fi
  if (( result != 0 && paused && !switched )); then
    compose start app
    echo '升级未切换，已尝试恢复原应用运行。'
  fi
  if (( result != 0 )); then echo "升级未完成。请保留 $backup，先核对服务状态再处理。"; fi
  exit "$result"
}
trap cleanup EXIT
paused=1
compose stop app
dbexec pg_dump -U growth -d growth -Fc > "$backup/growth.dump"
test -s "$backup/growth.dump"
dbexec createdb -U growth "$check_db"
created=1
dbexec pg_restore --no-owner --no-acl --exit-on-error -U growth -d "$check_db" < "$backup/growth.dump"
counts="SELECT (SELECT count(*) FROM parents),(SELECT count(*) FROM tasks),(SELECT count(*) FROM ledger),(SELECT balance FROM families WHERE id=1),(SELECT count(*) FROM sessions),(SELECT count(*) FROM focus_sessions),(SELECT count(*) FROM rewards),(SELECT count(*) FROM redemptions)"
dbexec psql -U growth -d growth -XAt -v ON_ERROR_STOP=1 -c "$counts" > "$backup/before.txt"
# Migrate only the restored database. Credentials never enter command arguments.
stage run --rm --no-deps -T -e "VERIFY_DATABASE=$check_db" app node --import tsx --input-type=module -e '
import {database} from "./server/db.ts";
const u=new URL(process.env.DATABASE_URL);
if(!/^growth_verify_[0-9]+_[0-9]+$/.test(process.env.VERIFY_DATABASE))throw Error("临时数据库名无效");
u.pathname="/"+process.env.VERIFY_DATABASE;
const d=await database(u.href);
try {
  const result=await d.query("SELECT id FROM schema_migrations");
  if(!result.rows.some(x=>x.id==="003_savings"))throw Error("储蓄罐升级未完成");
  await d.query("SELECT seconds FROM savings_wallet WHERE id=1");
} finally {await d.close();}
'
dbexec psql -U growth -d "$check_db" -XAt -v ON_ERROR_STOP=1 -c "$counts" > "$backup/restored.txt"
cmp "$backup/before.txt" "$backup/restored.txt"
echo '备份已在临时数据库恢复，升级演练及原有数据数量核对通过。'
# The reviewed release has no live .env, databases or credentials.
for part in src shared server scripts public package.json package-lock.json Dockerfile .dockerignore index.html tsconfig.json vite.config.ts; do
  cp -R "$release/$part" "$live/"
done
switched=1
compose up -d --no-build --no-deps --force-recreate app
compose exec -T app node --input-type=module -e '
let healthy=false;
for(let i=0;i<60;i++){
 try{const r=await fetch("http://127.0.0.1:3000/api/health");const j=await r.json();if(r.ok&&j.version==="1.1.1"){healthy=true;break;}}catch{}
 await new Promise(r=>setTimeout(r,1000));
}
if(!healthy)throw Error("新版健康检查未通过");
'
echo "家庭版 1.1.1 升级成功。备份位置：$backup"
compose ps
