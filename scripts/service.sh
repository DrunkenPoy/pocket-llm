#!/bin/sh
# 포켓LLM 서버를 로그인할 때 자동으로 켜고, 꺼지면 다시 켠다 (macOS LaunchAgent).
#   sh scripts/service.sh install | uninstall | restart [--force] | status
set -eu
LABEL=com.pocketllm.server
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/pocketllm.log"
DOMAIN="gui/$(id -u)"
PORT="${PORT:-8787}"
case "$PORT" in ''|*[!0-9]*) echo "PORT는 숫자여야 합니다."; exit 2 ;; esac
case "${REMOTE_PORT:-0}" in *[!0-9]*) echo "REMOTE_PORT는 숫자여야 합니다."; exit 2 ;; esac
# plist(XML)에 넣을 글자를 안전하게 바꾼다. 폴더 이름에 &나 <가 있어도 깨지지 않게 한다.
xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }

stop() {
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || return 0
  i=0; while launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 && [ $i -lt 50 ]; do sleep 0.2; i=$((i + 1)); done
}

# 맥 화면에 답을 기다리는 시스템 창(파일 접근 허용 요청 등)이 떠 있는지 본다. 화면이 잠겨 있어도 보인다.
# 그런 창이 떠 있는 동안에는 launchd가 새로 띄운 서버가 외장하드의 첫 파일을 여는 데서 멈춘다.
# (2026-12-25 03:33: 다른 프로그램의 허용 창이 떠 있는 줄 모르고 다시 시작했다가, 사용자가 창에 답할 때까지 6시간 동안 멈춰 있었다.)
dialog_waiting() {
  n="$(/usr/bin/osascript -l JavaScript -e 'ObjC.import("CoreGraphics"); ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0))).filter((w) => w.kCGWindowOwnerName === "UserNotificationCenter" && w.kCGWindowBounds.Width >= 120 && w.kCGWindowBounds.Height >= 80).length' 2>/dev/null || echo 0)"
  [ "${n:-0}" -gt 0 ]
}

case "${1:-}" in
install)
  NODE="$(command -v node)" || { echo "node를 찾을 수 없습니다. Node.js 22.13 이상을 먼저 설치하세요."; exit 1; }
  "$NODE" -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 13) ? 0 : 1)' || { echo "Node.js 22.13 이상이 필요합니다(지금: $("$NODE" --version))."; exit 1; }
  [ -d "$ROOT/node_modules" ] || { echo "먼저 이 폴더에서 npm install 을 실행하세요: $ROOT"; exit 1; }
  # 설치할 때 준 설정(REMOTE_PORT, DEFAULT_MODEL, OLLAMA_URL, DB_PATH, BACKUP_KEEP, BACKUP_DIR)은 자동 실행에도 그대로 쓴다.
  ENVS="<key>PORT</key><string>$PORT</string>"
  for k in REMOTE_PORT DEFAULT_MODEL OLLAMA_URL DB_PATH BACKUP_KEEP BACKUP_DIR; do
    v=$(eval "printf '%s' \"\${$k:-}\"")
    [ -z "$v" ] || ENVS="$ENVS<key>$k</key><string>$(xml "$v")</string>"
  done
  stop
  # 코드가 외장 드라이브에 있고 아직 연결되지 않았으면 조용히 기다렸다가 시작한다.
  cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/sh</string>
    <string>-c</string>
    <string>until [ -f "\$0" ]; do sleep 10; done; exec "\$1" "\$0"</string>
    <string>$(xml "$ROOT/server.mjs")</string>
    <string>$(xml "$NODE")</string>
  </array>
  <key>EnvironmentVariables</key><dict>$ENVS</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>15</integer>
  <key>StandardOutPath</key><string>$(xml "$LOG")</string>
  <key>StandardErrorPath</key><string>$(xml "$LOG")</string>
</dict>
</plist>
EOF
  launchctl bootstrap "$DOMAIN" "$PLIST"
  echo "설치했습니다. 주소: http://localhost:$PORT  로그: $LOG"
  ;;
uninstall) stop; rm -f "$PLIST"; echo "제거했습니다." ;;
restart)
  if [ "${2:-}" != "--force" ] && dialog_waiting; then
    echo "맥 화면에 답을 기다리는 창이 떠 있어 다시 시작하지 않았습니다. 지금 다시 시작하면 새 서버가 외장하드를 열지 못하고 멈춥니다." >&2
    echo "맥에서 그 창에 답한 뒤 다시 실행하세요. (그래도 하려면: restart --force)" >&2
    exit 1
  fi
  launchctl kickstart -k "$DOMAIN/$LABEL"
  # 새 서버가 실제로 응답할 때까지 기다려 본다.
  i=0
  until curl -sf -m 2 -o /dev/null "http://127.0.0.1:$PORT/"; do
    i=$((i + 1))
    if [ $i -ge 15 ]; then
      echo "30초가 지나도 서버가 응답하지 않습니다. 맥 화면에 허용 창이 떠 있는지 확인하세요." >&2
      echo "급하면 터미널에서 직접 띄울 수 있습니다: cd \"$ROOT\" && node server.mjs  (자동 실행 서버가 깨어나면 이 서버를 끄는 즉시 넘겨받습니다)" >&2
      exit 1
    fi
    sleep 2
  done
  echo "다시 시작했습니다."
  ;;
status)
  launchctl print "$DOMAIN/$LABEL" 2>/dev/null | grep -E "^\s*(state|pid|last exit code) =" || echo "설치되어 있지 않습니다."
  [ -f "$LOG" ] && tail -n 8 "$LOG"
  ;;
*) echo "사용법: sh scripts/service.sh install | uninstall | restart | status"; exit 2 ;;
esac
