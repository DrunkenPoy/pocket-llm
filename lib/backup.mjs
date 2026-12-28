// 대화 자동 백업. 하루에 한 번, 대화가 바뀐 날에만 DB의 복사본을 만들고 최근 몇 개만 남긴다.
// 복사본은 DB 옆의 backups 폴더에 pocket-2026-01-31.db 같은 이름으로 둔다. 되돌릴 때는 서버를 끄고 이 파일을 pocket.db 자리에 놓는다.
import { Worker } from 'node:worker_threads';
import { mkdir, readdir, rename, rm, stat, statfs } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const NAME = /^pocket-\d{4}-\d{2}-\d{2}\.db$/;
const LEFTOVER = /^pocket-making-\d+\.tmp$/;
const two = (n) => String(n).padStart(2, '0');
const dayOf = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const told = (msg) => Object.assign(new Error(msg), { status: 400 });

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

export function createBackup({ dbPath, dir = dbPath === ':memory:' ? null : join(dirname(dbPath), 'backups'), keep = 7, now = () => new Date(), copy = copyInWorker, every = 3600000, first = 60000, log = console.error }) {
  const enabled = !!dir && dbPath !== ':memory:' && keep > 0;
  let running = null, checkedDay = null, lastError = null, timers = [];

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
        for (const old of (await list()).slice(0, -keep)) await rm(join(dir, old.name), { force: true });
        return { made: true };
      } finally { await rm(tmp, { force: true }).catch(() => {}); }
    })().then((r) => { lastError = null; return r; }, (e) => { lastError = e.status ? e.message : '백업하지 못했습니다.'; throw e; }).finally(() => { running = null; });
    return running;
  }

  // 날짜가 바뀐 뒤 처음 한 번만 만든다. 실패하면 다음 번에 다시 해 본다.
  async function tick() {
    const day = dayOf(now());
    if (checkedDay === day) return;
    try { await make(); checkedDay = day; } catch (e) { log('[backup]', e); }
  }

  return {
    enabled, dir, make, tick,
    async status() {
      if (!enabled) return { enabled: false };
      const have = await list();
      return { enabled: true, keep, count: have.length, last: have.at(-1) ?? null, size: have.reduce((sum, f) => sum + f.size, 0), busy: !!running, error: lastError };
    },
    start() {
      if (!enabled || timers.length) return;
      timers = [setTimeout(tick, first), setInterval(tick, every)];
      for (const t of timers) t.unref();
    },
    stop() { for (const t of timers) { clearTimeout(t); clearInterval(t); } timers = []; },
    idle: () => running?.catch(() => {}) ?? Promise.resolve(),
  };
}
