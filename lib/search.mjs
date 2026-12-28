// 키가 필요 없는 웹 검색. DuckDuckGo 결과를 읽고 상위 페이지의 본문을 함께 가져온다.
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import os from 'node:os';
import zlib from 'node:zlib';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';

const blocked = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) blocked.addSubnet(a, p, 'ipv4');

// 이 맥이 직접 붙어 있는 네트워크(같은 공유기 아래의 기기들)인지 본다. IPv6에서는 집 안 기기도 전역 주소를 쓰므로 주소 범위만으로는 가릴 수 없다.
function onLink(ip) {
  const v6 = net.isIPv6(ip), near = new net.BlockList();
  for (const list of Object.values(os.networkInterfaces())) for (const a of list ?? []) {
    const [addr, bits] = (a.cidr ?? '').split('/');
    if (a.internal || !bits || +bits < (net.isIPv6(addr) ? 32 : 8)) continue; // 너무 넓은 범위는 잘못된 설정으로 보고 넘어간다
    try { near.addSubnet(addr, +bits, net.isIPv6(addr) ? 'ipv6' : 'ipv4'); } catch { /* 모르는 형식 */ }
  }
  return near.check(ip, v6 ? 'ipv6' : 'ipv4');
}
export function isPublicAddress(ip) {
  if (net.isIPv4(ip)) return !blocked.check(ip, 'ipv4') && !onLink(ip);
  // IPv6은 전역 유니캐스트(2000::/3)만 허용한다. ::1, fc00::/7, fe80::/10, ::ffff:x 는 모두 제외된다.
  // 6to4(2002::/16)는 안에 사설 IPv4를 담을 수 있어 함께 막는다.
  if (net.isIPv6(ip)) return /^[23][0-9a-f]{3}:/i.test(ip) && !/^2002:/i.test(ip) && !onLink(ip);
  return false;
}

// 검색 결과 링크가 집 안 기기나 이 맥의 다른 서버를 가리키지 못하도록, 실제 접속하는 주소를 검사한다.
function publicLookup(host, opts, cb) {
  dns.lookup(host, { ...opts, all: true }, (err, addrs) => {
    if (err) return cb(err);
    const ok = addrs.filter((a) => isPublicAddress(a.address));
    if (!ok.length) return cb(new Error('사설 주소는 열지 않습니다'));
    if (opts.all) cb(null, ok); else cb(null, ok[0].address, ok[0].family);
  });
}

export function fetchPublic(url, { signal, maxBytes = 1_500_000, redirects = 4, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return reject(new Error('지원하지 않는 주소'));
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && !isPublicAddress(host)) return reject(new Error('사설 주소는 열지 않습니다'));
    const req = (u.protocol === 'https:' ? https : http).get(u, {
      signal, lookup: publicLookup,
      headers: { 'user-agent': UA, accept: 'text/html,*/*;q=0.5', 'accept-language': 'ko,en;q=0.7', 'accept-encoding': 'gzip, br', ...headers },
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (!redirects) return reject(Object.assign(new Error('리디렉션이 너무 많음'), { redirect: true }));
        let next;
        try { next = new URL(res.headers.location, u).href; } catch (e) { return reject(e); }
        return resolve(fetchPublic(next, { signal, maxBytes, redirects: redirects - 1, headers }));
      }
      readBody(res, maxBytes, () => req.destroy()).then(resolve, reject);
    });
    req.on('error', reject);
  });
}

// 응답 본문을 한도(maxBytes)까지만 읽는다. 압축(gzip, br)은 풀어서 읽는다. 한도를 넘으면 거기서 끊고 그때까지의 것만 돌려준다.
// stop: 연결을 끊는 함수.
export function readBody(res, maxBytes, stop = () => {}) {
  return new Promise((resolve, reject) => {
    const enc = res.headers['content-encoding'];
    const body = enc === 'gzip' ? res.pipe(zlib.createGunzip()) : enc === 'br' ? res.pipe(zlib.createBrotliDecompress()) : res;
    const chunks = []; let size = 0, done = false;
    // 한 번만 끝낸다. 한도를 넘은 뒤에도 압축 푸는 흐름이 계속 돌면, 몇 바이트짜리 압축 폭탄이 메모리를 GB 단위로 쓰게 된다.
    const finish = () => {
      if (done) return;
      done = true;
      const buf = Buffer.concat(chunks, Math.min(size, maxBytes));
      chunks.length = 0;
      const type = res.headers['content-type'] ?? '';
      const cs = (/charset=["']?([\w-]+)/i.exec(type) ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(buf.subarray(0, 3000).toString('latin1')))?.[1];
      let text;
      try { text = new TextDecoder(cs || 'utf-8').decode(buf); } catch { text = buf.toString('utf8'); }
      resolve({ status: res.statusCode, type, text });
    };
    body.on('data', (c) => {
      if (done) return;
      chunks.push(c); size += c.length;
      if (size > maxBytes) { finish(); body.destroy(); res.destroy(); stop(); }
    });
    body.on('end', finish);
    body.on('error', reject); res.on('error', reject);
  });
}

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·', hellip: '…', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”' };
export const decodeEntities = (s) => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (m, h, d, n) => {
  if (n) return NAMED[n.toLowerCase()] ?? m;
  const cp = parseInt(h ?? d, h ? 16 : 10);
  return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
});

// 아래 함수들은 남이 만든 글(웹 페이지, 올린 파일)을 다루므로, 어떤 글이 와도 걸리는 시간이 길이에 비례해야 한다.
// 예전에는 정규식으로 "<!--…-->" 같은 구간을 찾았는데, 여는 표시만 많고 닫는 표시가 없는 글에서는 시간이 길이의 제곱으로 늘어
// 1.5MB짜리 페이지 하나가 서버 전체를 몇 분씩 멈출 수 있었다.

// open으로 시작해 close로 끝나는 구간을 모두 빈칸으로 바꾼다. 닫히지 않은 구간은 끝까지 버린다.
export function dropSpans(s, open, close) {
  let out = '', i = 0;
  for (;;) {
    const a = s.indexOf(open, i);
    if (a < 0) return out + s.slice(i);
    out += s.slice(i, a) + ' ';
    const b = s.indexOf(close, a + open.length);
    if (b < 0) return out;
    i = b + close.length;
  }
}
// 본문이 아닌 요소(<script>…</script> 등)를 통째로 지운다. 닫는 태그가 없는 것은 그대로 둔다(여는 태그는 뒤에서 지워진다).
function dropElements(html) {
  const open = /<(script|style|noscript|svg|nav|header|footer|aside|form|template)\b/gi;
  const closes = new Map(); // 이름별로 마지막에 찾은 닫는 태그의 위치. 같은 구간을 두 번 훑지 않으려고 기억한다.
  let out = '', i = 0;
  for (let m; (m = open.exec(html));) {
    const name = m[1].toLowerCase();
    let c = closes.get(name);
    if (!c || (c.end >= 0 && c.start < m.index)) {
      const re = new RegExp(`</${name}\\s*>`, 'gi');
      re.lastIndex = m.index;
      const found = re.exec(html);
      closes.set(name, c = found ? { start: found.index, end: re.lastIndex } : { start: -1, end: -1 });
    }
    if (c.end < 0) continue;
    out += html.slice(i, m.index) + ' ';
    i = open.lastIndex = c.end;
  }
  return out + html.slice(i);
}
export const htmlToText = (html) => decodeEntities(dropElements(dropSpans(html, '<!--', '-->'))
  .replace(/<\/(p|div|li|h\d|tr|section|article)>|<br\s*\/?>/gi, '\n')
  .replace(/<[^<>]+>/g, ' '))
  .replace(/[^\S\n]+/g, ' ').replace(/ ?\n[ \n]*/g, '\n').trim();

export function parseResults(html) {
  const out = [];
  for (const block of html.split(/class="result results_links/).slice(1)) {
    if (/result--ad/.test(block.slice(0, 200))) continue;
    const a = /class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(block);
    if (!a) continue;
    let href = decodeEntities(a[1]);
    if (href.startsWith('//')) href = 'https:' + href;
    let u;
    try { u = new URL(href); } catch { continue; }
    if (u.hostname.endsWith('duckduckgo.com')) {
      const real = u.searchParams.get('uddg');
      if (!real || /duckduckgo\.com\/y\.js/.test(real) || !URL.canParse(real)) continue;
      u = new URL(real);
    }
    if (!/^https?:$/.test(u.protocol)) continue;
    const sn = /class="result__snippet"[^>]*>([\s\S]*?)<\/a>/.exec(block);
    out.push({ title: htmlToText(a[2]), url: u.href, snippet: sn ? htmlToText(sn[1]) : '' });
  }
  return out;
}

// DuckDuckGo는 "!이름"이 든 검색어를 다른 사이트로 넘겨 버린다(예: "!w 서울"은 위키백과로). 검색어는 모델이 정하고,
// 모델은 읽은 파일이나 페이지에 적힌 말에 넘어갈 수 있으므로, 낱말 앞의 !와 \를 떼고 넘겨주는 응답도 따라가지 않는다.
export const cleanQuery = (q) => String(q).split(/\s+/).map((w) => w.replace(/^[!\\]+/, '')).filter(Boolean).join(' ');

export async function webSearch(query, { signal, count = 5, pages = 3, pageChars = 1800 } = {}) {
  const limit = (ms) => AbortSignal.any([AbortSignal.timeout(ms), ...(signal ? [signal] : [])]);
  const q = cleanQuery(query);
  if (!q) return [];
  let res;
  try { res = await fetchPublic('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(q), { signal: limit(12000), redirects: 0 }); }
  catch (e) { if (e.redirect) return []; throw e; }
  const results = parseResults(res.text).slice(0, count);
  if (!results.length) {
    if (/anomaly|challenge-form/i.test(res.text) || res.status !== 200) throw new Error('검색 서비스가 잠시 요청을 제한했습니다. 조금 뒤에 다시 시도하세요.');
    return [];
  }
  await Promise.all(results.slice(0, pages).map(async (r) => {
    try {
      const p = await fetchPublic(r.url, { signal: limit(6000) });
      if (p.status === 200 && /html|text\/plain/.test(p.type)) r.text = htmlToText(p.text).slice(0, pageChars);
    } catch { /* 본문을 못 읽으면 요약만 쓴다 */ }
  }));
  signal?.throwIfAborted();
  return results;
}
