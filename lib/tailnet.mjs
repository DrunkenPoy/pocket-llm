// tailscale serve가 이 서버로 넘겨주는 주소(https://….ts.net)를 찾는다.
// 소스로 실행하고 Tailscale을 직접 연결한 경우에, 휴대폰에서 열 QR 코드를 그리는 데 쓴다.
// 설치 앱의 휴대폰 연결(link/)은 주소를 스스로 알려 주므로 이것을 거치지 않는다.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';

// `tailscale serve status --json`의 결과에서, 맨 위 경로(/)를 이 서버의 포트로 넘겨주는 HTTPS 주소를 고른다.
// port는 하나 또는 여럿(다른 기기용 문과 이 컴퓨터용 문).
export function serveUrl(config, port) {
  const mine = new RegExp(`^http://(127\\.0\\.0\\.1|localhost|\\[::1\\]):(${[port].flat().map(Number).filter((n) => n > 0).join('|') || '0'})/?$`);
  // --bg 없이 띄운 serve는 Foreground 아래에 따로 적힌다.
  for (const c of [config, ...Object.values(config?.Foreground ?? {})]) {
    for (const [name, web] of Object.entries(c?.Web ?? {})) {
      const m = /^([a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net):(\d+)$/i.exec(name);
      if (!m || !c.TCP?.[m[2]]?.HTTPS || !mine.test(web?.Handlers?.['/']?.Proxy ?? '')) continue;
      return `https://${m[1].toLowerCase()}${m[2] === '443' ? '' : ':' + m[2]}`;
    }
  }
  return null;
}

// 물어볼 tailscale 명령들. 앞의 것부터 물어본다.
function clients(platform) {
  const list = [];
  if (platform === 'darwin') {
    // scripts/tailnet.sh로 띄운 이 앱 전용 tailscaled
    const sock = join(os.homedir(), 'Library/Application Support/PocketLLM/tailscale/tailscaled.sock');
    if (existsSync(sock)) for (const bin of ['/opt/homebrew/opt/tailscale/bin/tailscale', '/usr/local/opt/tailscale/bin/tailscale']) list.push([bin, `--socket=${sock}`]);
    list.push(['/Applications/Tailscale.app/Contents/MacOS/Tailscale'], ['/opt/homebrew/bin/tailscale'], ['/usr/local/bin/tailscale']);
  } else if (platform === 'win32') list.push([join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Tailscale', 'tailscale.exe')]);
  else list.push(['/usr/bin/tailscale'], ['/usr/local/bin/tailscale']);
  return list.filter(([bin]) => existsSync(bin));
}
const ask = (bin, args) => new Promise((resolve) => {
  execFile(bin, [...args, 'serve', 'status', '--json'], { timeout: 2500, windowsHide: true, maxBuffer: 1 << 20 }, (err, out) => {
    if (err) return resolve(null);
    try { resolve(JSON.parse(out)); } catch { resolve(null); }
  });
});

// 못 찾으면 null. 화면이 기다리므로 오래 끌지 않는다.
export async function findServeUrl(port, { list = clients(process.platform), run = ask, limit = 3000 } = {}) {
  const search = (async () => {
    for (const [bin, ...args] of list) { const url = serveUrl(await run(bin, args), port); if (url) return url; }
    return null;
  })();
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(resolve, limit, null); });
  try { return await Promise.race([search, late]); } finally { clearTimeout(timer); }
}
