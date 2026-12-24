import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { join, extname } from 'node:path';
import { openStore } from './lib/db.mjs';
import { createOllama } from './lib/ollama.mjs';
import { createJobs } from './lib/jobs.mjs';
import { webSearch } from './lib/search.mjs';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const VENDOR = {
  '/vendor/marked.js': 'node_modules/marked/lib/marked.umd.js',
  '/vendor/purify.js': 'node_modules/dompurify/dist/purify.min.js',
};
const PREFERRED = ['inkling-2-mini:26b-a5b-nvfp4'];
const MAX_BODY = 30 * 1024 * 1024;
const IMAGE_TYPES = ['image/jpeg', 'image/png'];

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

export function hostAllowed(host) {
  let name;
  try { name = new URL('http://' + host).hostname; } catch { return false; }
  return name === 'localhost' || name === '127.0.0.1' || name.endsWith('.ts.net');
}

export function createApp({ dbPath, ollamaUrl, search = webSearch }) {
  const store = openStore(dbPath);
  const ollama = createOllama(ollamaUrl);
  const jobs = createJobs({ store, ollama, search });

  async function body(req) {
    if (!/^application\/json/.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'JSON 형식이 필요합니다.');
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > MAX_BODY) throw new HttpError(413, '첨부 용량이 너무 큽니다.'); chunks.push(c); }
    let v;
    try { v = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, '잘못된 요청입니다.'); }
    if (!v || typeof v !== 'object') throw new HttpError(400, '잘못된 요청입니다.');
    return v;
  }
  const need = (cid) => store.getConversation(cid) ?? (() => { throw new HttpError(404, '대화를 찾을 수 없습니다.'); })();

  async function settings(b, conv) {
    const models = await ollama.models();
    const name = b.model ?? conv?.model;
    const model = models.find((m) => m.name === name);
    if (!model) throw new HttpError(400, `설치되지 않은 모델입니다: ${name}`);
    const want = b.think !== undefined ? b.think : conv?.think;
    const think = model.thinkValues.includes(want) ? want : model.defaultThink;
    return { model, think, webSearch: !!(b.webSearch ?? conv?.webSearch) && model.tools };
  }

  function parseImages(list = []) {
    if (!Array.isArray(list) || list.length > 5) throw new HttpError(400, '사진은 한 번에 5장까지 보낼 수 있습니다.');
    return list.map((im) => {
      if (!IMAGE_TYPES.includes(im?.mime) || typeof im.data !== 'string') throw new HttpError(400, '지원하지 않는 사진 형식입니다.');
      return { mime: im.mime, data: Buffer.from(im.data, 'base64') };
    });
  }

  function begin(conv, s) {
    const message = store.addMessage({ conversationId: conv.id, role: 'assistant', model: s.model.name, status: 'streaming' });
    jobs.start({ conversationId: conv.id, message, ...s });
    return store.getMessage(message.id);
  }

  const routes = [
    ['GET', /^\/api\/state$/, async () => {
      const [models, loaded] = await Promise.all([ollama.models(), ollama.loaded()]);
      const def = PREFERRED.find((p) => models.some((m) => m.name === p)) ?? models[0]?.name ?? null;
      return { models, loaded, defaultModel: def };
    }],
    ['GET', /^\/api\/conversations$/, async () => {
      const active = new Set(jobs.activeIds());
      return store.listConversations().map((c) => ({ ...c, active: active.has(c.id) }));
    }],
    ['GET', /^\/api\/conversations\/([\w-]+)$/, async (_r, id) => ({ ...need(id), active: jobs.isActive(id), messages: store.listMessages(id) })],
    ['PATCH', /^\/api\/conversations\/([\w-]+)$/, async (req, id) => {
      const conv = need(id), b = await body(req), patch = {};
      if (typeof b.title === 'string' && b.title.trim()) patch.title = b.title.trim().slice(0, 100);
      if (b.model !== undefined || b.think !== undefined || b.webSearch !== undefined) {
        const s = await settings(b, conv);
        Object.assign(patch, { model: s.model.name, think: s.think, webSearch: s.webSearch });
      }
      return store.updateConversation(id, patch);
    }],
    ['DELETE', /^\/api\/conversations\/([\w-]+)$/, async (_r, id) => {
      need(id); jobs.stop(id, { discard: true }); store.deleteConversation(id); return { ok: true };
    }],
    ['POST', /^\/api\/chat$/, async (req) => {
      const b = await body(req);
      const text = String(b.text ?? '').trim();
      const images = parseImages(b.images);
      if (!text && !images.length) throw new HttpError(400, '메시지를 입력하세요.');
      let conv = b.conversationId ? need(b.conversationId) : null;
      const s = await settings(b, conv);
      if (images.length && !s.model.vision) throw new HttpError(400, '이 모델은 사진을 볼 수 없습니다.');
      if (conv && jobs.isActive(conv.id)) throw new HttpError(409, '이 대화에서 아직 답변을 만들고 있습니다.');
      const saved = { model: s.model.name, think: s.think, webSearch: s.webSearch };
      conv = conv ? store.updateConversation(conv.id, saved, { touch: true })
        : store.createConversation({ title: text.replace(/\s+/g, ' ').slice(0, 40) || '사진 대화', ...saved });
      const user = store.addMessage({ conversationId: conv.id, role: 'user', content: text, images });
      return { conversation: conv, user, assistant: begin(conv, s) };
    }],
    ['POST', /^\/api\/conversations\/([\w-]+)\/regenerate$/, async (req, id) => {
      const conv = need(id), b = await body(req);
      const s = await settings(b, conv);
      if (jobs.isActive(id)) throw new HttpError(409, '이 대화에서 아직 답변을 만들고 있습니다.');
      const last = store.listMessages(id).at(-1);
      if (last?.role === 'assistant') store.deleteMessage(last.id);
      else if (!last) throw new HttpError(400, '다시 만들 답변이 없습니다.');
      const c = store.updateConversation(id, { model: s.model.name, think: s.think, webSearch: s.webSearch }, { touch: true });
      return { conversation: c, assistant: begin(c, s) };
    }],
    ['POST', /^\/api\/conversations\/([\w-]+)\/stop$/, async (_r, id) => ({ stopped: jobs.stop(id) })],
    ['POST', /^\/api\/models\/unload$/, async (req) => {
      const { model } = await body(req);
      if (jobs.usesModel(model)) throw new HttpError(409, '지금 답변을 만들고 있는 모델입니다. 먼저 답변을 중지하세요.');
      if (!(await ollama.loaded()).some((m) => m.name === model)) return { ok: true };
      await ollama.unload(model);
      return { ok: true };
    }],
  ];

  function stream(req, res, id) {
    need(id);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
    const send = (type, data) => { res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`); if (type === 'done') res.end(); };
    const off = jobs.subscribe(id, send);
    if (!off) { send('idle', {}); return res.end(); }
    const beat = setInterval(() => res.write(': ping\n\n'), 15000);
    res.on('close', () => { clearInterval(beat); off(); });
  }

  async function handle(req, res) {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    // 다른 웹사이트가 이 서버를 몰래 호출하거나(DNS 리바인딩, CSRF), Funnel로 인터넷에 공개되는 것을 막는다.
    if (!hostAllowed(req.headers.host ?? '')) throw new HttpError(403, '허용되지 않은 주소입니다.');
    if (req.headers['tailscale-funnel-request']) throw new HttpError(403, '인터넷 공개(Funnel) 접속은 막혀 있습니다.');
    if (req.method !== 'GET' && req.headers.origin && URL.parse(req.headers.origin)?.host !== req.headers.host) throw new HttpError(403, '허용되지 않은 요청입니다.');

    const path = new URL(req.url, 'http://x').pathname;
    let m;
    if (req.method === 'GET' && (m = /^\/api\/conversations\/([\w-]+)\/stream$/.exec(path))) return stream(req, res, m[1]);
    if (req.method === 'GET' && (m = /^\/api\/images\/([\w-]+)$/.exec(path))) {
      const im = store.getImage(m[1]);
      if (!im) throw new HttpError(404, '사진을 찾을 수 없습니다.');
      res.writeHead(200, { 'content-type': im.mime, 'cache-control': 'private, max-age=31536000, immutable' });
      return res.end(im.data);
    }
    for (const [method, re, fn] of routes) {
      if (req.method !== method || !(m = re.exec(path))) continue;
      const out = await fn(req, m[1]);
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(JSON.stringify(out));
    }
    if (req.method === 'GET' && !path.startsWith('/api/')) {
      const rel = path === '/' ? '/index.html' : path;
      if (VENDOR[rel] || /^\/[\w-]+\.\w+$/.test(rel)) {
        try {
          const data = await readFile(join(ROOT, VENDOR[rel] ?? 'public' + rel));
          res.writeHead(200, { 'content-type': TYPES[extname(rel)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
          return res.end(data);
        } catch (e) { if (e.code !== 'ENOENT') throw e; }
      }
    }
    throw new HttpError(404, '없는 주소입니다.');
  }

  const server = http.createServer((req, res) => handle(req, res).catch((e) => {
    if (!e.status) console.error('[http]', req.method, req.url, e);
    if (res.headersSent) return res.destroy();
    res.writeHead(e.status ?? 502, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: e.message }));
  }));
  return { server, store, jobs };
}

// 포트가 비어 있는지 확인한다. 이미 다른 포켓LLM 서버가 쓰고 있으면 조용히 기다렸다가 넘겨받는다.
// (자동 실행된 서버와 손으로 띄운 서버가 함께 있어도 충돌하지 않게 하기 위함)
export async function waitForPort(port, { interval = 10000, log = console.log } = {}) {
  for (let told = false; ; told = true) {
    const free = await new Promise((resolve) => {
      const probe = net.createServer();
      probe.once('error', () => resolve(false));
      probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
    });
    if (free) return;
    if (!told) log(`${new Date().toISOString()} ${port}번 포트를 다른 서버가 쓰고 있어 기다립니다.`);
    await new Promise((r) => setTimeout(r, interval));
  }
}

if (import.meta.main) {
  const port = Number(process.env.PORT ?? 8787);
  // 코드와 데이터가 외장하드에 있다. 드라이브가 빠지면 종료해서, 다시 연결됐을 때 새로 시작되게 한다(scripts/service.sh).
  // 파일을 여는 방식으로 확인하지 않는다: macOS의 접근 허용 확인에 걸리면 서버 전체가 멈출 수 있다.
  setInterval(() => {
    if (existsSync(join(ROOT, 'server.mjs'))) return;
    console.error(`${new Date().toISOString()} 외장하드 연결이 끊겨 서버를 종료합니다.`);
    process.exit(1);
  }, 10000);
  await waitForPort(port);
  // 데이터베이스는 포트를 차지한 뒤에 연다. 기다리는 서버가 실행 중인 서버의 답변을 '중단'으로 표시하면 안 된다.
  const { server } = createApp({ dbPath: process.env.DB_PATH ?? join(ROOT, 'data', 'pocket.db'), ollamaUrl: process.env.OLLAMA_URL });
  server.on('error', (e) => { console.error(`${new Date().toISOString()} 서버 오류: ${e.message}`); process.exit(1); });
  // 이 맥 안에서만 듣는다. 휴대폰 접속은 tailscale serve가 암호화해서 넘겨준다.
  server.listen(port, '127.0.0.1', () => console.log(`${new Date().toISOString()} 포켓LLM: http://localhost:${port} (pid ${process.pid})`));
}
