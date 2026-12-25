// 설치 파일 만들기: 맥용 dmg(Apple Silicon)와 윈도우용 exe(x64).
//   node scripts/release.mjs [mac] [win] [--out 폴더]
// 필요한 것: Apple Silicon 맥, Xcode 명령줄 도구, go. 윈도우용에는 dotnet, makensis도 필요하다(brew install go dotnet makensis).
// Apple 개발자 인증서가 있으면 환경 변수로 준다. 그러면 받은 사람이 경고 없이 바로 열 수 있다.
//   SIGN_ID="Developer ID Application: …"  NOTARY_PROFILE=<xcrun notarytool store-credentials로 저장한 이름>
// 확장 속성이 붙는 exFAT 같은 드라이브에서는 서명이 깨지므로 내장 디스크에서 돌린다.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, cpSync, copyFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { download } from '../lib/setup.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const args = process.argv.slice(2);
const at = args.indexOf('--out');
const OUT = resolve(at >= 0 ? args.splice(at, 2)[1] : join(ROOT, 'build'));
const targets = args.length ? args : ['mac', 'win'];
const CACHE = join(OUT, 'cache'), WORK = join(OUT, 'work');

// 함께 넣는 Node. 버전을 올릴 때는 nodejs.org/dist/<버전>/SHASUMS256.txt의 해시도 함께 바꾼다.
const NODE = { version: 'v26.15.1',
  mac: { file: 'node-v26.15.1-darwin-arm64.tar.gz', sha256: '61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515', bin: 'bin/node' },
  win: { file: 'node-v26.15.1-win-x64.zip', sha256: 'd2547f11d5f9b9d227c73ae32ce7c47ea9acfdf1fe77421268909c5e0c37de1e', bin: 'node.exe' } };

const pexec = promisify(execFile);
const run = async (cmd, a, opt = {}) => { try { return (await pexec(cmd, a, { maxBuffer: 1 << 26, ...opt })).stdout; } catch (e) { throw new Error(`${cmd} ${a.join(' ')}\n${e.stdout ?? ''}${e.stderr ?? e.message}`); } };
const fresh = (d) => { rmSync(d, { recursive: true, force: true }); mkdirSync(d, { recursive: true }); return d; };
const step = (t) => console.log(`${new Date().toLocaleTimeString('ko-KR', { hour12: false })} ${t}`);

async function node(kind) {
  const n = NODE[kind], file = join(CACHE, n.file), dir = join(CACHE, n.file.replace(/\.(tar\.gz|zip)$/, ''));
  if (!existsSync(join(dir, n.bin))) {
    await download(`https://nodejs.org/dist/${NODE.version}/${n.file}`, file, { sha256: n.sha256 });
    await run('/usr/bin/tar', ['-xf', file, '-C', CACHE, `${basename(dir)}/${n.bin}`, `${basename(dir)}/LICENSE`]);
  }
  return { bin: join(dir, n.bin), license: join(dir, 'LICENSE') };
}
const link = (kind, out) => run('go', ['build', '-trimpath', '-ldflags', `-s -w${kind === 'win' ? ' -H windowsgui' : ''}`, '-o', out, '.'],
  { cwd: join(ROOT, 'link'), env: { ...process.env, CGO_ENABLED: '0', GOOS: kind === 'win' ? 'windows' : 'darwin', GOARCH: kind === 'win' ? 'amd64' : 'arm64' } });

// 서버가 실행될 때 쓰는 파일만 담는다. node_modules 전체는 80MB인데 필요한 것은 15MB쯤이다.
const PACKAGES = {
  marked: ['lib/marked.umd.js'], dompurify: ['dist/purify.min.js'], '@highlightjs/cdn-assets': ['highlight.min.js'], 'qrcode-generator': ['dist/qrcode.js'],
  katex: ['dist/katex.min.js', 'dist/katex.min.css', 'dist/fonts'], fflate: ['esm/index.mjs', 'lib/node.cjs', 'lib/node-worker.cjs'],
  'pdfjs-dist': ['legacy/build/pdf.mjs', 'legacy/build/pdf.worker.mjs', 'cmaps', 'standard_fonts'],
};
function copyApp(dest) {
  const want = Object.keys(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).dependencies);
  const missing = want.filter((d) => !PACKAGES[d]);
  if (missing.length) throw new Error(`scripts/release.mjs의 PACKAGES에 없는 라이브러리: ${missing}`);
  const clean = (src) => !basename(src).startsWith('._') && basename(src) !== '.DS_Store' && !/\.(ttf|woff|map)$/.test(src);
  for (const f of ['server.mjs', 'package.json', 'LICENSE', 'lib', 'public']) cpSync(join(ROOT, f), join(dest, f), { recursive: true, filter: clean });
  for (const [name, files] of Object.entries(PACKAGES)) for (const f of ['package.json', ...files]) {
    const to = join(dest, 'node_modules', name, f); mkdirSync(dirname(to), { recursive: true });
    cpSync(join(ROOT, 'node_modules', name, f), to, { recursive: true, filter: (s) => name === 'pdfjs-dist' ? !basename(s).startsWith('._') : clean(s) });
  }
}
// 함께 배포하는 프로그램들의 라이선스를 한 파일로 모은다.
async function licenses(dest, nodeLicense, kind) {
  const parts = [], add = (name, file) => parts.push(`${'='.repeat(78)}\n${name}\n${'='.repeat(78)}\n${readFileSync(file, 'utf8').trim()}\n`);
  const find = (dir) => existsSync(dir) ? readdirSync(dir).filter((f) => /^(licen[sc]e|copying|notice|patents)/i.test(f)).map((f) => join(dir, f)).filter((f) => statSync(f).isFile()) : [];
  add(`Node.js ${NODE.version}`, nodeLicense);
  for (const name of Object.keys(PACKAGES)) {
    const dir = join(ROOT, 'node_modules', name), v = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')), files = find(dir);
    if (files.length) files.forEach((f) => add(`${name} ${v.version}`, f)); else parts.push(`${'='.repeat(78)}\n${name} ${v.version}\n${'='.repeat(78)}\n${v.license} license. ${v.homepage ?? ''}\n`);
  }
  const mods = await run('go', ['list', '-deps', '-f', '{{with .Module}}{{if not .Main}}{{.Path}} {{.Version}}\t{{.Dir}}{{end}}{{end}}', '.'], { cwd: join(ROOT, 'link'), env: { ...process.env, CGO_ENABLED: '0', GOOS: kind === 'win' ? 'windows' : 'darwin', GOARCH: kind === 'win' ? 'amd64' : 'arm64' } });
  const none = [];
  for (const line of new Set(mods.trim().split('\n').filter(Boolean))) { const [name, dir] = line.split('\t'), files = find(dir); if (!files.length) none.push(name); files.forEach((f) => add(name, f)); }
  const goroot = (await run('go', ['env', 'GOROOT'])).trim();
  add('Go', [goroot, dirname(goroot)].map((d) => join(d, 'LICENSE')).find((f) => existsSync(f))); // Homebrew는 한 칸 위에 둔다
  if (none.length) throw new Error(`라이선스 파일을 찾지 못한 Go 모듈: ${none.join(', ')}`);
  writeFileSync(dest, `포켓LLM에 함께 들어 있는 프로그램과 라이선스\n\n${parts.join('\n')}`);
}

async function mac() {
  const app = join(fresh(join(WORK, 'mac')), '포켓LLM.app'), c = join(app, 'Contents'), bin = join(c, 'MacOS'), res = join(c, 'Resources');
  mkdirSync(bin, { recursive: true }); mkdirSync(res, { recursive: true });
  const n = await node('mac');
  copyFileSync(n.bin, join(bin, 'pocket-node')); chmodSync(join(bin, 'pocket-node'), 0o755);
  await Promise.all([
    link('mac', join(bin, 'pocket-link')),
    run('swiftc', ['-O', '-target', 'arm64-apple-macos14.0', '-o', join(bin, 'PocketLLM'), join(ROOT, 'desktop/mac/main.swift')]),
    licenses(join(res, 'THIRD_PARTY_LICENSES.txt'), n.license, 'mac'),
  ]);
  copyApp(join(res, 'app'));
  copyFileSync(join(ROOT, 'desktop/icon.icns'), join(res, 'icon.icns'));
  writeFileSync(join(c, 'Info.plist'), readFileSync(join(ROOT, 'desktop/mac/Info.plist'), 'utf8').replaceAll('@VERSION@', version));
  // 서명: 안쪽부터 바깥으로. 인증서가 없으면 임시 서명(-)만 한다(서명이 전혀 없으면 Apple Silicon에서 실행되지 않는다).
  const id = process.env.SIGN_ID ?? '-', hard = id === '-' ? [] : ['--options', 'runtime', '--timestamp'];
  const sign = (f, ...more) => run('codesign', ['--force', '--sign', id, ...hard, ...more, f]);
  await run('xattr', ['-cr', app]);
  await sign(join(bin, 'pocket-node'), ...(hard.length ? ['--entitlements', join(ROOT, 'desktop/mac/node.entitlements')] : []));
  await sign(join(bin, 'pocket-link')); await sign(app);
  await run('codesign', ['--verify', '--deep', '--strict', app]);
  const stage = fresh(join(WORK, 'dmg')), dmg = join(OUT, 'PocketLLM-mac.dmg');
  await run('ditto', [app, join(stage, '포켓LLM.app')]);
  symlinkSync('/Applications', join(stage, 'Applications'));
  if (id === '-') copyFileSync(join(ROOT, 'desktop/mac/처음 열 때.txt'), join(stage, '처음 열 때.txt'));
  rmSync(dmg, { force: true });
  await run('hdiutil', ['create', '-volname', '포켓LLM', '-srcfolder', stage, '-fs', 'HFS+', '-format', 'ULMO', '-ov', dmg]);
  if (id !== '-') {
    await sign(dmg);
    if (process.env.NOTARY_PROFILE) { step('Apple 공증을 기다립니다'); await run('xcrun', ['notarytool', 'submit', dmg, '--keychain-profile', process.env.NOTARY_PROFILE, '--wait']); await run('xcrun', ['stapler', 'staple', dmg]); }
  } else step('주의: 개발자 인증서 없이 만들었습니다. 받은 사람이 처음 열 때 시스템 설정에서 허용해야 합니다.');
  return dmg;
}

async function win() {
  const dir = fresh(join(WORK, 'win')), n = await node('win'), exe = join(OUT, 'PocketLLM-Setup.exe'), net = join(WORK, 'win-launcher');
  copyFileSync(n.bin, join(dir, 'pocket-node.exe'));
  await Promise.all([
    link('win', join(dir, 'pocket-link.exe')),
    run('dotnet', ['build', join(ROOT, 'desktop/windows/PocketLLM.csproj'), '-c', 'Release', '-o', join(net, 'out'), `-p:BaseIntermediateOutputPath=${join(net, 'obj') + sep}`, '-nologo', '-v', 'q'], { env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' } }),
    licenses(join(dir, 'THIRD_PARTY_LICENSES.txt'), n.license, 'win'),
  ]);
  copyFileSync(join(net, 'out', 'PocketLLM.exe'), join(dir, 'PocketLLM.exe'));
  copyApp(join(dir, 'app'));
  rmSync(exe, { force: true });
  await run('makensis', ['-V2', '-INPUTCHARSET', 'UTF8', `-DVERSION=${version}`, `-DSRC=${dir}`, `-DICON=${join(ROOT, 'desktop/icon.ico')}`, `-DOUT=${exe}`, join(ROOT, 'desktop/windows/installer.nsi')]);
  return exe;
}

mkdirSync(CACHE, { recursive: true });
const made = await Promise.all(targets.map(async (t) => { step(`${t} 만들기`); const f = await { mac, win }[t](); step(`${t} 끝: ${f}`); return f; }));
const sums = [];
for (const f of made) { const h = createHash('sha256'); for await (const c of createReadStream(f)) h.update(c); sums.push(`${h.digest('hex')}  ${basename(f)}`); console.log(sums.at(-1), (statSync(f).size / 1e6).toFixed(1) + 'MB'); }
writeFileSync(join(OUT, 'SHA256SUMS.txt'), sums.join('\n') + '\n');
