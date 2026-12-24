#!/bin/sh
# 휴대폰에서 포켓LLM에 접속하기 위한 Tailscale 연결 (이 앱 전용, 관리자 암호 불필요).
# tailscaled를 사용자 권한의 userspace 방식으로 띄운다. 시스템 네트워크 설정과 DNS는 건드리지 않는다.
# 상태와 설정은 내장 디스크에 둔다(외장하드를 읽지 않으므로 접근 허용 창이 뜨지 않는다).
#   sh scripts/tailnet.sh install | uninstall | status | url
#   sh scripts/tailnet.sh ts <tailscale 명령...>     예: sh scripts/tailnet.sh ts status
set -eu
LABEL=com.pocketllm.tailscaled
DIR="$HOME/Library/Application Support/PocketLLM/tailscale"
SOCK="$DIR/tailscaled.sock"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/pocketllm-tailscaled.log"
DOMAIN="gui/$(id -u)"
BIN=/opt/homebrew/opt/tailscale/bin
ts() { "$BIN/tailscale" --socket="$SOCK" "$@"; }

stop() {
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || return 0
  i=0; while launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 && [ $i -lt 50 ]; do sleep 0.2; i=$((i + 1)); done
}

case "${1:-}" in
install)
  [ -x "$BIN/tailscaled" ] || { echo "먼저 설치하세요: brew install tailscale"; exit 1; }
  mkdir -p "$DIR"; chmod 700 "$DIR"
  stop
  # 로그는 시작할 때마다 비운다(내장 디스크 여유가 적다).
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
    <string>: &gt; "\$0"; exec "\$1" --tun=userspace-networking --socket="\$2" --statedir="\$3" 2&gt;&gt; "\$0"</string>
    <string>$LOG</string>
    <string>$BIN/tailscaled</string>
    <string>$SOCK</string>
    <string>$DIR</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>15</integer>
</dict>
</plist>
EOF
  launchctl bootstrap "$DOMAIN" "$PLIST"
  echo "tailscaled를 띄웠습니다. 로그: $LOG"
  ;;
uninstall) stop; rm -f "$PLIST"; echo "제거했습니다. (로그인 정보는 $DIR 에 남아 있습니다)" ;;
status)
  launchctl print "$DOMAIN/$LABEL" 2>/dev/null | grep -E "^\s*(state|pid|last exit code) =" || echo "설치되어 있지 않습니다."
  ts status 2>&1 | head -8 || true
  ts serve status 2>&1 | head -8 || true
  ;;
url) ts serve status 2>&1 | grep -o 'https://[^ ]*' | head -1 ;;
ts) shift; ts "$@" ;;
*) echo "사용법: sh scripts/tailnet.sh install | uninstall | status | url | ts <명령>"; exit 2 ;;
esac
