// 서버를 띄워 두고, 꺼지면 다시 띄운다. 윈도우의 자동 실행(scripts/service.ps1)이 쓴다.
// (macOS에서는 launchd가 이 일을 하므로 쓰지 않는다: scripts/service.sh)
//   node scripts/run-service.mjs <설정 파일>
// 설정 파일(JSON): { "env": { "PORT": "8787", ... }, "log": "로그 파일", "pid": "PID 파일", "wait": 다시 띄우기까지 기다릴 ms }
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, openSync, closeSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const file = process.argv[2];
if (!file) { console.error('사용법: node scripts/run-service.mjs <설정 파일>'); process.exit(2); }
// 윈도우 PowerShell이 쓴 파일은 맨 앞에 BOM이 붙어 있을 수 있다.
const cfg = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const dir = dirname(resolve(file));
const log = cfg.log ?? join(dir, 'pocketllm.log'), pidFile = cfg.pid ?? join(dir, 'service.pid');
mkdirSync(dirname(log), { recursive: true });
const stamp = () => new Date().toISOString();

writeFileSync(log, ''); // 로그는 시작할 때마다 비운다
let child = null, stopping = false;
const note = (pid) => writeFileSync(pidFile, JSON.stringify({ supervisor: process.pid, server: pid ?? null }));
const stop = () => { stopping = true; if (child) child.kill(); else process.exit(0); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);

for (;;) {
  // 코드가 든 드라이브가 빠져 있으면 다시 연결될 때까지 조용히 기다린다.
  while (!existsSync(join(ROOT, 'server.mjs')) && !stopping) await new Promise((r) => setTimeout(r, 10000));
  if (stopping) break;
  const out = openSync(log, 'a');
  child = spawn(process.execPath, [join(ROOT, 'server.mjs')], { cwd: ROOT, env: { ...process.env, ...cfg.env }, stdio: ['ignore', out, out], windowsHide: true });
  note(child.pid);
  const code = await new Promise((done) => { child.once('exit', (c, sig) => done(c ?? sig)); child.once('error', (e) => done(e.message)); });
  closeSync(out);
  child = null; note();
  if (stopping) break;
  writeFileSync(log, `${stamp()} 서버가 꺼졌습니다(${code}). 잠시 뒤 다시 띄웁니다.\n`, { flag: 'a' });
  await new Promise((r) => setTimeout(r, cfg.wait ?? 15000));
}
