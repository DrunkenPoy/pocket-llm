// 처음 설치한 사람을 위한 준비: AI 엔진(Ollama) 띄우기와 받기, 모델 받기, 휴대폰 연결, 자동 실행.
// 설치 앱(desktop/)으로 실행하면 home(설정과 엔진을 두는 폴더)이 정해진다. 소스로 실행하면 home이 없고, 모델 받기만 쓸 수 있다.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, openSync, closeSync, readFileSync, readdirSync, writeFileSync, renameSync } from 'node:fs';
import { open, rm, stat, statfs, mkdir, rename } from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { findServeUrl } from './tailnet.mjs';

// 받을 엔진. 파일이 바뀌지 않았는지 해시로 확인하므로, 버전을 올릴 때는 해시도 함께 바꾼다(Ollama 릴리스 화면에 나온다).
const ENGINE = {
  version: '0.40.26',
  darwin: { file: 'ollama-darwin.tgz', size: 198e6, room: 0.9e9, sha256: '9398294c675959cbe0e01aa87682dc01efd36a38d307eaa7ce1ba4bae040ab3c' },
  win32: { file: 'ollama-windows-amd64.zip', size: 1812e6, room: 4.4e9, sha256: '29af00634c3e9122d0c48bc4973b96b5a1fd62ce359b0a25043c36c522bfc891' },
};
const engineUrl = (spec) => `https://github.com/ollama/ollama/releases/download/v${ENGINE.version}/${spec.file}`;

// 권하는 모델. ram은 다른 앱과 함께 써도 무리가 없는 컴퓨터 메모리(GB)다.
const MODELS = [
  { name: 'gemma4:e2b', title: 'Gemma 4 E2B', size: 4.6e9, ram: 0, note: '가장 가볍고 빠릅니다' },
  { name: 'gemma4:e4b', title: 'Gemma 4 E4B', size: 6.6e9, ram: 15, note: '가볍고 일상 질문에 알맞습니다' },
  { name: 'gemma4:12b', title: 'Gemma 4 12B', size: 8.0e9, ram: 23, note: '속도와 정확도의 균형이 좋습니다' },
  { name: 'gemma4:26b', title: 'Gemma 4 26B', size: 18.7e9, ram: 47, note: '가장 똑똑하지만 메모리를 많이 씁니다' },
];
// Apple Silicon 맥에는 같은 이름으로 다른 형식(MLX)의 파일이 내려온다(Ollama 0.40.26으로 확인: e2b 7.5GB, e4b 9.5GB, 12b 7.7GB, 26b 16.1GB).
// 작은 두 모델은 그쪽이 오히려 커서, 다른 컴퓨터와 같은 형식(GGUF)을 이름으로 지정해 받는다.
const APPLE = { 'gemma4:e2b': { name: 'gemma4:e2b-it-q4_K_M' }, 'gemma4:e4b': { name: 'gemma4:e4b-it-q4_K_M' }, 'gemma4:12b': { size: 7.7e9 }, 'gemma4:26b': { size: 16.1e9 } };
export const catalogFor = (platform = process.platform, arch = process.arch) => platform === 'darwin' && arch === 'arm64' ? MODELS.map((m) => ({ ...m, ...APPLE[m.name] })) : MODELS;
export const recommend = (total, catalog = MODELS) => catalog.findLast((m) => total / 2 ** 30 >= m.ram).name;
// 이름 또는 올린사람/이름 꼴만 받는다. 세 마디(주소/올린사람/이름)를 받으면 다른 서버에서 모델을 받아 오게 시킬 수 있다.
const MODEL_NAME = /^[\w.-]+(\/[\w.-]+)?(:[\w.-]+)?$/;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const told = (message) => Object.assign(new Error(message), { status: 400 });
const gb = (n) => (n / 1e9).toFixed(1) + 'GB';

// 끊기면 이어서 받는다. 다 받으면 해시를 확인하고, 다르면 지운다.
export async function download(url, file, { sha256, size, onProgress = () => {}, signal, tries = 6, wait = 2000 }) {
  for (let left = tries; ; ) {
    const have = (await stat(file).catch(() => null))?.size ?? 0;
    try {
      const res = await fetch(url, { signal, headers: have ? { range: `bytes=${have}-` } : {} });
      if (res.status !== 416) { // 416: 이미 끝까지 받아 두었다
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const resumed = res.status === 206;
        const out = await open(file, resumed ? 'a' : 'w');
        let done = resumed ? have : 0;
        try { for await (const c of res.body) { await out.write(c); done += c.length; onProgress(done, size); if (left < tries) left = tries; } } finally { await out.close(); }
      }
      break;
    } catch (e) {
      if (signal?.aborted) throw e;
      if (--left <= 0) throw Object.assign(new Error('내려받지 못했습니다. 인터넷 연결을 확인하고 다시 눌러 주세요.', { cause: e }), { status: 502 });
      await sleep(wait);
    }
  }
  const hash = createHash('sha256');
  for await (const c of createReadStream(file, { signal })) hash.update(c);
  if (hash.digest('hex') !== sha256) { await rm(file, { force: true }); throw Object.assign(new Error('받은 파일이 원본과 다릅니다. 다시 눌러 주세요.'), { status: 502 }); }
}

const run = (cmd, args) => new Promise((resolve, reject) => {
  const p = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  let err = ''; p.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
  p.once('error', reject); p.once('exit', (c) => (c === 0 ? resolve() : reject(new Error(`${cmd} 종료 코드 ${c}: ${err}`))));
});

export function createSetup({ ollama, home = null, linkBin = null, port = () => 8787, ports = () => [port()], shell = null, platform = process.platform, arch = process.arch, catalog = catalogFor(platform, arch), spec = ENGINE[platform], url = spec && engineUrl(spec), find = findInstalled, serve = findServeUrl, awake = null, total = os.totalmem(), log = console.error }) {
  const file = home && join(home, 'settings.json');
  let saved = {};
  if (home) { mkdirSync(join(home, 'logs'), { recursive: true }); try { saved = JSON.parse(readFileSync(file, 'utf8')); } catch { /* 처음 실행 */ } }
  const save = (patch) => { Object.assign(saved, patch); writeFileSync(file + '.new', JSON.stringify(saved)); renameSync(file + '.new', file); };
  const exe = platform === 'win32' ? 'ollama.exe' : 'ollama';
  const alive = () => ollama.version().then((v) => v ?? true, () => null);
  let closing = false;

  /* ---- 엔진 ---- */
  let engine = null; // 이 앱이 띄운 엔진 { child, own }
  const engineDir = home && join(home, 'engine');
  // 이 앱이 받아 둔 엔진. 지금 정해 둔 버전이 없으면 예전 버전이라도 쓴다.
  function ownEngine() {
    if (!engineDir || !existsSync(engineDir)) return null;
    const have = readdirSync(engineDir).filter((v) => /^\d+(\.\d+)+$/.test(v) && existsSync(join(engineDir, v, exe)));
    const v = have.includes(ENGINE.version) ? ENGINE.version : have.sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
    return v ? { path: join(engineDir, v, exe), version: v } : null;
  }
  // 이미 돌고 있는 Ollama가 있으면 그것을 쓰고, 없으면 설치된 것이나 받아 둔 것을 띄운다.
  let starting = null;
  function startEngine() { return starting ??= bootEngine().finally(() => { starting = null; }); }
  async function bootEngine() {
    if (await alive()) return true;
    const own = ownEngine(), path = own?.path ?? find(platform);
    if (!path || closing) return false;
    if (!engine) {
      const out = openSync(join(home, 'logs', 'engine.log'), 'w');
      const child = spawn(path, ['serve'], { env: { ...process.env, OLLAMA_HOST: ollama.host }, stdio: ['ignore', out, out], windowsHide: true });
      closeSync(out);
      const me = engine = { child, own: !!own };
      child.once('error', (e) => { log('[engine]', e.message); if (engine === me) engine = null; });
      child.once('exit', (code) => { if (engine !== me) return; engine = null; if (!closing) { log('[engine] 꺼짐', code); setTimeout(() => { if (!closing && !engine) startEngine(); }, 3000).unref(); } });
    }
    for (let i = 0; i < 120 && engine && !closing; i++) { if (await alive()) return true; await sleep(250); }
    return !!(await alive());
  }
  async function stopEngine() {
    const e = engine; engine = null;
    if (!e || e.child.exitCode !== null) return;
    const gone = new Promise((r) => e.child.once('exit', r));
    e.child.kill(); await Promise.race([gone, sleep(5000)]);
  }
  async function installEngine(t) {
    await mkdir(engineDir, { recursive: true });
    await needRoom(engineDir, spec.room);
    const archive = join(engineDir, `${ENGINE.version}-${spec.file}`), tmp = join(engineDir, 'unpacking');
    Object.assign(t, { phase: 'engine', done: 0, total: spec.size });
    await download(url, archive, { sha256: spec.sha256, size: spec.size, signal: t.abort.signal, onProgress: (done) => { t.done = done; } });
    Object.assign(t, { phase: 'unpack', done: 0, total: 0 });
    await rm(tmp, { recursive: true, force: true }); await mkdir(tmp);
    // 윈도우 10부터 들어 있는 tar는 zip도 푼다. 다른 프로그램이 깐 tar가 잡히지 않게 경로를 다 적는다.
    await run(platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar', ['-xf', archive, '-C', tmp]);
    if (!existsSync(join(tmp, exe))) throw new Error(`압축 안에 ${exe}가 없습니다.`);
    if (engine?.own) await stopEngine();
    const dest = join(engineDir, ENGINE.version);
    await rm(dest, { recursive: true, force: true });
    // 윈도우에서는 백신이 방금 푼 파일을 검사하는 동안 이름을 바꾸지 못할 때가 있다.
    for (let i = 0; ; i++) try { await rename(tmp, dest); break; } catch (e) { if (i >= 20) throw e; await sleep(500); }
    await rm(archive, { force: true });
    for (const v of readdirSync(engineDir)) if (v !== ENGINE.version && /^\d+(\.\d+)+$/.test(v)) await rm(join(engineDir, v), { recursive: true, force: true }).catch(() => {});
  }

  /* ---- 내려받기(엔진과 모델). 한 번에 하나만 한다 ---- */
  let task = null; // { model, phase: engine | unpack | start | model | check, done, total, error, ok }
  const busy = () => task && !task.ok && !task.error;
  async function needRoom(dir, bytes) {
    const s = await statfs(dir).catch(() => null);
    if (s && s.bavail * s.bsize < bytes + 2e9) throw told(`저장 공간이 모자랍니다. 받으려면 ${gb(bytes + 2e9)}쯤 비어 있어야 하는데 ${gb(s.bavail * s.bsize)} 남았습니다.`);
  }
  async function pull(t) {
    const known = catalog.find((m) => m.name === t.model);
    Object.assign(t, { phase: 'model', done: 0, total: known?.size ?? 0 });
    if (known) await needRoom(os.homedir(), known.size);
    for (let left = 6; ; ) {
      const parts = new Map();
      try {
        for await (const ev of ollama.pull(t.model, t.abort.signal)) {
          if (ev.digest && ev.total) {
            const was = parts.get(ev.digest)?.done ?? 0;
            parts.set(ev.digest, { total: ev.total, done: ev.completed ?? 0 });
            if ((ev.completed ?? 0) > was) left = 6;
            let total = 0, done = 0;
            for (const p of parts.values()) { total += p.total; done += p.done; }
            t.phase = 'model'; t.done = done; t.total = Math.max(total, known?.size ?? 0);
          } else if (/verifying|writing/.test(ev.status ?? '')) t.phase = 'check';
        }
        return;
      } catch (e) {
        if (t.abort.signal.aborted) throw e;
        if (/newer version|requires.*version/i.test(e.message)) throw told('설치된 Ollama가 오래되어 이 모델을 받을 수 없습니다. Ollama를 최신 버전으로 올린 뒤 다시 해 주세요.');
        if (/not (found|exist)|invalid model/i.test(e.message)) throw told(`"${t.model}" 모델을 찾을 수 없습니다. 이름을 확인해 주세요.`);
        if (--left <= 0) throw Object.assign(new Error('모델을 받지 못했습니다. 인터넷 연결을 확인하고 다시 눌러 주세요. 받던 곳부터 이어서 받습니다.', { cause: e }), { status: 502 });
        await sleep(2000);
      }
    }
  }
  // 엔진이 없으면 받아서 띄우고, 모델이 정해져 있으면 이어서 받는다.
  function start({ model = null, engineOnly = false } = {}) {
    if (busy()) throw Object.assign(new Error('이미 받고 있습니다.'), { status: 409 });
    if (!engineOnly && (typeof model !== 'string' || model.length > 200 || !MODEL_NAME.test(model))) throw told('모델 이름이 올바르지 않습니다.');
    const t = task = { model: engineOnly ? null : model, phase: 'start', done: 0, total: 0, abort: new AbortController() };
    const release = awake?.hold() ?? (() => {}); // 몇 GB를 받는 동안 컴퓨터가 잠들지 않게
    (async () => {
      const up = home ? await startEngine() : !!(await alive());
      if (!up || engineOnly) {
        if (!home || !spec) throw told('먼저 Ollama를 설치하고 켜 주세요.');
        await installEngine(t);
        t.phase = 'start';
        if (!(await startEngine())) throw new Error('AI 엔진이 켜지지 않았습니다. 앱을 껐다가 다시 켜 주세요.');
      }
      if (t.model) await pull(t);
      t.ok = true;
    })().catch((e) => {
      if (t.abort.signal.aborted) { if (task === t) task = null; return; }
      log('[setup]', e);
      t.error = e.status ? e.message : /켜지지/.test(e.message) ? e.message : '설치하지 못했습니다. 다시 눌러 주세요.';
    }).finally(release);
  }
  const cancel = () => { if (busy()) task.abort.abort(); else task = null; };

  /* ---- 휴대폰 연결 (link/) ---- */
  let link = null; // { child, info }
  function startLink() {
    if (link || closing || !linkBin) return;
    const out = openSync(join(home, 'logs', 'link.log'), 'w');
    const child = spawn(linkBin, ['-dir', join(home, 'link'), '-port', String(port())], { stdio: ['pipe', 'pipe', out], windowsHide: true });
    closeSync(out);
    const me = link = { child, info: { state: 'starting' } };
    child.stdin.on('error', () => {});
    createInterface({ input: child.stdout }).on('line', (line) => { try { me.info = JSON.parse(line); } catch { /* 상태가 아닌 줄 */ } });
    child.once('error', (e) => { log('[link]', e.message); if (link === me) link = null; });
    child.once('exit', () => { if (link !== me) return; link = null; if (saved.link && !closing) setTimeout(() => { if (saved.link) startLink(); }, 5000).unref(); });
  }
  function stopLink(word) { const l = link; link = null; if (l) l.child.stdin.end(word ? word + '\n' : undefined); }
  function setLink({ on, logout }) {
    if (!linkBin) throw told('이 실행 방식에서는 쓸 수 없습니다.');
    if (logout && !link) startLink(); // 등록을 풀려면 연결 프로그램이 떠 있어야 한다
    save({ link: !!on && !logout });
    if (saved.link) startLink(); else stopLink(logout ? 'logout' : '');
  }

  // 설치 앱을 처음 켰을 때 한 번, 컴퓨터를 켜면 포켓LLM도 함께 켜지게 해 둔다(휴대폰에서 쓰려면 컴퓨터에서 앱이 켜져 있어야 한다).
  // 그 뒤로는 사용자가 정한 대로 둔다: 껐으면 다시 켜지 않는다. 앱이 지금 상태를 알려 온 뒤에야 할 수 있어서, 알려 올 때마다 본다.
  function firstAutostart() {
    if (!home || shell?.autostart == null || saved.autostartSet) return;
    save({ autostartSet: true });
    if (!shell.autostart) shell.setAutostart(true, { quiet: true });
  }
  if (shell) shell.onReport = firstAutostart;

  // 휴대폰에서 열 주소(QR 코드로 보여 준다). 설치 앱의 휴대폰 연결이 이어져 있으면 그 주소, 아니면 tailscale serve로 직접 연결해 둔 주소.
  // link: 설치 앱의 휴대폰 연결을 쓸 수 있으면 켜 두었는지(true/false), 쓸 수 없으면 null
  async function phone() {
    const ready = saved.link && link?.info.state === 'ready' ? link.info.url : null;
    return { url: ready ?? await serve(ports()).catch(() => null), link: linkBin ? !!saved.link : null };
  }

  // 화면에 보여 줄 전체 상태
  async function status() {
    const version = await alive(), own = ownEngine();
    const names = version ? await ollama.names().catch(() => []) : [];
    const rec = recommend(total, catalog);
    return {
      platform,
      engine: {
        ready: !!version, installable: !!home && !!spec, size: spec?.size ?? 0,
        found: !!version || !!own || !!(home && find(platform)),
        update: !!own && !!engine?.own && own.version !== ENGINE.version,
      },
      task: task && { model: task.model, phase: task.phase, done: task.done, total: task.total, error: task.error ?? null, ok: !!task.ok },
      installed: names.length,
      catalog: catalog.map(({ ram, ...m }) => ({ ...m, installed: names.includes(m.name), recommended: m.name === rec, heavy: total / 2 ** 30 < ram })),
      link: linkBin ? { on: !!saved.link, ...(saved.link ? link?.info ?? { state: 'starting' } : {}) } : null,
      autostart: shell?.autostart == null ? null : { on: shell.autostart },
    };
  }
  return {
    status, start, cancel, setLink, startEngine, phone,
    setAutostart(on) { if (shell?.autostart == null) throw told('이 실행 방식에서는 쓸 수 없습니다.'); if (home) save({ autostartSet: true }); shell.setAutostart(!!on); },
    // 앱이 켜질 때: 엔진을 띄우고, 휴대폰 연결을 켜 두었으면 잇는다.
    async boot() { if (!home) return; firstAutostart(); if (saved.link) startLink(); await startEngine(); },
    async close() { closing = true; task?.abort.abort(); stopLink(); await stopEngine(); },
  };
}

// 이미 설치된 Ollama를 찾는다.
function findInstalled(platform) {
  const home = os.homedir();
  const list = platform === 'win32' ? [join(process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'Programs', 'Ollama', 'ollama.exe')]
    : platform === 'darwin' ? ['/Applications/Ollama.app/Contents/Resources/ollama', join(home, 'Applications/Ollama.app/Contents/Resources/ollama'), '/opt/homebrew/bin/ollama', '/usr/local/bin/ollama']
      : ['/usr/local/bin/ollama', '/usr/bin/ollama'];
  return list.find((p) => existsSync(p)) ?? null;
}
