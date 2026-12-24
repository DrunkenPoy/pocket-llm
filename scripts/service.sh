#!/bin/sh
# 포켓LLM 서버를 로그인할 때 자동으로 켜고, 꺼지면 다시 켠다 (macOS LaunchAgent).
#   sh scripts/service.sh install | uninstall | restart | status
set -eu
LABEL=com.pocketllm.server
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/pocketllm.log"
DOMAIN="gui/$(id -u)"
PORT="${PORT:-8787}"

stop() {
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || return 0
  i=0; while launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 && [ $i -lt 50 ]; do sleep 0.2; i=$((i + 1)); done
}

case "${1:-}" in
install)
  NODE="$(command -v node)"
  stop
  # 외장하드가 아직 연결되지 않았으면 조용히 기다렸다가 시작한다.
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
    <string>$ROOT/server.mjs</string>
    <string>$NODE</string>
  </array>
  <key>EnvironmentVariables</key><dict><key>PORT</key><string>$PORT</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>15</integer>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
EOF
  launchctl bootstrap "$DOMAIN" "$PLIST"
  echo "설치했습니다. 주소: http://localhost:$PORT  로그: $LOG"
  ;;
uninstall) stop; rm -f "$PLIST"; echo "제거했습니다." ;;
restart) launchctl kickstart -k "$DOMAIN/$LABEL" ;;
status)
  launchctl print "$DOMAIN/$LABEL" 2>/dev/null | grep -E "^\s*(state|pid|last exit code) =" || echo "설치되어 있지 않습니다."
  [ -f "$LOG" ] && tail -n 8 "$LOG"
  ;;
*) echo "사용법: sh scripts/service.sh install | uninstall | restart | status"; exit 2 ;;
esac
