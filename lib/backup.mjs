// 대화 자동 백업. 하루에 한 번, 대화가 바뀐 날에만 DB의 복사본을 만들고 최근 몇 개만 남긴다.
// 복사본은 DB 옆의 backups 폴더에 pocket-2026-01-31.db 같은 이름으로 둔다. 되돌릴 때는 서버를 끄고 이 파일을 pocket.db 자리에 놓는다.
// 설정에서 다른 디스크의 폴더를 정해 두면 그곳에도 똑같이 복사한다(대화가 있는 디스크가 고장 나도 남게).
import { Worker } from 'node:worker_threads';
import { spawn } from 'node:child_process';
import { mkdir, readdir, rename, rm, stat, statfs } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DISK_FLAG } from './backup-disk.mjs';

export const FOLDER = '포켓LLM 백업'; // 다른 디스크를 고르면 그 디스크에 이 이름의 폴더를 만든다
const NAME = /^pocket-\d{4}-\d{2}-\d{2}\.db$/;
const LEFTOVER = /^pocket-making-\d+\.tmp$/;
const two = (n) => String(n).padStart(2, '0');
const dayOf = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const told = (msg) => Object.assign(new Error(msg), { status: 400 });
const memory = () => { const m = new Map(); return { get: (k) => m.get(k) ?? null, set: (k, v) => { m.set(k, String(v)); } }; };

// compare를 주면 새 복사본이 그 파일과 같은지도 알려 준다.
function copyInWorker(dbPath, out, compare, limit = 15 * 60000) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./backup-worker.mjs', import.meta.url), { workerData: { dbPath, out, compare }, execArgv: ['--disable-warning=ExperimentalWarning'] });
    const timer = setTimeout(() => { worker.terminate(); reject(new Error('백업이 너무 오래 걸려 그만두었습니다.')); }, limit);
    worker.once('message', (m) => { clearTimeout(timer); resolve(m); });
    worker.once('error', (e) => { clearTimeout(timer); reject(e); });
    worker.once('exit', (code) => { clearTimeout(timer); if (code) reject(new Error(`백업 스레드가 멈췄습니다(${code}).`)); });
  });
}

// 다른 디스크를 만지는 일은 따로 띄운 프로세스(backup-disk.mjs)에 맡긴다. 디스크가 응답하지 않거나
// 운영체제가 접근 허용을 묻느라 멈춰도 서버는 멈추지 않고, limit이 지나면 그 프로세스만 끝낸다.
const SLOW = {
  mirror: '다른 디스크에 복사하는 데 너무 오래 걸려 그만두었습니다.',
  prepare: '그 폴더가 응답하지 않습니다.' + (process.platform === 'darwin' ? ' 맥이 접근 허용을 물었다면 허용한 뒤 다시 해 주세요.' : ' 디스크가 연결되어 있는지 확인해 주세요.'),
};
export function runDisk(task, limit, script = fileURLToPath(new URL('./backup-disk.mjs', import.meta.url))) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, DISK_FLAG], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true });
    const places = []; let over = false;
    const end = (settle, value) => { if (over) return; over = true; clearTimeout(timer); child.kill('SIGKILL'); settle(value); };
    // 둘 곳 찾기는 늦는 디스크가 있어도 그때까지 찾은 것을 보여 준다.
    const timer = setTimeout(() => (task.task === 'places' ? end(resolve, { places }) : end(reject, told(SLOW[task.task]))), limit);
    child.on('message', (m) => {
      if (m.place) places.push(m.place);
      else if (m.error) end(reject, m.told ? told(m.error) : new Error(m.error));
      else end(resolve, task.task === 'places' ? { places } : m.result);
    });
    child.on('error', (e) => end(reject, e));
    child.on('exit', (code, signal) => setTimeout(() => end(reject, new Error(`디스크 작업이 끝나 버렸습니다(${code ?? signal}).`)), 200)); // 마지막 답이 뒤따라올 수 있다
    child.send(task, (e) => { if (e) end(reject, e); });
  });
}

// keep: 설정에서 정하지 않았을 때 남길 개수(BACKUP_KEEP). 0이면 꺼진 채로 시작한다.
// config: 설정을 읽고 쓰는 곳(get, set). 화면에서 바꾼 값은 여기에 남는다. forbid: 백업을 두면 안 되는 폴더들.
export function createBackup({ dbPath, dir = dbPath === ':memory:' ? null : join(dirname(dbPath), 'backups'), keep = 7, config = memory(), forbid = [], home = homedir(), now = () => new Date(), copy = copyInWorker, disk = runDisk, every = 3600000, first = 60000, log = console.error }) {
  const enabled = !!dir && dbPath !== ':memory:';
  const NONE = { at: null, error: null, count: null, last: null };
  let running = null, checkedDay = null, lastError = null, timers = [];
  let mirroring = null, mirrorDue = true, extraState = NONE;
  const fresh = new Set(); // 이번에 새로 만들었고 아직 다른 디스크로 보내지 않은 복사본

  function conf() {
    const on = config.get('backup.on'), n = Number(config.get('backup.keep'));
    return { on: on === null ? keep > 0 : on === '1', keep: Number.isInteger(n) && n >= 1 && n <= 60 ? n : keep > 0 ? keep : 7, extra: config.get('backup.extra') || '' };
  }
  async function list() {
    const names = (await readdir(dir).catch(() => [])).filter((n) => NAME.test(n)).sort();
    const out = [];
    for (const name of names) { const s = await stat(join(dir, name)).catch(() => null); if (s) out.push({ name, size: s.size, at: Math.round(s.mtimeMs) }); }
    return out;
  }
  // 저장 공간이 모자랄 때 백업이 디스크를 가득 채우지 않게 한다.
  async function needRoom() {
    const sizes = await Promise.all([dbPath, dbPath + '-wal'].map((f) => stat(f).then((s) => s.size, () => 0)));
    const s = await statfs(dir).catch(() => null);
    if (s && s.bavail * s.bsize < sizes[0] + sizes[1] + 200e6) throw told('저장 공간이 모자라 백업하지 못했습니다.');
  }
  // 윈도우에서는 백신이 방금 만든 파일을 잠깐 잡고 있을 수 있어 몇 번 다시 해 본다.
  async function move(from, to) {
    for (let i = 0; ; i++) { try { return await rename(from, to); } catch (e) { if (i >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e; await sleep(500); } }
  }

  // manual: 오늘 만든 복사본이 있어도 지금 내용으로 다시 만든다. 내용이 지난 복사본과 같으면 만들지 않는다.
  function make({ manual = false } = {}) {
    if (!enabled) return Promise.reject(told('백업이 꺼져 있습니다.'));
    if (!manual && !conf().on) return Promise.resolve({ made: false, why: 'off' });
    running ??= (async () => {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      for (const n of await readdir(dir)) if (LEFTOVER.test(n)) await rm(join(dir, n), { force: true }); // 만들다 꺼진 흔적
      const today = `pocket-${dayOf(now())}.db`, have = await list();
      if (!manual && have.some((f) => f.name === today)) return { made: false, why: 'today' };
      await needRoom();
      const tmp = join(dir, `pocket-making-${process.pid}.tmp`), latest = have.at(-1);
      try {
        const { same } = await copy(dbPath, tmp, latest ? join(dir, latest.name) : null);
        if (same) return { made: false, why: 'same' };
        await move(tmp, join(dir, today));
        fresh.add(today); mirrorDue = true;
        for (const old of (await list()).slice(0, -conf().keep)) await rm(join(dir, old.name), { force: true });
        return { made: true };
      } finally { await rm(tmp, { force: true }).catch(() => {}); }
    })().then((r) => { lastError = null; return r; }, (e) => { lastError = e.status ? e.message : '백업하지 못했습니다.'; throw e; }).finally(() => { running = null; });
    return running;
  }

  // 정해 둔 다른 폴더에도 같은 복사본이 있게 한다. 실패하면 이유를 남기고 다음 확인 때(한 시간 뒤) 다시 해 본다.
  function mirror() {
    const { extra, keep: n } = conf();
    if (!enabled || !extra) return Promise.resolve(null);
    const force = [...fresh];
    mirroring ??= disk({ task: 'mirror', from: dir, to: extra, keep: n, force }, 15 * 60000).then(
      (r) => { for (const name of force) fresh.delete(name); mirrorDue = fresh.size > 0; extraState = { at: now().getTime(), error: null, count: r.count, last: r.last }; return r; },
      (e) => { mirrorDue = true; extraState = { ...extraState, at: now().getTime(), error: e.status ? e.message : '다른 디스크에 복사하지 못했습니다.' }; throw e; },
    ).finally(() => { mirroring = null; });
    return mirroring;
  }
  // 앞서 시작한 복사가 있으면 끝나기를 기다렸다가, 그사이 새로 만든 것까지 보낸다.
  const sync = async () => { if (mirroring) await mirroring.catch(() => {}); return mirror(); };
  const quiet = (e) => log('[backup]', e.status ? e.message : e);

  // 날짜가 바뀐 뒤 처음 한 번만 만든다. 실패하면 다음 번에 다시 해 본다.
  async function tick() {
    try {
      const c = conf();
      if (!enabled || !c.on) return;
      const day = dayOf(now());
      if (checkedDay !== day) { try { await make(); checkedDay = day; mirrorDue = true; } catch (e) { return log('[backup]', e); } }
      if (c.extra && mirrorDue) await sync().catch(quiet);
    } catch (e) { log('[backup]', e); }
  }

  return {
    enabled, dir, make, tick,
    // 화면의 '지금 백업하기'. 다른 디스크로 보내지 못해도 백업 자체는 된 것이므로 실패로 치지 않는다(이유는 status에 남는다).
    async makeNow() { const r = await make({ manual: true }); if (conf().extra) await sync().catch(quiet); return r; },
    // 자동 백업 켜기·끄기와 남길 개수. 켜면 바로 한 번 확인한다.
    async set({ on, keep: n }) {
      if (!enabled) throw told('백업이 꺼져 있습니다.');
      if (n !== undefined) config.set('backup.keep', String(n));
      if (on !== undefined) { config.set('backup.on', on ? '1' : '0'); if (on) { checkedDay = null; await tick(); } }
    },
    // 다른 디스크의 폴더를 정한다(빈 글이면 끈다). 폴더를 만들고 써지는지 확인한 뒤, 지금 있는 복사본부터 보낸다.
    async setExtra(input) {
      if (!enabled) throw told('백업이 꺼져 있습니다.');
      if (typeof input !== 'string') throw told('잘못된 요청입니다.');
      let to = input.trim();
      if (!to) { config.set('backup.extra', ''); extraState = NONE; return null; }
      if (to === '~' || /^~[\\/]/.test(to)) to = join(home, to.slice(1));
      if (to.length > 1000 || to.includes('\0') || !isAbsolute(to)) throw told('폴더 위치를 맨 앞부터 모두 적어 주세요.');
      to = resolve(to);
      const r = await disk({ task: 'prepare', to, from: dir, db: dirname(dbPath), forbid }, 60000);
      config.set('backup.extra', to); extraState = NONE; mirrorDue = true;
      await sync().catch(quiet);
      return r;
    },
    // 한 벌 더 둘 만한 곳(대화와 다른 디스크). 늦게 답하는 디스크는 기다리지 않는다.
    async places() {
      if (!enabled) return [];
      let user = ''; try { user = userInfo().username; } catch { /* 이름을 알 수 없는 계정 */ }
      return (await disk({ task: 'places', db: dirname(dbPath), home, name: FOLDER, user }, 2500)).places;
    },
    async status() {
      if (!enabled) return { enabled: false };
      const c = conf(), have = await list();
      return { enabled: true, on: c.on, keep: c.keep, count: have.length, last: have.at(-1) ?? null, size: have.reduce((sum, f) => sum + f.size, 0), busy: !!running || !!mirroring, error: lastError, extra: c.extra ? { on: true, ...extraState } : { on: false } };
    },
    // 폴더 위치. 서버가 도는 컴퓨터에서 연 화면에만 알려 준다.
    where: () => ({ dir, extraDir: conf().extra || null }),
    start() {
      if (!enabled || timers.length) return;
      timers = [setTimeout(tick, first), setInterval(tick, every)];
      for (const t of timers) t.unref();
    },
    stop() { for (const t of timers) { clearTimeout(t); clearInterval(t); } timers = []; },
    idle: async () => { await running?.catch(() => {}); await mirroring?.catch(() => {}); },
  };
}
