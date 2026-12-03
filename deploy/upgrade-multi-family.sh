#!/usr/bin/env bash
# 从解压后的新版本目录运行，保留原项目目录及 .env。
set -Eeuo pipefail
umask 077

release=$(cd "$(dirname "$0")/.." && pwd -P)
live="${LIVE_DIR:-$HOME/little-growth-cloud/little-growth}"
backup_base="${BACKUP_BASE:-$HOME}"
docker_bin="${DOCKER_BIN:-docker}"
use_sudo="${USE_SUDO:-1}"
health_timeout="${HEALTH_TIMEOUT:-60}"
health_interval="${HEALTH_INTERVAL:-1}"
target_version="${TARGET_VERSION:-1.2.0}"

[[ -f "$live/.env" && -f "$live/compose.yaml" && "$live" != "$release" ]] || {
  echo '请从新解压目录运行，保留原项目及 .env。'
  exit 1
}

if [[ "$use_sudo" == "1" ]]; then
  sudo -v
  docker_cmd() { sudo "$docker_bin" "$@"; }
else
  docker_cmd() { "$docker_bin" "$@"; }
fi

compose() { docker_cmd compose -p little-growth --project-directory "$live" -f "$live/compose.yaml" "$@"; }
stage() { docker_cmd compose -p little-growth --env-file "$live/.env" -f "$release/compose.yaml" "$@"; }
dbexec() { compose exec -T db "$@"; }
get_migrations() {
  dbexec psql -U growth -d growth -XAt -c "SELECT id FROM schema_migrations ORDER BY id" 2>/dev/null || true
}

old_container=$(compose ps -q app)
[[ -n "$old_container" && -n "$(compose ps -q db)" ]] || {
  echo '未找到运行中的原网站，停止升级。'
  exit 1
}

backup=$(mktemp -d "$backup_base/growth-backup-XXXXXXXX")
check_db="growth_verify_$(date +%s)_$$"
old_image=$(docker_cmd inspect --format '{{.Image}}' "$old_container")
old_image_ref=$(docker_cmd inspect --format '{{.Config.Image}}' "$old_container")
backup_tag="little-growth-before:$(basename "$backup")"
docker_cmd tag "$old_image" "$backup_tag"
echo "本次升级备份目录：$backup"
tar -czf "$backup/old-project.tar.gz" --exclude=node_modules --exclude=.data --exclude=dist -C "$live" .
get_migrations > "$backup/migrations-before.txt"

# 在原应用继续服务期间先构建新镜像。
stage build app

paused=0
created=0
files_synced=0
switch_started=0
healthy=0

restore_live_files() {
  local env_backup="$backup/.env.live"
  cp "$live/.env" "$env_backup"
  tar -xzf "$backup/old-project.tar.gz" -C "$live"
  cp "$env_backup" "$live/.env"
}

restore_old_service() {
  if (( files_synced )); then
    restore_live_files
  fi
  if [[ -n "$old_image_ref" ]]; then
    docker_cmd tag "$backup_tag" "$old_image_ref"
  fi
  compose up -d --no-build --no-deps --force-recreate app
}

cleanup() {
  result=$?
  trap - EXIT
  set +e
  if (( created )); then dbexec dropdb -U growth "$check_db"; fi
  if (( result != 0 )); then
    if (( !switch_started )); then
      if (( files_synced )); then
        restore_live_files
      fi
      if (( paused )); then
        compose start app
        echo '升级在切换前中止，原数据库未改动，已尝试恢复原应用运行。'
      fi
    elif (( !healthy )); then
      get_migrations > "$backup/migrations-after.txt"
      if cmp -s "$backup/migrations-before.txt" "$backup/migrations-after.txt"; then
        echo '切换后健康检查未通过，经核对生产数据库未执行新迁移，正在自动回退旧代码与旧镜像…'
        if restore_old_service; then
          echo '已回退至升级前代码和镜像并尝试恢复原服务，请立即核对服务状态。'
        else
          echo "自动回退失败！请保留 $backup 并手动恢复旧镜像 $backup_tag。"
        fi
      else
        echo '切换失败且生产数据库已执行新迁移，为避免数据损坏，脚本不会盲目回退旧镜像或覆盖数据库。'
        echo "迁移变更对比（升级前 -> 升级后）："
        diff -u "$backup/migrations-before.txt" "$backup/migrations-after.txt" || true
        echo "请保留备份目录 $backup，按以下任一方案恢复："
        echo "  方案 A（推荐，修复后继续运行新版本）：查看日志 'docker compose logs app'，修复问题后重新启动新容器。"
        echo "  方案 B（回退至升级前状态）：停止 app -> 用 $backup/growth.dump 恢复数据库 -> 解压 $backup/old-project.tar.gz（保留 .env）-> 将 $backup_tag 重新标记为 $old_image_ref -> 启动 app。"
      fi
    fi
    echo "升级未完成。请保留 $backup，先核对服务状态再处理。"
  fi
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

# 仅在临时恢复库上演练多家庭迁移（004～014），原库在演练通过前不被修改。
stage run --rm --no-deps -T -e "VERIFY_DATABASE=$check_db" app node --import tsx --input-type=module -e '
import {database} from "./server/db.ts";
const u=new URL(process.env.DATABASE_URL);
if(!/^growth_verify_[0-9]+_[0-9]+$/.test(process.env.VERIFY_DATABASE))throw Error("临时数据库名无效");
u.pathname="/"+process.env.VERIFY_DATABASE;
const d=await database(u.href,{multiFamily:true});
try {
  const migrations=(await d.query("SELECT id FROM schema_migrations")).rows.map(x=>x.id);
  for(const id of ["004_multi_family","005_trial_invites","006_single_parent","007_platform_sessions","008_password_resets","009_multi_savings_terms","010_reward_icon","011_weekly_game_limit","012_parent_onboarding","013_savings_settings","014_unlimited_families"]){
    if(!migrations.includes(id))throw Error("缺少迁移："+id);
  }
  await d.query("SELECT seconds FROM savings_wallet WHERE family_id=1");
  await d.query("SELECT max_families FROM trial_settings WHERE id=1");
} finally {await d.close();}
'
dbexec psql -U growth -d "$check_db" -XAt -v ON_ERROR_STOP=1 -c "$counts" > "$backup/restored.txt"
cmp "$backup/before.txt" "$backup/restored.txt"
echo '备份已在临时数据库恢复，多家庭迁移（004～014）演练及原家庭数据数量核对通过。'

# 演练通过后再同步新版本代码并切换容器（保留线上 .env）。
files_synced=1
for part in src shared server scripts public compose.yaml package.json package-lock.json Dockerfile .dockerignore index.html tsconfig.json vite.config.ts; do
  if [[ -e "$release/$part" ]]; then
    cp -R "$release/$part" "$live/"
  fi
done

switch_started=1
compose up -d --no-build --no-deps --force-recreate app

probe_health_external() {
  local caddy_id
  caddy_id=$(compose ps -q caddy 2>/dev/null || true)
  if [[ -n "$caddy_id" ]]; then
    compose exec -T caddy wget -qO- -T 3 http://app:3000/api/health 2>/dev/null || return 1
  elif [[ -n "${HEALTH_PROBE_CMD:-}" ]]; then
    eval "$HEALTH_PROBE_CMD" 2>/dev/null || return 1
  else
    return 2
  fi
}

wait_for_app_healthy() {
  local i new_id inspect_out state exit_code health_status body probe_rc
  for ((i = 1; i <= health_timeout; i++)); do
    new_id=$(compose ps -q app 2>/dev/null || true)
    if [[ -z "$new_id" ]]; then
      echo "新应用容器未创建或已消失。" >&2
      return 1
    fi
    inspect_out=$(docker_cmd inspect --format '{{.State.Status}}|{{.State.ExitCode}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$new_id" 2>/dev/null || true)
    IFS='|' read -r state exit_code health_status <<< "$inspect_out"
    if [[ "$state" == "exited" || "$state" == "dead" ]]; then
      echo "新应用容器进程已退出（status=$state, exitCode=$exit_code）。最近日志：" >&2
      compose logs --tail=50 app >&2 || true
      return 1
    fi
    if [[ "$state" == "running" ]]; then
      body=""
      probe_rc=0
      body=$(probe_health_external) || probe_rc=$?
      if [[ "$probe_rc" == "0" ]]; then
        if grep -Eq '"ok"[[:space:]]*:[[:space:]]*true' <<< "$body" && grep -Eq "\"version\"[[:space:]]*:[[:space:]]*\"${target_version}\"" <<< "$body"; then
          return 0
        fi
      elif [[ "$probe_rc" == "2" && "$health_status" == "healthy" ]]; then
        return 0
      fi
    fi
    sleep "$health_interval"
  done
  echo "多家庭版 ${target_version} 外部健康检查超时（${health_timeout}s）。容器状态：${state:-unknown}（health=${health_status:-none}）。最近日志：" >&2
  compose logs --tail=50 app >&2 || true
  return 1
}

wait_for_app_healthy
healthy=1
echo "多家庭版 ${target_version} 升级成功（默认 TRIAL_REGISTRATION=0，尚未开放邀请注册）。备份位置：$backup"
compose ps
