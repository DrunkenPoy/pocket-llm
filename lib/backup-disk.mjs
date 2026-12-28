// 대화 백업을 다른 디스크의 폴더에도 두기 위한 일들. 서버가 따로 띄운 프로세스에서 돈다(lib/backup.mjs의 runDisk).
// 다른 디스크는 응답하지 않을 수도 있고(끊긴 네트워크 디스크), 운영체제가 접근 허용을 묻는 동안 멈출 수도 있다.
// 그럴 때 서버까지 멈추지 않게, 그리고 기다리다 끝낼 수 있게 여기서 한다.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, rmSync, statSync, statfsSync, utimesSync, writeFileSync, writeSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';

export const DISK_FLAG = '--pocket-disk-task';
const NAME = /^pocket-\d{4}-\d{2}-\d{2}\.db$/, LEFTOVER = /^pocket-making-\d+\.tmp$/;
const told = (msg) => Object.assign(new Error(msg), { told: true });
const GONE = '다른 디스크의 백업 폴더를 찾을 수 없습니다. 디스크가 연결되어 있는지 확인해 주세요.';
// 사용자가 알아야 하는 이유는 풀어서 알리고, 그 밖의 오류는 서버 기록에만 남긴다.
function explain(e, platform = process.platform) {
  const mac = platform === 'darwin';
  if (e.told) return e;
  if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return told(GONE);
  if (e.code === 'EROFS') return told('읽기 전용 디스크라 쓸 수 없습니다.' + (mac ? ' 윈도우용(NTFS) 디스크는 맥에서 읽기만 됩니다.' : ''));
  if (e.code === 'EACCES' || e.code === 'EPERM') return told('그 폴더에 쓸 수 없습니다.' + (mac ? ' 맥이 접근 허용을 물었다면 허용한 뒤 다시 해 주세요.' : ''));
  if (e.code === 'ENOSPC') return told('다른 디스크에 저장 공간이 모자랍니다.');
  return e;
}
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// 윈도우와 맥은 대소문자만 다른 이름을 같은 폴더로 본다.
const fold = (p) => (process.platform === 'linux' ? p : p.toLowerCase());
// 링크를 풀어 낸 실제 위치. 아직 없는 폴더는 있는 데까지만 풀고 나머지를 붙인다.
function real(p) {
  const rest = [];
  for (p = resolve(p); ;) {
    try { return join(realpathSync(p), ...rest); } catch { const up = dirname(p); if (up === p) return join(p, ...rest); rest.unshift(basename(p)); p = up; }
  }
}
const inside = (child, parent) => { const c = fold(real(child)), p = fold(real(parent)); return c === p || c.startsWith(p.endsWith(sep) ? p : p + sep); };

function list(dir) {
  const out = [];
  for (const name of readdirSync(dir).filter((n) => NAME.test(n)).sort()) {
    try { const s = statSync(join(dir, name)); if (s.isFile()) out.push({ name, size: s.size, at: Math.round(s.mtimeMs) }); } catch { /* 그사이 사라진 파일 */ }
  }
  return out;
}
function hashOf(file) {
  const h = createHash('sha256'), buf = Buffer.allocUnsafe(1 << 20), fd = openSync(file, 'r');
  try { for (let n; (n = readSync(fd, buf, 0, buf.length, null)) > 0;) h.update(buf.subarray(0, n)); } finally { closeSync(fd); }
  return h.digest('hex');
}
// 내용만 옮긴다(파일에 붙은 다른 정보는 옮기지 않는다). 다 쓴 뒤 다시 읽어서 보낸 것과 같은지 확인한다.
function copyChecked(from, to) {
  const h = createHash('sha256'), buf = Buffer.allocUnsafe(1 << 20), a = openSync(from, 'r');
  try {
    const b = openSync(to, 'wx', 0o600);
    try {
      for (let n; (n = readSync(a, buf, 0, buf.length, null)) > 0;) { h.update(buf.subarray(0, n)); for (let off = 0; off < n;) off += writeSync(b, buf, off, n - off); }
      try { fsyncSync(b); } catch { /* 지원하지 않는 디스크 */ }
    } finally { closeSync(b); }
  } finally { closeSync(a); }
  if (hashOf(to) !== h.digest('hex')) throw told('다른 디스크에 쓴 복사본이 원본과 달라 버렸습니다. 디스크를 확인해 주세요.');
}
// 윈도우에서는 백신이 방금 만든 파일을 잠깐 잡고 있을 수 있어 몇 번 다시 해 본다.
function move(from, to) {
  for (let i = 0; ; i++) { try { return renameSync(from, to); } catch (e) { if (i >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e; pause(500); } }
}

// from(기본 백업 폴더)의 복사본들을 to에도 있게 한다. to는 여기서 만들지 않는다:
// 디스크가 빠져 있을 때 같은 이름의 폴더를 엉뚱한 디스크에 만들어 놓고 잘 된 줄 알면 안 된다.
// to의 예전 복사본은 from에 없어도 지우지 않고, to 안에서 최근 keep개만 남긴다(기본 폴더를 잃었을 때 남아 있어야 한다).
export function mirror({ from, to, keep, force = [] }) {
  let st; try { st = statSync(to); } catch { throw told(GONE); }
  if (!st.isDirectory()) throw told(GONE);
  for (const n of readdirSync(to)) if (LEFTOVER.test(n)) rmSync(join(to, n), { force: true });
  const have = new Map(list(to).map((f) => [f.name, f])), sent = [];
  for (const f of list(from).slice(-keep)) {
    const there = have.get(f.name);
    // 크기와 만든 시각이 같으면 같은 것으로 본다. 방금 새로 만든 것(force)은 그래도 다시 보낸다.
    if (there && !force.includes(f.name) && there.size === f.size && Math.abs(there.at - f.at) < 2500) continue;
    if (!there && [...have.keys()].filter((n) => n > f.name).length >= keep) continue; // 보내도 곧 지워질 만큼 오래된 것
    const room = statfsSync(to);
    if (room.bavail * room.bsize < f.size + 50e6) throw told('다른 디스크에 저장 공간이 모자라 복사하지 못했습니다.');
    const tmp = join(to, `pocket-making-${process.pid}.tmp`);
    try { copyChecked(join(from, f.name), tmp); move(tmp, join(to, f.name)); } finally { rmSync(tmp, { force: true }); }
    try { const t = new Date(f.at); utimesSync(join(to, f.name), t, t); } catch { /* 시각을 못 맞추면 다음에 한 번 더 보낼 뿐이다 */ }
    sent.push(f.name);
  }
  const all = list(to);
  for (const old of all.slice(0, -keep)) rmSync(join(to, old.name), { force: true });
  const kept = all.slice(-keep);
  return { sent, count: kept.length, last: kept.at(-1) ?? null, size: kept.reduce((sum, f) => sum + f.size, 0) };
}

// 폴더를 정할 때 한 번: 만들고, 써지는지 보고, 대화와 같은 디스크인지 알려 준다.
export function prepare({ to, from, db, forbid = [], platform = process.platform }) {
  if (inside(to, from)) throw told('기본 백업 폴더와 같은 곳입니다. 다른 폴더를 골라 주세요.');
  if (forbid.some((f) => inside(to, f))) throw told('포켓LLM 프로그램 폴더 안에는 둘 수 없습니다. 다른 폴더를 골라 주세요.');
  // 맥에서 빠져 있는 디스크의 이름을 적으면 /Volumes 아래에 폴더를 만들려다 거절당한다. 이유를 바로 알린다.
  const volume = platform === 'darwin' && /^\/Volumes\/[^/]+/.exec(to)?.[0];
  if (volume) { try { statSync(volume); } catch { throw told('그 디스크를 찾을 수 없습니다. 연결되어 있는지 확인해 주세요.'); } }
  try {
    mkdirSync(to, { recursive: true, mode: 0o700 });
    if (!statSync(to).isDirectory()) throw told('폴더가 아닙니다. 폴더 위치를 적어 주세요.');
    const probe = join(to, `pocket-making-${process.pid}.tmp`);
    try { writeFileSync(probe, 'x', { flag: 'wx', mode: 0o600 }); } finally { rmSync(probe, { force: true }); }
  } catch (e) {
    if (e.code === 'EEXIST' || e.code === 'ENOTDIR') throw told('폴더가 아닙니다. 폴더 위치를 적어 주세요.');
    throw explain(e.code === 'ENOENT' ? told('그 위치를 찾을 수 없습니다. 디스크가 연결되어 있는지, 위치를 맞게 적었는지 확인해 주세요.') : e, platform);
  }
  let sameDisk = false; try { sameDisk = statSync(db).dev === statSync(to).dev; } catch { /* 모르면 다른 디스크로 본다 */ }
  const room = statfsSync(to);
  return { to, sameDisk, free: room.bavail * room.bsize };
}

// 맥의 mount, 리눅스의 /proc/mounts에서 읽기 전용이거나 숨겨 둔 디스크를 찾는다.
export function parseMounts(text, platform) {
  const out = new Map();
  for (const line of text.split('\n')) {
    if (platform === 'darwin') { const m = /^.+? on (\/.*) \(([^()]*)\)$/.exec(line); if (m) { const flags = m[2].split(', '); out.set(m[1], { readOnly: flags.includes('read-only'), hidden: flags.includes('nobrowse') }); } }
    else { const p = line.split(' '); if (p.length >= 4) out.set(p[1].replace(/\\040/g, ' '), { readOnly: p[3].split(',').includes('ro'), hidden: false }); }
  }
  return out;
}
function mounts(platform) {
  try {
    if (platform === 'darwin') return parseMounts(execFileSync('/sbin/mount', { encoding: 'utf8', timeout: 2000 }), platform);
    if (platform === 'linux') return parseMounts(readFileSync('/proc/mounts', 'utf8'), platform);
  } catch { /* 모르면 그냥 보여 준다. 고를 때 써지는지 다시 확인한다 */ }
  return new Map();
}
// 운영체제마다 디스크가 보이는 자리.
export function roots(platform, user) {
  const names = (base) => { try { return readdirSync(base).filter((n) => !n.startsWith('.')).map((n) => ({ label: n, root: join(base, n) })); } catch { return []; } };
  if (platform === 'darwin') return names('/Volumes').filter((r) => { try { return !lstatSync(r.root).isSymbolicLink(); } catch { return false; } }); // 시동 디스크는 /로 가는 링크다
  if (platform === 'win32') return [...'CDEFGHIJKLMNOPQRSTUVWXYZ'].map((l) => ({ label: `${l}: 드라이브`, root: `${l}:\\` }));
  return [`/media/${user}`, `/run/media/${user}`, '/media', '/mnt'].flatMap(names);
}
// 백업을 한 벌 더 둘 만한 곳: 대화가 있는 디스크와 다른 디스크들. 찾는 대로 found로 알린다(중간에 멈춰도 찾은 것은 쓸 수 있게).
// 여기서는 조회만 한다(폴더를 만들거나 쓰지 않는다).
export function places({ db, home, name, user = '', platform = process.platform, list: candidates = roots(platform, user), mounted = mounts(platform) }, found) {
  const seen = new Set(); try { seen.add(statSync(db).dev); } catch { /* 대화 폴더를 못 보면 모두 다른 디스크로 본다 */ }
  const offer = (kind, label, root) => {
    let st, room; try { st = statSync(root); room = statfsSync(root); } catch { return; }
    if (!st.isDirectory() || seen.has(st.dev)) return;
    seen.add(st.dev);
    const info = mounted.get(root) ?? {}, free = room.bavail * room.bsize, total = room.blocks * room.bsize;
    if (info.hidden || (info.readOnly ? total < 4e9 : free < 100e6)) return; // 복구용 디스크, 설치용 디스크 이미지, 꽉 찬 디스크
    found({ kind, label, path: join(root, name), free, readOnly: !!info.readOnly });
  };
  offer('home', '', home);
  for (const r of candidates) offer('disk', r.label, r.root);
}

if (process.argv[2] === DISK_FLAG && process.send) {
  process.once('message', (task) => {
    const reply = (m) => process.send(m, () => process.exit(0));
    try {
      if (task.task === 'places') { places(task, (place) => process.send({ place })); reply({ result: true }); }
      else reply({ result: task.task === 'mirror' ? mirror(task) : prepare(task) });
    } catch (e) { const x = explain(e); reply({ error: String(x.message), told: !!x.told }); }
  });
}
