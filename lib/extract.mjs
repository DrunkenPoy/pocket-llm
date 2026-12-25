// 첨부 파일에서 글자를 꺼낸다. 사용자가 올린 임의의 파일을 다루므로 별도 스레드(extract-worker.mjs)에서 실행한다.
import { inflateRawSync } from 'node:zlib';
import { createRequire } from 'node:module';
import { dirname, sep } from 'node:path';
import { unzipSync } from 'fflate';
import CFB from 'cfb';
import { htmlToText } from './search.mjs';

// 사용자에게 그대로 보여 줄 수 있는 오류
export class FileError extends Error {}
const HARD_CAP = 5_000_000;       // 이보다 긴 문서는 더 읽지 않는다
const MAX_ENTRY = 80 * 2 ** 20, MAX_UNZIPPED = 200 * 2 ** 20;

const READABLE = 'PDF, 워드(docx), 파워포인트(pptx), 엑셀(xlsx), 한글(hwp, hwpx), 텍스트와 코드 파일';
const unsupported = (e) => `${e ? `.${e} 파일은` : '이 파일은'} 읽을 수 없는 형식입니다. 읽을 수 있는 것: ${READABLE}.`;
const extOf = (name) => /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? '';
const starts = (buf, bytes) => bytes.every((b, i) => buf[i] === b);
const tidy = (s) => s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufeff]/g, ' ').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();

/* ---------- 텍스트 ---------- */
// 윈도우 한글 인코딩(CP949). Node의 euc-kr은 완성형 2,350자만 알아서, 나머지 한글 8,822자("똠" 등)는 직접 푼다.
// 확장 영역은 완성형에 없는 한글을 유니코드 순서대로 빈 자리에 채운 것이다.
let cp949Table;
function cp949() {
  if (cp949Table) return cp949Table;
  const table = new Map(), euc = new TextDecoder('euc-kr', { fatal: true }), basic = new Set();
  for (let lead = 0xa1; lead <= 0xfd; lead++) for (let trail = 0xa1; trail <= 0xfe; trail++) {
    let ch; try { ch = euc.decode(Uint8Array.of(lead, trail)); } catch { continue; }
    if (ch.length !== 1) continue;
    table.set(lead << 8 | trail, ch);
    if (ch >= '가' && ch <= '힣') basic.add(ch);
  }
  let code = 0xac00;
  const next = () => { while (basic.has(String.fromCharCode(code))) code++; return String.fromCharCode(code++); };
  const trails = (max) => { const t = []; for (let b = 0x41; b <= max; b++) if (b <= 0x5a || (b >= 0x61 && b <= 0x7a) || b >= 0x81) t.push(b); return t; };
  for (let lead = 0x81; lead <= 0xc6 && code <= 0xd7a3; lead++) for (const trail of trails(lead <= 0xa0 ? 0xfe : 0xa0)) { if (code > 0xd7a3) break; const ch = next(); if (ch <= '힣') table.set(lead << 8 | trail, ch); }
  return cp949Table = table;
}
function decodeCp949(buf) {
  const table = cp949(); let out = '';
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    if (b < 0x80) { out += String.fromCharCode(b); continue; }
    const ch = i + 1 < buf.length ? table.get(b << 8 | buf[++i]) : undefined;
    if (ch === undefined) throw new FileError('글자 인코딩을 알 수 없어 읽을 수 없습니다.');
    out += ch;
  }
  return out;
}
export function decodeText(buf) {
  if (starts(buf, [0xef, 0xbb, 0xbf])) return new TextDecoder('utf-8').decode(buf.subarray(3));
  if (starts(buf, [0xff, 0xfe])) return new TextDecoder('utf-16le').decode(buf.subarray(2));
  if (starts(buf, [0xfe, 0xff])) return new TextDecoder('utf-16be').decode(buf.subarray(2));
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch {}
  return decodeCp949(buf);
}
const TEXT_KIND = { txt: '텍스트', md: '마크다운', csv: 'CSV', tsv: 'TSV', json: 'JSON', html: 'HTML', htm: 'HTML', log: '로그', ipynb: '노트북' };
function notebook(src) {
  try {
    const join = (v) => Array.isArray(v) ? v.join('') : String(v ?? '');
    return JSON.parse(src).cells.map((c) => c.cell_type === 'code' ? '```\n' + join(c.source) + '\n```' : join(c.source)).join('\n\n');
  } catch { return src; }
}
function textDoc(buf, e) {
  if (buf.subarray(0, 8000).includes(0) && !starts(buf, [0xff, 0xfe]) && !starts(buf, [0xfe, 0xff])) throw new FileError(unsupported(e));
  let text = decodeText(buf);
  if (e === 'html' || e === 'htm') text = htmlToText(text);
  else if (e === 'ipynb') text = notebook(text);
  return { kind: TEXT_KIND[e] ?? (e ? e.toUpperCase() : '텍스트'), detail: '', text };
}

/* ---------- PDF ---------- */
async function pdf(buf) {
  // pdf.js가 화면에 그릴 때만 쓰는 것들. 없으면 불러올 때마다 경고를 찍는다.
  for (const k of ['DOMMatrix', 'Path2D', 'ImageData']) globalThis[k] ??= class {};
  const { log, warn } = console;
  console.log = console.warn = () => {};
  let getDocument;
  try { ({ getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')); } finally { Object.assign(console, { log, warn }); }
  const base = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')) + sep;
  // cMap: 글꼴을 넣지 않은 옛 한글 PDF를 읽는 데 필요하다.
  const task = getDocument({ data: new Uint8Array(buf), cMapUrl: base + 'cmaps' + sep, cMapPacked: true, standardFontDataUrl: base + 'standard_fonts' + sep, verbosity: 0, isEvalSupported: false, useSystemFonts: false, disableFontFace: true });
  try {
    let doc;
    try { doc = await task.promise; } catch (e) {
      throw new FileError(e?.name === 'PasswordException' ? '암호가 걸린 PDF입니다. 암호를 풀고 올려 주세요.' : 'PDF를 열 수 없습니다. 파일이 손상되었을 수 있습니다.');
    }
    const pages = [];
    for (let n = 1, total = 0; n <= doc.numPages && total < HARD_CAP; n++) {
      const page = await doc.getPage(n);
      const { items } = await page.getTextContent();
      let s = '';
      for (const it of items) if (typeof it.str === 'string') s += it.str + (it.hasEOL ? '\n' : '');
      // 낱말 사이 빈칸이 제어 문자로 들어 있는 PDF가 있다(크롬으로 저장한 PDF 등).
      s = tidy(s.replace(/[\u0000-\u0008\u000b-\u001f]+/g, ' ').replace(/[ \t]{2,}/g, ' '));
      if (s) pages.push(doc.numPages > 1 ? `[${n}쪽]\n${s}` : s);
      total += s.length;
      page.cleanup();
    }
    return { kind: 'PDF', detail: `${doc.numPages}쪽`, text: pages.join('\n\n'), empty: '글자를 찾지 못했습니다. 스캔한 문서라면 사진으로 찍어 올려 보세요.' };
  } finally { await task.destroy().catch(() => {}); }
}

/* ---------- 오피스 문서(압축된 XML) ---------- */
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unesc = (s) => s.includes('&') ? s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, c) => {
  if (c[0] !== '#') return ENT[c] ?? m;
  try { return String.fromCodePoint(/^#x/i.test(c) ? parseInt(c.slice(2), 16) : +c.slice(1)); } catch { return ''; }
}) : s;
const attr = (tag, name) => { const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag); return m ? unesc(m[1]) : undefined; };
const relId = (tag) => /\s\w+:id="([^"]*)"/.exec(tag)?.[1];
const noPrefix = (xml) => xml.replace(/<(\/?)[\w.-]+:/g, '<$1');
const relMap = (xml = '', dir) => new Map([...xml.matchAll(/<Relationship\b[^>]*>/g)].map((m) => { const t = attr(m[0], 'Target') ?? ''; return [attr(m[0], 'Id'), t.startsWith('/') ? t.slice(1) : dir + t]; }));
const byNumber = (a, b) => (+/\d+/.exec(a.split('/').pop())?.[0] || 0) - (+/\d+/.exec(b.split('/').pop())?.[0] || 0);

// 표 하나를 글로 바꾼다: 한 행을 한 줄로 쓰고, 칸은 ' | '로 나눈다. 칸이 하나뿐인 표(글상자처럼 쓴 것)는 내용을 그대로 둔다.
function tableText(rows) {
  rows = rows.filter((r) => r.some(Boolean));
  if (rows.length === 1 && rows[0].length === 1) return rows[0][0] + '\n';
  return rows.map((r) => r.map((c) => c.replace(/\s*\n\s*/g, ' / ')).join(' | ') + '\n').join('');
}

// 문서 XML을 태그 순서대로 읽으며 글자만 모은다. 태그 이름은 접두사(w:, a:, hp:)를 떼고 본다.
function xmlText(xml, run) {
  const stack = [''];  // 글자를 받는 곳. 표의 칸에 들어갈 때마다 하나씩 쌓인다.
  const tables = [];   // 열려 있는 표(행 목록)
  let inText = 0, inRun = 0, skip = 0;
  const add = (s) => { stack[stack.length - 1] += s; };
  const re = /<(\/?)(?:[\w.-]+:)?([\w.-]+)[^>]*?(\/?)>|([^<]+)/g;
  for (let m; (m = re.exec(xml));) {
    if (m[4] !== undefined) { if (inText > 0 && !skip) add(unesc(m[4])); continue; }
    const close = m[1] === '/', tag = m[2], self = m[3] === '/';
    if (tag === 'Fallback') { if (!self) skip += close ? -1 : 1; continue; } // 같은 내용의 옛 방식 사본
    if (skip > 0) continue;
    if (tag === 't') { if (!self) inText += close ? -1 : 1; }
    else if (tag === run) { if (!self) inRun += close ? -1 : 1; }
    else if (tag === 'p') { if (close) add('\n'); }
    else if (tag === 'br' || tag === 'cr' || tag === 'lineBreak') { if (!close) add('\n'); }
    else if (tag === 'tab') { if (!close && inRun > 0) add('\t'); }
    else if (tag === 'fwSpace' || tag === 'nbSpace') { if (!close) add(' '); }
    else if (self) continue;
    else if (tag === 'tbl') { if (!close) tables.push([]); else { const rows = tables.pop(); if (rows) add(tableText(rows)); } }
    else if (tag === 'tr') { if (!close) tables.at(-1)?.push([]); }
    else if (tag === 'tc') {
      if (!close) stack.push('');
      else if (stack.length > 1) { const cell = stack.pop().trim(), row = tables.at(-1)?.at(-1); if (row) row.push(cell); else add(cell + '\n'); }
    }
  }
  return stack.join('\n');
}

function docx(f) {
  const parts = [xmlText(f['word/document.xml'], 'r')];
  for (const [path, title] of [['word/footnotes.xml', '각주'], ['word/endnotes.xml', '미주']]) {
    const t = f[path] ? tidy(xmlText(f[path], 'r')) : '';
    if (t) parts.push(`[${title}]\n${t}`);
  }
  return { kind: '워드', detail: '', text: parts.join('\n\n') };
}
function pptx(f) {
  const rels = relMap(f['ppt/_rels/presentation.xml.rels'], 'ppt/');
  let order = [...(f['ppt/presentation.xml'] ?? '').matchAll(/<(?:[\w.-]+:)?sldId\b[^>]*>/g)].map((m) => rels.get(relId(m[0]))).filter((p) => f[p]);
  if (!order.length) order = Object.keys(f).filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k)).sort(byNumber);
  return { kind: '파워포인트', detail: `슬라이드 ${order.length}장`, text: order.map((p, i) => `[슬라이드 ${i + 1}]\n${tidy(xmlText(f[p], 'r'))}`).join('\n\n') };
}
function hwpx(f) {
  const sections = Object.keys(f).filter((k) => /^Contents\/section\d+\.xml$/.test(k)).sort(byNumber);
  return { kind: '한글', detail: '', text: sections.map((p) => xmlText(f[p], 'run')).join('\n') };
}
function xlsx(f) {
  const strings = (s) => [...s.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => unesc(m[1])).join('');
  const shared = [...noPrefix(f['xl/sharedStrings.xml'] ?? '').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => strings(m[1]));
  // 날짜는 숫자로 저장되어 있다. 칸의 표시 형식을 보고 날짜로 바꾼다.
  const styles = noPrefix(f['xl/styles.xml'] ?? '');
  const custom = new Map([...styles.matchAll(/<numFmt\b[^>]*>/g)].map((m) => [attr(m[0], 'numFmtId'), attr(m[0], 'formatCode') ?? '']));
  const isDate = (id) => (id >= 14 && id <= 22) || (id >= 27 && id <= 36) || (id >= 45 && id <= 47) || (id >= 50 && id <= 58)
    || /[ymdhs]/i.test((custom.get(String(id)) ?? '').replace(/"[^"]*"|\[[^\]]*\]|\\./g, ''));
  const dateStyle = [...(/<cellXfs\b[\s\S]*?<\/cellXfs>/.exec(styles)?.[0] ?? '').matchAll(/<xf\b[^>]*>/g)].map((m) => isDate(+attr(m[0], 'numFmtId')));
  const book = noPrefix(f['xl/workbook.xml'] ?? '');
  const epoch = /<workbookPr\b[^>]*\sdate1904="(?:1|true)"/.test(book) ? 24107 : 25569;
  const date = (v) => {
    const d = new Date(Math.round((v - epoch) * 86400000));
    if (isNaN(d)) return String(v);
    const iso = d.toISOString();
    return v < 1 ? iso.slice(11, 19) : Number.isInteger(v) ? iso.slice(0, 10) : iso.slice(0, 16).replace('T', ' ');
  };
  const number = (v) => /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(v) ? String(+(+v).toPrecision(12)) : unesc(v);
  const column = (ref = '') => { let n = 0; for (const ch of ref) { if (ch < 'A' || ch > 'Z') break; n = n * 26 + ch.charCodeAt(0) - 64; } return n - 1; };

  const rels = relMap(f['xl/_rels/workbook.xml.rels'], 'xl/');
  // 통합 문서의 <sheet r:id="…">는 접두사를 떼기 전의 원본에서 찾는다.
  let sheets = [...(f['xl/workbook.xml'] ?? '').matchAll(/<(?:[\w.-]+:)?sheet\b[^>]*>/g)].map((m) => ({ name: attr(m[0], 'name') ?? '', path: rels.get(relId(m[0])) })).filter((s) => f[s.path]);
  if (!sheets.length) sheets = Object.keys(f).filter((k) => /^xl\/worksheets\/[^/]+\.xml$/.test(k)).sort(byNumber).map((path, i) => ({ name: `시트${i + 1}`, path }));
  const out = []; let total = 0;
  for (const s of sheets) {
    const lines = [];
    for (const r of noPrefix(f[s.path]).matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = []; let at = 0;
      for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const col = column(attr(c[1], 'r')); if (col >= 0) at = col;
        const type = attr(c[1], 't'), inner = c[2] ?? '', v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner)?.[1];
        const value = type === 'inlineStr' ? strings(inner) : v === undefined ? '' : type === 's' ? shared[+v] ?? '' : type === 'b' ? (v === '1' ? 'TRUE' : 'FALSE')
          : type === 'str' || type === 'e' ? unesc(v) : dateStyle[+attr(c[1], 's')] ? date(+v) : number(v);
        cells[at++] = value.replace(/\s*[\t\n]\s*/g, ' ');
      }
      const line = Array.from(cells, (x) => x ?? '').join('\t').trimEnd();
      if (line) { lines.push(line); total += line.length; }
      if (total > HARD_CAP) break;
    }
    out.push(`[시트: ${s.name}]\n${lines.join('\n')}`);
    if (total > HARD_CAP) break;
  }
  return { kind: '엑셀', detail: `시트 ${sheets.length}개`, text: out.join('\n\n') };
}

function zipDoc(buf, e) {
  const names = [];
  try { unzipSync(buf, { filter: (f) => { names.push(f.name); return false; } }); } catch { throw new FileError('파일을 열 수 없습니다. 손상되었을 수 있습니다.'); }
  const type = names.includes('word/document.xml') ? 'docx' : names.includes('ppt/presentation.xml') ? 'pptx' : names.includes('xl/workbook.xml') ? 'xlsx'
    : names.some((n) => /^Contents\/section\d+\.xml$/.test(n)) ? 'hwpx' : null;
  if (!type) throw new FileError(unsupported(e || 'zip'));
  const want = {
    docx: /^word\/(document|footnotes|endnotes)\.xml$/,
    pptx: /^ppt\/(presentation\.xml|_rels\/presentation\.xml\.rels|slides\/slide\d+\.xml)$/,
    xlsx: /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/[^/]+\.xml)$/,
    hwpx: /^Contents\/section\d+\.xml$/,
  }[type];
  let total = 0, raw;
  try {
    raw = unzipSync(buf, { filter: (f) => {
      if (!want.test(f.name)) return false;
      total += f.originalSize;
      if (f.originalSize > MAX_ENTRY || total > MAX_UNZIPPED) throw new FileError('문서가 너무 커서 읽을 수 없습니다.');
      return true;
    } });
  } catch (err) { throw err instanceof FileError ? err : new FileError('파일을 열 수 없습니다. 손상되었을 수 있습니다.'); }
  const dec = new TextDecoder();
  const files = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, dec.decode(v)]));
  return { docx, pptx, xlsx, hwpx }[type](files);
}

/* ---------- 한글(hwp)과 옛 오피스 형식 ---------- */
// 문단 글자 안의 제어 문자: 탭이나 표·그림 같은 개체는 8글자 자리를 차지한다.
function hwpChars(buf, from, to) {
  let s = '';
  for (let p = from; p + 2 <= to; p += 2) {
    const c = buf.readUInt16LE(p);
    if (c >= 32) s += String.fromCharCode(c);
    else if (c === 10) s += '\n';
    else if (c === 9) { s += '\t'; p += 14; }
    else if (c === 24) s += '-';
    else if (c === 30 || c === 31) s += ' ';
    else if (c !== 0 && c !== 13 && !(c >= 25 && c <= 29)) p += 14;
  }
  return s;
}
// 레코드를 차례로 읽는다. 표는 docx와 같은 모양으로 쓴다(tableText).
// 표 레코드(77) 뒤에 칸마다 목록 머리(72)가 오고, 그 안의 문단은 더 깊은 단계에 있다.
function hwpSection(buf) {
  let out = '';
  const tables = []; // 열려 있는 표: { level, rows: 행 번호 → 칸 목록, cell: 지금 글자를 받는 칸 }
  const emit = (s) => { const t = tables.at(-1); if (t?.cell) t.cell.push(s); else out += s + '\n'; };
  const closeTo = (level) => {
    while (tables.length && tables.at(-1).level >= level) {
      const t = tables.pop();
      const text = tableText([...t.rows].sort((a, b) => a[0] - b[0]).map(([, cells]) => cells.map((c) => c.join('\n').trim()))).trimEnd();
      if (text) emit(text);
    }
  };
  for (let p = 0; p + 4 <= buf.length;) {
    const head = buf.readUInt32LE(p); p += 4;
    const tag = head & 0x3ff, level = (head >>> 10) & 0x3ff;
    let size = head >>> 20;
    if (size === 0xfff) { if (p + 4 > buf.length) break; size = buf.readUInt32LE(p); p += 4; }
    const end = Math.min(p + size, buf.length);
    closeTo(level); // 표와 같거나 얕은 단계의 레코드가 나오면 그 표는 끝난 것이다
    if (tag === 77) tables.push({ level: level - 1, rows: new Map(), cell: null });
    else if (tag === 72 && tables.at(-1)?.level === level - 1) {
      const t = tables.at(-1);
      if (size < 34 || end - p < 12) t.cell = null; // 칸이 아니라 표 설명글
      else { const row = buf.readUInt16LE(p + 10); if (!t.rows.has(row)) t.rows.set(row, []); t.rows.get(row).push(t.cell = []); }
    } else if (tag === 67) emit(hwpChars(buf, p, end)); // 67: 문단의 글자
    p += size;
  }
  closeTo(0);
  return out;
}
function oleDoc(buf, e) {
  let cf;
  try { cf = CFB.read(buf, { type: 'buffer' }); } catch { throw new FileError('파일을 열 수 없습니다. 손상되었을 수 있습니다.'); }
  const stream = (path) => { const c = CFB.find(cf, path)?.content; return c && c.length ? Buffer.from(c) : null; };
  const head = stream('/FileHeader');
  if (head && head.subarray(0, 17).toString('latin1') === 'HWP Document File') {
    const flags = head.readUInt32LE(36);
    if (flags & 2) throw new FileError('암호가 걸린 한글 문서입니다. 암호를 풀고 올려 주세요.');
    if (flags & 4) throw new FileError('배포용으로 잠긴 한글 문서는 읽을 수 없습니다. PDF로 저장해서 올려 주세요.');
    const parts = [];
    for (let i = 0; ; i++) {
      const raw = stream(`/BodyText/Section${i}`);
      if (!raw) break;
      try { parts.push(hwpSection(flags & 1 ? inflateRawSync(raw) : raw)); } catch { throw new FileError('한글 문서를 읽을 수 없습니다. 손상되었을 수 있습니다.'); }
    }
    return { kind: '한글', detail: '', text: parts.join('\n') };
  }
  if (CFB.find(cf, '/EncryptedPackage')) throw new FileError('암호가 걸린 문서입니다. 암호를 풀고 올려 주세요.');
  throw new FileError(`옛 오피스 형식(.${e || 'doc'})은 읽을 수 없습니다. 새 형식(docx, xlsx, pptx)이나 PDF로 저장해서 올려 주세요.`);
}

/* ---------- 들어오는 곳 ---------- */
// cap: 저장해 둘 글자 수 한도. chars는 자르기 전의 전체 글자 수다.
export async function extractFile({ name, data }, cap = 400_000) {
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const e = extOf(name);
  if (!buf.length) throw new FileError('빈 파일입니다.');
  const r = buf.subarray(0, 1024).includes('%PDF-') ? await pdf(buf)
    : starts(buf, [0x50, 0x4b, 0x03, 0x04]) ? zipDoc(buf, e)
    : starts(buf, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) ? oleDoc(buf, e)
    : textDoc(buf, e);
  const text = tidy(r.text);
  if (!text) throw new FileError(r.empty ?? '읽을 글자가 없는 파일입니다.');
  return { kind: r.kind, detail: r.detail, text: text.slice(0, cap), chars: text.length };
}
