// 키가 필요 없는 웹 검색. DuckDuckGo 결과를 읽고 상위 페이지의 본문을 함께 가져온다.
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import zlib from 'node:zlib';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';

const blocked = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) blocked.addSubnet(a, p, 'ipv4');

export function isPublicAddress(ip) {
  if (net.isIPv4(ip)) return !blocked.check(ip, 'ipv4');
  // IPv6은 전역 유니캐스트(2000::/3)만 허용한다. ::1, fc00::/7, fe80::/10, ::ffff:x 는 모두 제외된다.
  // 6to4(2002::/16)는 안에 사설 IPv4를 담을 수 있어 함께 막는다.
  if (net.isIPv6(ip)) return /^[23][0-9a-f]{3}:/i.test(ip) && !/^2002:/i.test(ip);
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
        if (!redirects) return reject(new Error('리디렉션이 너무 많음'));
        let next;
        try { next = new URL(res.headers.location, u).href; } catch (e) { return reject(e); }
        return resolve(fetchPublic(next, { signal, maxBytes, redirects: redirects - 1, headers }));
      }
      const enc = res.headers['content-encoding'];
      const body = enc === 'gzip' ? res.pipe(zlib.createGunzip()) : enc === 'br' ? res.pipe(zlib.createBrotliDecompress()) : res;
      const chunks = []; let size = 0;
      const finish = () => {
        const buf = Buffer.concat(chunks);
        const type = res.headers['content-type'] ?? '';
        const cs = (/charset=["']?([\w-]+)/i.exec(type) ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(buf.subarray(0, 3000).toString('latin1')))?.[1];
        let text;
        try { text = new TextDecoder(cs || 'utf-8').decode(buf); } catch { text = buf.toString('utf8'); }
        resolve({ status: res.statusCode, type, text });
      };
      body.on('data', (c) => { chunks.push(c); size += c.length; if (size > maxBytes) { finish(); req.destroy(); } });
      body.on('end', finish);
      body.on('error', reject); res.on('error', reject);
    });
    req.on('error', reject);
  });
}

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·', hellip: '…', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”' };
export const decodeEntities = (s) => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (m, h, d, n) => {
  if (n) return NAMED[n.toLowerCase()] ?? m;
  const cp = parseInt(h ?? d, h ? 16 : 10);
  return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
});
export const htmlToText = (html) => decodeEntities(html
  .replace(/<!--[\s\S]*?-->/g, ' ')
  .replace(/<(script|style|noscript|svg|nav|header|footer|aside|form|template)\b[\s\S]*?<\/\1>/gi, ' ')
  .replace(/<\/(p|div|li|h\d|tr|section|article)>|<br\s*\/?>/gi, '\n')
  .replace(/<[^>]+>/g, ' '))
  .replace(/[ \t\u00a0]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();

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

export async function webSearch(query, { signal, count = 5, pages = 3, pageChars = 1800 } = {}) {
  const limit = (ms) => AbortSignal.any([AbortSignal.timeout(ms), ...(signal ? [signal] : [])]);
  const res = await fetchPublic('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(query), { signal: limit(12000) });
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
