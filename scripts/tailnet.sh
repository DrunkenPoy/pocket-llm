#!/bin/sh
# 휴대폰에서 포켓LLM에 접속하기 위한 Tailscale 연결 (이 앱 전용, 관리자 암호 불필요).
# tailscaled를 사용자 권한의 userspace 방식으로 띄운다. 시스템 네트워크 설정과 DNS는 건드리지 않는다.
# 상태와 설정은 내장 디스크에 둔다(외장하드를 읽지 않으므로 접근 허용 창이 뜨지 않는다).
#   sh scripts/tailnet.sh install | serve | uninstall | status | url
#   sh scripts/tailnet.sh ts <tailscale 명령...>     예: sh scripts/tailnet.sh ts status
set -eu
LABEL=com.pocketllm.tailscaled
DIR="$HOME/Library/Application Support/PocketLLM/tailscale"
SOCK="$DIR/tailscaled.sock"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/pocketllm-tailscaled.log"
DOMAIN="gui/$(id -u)"
# Homebrew가 설치한 tailscale. Apple Silicon 맥은 /opt/homebrew, 인텔 맥은 /usr/local 아래에 있다.
BIN=/opt/homebrew/opt/tailscale/bin
[ -x "$BIN/tailscaled" ] || [ ! -x /usr/local/opt/tailscale/bin/tailscaled ] || BIN=/usr/local/opt/tailscale/bin
xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }
PORT="${PORT:-8787}"
case "$PORT" in ''|*[!0-9]*) echo "PORT는 숫자여야 합니다."; exit 2 ;; esac
# 서버가 다른 기기의 요청을 받는 포트(기본은 PORT 다음 번호). 서버를 REMOTE_PORT로 바꿔 띄웠다면 여기에도 같은 값을 준다.
REMOTE_PORT="${REMOTE_PORT:-$((PORT + 1))}"
case "$REMOTE_PORT" in ''|*[!0-9]*) echo "REMOTE_PORT는 숫자여야 합니다."; exit 2 ;; esac
# userspace 방식의 tailscaled는 테일넷에서 들어온 연결을 포트 번호 그대로 이 맥의 127.0.0.1로 넘겨준다.
# 그대로 두면 테일넷의 다른 기기가 Ollama(11434)처럼 로그인이 없는 이 맥의 다른 서버에도 닿는다(2026-12-25에 실제로 확인).
# 그래서 tailscaled를 macOS 샌드박스 안에서 띄워, 이 맥 안에서는 포트 하나에만 붙을 수 있게 한다. 바깥으로 나가는 연결은 그대로다.
# 그 하나는 서버의 '다른 기기용' 포트다. 이 맥에서 여는 포트($PORT)에 붙게 두면, 테일넷의 기기가 주소 이름을 꾸며
# 이 맥에서 연 요청인 척할 수 있다(2026-12-28에 실제로 확인). 다른 기기용 포트로 온 요청은 서버가 언제나 다른 기기로 다룬다.
SANDBOX_EXEC=/usr/bin/sandbox-exec
SANDBOX="(version 1)(allow default)(deny network-outbound (remote ip \"localhost:*\"))(allow network-outbound (remote tcp \"localhost:$REMOTE_PORT\"))"
ts() { "$BIN/tailscale" --socket="$SOCK" "$@"; }

stop() {
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || return 0
  i=0; while launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 && [ $i -lt 50 ]; do sleep 0.2; i=$((i + 1)); done
}

case "${1:-}" in
install)
  [ -x "$BIN/tailscaled" ] || { echo "먼저 설치하세요: brew install tailscale"; exit 1; }
  [ -x "$SANDBOX_EXEC" ] || { echo "$SANDBOX_EXEC 가 없어 이 맥의 다른 포트를 막을 수 없습니다. 설치를 멈춥니다."; exit 1; }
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
    <string>: &gt; "\$0"; exec "\$4" -p "\$5" "\$1" --tun=userspace-networking --socket="\$2" --statedir="\$3" 2&gt;&gt; "\$0"</string>
    <string>$(xml "$LOG")</string>
    <string>$(xml "$BIN/tailscaled")</string>
    <string>$(xml "$SOCK")</string>
    <string>$(xml "$DIR")</string>
    <string>$SANDBOX_EXEC</string>
    <string>$(xml "$SANDBOX")</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>15</integer>
</dict>
</plist>
EOF
  launchctl bootstrap "$DOMAIN" "$PLIST"
  echo "tailscaled를 띄웠습니다(이 맥 안에서는 다른 기기용 ${REMOTE_PORT}번 포트에만 연결). 로그: $LOG"
  echo "이어서: sh scripts/tailnet.sh serve"
  ;;
uninstall) stop; rm -f "$PLIST"; echo "제거했습니다. (로그인 정보는 $DIR 에 남아 있습니다)" ;;
status)
  launchctl print "$DOMAIN/$LABEL" 2>/dev/null | grep -E "^\s*(state|pid|last exit code) =" || echo "설치되어 있지 않습니다."
  if grep -q "remote tcp \"localhost:$REMOTE_PORT\"" "$PLIST" 2>/dev/null; then echo "이 맥의 다른 포트는 막혀 있습니다(다른 기기용 ${REMOTE_PORT}번만 허용)."
  elif [ -f "$PLIST" ]; then echo "주의: 예전 방식으로 설치되어 있어 테일넷의 기기가 이 맥에서 연 요청인 척할 수 있습니다. sh scripts/tailnet.sh install 과 sh scripts/tailnet.sh serve 를 다시 실행하세요."; fi
  ts status 2>&1 | head -8 || true
  ts serve status 2>&1 | head -8 || true
  ;;
url) ts serve status 2>&1 | grep -o 'https://[^ ]*' | head -1 ;;
# 테일넷 안에서 HTTPS로 받아 서버의 다른 기기용 포트로 넘겨준다.
serve) ts serve --bg "$REMOTE_PORT" ;;
ts)
  shift
  # 이 앱에는 로그인이 없으므로 인터넷에 공개하는 funnel은 막는다.
  case "$*" in *funnel*) echo "funnel(인터넷 공개)은 쓰지 않습니다. 이 앱에는 로그인이 없습니다." >&2; exit 1 ;; esac
  ts "$@"
  ;;
*) echo "사용법: sh scripts/tailnet.sh install | serve | uninstall | status | url | ts <명령>"; exit 2 ;;
esac
