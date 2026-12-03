#!/usr/bin/env bash
# Flowboard health watchdog (systemd timer flowboard-healthwatch.timer, 1/min).
# Checks the public URL (Cloudflare -> tunnel -> edge -> app) and the local
# edge. Alerts @handora_ops_bot once when health has failed for > 2 minutes,
# and once more when it recovers. Deploy swaps (<~30 s) never alert.
set -u
PUBLIC="${FB_PUBLIC_URL:-https://flowboard.flowytb.app/api/health}"
LOCAL="http://127.0.0.1:8101/api/health"
STATE=/var/lib/flowboard-healthwatch
mkdir -p "$STATE"
now=$(date +%s)

tele() {
  local f=/etc/flowboard/ops-bot.env tok chat
  [ -r "$f" ] || return 0
  tok=$(grep -E '^OPS_BOT_TOKEN=' "$f" | cut -d= -f2- | tr -d '"\r')
  chat=$(grep -E '^OPS_OWNER_CHAT_ID=' "$f" | cut -d= -f2- | tr -d '"\r')
  [ -n "$tok" ] && [ -n "$chat" ] || return 0
  curl -s -m 10 -o /dev/null "https://api.telegram.org/bot${tok}/sendMessage" \
    --data-urlencode "chat_id=${chat}" --data-urlencode "text=$1" || true
}

check() {  # 3 tries over ~20 s so one slow request is not an outage
  for _ in 1 2 3; do
    code=$(curl -s -o /dev/null -m 8 -w '%{http_code}' "$1")
    [ "$code" = "200" ] && return 0
    sleep 4
  done
  echo "$code"; return 1
}

pub_code=$(check "$PUBLIC") && pub_ok=1 || pub_ok=0
if [ "$pub_ok" = 1 ]; then
  if [ -f "$STATE/alerted" ]; then
    down_s=$(( now - $(cat "$STATE/since" 2>/dev/null || echo "$now") ))
    tele "✅ Flowboard đã hoạt động lại (gián đoạn ~$((down_s / 60)) phút)."
  fi
  rm -f "$STATE/since" "$STATE/alerted"
  exit 0
fi

[ -f "$STATE/since" ] || echo "$now" > "$STATE/since"
since=$(cat "$STATE/since")
if [ $(( now - since )) -gt 120 ] && [ ! -f "$STATE/alerted" ]; then
  loc_code=$(check "$LOCAL") && loc="OK" || loc="lỗi $loc_code"
  app=$(docker ps --filter name=flowboard-flowboard-1 --format '{{.Status}}' 2>/dev/null)
  hint="tunnel/Cloudflare"
  [ "$loc" != "OK" ] && hint="app/edge trên server"
  tele "🔴 Flowboard lỗi > 2 phút: public trả ${pub_code:-timeout}, local edge ${loc}, container: ${app:-không chạy}. Nghi: ${hint}. Kiểm: ssh nail-sg; docker compose -f /opt/flowboard/docker-compose.yml logs --tail 50 flowboard; tail /var/log/flowboard-deploy.log"
  touch "$STATE/alerted"
fi
exit 0
