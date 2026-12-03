#!/usr/bin/env bash
# Flowboard server deploy — the ONLY way to update the running server.
#
#   /opt/flowboard/deploy/deploy.sh            # pull origin/main + deploy
#   NO_PULL=1 /opt/flowboard/deploy/deploy.sh  # deploy the checked-out code
#   FORCE=1 ...                                # rebuild even if rev unchanged
#
# Why: `docker compose up -d --build` stops the old container (docker used to
# SIGKILL it after 10 s) and Cloudflare answered 502 until the new one booted —
# 13 deploys on 2026-12-03 = 13 bursts of 502. This script:
#   1. takes a lock (flock) so parallel workers queue instead of colliding;
#      a queued run pulls again, so N pushes collapse into 1-2 deploys;
#   2. builds the new image while the old container keeps serving;
#   3. pauses job intake and waits (max DRAIN_MAX s) until no request is
#      "running" — queued ones are kept and re-enqueued by the new container;
#   4. swaps the container — the "edge" Caddy proxy holds requests meanwhile,
#      so users see a few seconds of delay instead of 502;
#   5. checks /api/health and rolls back to the previous image on failure.
set -euo pipefail

APP_DIR="${FB_APP_DIR:-$(cd "$(dirname "$0")/.." && pwd)}"
# `git pull` below may rewrite this very file while bash is reading it: run
# from a private copy.
if [ -z "${FB_DEPLOY_COPY:-}" ]; then
  tmp="$(mktemp /tmp/fb-deploy.XXXXXX.sh)"; cp "$0" "$tmp"
  FB_DEPLOY_COPY="$tmp" FB_APP_DIR="$APP_DIR" exec bash "$tmp" "$@"
fi
trap 'rm -f "$FB_DEPLOY_COPY"' EXIT
cd "$APP_DIR"
LOCK=/var/lock/flowboard-deploy.lock
DRAIN_MAX="${DRAIN_MAX:-300}"  # GPT edit jobs take ~3 min
HEALTH_URL="http://127.0.0.1:${FLOWBOARD_HOST_PORT:-8101}/api/health"
IMAGE=flowboard-flowboard
REV_FILE="$APP_DIR/storage/.deployed_rev"
LOG=/var/log/flowboard-deploy.log

log() { echo "[$(date -u +%H:%M:%S)] $*" | tee -a "$LOG"; }

tele() {  # best effort, never fails the deploy
  local f=/etc/flowboard/ops-bot.env tok chat
  [ -r "$f" ] || return 0
  tok=$(grep -E '^OPS_BOT_TOKEN=' "$f" | cut -d= -f2- | tr -d '"\r')
  chat=$(grep -E '^OPS_OWNER_CHAT_ID=' "$f" | cut -d= -f2- | tr -d '"\r')
  [ -n "$tok" ] && [ -n "$chat" ] || return 0
  curl -s -m 10 -o /dev/null "https://api.telegram.org/bot${tok}/sendMessage" \
    --data-urlencode "chat_id=${chat}" --data-urlencode "text=$1" || true
}

exec 9>"$LOCK"
if ! flock -n 9; then
  log "another deploy is running - waiting for the lock (max 20 min)..."
  flock -w 1200 9 || { log "lock timeout"; exit 1; }
fi

if [ -z "${NO_PULL:-}" ]; then
  git pull --ff-only -q
fi
REV="$(git rev-parse --short HEAD)"
if [ -z "${FORCE:-}" ] && [ -f "$REV_FILE" ] && [ "$(cat "$REV_FILE")" = "$REV" ] \
   && curl -sf -m 5 "$HEALTH_URL" >/dev/null; then
  log "already running $REV - nothing to do"
  exit 0
fi
log "deploy $REV (by ${DEPLOY_BY:-$(whoami)})"

# ── pre-flight: shared server (FlowYTB prod) ────────────────────────────
avail_gb=$(df -BG --output=avail / | tail -1 | tr -dc '0-9')
if [ "${avail_gb:-0}" -lt 3 ]; then
  log "only ${avail_gb}G free on / - pruning build cache"
  docker builder prune -f --filter until=72h >/dev/null || true
  avail_gb=$(df -BG --output=avail / | tail -1 | tr -dc '0-9')
  [ "${avail_gb:-0}" -ge 3 ] || { log "ABORT: ${avail_gb}G free (<3G)"; tele "Flowboard deploy $REV dừng: ổ chỉ còn ${avail_gb}G"; exit 1; }
fi
for _ in $(seq 60); do  # vite build needs ~1 GB; wait up to 5 min
  mem_mb=$(awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo)
  [ "$mem_mb" -ge 900 ] && break
  log "RAM available ${mem_mb}MB < 900MB - waiting"; sleep 5
done

# ── 1. build while the old container keeps serving ──────────────────────
docker image inspect "$IMAGE:latest" >/dev/null 2>&1 && docker tag "$IMAGE:latest" "$IMAGE:prev"
log "building image..."
docker compose build -q flowboard 2>&1 | tail -n 20 | tee -a "$LOG"

# ── 2. edge proxy must be up before we touch the app ────────────────────
# (first run after introducing "edge": the old flowboard still owns :8101,
# so both get (re)created together in step 4 — a one-time short gap)
EDGE_UP=$(docker compose ps --status running -q edge 2>/dev/null)

# ── 3. let running generations finish (they'd be marked agent_restart_lost)
running_jobs() {
  docker compose exec -T flowboard python - <<'PY' 2>/dev/null || echo 0
from sqlmodel import select
from flowboard.db import get_session
from flowboard.db.models import Request
with get_session() as s:
    print(len(s.exec(select(Request.id).where(Request.status == "running")).all()))
PY
}
# Pause intake (worker reads storage/deploy_drain; ignored after 15 min);
# queued jobs stay queued and the new container re-enqueues them.
DRAIN_FLAG="$APP_DIR/storage/deploy_drain"
touch "$DRAIN_FLAG"
trap 'rm -f "$FB_DEPLOY_COPY" "$DRAIN_FLAG"' EXIT
waited=0
while :; do
  n=$(running_jobs | tail -n1 | tr -dc '0-9'); n=${n:-0}
  [ "$n" -eq 0 ] && break
  if [ "$waited" -ge "$DRAIN_MAX" ]; then log "still $n running job(s) after ${DRAIN_MAX}s - deploying anyway"; break; fi
  [ $((waited % 30)) -eq 0 ] && log "waiting for $n running job(s)..."
  sleep 5; waited=$((waited + 5))
done

# ── 4. swap (edge holds requests meanwhile) ─────────────────────────────
t0=$(date +%s)
if [ -n "$EDGE_UP" ]; then
  docker compose up -d --no-deps --no-build flowboard 2>&1 | tail -n 5 >>"$LOG"
else
  log "edge proxy not running - creating it (one-time)"
  docker compose up -d --no-build flowboard edge 2>&1 | tail -n 5 >>"$LOG"
fi

healthy() {
  for _ in $(seq 60); do
    curl -sf -m 5 "$HEALTH_URL" >/dev/null && return 0
    sleep 2
  done
  return 1
}
if healthy; then
  echo "$REV" > "$REV_FILE"
  log "OK $REV - app back after $(( $(date +%s) - t0 ))s"
  docker image prune -f --filter "label=com.docker.compose.project=flowboard" >/dev/null 2>&1 || true
  exit 0
fi

# ── 5. rollback ─────────────────────────────────────────────────────────
log "FAIL: $REV not healthy after 120s - rolling back"
docker compose logs --tail 40 flowboard >>"$LOG" 2>&1 || true
if docker image inspect "$IMAGE:prev" >/dev/null 2>&1; then
  docker tag "$IMAGE:prev" "$IMAGE:latest"
  docker compose up -d --no-deps --no-build flowboard >/dev/null 2>&1
  healthy && log "rolled back to previous image" || log "ROLLBACK ALSO UNHEALTHY"
fi
tele "Flowboard deploy $REV LỖI (không lên health sau 120s) - đã rollback bản trước. Log: $LOG"
exit 1
