import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import net from 'node:net';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join, extname } from 'node:path';
import { openStore } from './lib/db.mjs';
import { createOllama } from './lib/ollama.mjs';
import { createJobs } from './lib/jobs.mjs';
import { createPush, PushError } from './lib/push.mjs';
import { webSearch } from './lib/search.mjs';
import { readMemory, modelFit, neededFor } from './lib/memory.mjs';
import { createSetup } from './lib/setup.mjs';
import { createBackup } from './lib/backup.mjs';
import { createAwake } from './lib/awake.mjs';
import { extractFiles, estTokens, attachBudget, planFiles, MAX_FILES, MAX_FILE_BYTES } from './lib/files.mjs';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2' };
const VENDOR = {
  '/vendor/marked.js': 'node_modules/marked/lib/marked.umd.js',
  '/vendor/purify.js': 'node_modules/dompurify/dist/purify.min.js',
  '/vendor/highlight.js': 'node_modules/@highlightjs/cdn-assets/highlight.min.js', // 코드 색칠
  '/vendor/katex.js': 'node_modules/katex/dist/katex.min.js', // 수식
  '/vendor/katex.css': 'node_modules/katex/dist/katex.min.css',
  '/vendor/qrcode.js': 'node_modules/qrcode-generator/dist/qrcode.js', // 휴대폰 연결의 QR 코드
};
// 수식 글꼴. katex.css가 fonts/…로 부른다. 정해진 이름 꼴만 받는다.
const KATEX_FONT = /^\/vendor\/fonts\/(KaTeX_[A-Za-z0-9-]+\.woff2)$/;
// 화면 파일들이 바뀌면 달라지는 표. 열려 있던 화면이 자기가 예전 것임을 알아채고 새로 받는 데 쓴다
// (휴대폰에 설치한 앱은 한번 열면 며칠씩 화면을 다시 받지 않고 살아 있다).
const UI_FILES = ['index.html', 'app.js', 'style.css', 'math.js', 'setup.js', 'sw.js'];
let uiSeen = { at: 0, tag: '' };
async function uiTag() {
  if (Date.now() - uiSeen.at < 2000) return uiSeen.tag;
  const parts = await Promise.all(UI_FILES.map((f) => stat(join(ROOT, 'public', f)).then((i) => `${i.size}-${Math.round(i.mtimeMs)}`, () => '-')));
  uiSeen = { at: Date.now(), tag: createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 10) };
  return uiSeen.tag;
}
const MAX_BODY = 40 * 1024 * 1024;
const PREVIEW_CHARS = 20000; // 읽은 내용 보기에서 한 번에 보여 주는 글자 수
const IMAGE_TYPES = ['image/jpeg', 'image/png'];
const MAX_INSTRUCTIONS = 1500; // 내 지시문 글자 수. 모든 답변에 함께 들어가므로 길면 그만큼 느려진다.

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

// 요청에 적힌 주소(Host)를 정해진 꼴로만 읽는다: localhost, 127.0.0.1, ….ts.net(포트는 있어도 된다). 그 밖의 것은 null.
// 주소 풀이 함수에 맡기면 'x.ts.net@localhost' 같은 것이 localhost로 읽힌다.
const HOST = /^(localhost|127\.0\.0\.1|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net)(?::(\d{1,5}))?$/;
export function parseHost(host) {
  const m = HOST.exec(String(host ?? '').toLowerCase());
  return m ? { name: m[1], port: m[2] ? Number(m[2]) : null, local: m[1] === 'localhost' || m[1] === '127.0.0.1' } : null;
}
// ports: 이 서버가 열어 둔 포트들. 테일넷 이름(….ts.net)으로 온 요청은 Tailscale이 넘겨준 것이어야 하는데, 그런 요청의 주소에는
// 바깥 포트(보통 443이라 생략)가 적힌다. 이 서버의 포트가 적혀 있으면 브라우저가 이 컴퓨터의 포트에 바로 붙은 것이다:
// 네트워크의 주소 풀이(DNS)를 속여 아무 ts.net 이름을 이 컴퓨터로 돌린 페이지가 대화를 읽으려는 경우라서 받지 않는다.
export function hostAllowed(host, ports = []) {
  const h = parseHost(host);
  return !!h && (h.local || !ports.includes(h.port ?? 80));
}

// 서버가 도는 컴퓨터에서 직접 연 요청인지. 설치와 연결 설정, 백업 설정은 이때만 바꿀 수 있다.
// 다른 기기의 요청은 tailscale serve나 휴대폰 연결 프로그램(link/)이 넘겨주는데, 둘 다 X-Forwarded-For를 붙인다.
// 다만 요청에 적힌 것만으로는 부족한 경우가 있다: userspace 방식의 tailscaled(scripts/tailnet.sh)는 테일넷의 기기가
// 이 컴퓨터의 포트에 그대로 붙게 해 주므로, 그 기기가 주소 이름을 localhost로 꾸며 보낼 수 있다(2026-12-28에 실제로 확인).
// 그래서 다른 기기용 문(far, REMOTE_PORT)을 따로 두고, 그 문으로 들어온 요청은 무엇이 적혀 있든 다른 기기로 다룬다.
// tailnet.sh는 tailscaled가 그 문에만 붙을 수 있게 막는다.
export function isLocal(req) {
  if (req.far) return false;
  return !!parseHost(req.headers.host)?.local && !req.headers['x-forwarded-for'] && !req.headers['tailscale-user-login'];
}

// defaultModel: 처음 여는 기기에서 골라 둘 모델(DEFAULT_MODEL). 없거나 설치되어 있지 않으면 Ollama가 알려 주는 첫 모델을 쓴다.
// backup: 자동 백업 설정(lib/backup.mjs). awake: 일하는 동안 잠들지 않게 하는 장치(lib/awake.mjs).
export function createApp({ dbPath, ollamaUrl, search = webSearch, memory = readMemory, slowMs, extract = extractFiles, defaultModel = process.env.DEFAULT_MODEL, setup: setupOptions = {}, backup: backupOptions = {}, awake = createAwake({ shell: setupOptions.shell }), pingMs = 5000, push: pushOptions = {} }) {
  const store = openStore(dbPath);
  const ollama = createOllama(ollamaUrl);
  // 답변 알림: 답변이 끝나면 질문을 보낸 기기에 푸시로 알린다(그 기기가 알림을 켰을 때만). 멈춘 답변과 지운 대화는 알리지 않는다.
  const push = createPush({ config: { get: store.getSetting, set: store.setSetting }, ...pushOptions });
  const announce = (job) => {
    if (!job.device || job.discarded || job.message.status === 'stopped' || !push.has(job.device)) return;
    const title = (store.getConversation(job.conversationId)?.title ?? '').slice(0, 60);
    push.notify(job.device, { kind: job.message.status === 'error' ? 'error' : 'done', conv: job.conversationId, title }).catch((e) => console.error('[push]', e));
  };
  const jobs = createJobs({ store, ollama, search, memory, slowMs, awake, instructions: () => store.getSetting('instructions'), onFinish: announce });
  // 질문을 보낸 기기(화면이 기기마다 지어 둔 이름). 요청마다 x-pocket-device로 온다.
  const deviceOf = (req) => { const d = req.headers['x-pocket-device']; return typeof d === 'string' && /^[\w-]{8,64}$/.test(d) ? d : null; };
  const setup = createSetup({ ollama, port: () => server.address()?.port, ports: () => [far.address()?.port, server.address()?.port].filter(Boolean), awake, ...setupOptions });
  // 백업 설정(켜기, 남길 개수, 다른 디스크의 폴더)은 대화와 같은 DB에 둔다. 프로그램 폴더 안에는 백업을 두지 못하게 한다.
  const backup = createBackup({ dbPath, config: { get: store.getSetting, set: store.setSetting }, forbid: [ROOT], ...backupOptions });

  async function body(req) {
    if (!/^application\/json/.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'JSON 형식이 필요합니다.');
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > MAX_BODY) throw new HttpError(413, '첨부 용량이 너무 큽니다.'); chunks.push(c); }
    let v;
    try { v = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, '잘못된 요청입니다.'); }
    if (!v || typeof v !== 'object') throw new HttpError(400, '잘못된 요청입니다.');
    return v;
  }
  const need = (cid) => (typeof cid === 'string' ? store.getConversation(cid) : null) ?? (() => { throw new HttpError(404, '대화를 찾을 수 없습니다.'); })();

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

  // 첨부 파일(사진이 아닌 것). 내용은 서버에서 글자로 바꿔 저장한다.
  function parseFiles(list = []) {
    if (!Array.isArray(list) || list.length > MAX_FILES) throw new HttpError(400, `파일은 한 번에 ${MAX_FILES}개까지 보낼 수 있습니다.`);
    return list.map((f) => {
      if (typeof f?.name !== 'string' || !f.name.trim() || typeof f.data !== 'string') throw new HttpError(400, '잘못된 첨부 파일입니다.');
      const data = Buffer.from(f.data, 'base64');
      const name = f.name.trim().replace(/[\u0000-\u001f]/g, ' ').slice(-120);
      if (data.length > MAX_FILE_BYTES) throw new HttpError(400, `"${name}": 파일이 너무 큽니다. 한 파일은 20MB까지 보낼 수 있습니다.`);
      return { name, data };
    });
  }
  async function readFiles(uploads) {
    if (!uploads.length) return [];
    let results;
    try { results = await extract(uploads.map(({ name, data }) => ({ name, data }))); }
    catch (e) { console.error('[files]', e); throw new HttpError(400, e.message); }
    return results.map((r, i) => {
      const { name, data } = uploads[i];
      if (!r.ok) { if (r.detail) console.error('[files]', name, r.detail); throw new HttpError(400, `"${name}": ${r.error}`); }
      return { name, size: data.length, kind: r.kind, detail: r.detail, chars: r.chars, text: r.text, tokens: estTokens(r.text) };
    });
  }
  // 첨부 파일에 쓸 수 있는 분량을 정한다. 지금 묻는 파일(tokens)이 메모리 때문에 다 들어가지 못하면, 일부만 읽히지 않고 보내기 전에 막는다.
  // 긴 입력은 메모리를 더 쓰는데, 모자란 채로 시작하면 컴퓨터 전체가 느려진다(lib/files.mjs 참고).
  async function attachRoom(s, tokens) {
    const [mem, loaded] = await Promise.all([memory(), ollama.loaded()]);
    const budget = attachBudget(s.model, mem, loaded, s.webSearch);
    if (budget.by === 'memory' && tokens > budget.tokens) {
      const alt = (await ollama.models()).filter((m) => m.size < s.model.size).sort((a, b) => a.size - b.size)
        .find((m) => { const b = attachBudget(m, mem, loaded, s.webSearch); return b.by === 'context' || b.tokens >= tokens; });
      const short = (n) => n.replace(/:latest$/, '');
      throw new HttpError(400, `지금 여유 메모리로는 ${short(s.model.name)} 모델이 이만한 분량의 파일을 읽을 수 없습니다. `
        + (alt ? `모델을 ${short(alt.name)}(으)로 바꿔서 다시 보내 보세요.` : '다른 앱을 닫아 메모리를 비우거나 더 짧은 파일로 보내 보세요.'));
    }
    return budget.tokens;
  }

  // 답변을 parentId(질문) 아래에 새로 만들고, 그 답변을 지금 보는 가지의 끝으로 삼는다.
  function begin(conv, s, parentId, device) {
    const message = store.addMessage({ conversationId: conv.id, parentId, role: 'assistant', model: s.model.name, status: 'streaming' });
    store.setLeaf(conv.id, message.id);
    jobs.start({ conversationId: conv.id, message, ...s, device });
    return store.getMessage(message.id);
  }

  const routes = [
    ['GET', /^\/api\/state$/, async () => {
      const [models, loaded, mem] = await Promise.all([ollama.models(), ollama.loaded(), memory()]);
      const def = (models.find((m) => m.name === defaultModel || m.name === `${defaultModel}:latest`) ?? models[0])?.name ?? null;
      // needs: 올렸을 때 쓸 메모리(어림), fit: 지금 여유 메모리에 들어가는지
      // attach: 첨부 파일에 쓸 수 있는 토큰 수와, 그 한도가 문맥(context) 때문인지 메모리(memory) 때문인지
      return { models: models.map((m) => ({ ...m, needs: neededFor(m.size), fit: modelFit(m, mem, loaded), attach: attachBudget(m, mem, loaded, false) })), loaded, memory: mem, defaultModel: def, platform: process.platform, ui: await uiTag() };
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
      const uploads = parseFiles(b.files);
      if (!text && !images.length && !uploads.length) throw new HttpError(400, '메시지를 입력하세요.');
      const s = await settings(b, b.conversationId ? need(b.conversationId) : null);
      if (images.length && !s.model.vision) throw new HttpError(400, '이 모델은 사진을 볼 수 없습니다.');
      const files = await readFiles(uploads);
      const room = await attachRoom(s, files.reduce((sum, f) => sum + f.tokens, 0));
      // 파일을 읽는 동안 대화가 지워졌거나 다른 답변이 시작됐을 수 있으므로 여기서 다시 확인한다.
      let conv = b.conversationId ? need(b.conversationId) : null;
      if (conv && jobs.isActive(conv.id)) throw new HttpError(409, '이 대화에서 아직 답변을 만들고 있습니다.');
      const saved = { model: s.model.name, think: s.think, webSearch: s.webSearch };
      const parentId = conv ? store.listMessages(conv.id).at(-1)?.id ?? null : null; // 지금 보고 있는 가지의 끝에 잇는다
      conv = conv ? store.updateConversation(conv.id, saved, { touch: true })
        : store.createConversation({ title: text.replace(/\s+/g, ' ').slice(0, 40) || files[0]?.name.slice(0, 40) || '사진 대화', ...saved });
      const user = store.addMessage({ conversationId: conv.id, parentId, role: 'user', content: text, images, files });
      store.setLeaf(conv.id, user.id);
      planFiles(store, conv.id, room);
      return { conversation: conv, user: store.getMessage(user.id), assistant: begin(conv, s, user.id, deviceOf(req)) };
    }],
    ['POST', /^\/api\/conversations\/([\w-]+)\/regenerate$/, async (req, id) => {
      const conv = need(id), b = await body(req);
      const s = await settings(b, conv);
      // 모델을 바꿔 다시 만들 수도 있으므로, 질문에 붙은 파일이 새 모델에 들어가는지 다시 본다.
      const asked = store.listMessages(id).findLast((m) => m.role === 'user');
      const room = await attachRoom(s, (asked?.files ?? []).reduce((sum, f) => sum + f.tokens, 0));
      if (jobs.isActive(id)) throw new HttpError(409, '이 대화에서 아직 답변을 만들고 있습니다.');
      const last = store.listMessages(id).at(-1);
      if (!last) throw new HttpError(400, '다시 만들 답변이 없습니다.');
      // 예전 답변은 지우지 않고 남겨 둔다(화살표로 다시 볼 수 있다). 아무것도 쓰지 못하고 끝난 답변만 지운다.
      const parentId = last.role === 'assistant' ? last.parentId : last.id;
      if (last.role === 'assistant' && !last.content.trim() && !last.thinking.trim()) store.deleteMessage(last.id);
      store.setLeaf(id, parentId);
      planFiles(store, id, room);
      const c = store.updateConversation(id, { model: s.model.name, think: s.think, webSearch: s.webSearch }, { touch: true });
      return { conversation: c, assistant: begin(c, s, parentId, deviceOf(req)) };
    }],
    // 보낸 질문을 고쳐서 다시 보낸다. 원래 질문과 그 아래의 대화는 남고, 같은 자리에 새 가지가 생긴다. 사진과 파일은 그대로 따라간다.
    ['POST', /^\/api\/conversations\/([\w-]+)\/edit$/, async (req, id) => {
      const conv = need(id), b = await body(req);
      const text = String(b.text ?? '').trim();
      const s = await settings(b, conv);
      const find = () => {
        const m = typeof b.messageId === 'string' ? store.getMessage(b.messageId) : null;
        if (m?.conversationId !== id || m.role !== 'user') throw new HttpError(404, '고칠 메시지를 찾을 수 없습니다.');
        return m;
      };
      let old = find();
      if (!text && !old.images.length && !old.files.length) throw new HttpError(400, '메시지를 입력하세요.');
      if (old.images.length && !s.model.vision) throw new HttpError(400, '이 모델은 사진을 볼 수 없습니다.');
      const room = await attachRoom(s, old.files.reduce((sum, f) => sum + f.tokens, 0));
      need(id); old = find(); // 기다리는 동안 대화가 지워졌을 수 있다
      if (jobs.isActive(id)) throw new HttpError(409, '이 대화에서 아직 답변을 만들고 있습니다.');
      const c = store.updateConversation(id, { model: s.model.name, think: s.think, webSearch: s.webSearch }, { touch: true });
      const user = store.addMessage({ conversationId: id, parentId: old.parentId, role: 'user', content: text, copyFrom: old.id });
      store.setLeaf(id, user.id);
      planFiles(store, id, room);
      return { conversation: c, user: store.getMessage(user.id), assistant: begin(c, s, user.id, deviceOf(req)) };
    }],
    // 고치기 전의 질문이나 다시 만들기 전의 답변으로 넘긴다.
    ['POST', /^\/api\/conversations\/([\w-]+)\/select$/, async (req, id) => {
      const conv = need(id), b = await body(req);
      if (jobs.isActive(id)) throw new HttpError(409, '답변을 만드는 동안에는 다른 버전으로 넘길 수 없습니다.');
      if (typeof b.messageId !== 'string' || !store.selectVersion(id, b.messageId)) throw new HttpError(404, '메시지를 찾을 수 없습니다.');
      return { ...conv, active: false, messages: store.listMessages(id) };
    }],
    // 첨부 파일에서 읽어 낸 글자를 보여 준다(모델이 무엇을 읽었는지 확인하는 용도).
    ['GET', /^\/api\/files\/([\w-]+)$/, async (_r, id) => {
      const f = store.getFile(id);
      if (!f) throw new HttpError(404, '파일을 찾을 수 없습니다.');
      const { text, ...meta } = f;
      return { ...meta, text: text.slice(0, PREVIEW_CHARS), more: text.length > PREVIEW_CHARS };
    }],
    ['POST', /^\/api\/conversations\/([\w-]+)\/stop$/, async (_r, id) => ({ stopped: jobs.stop(id) })],
    ['POST', /^\/api\/models\/unload$/, async (req) => {
      const { model } = await body(req);
      if (jobs.usesModel(model)) throw new HttpError(409, '지금 답변을 만들고 있는 모델입니다. 먼저 답변을 중지하세요.');
      if (!(await ollama.loaded()).some((m) => m.name === model)) return { ok: true };
      await ollama.unload(model);
      return { ok: true };
    }],
    // 내 지시문: 모든 대화의 답변에 함께 전달된다. 어느 기기에서 고쳐도 모든 기기에 적용된다.
    ['GET', /^\/api\/settings$/, async () => ({ instructions: store.getSetting('instructions') ?? '', maxInstructions: MAX_INSTRUCTIONS })],
    ['PUT', /^\/api\/settings$/, async (req) => {
      const b = await body(req);
      if (typeof b.instructions !== 'string') throw new HttpError(400, '잘못된 요청입니다.');
      const text = b.instructions.replace(/\r\n?/g, '\n').trim();
      if (text.length > MAX_INSTRUCTIONS) throw new HttpError(400, `지시문은 ${MAX_INSTRUCTIONS}자까지 적을 수 있습니다.`);
      store.setSetting('instructions', text);
      return { instructions: text, maxInstructions: MAX_INSTRUCTIONS };
    }],
    // 답변 알림(푸시). 기기가 브라우저에서 받은 알림 주소를 등록해 두면, 그 기기가 보낸 질문의 답변이 끝났을 때 알린다.
    ['GET', /^\/api\/push$/, async () => ({ key: push.publicKey() })],
    ['POST', /^\/api\/push\/on$/, async (req) => {
      const b = await body(req);
      try { push.subscribe(b.device, b.subscription); } catch (e) { if (e instanceof PushError) throw new HttpError(400, e.message); throw e; }
      // 켤 때는 확인 알림을 실제 푸시로 보내 본다. 알림 서버에 닿지 않으면 화면이 그 사실을 알려 준다.
      return { ok: true, sent: b.hello === true ? await push.notify(b.device, { kind: 'hello' }) : null };
    }],
    ['POST', /^\/api\/push\/off$/, async (req) => { const b = await body(req); if (typeof b.device === 'string') push.unsubscribe(b.device); return { ok: true }; }],
    ['GET', /^\/api\/search$/, async (req) => ({ results: store.search((new URL(req.url, 'http://x').searchParams.get('q') ?? '').slice(0, 200)) })],
    // 대화 백업. 상태 보기와 '지금 백업하기'는 어느 기기에서나 되고, 설정과 폴더 위치는 서버가 도는 컴퓨터에서 연 화면에서만 보고 바꾼다.
    // (다른 기기가 백업을 끄거나 줄이거나 엉뚱한 폴더로 돌릴 수 없게 한다.)
    ['GET', /^\/api\/backup$/, async (req) => backupStatus(req)],
    ['POST', /^\/api\/backup$/, async (req) => { const r = await backup.makeNow(); return { ...(await backupStatus(req)), ...r }; }],
    ['PUT', /^\/api\/backup$/, async (req) => {
      onlyLocal(req);
      const b = await body(req), has = (k) => Object.hasOwn(b, k);
      if ((has('on') && typeof b.on !== 'boolean') || (has('keep') && !(Number.isInteger(b.keep) && b.keep >= 1 && b.keep <= 60)) || (has('extra') && typeof b.extra !== 'string')) throw new HttpError(400, '잘못된 요청입니다.');
      let extra = null;
      if (has('extra')) extra = await backup.setExtra(b.extra);
      if (has('on') || has('keep')) await backup.set({ on: has('on') ? b.on : undefined, keep: has('keep') ? b.keep : undefined });
      return { ...(await backupStatus(req)), ...(extra ? { sameDisk: extra.sameDisk } : {}) };
    }],
    ['GET', /^\/api\/backup\/places$/, async (req) => { onlyLocal(req); return { places: await backup.places() }; }],
    // 처음 설치할 때의 준비와 설정(lib/setup.mjs). 서버가 도는 컴퓨터에서만 쓸 수 있다.
    ['GET', /^\/api\/setup$/, async (req) => { onlyLocal(req); return setup.status(); }],
    // serve: 직접 연결할 때 tailscale serve에 줄 포트(다른 기기용 문이 열려 있으면 그 포트).
    ['GET', /^\/api\/setup\/phone$/, async (req) => { onlyLocal(req); return { ...(await setup.phone()), serve: far.address()?.port ?? server.address()?.port ?? null }; }],
    ['POST', /^\/api\/setup\/(start|cancel|link|autostart)$/, async (req, what) => {
      onlyLocal(req);
      const b = await body(req);
      if (what === 'start') setup.start({ model: b.model, engineOnly: b.engineOnly === true });
      else if (what === 'cancel') setup.cancel();
      else if (what === 'link') setup.setLink({ on: b.on === true, logout: b.logout === true });
      else setup.setAutostart(b.on === true);
      return setup.status();
    }],
  ];
  const onlyLocal = (req) => { if (!isLocal(req)) throw new HttpError(403, '포켓LLM이 설치된 컴퓨터에서만 바꿀 수 있습니다.'); };
  const backupStatus = async (req) => ({ ...(await backup.status()), ...(backup.enabled && isLocal(req) ? { local: true, ...backup.where() } : {}) });

  function stream(req, res, id) {
    need(id);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
    const send = (type, data) => { res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`); if (type === 'done') res.end(); };
    const off = jobs.subscribe(id, send);
    if (!off) { send('idle', {}); return res.end(); }
    // 살아 있다는 신호. 화면은 이 신호가 한동안 오지 않으면 연결이 조용히 죽은 것으로 보고 다시 잇는다.
    const beat = setInterval(() => res.write('event: ping\ndata: {}\n\n'), pingMs);
    res.on('close', () => { clearInterval(beat); off(); });
  }

  async function handle(req, res) {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('cross-origin-resource-policy', 'same-origin');
    res.setHeader('cross-origin-opener-policy', 'same-origin');
    res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    // 다른 웹사이트가 이 서버를 몰래 호출하거나(DNS 리바인딩, CSRF), Funnel로 인터넷에 공개되는 것을 막는다.
    if (!hostAllowed(req.headers.host, [server.address()?.port, far.address()?.port])) throw new HttpError(403, '허용되지 않은 주소입니다.');
    if (req.headers['tailscale-funnel-request']) throw new HttpError(403, '인터넷 공개(Funnel) 접속은 막혀 있습니다.');
    if (req.method !== 'GET' && req.headers.origin && URL.parse(req.headers.origin)?.host !== req.headers.host) throw new HttpError(403, '허용되지 않은 요청입니다.');

    const path = new URL(req.url, 'http://x').pathname;
    // 다른 사이트의 페이지가 보낸 요청은 읽기 요청이라도 받지 않는다. 브라우저가 붙여 주는 Sec-Fetch-Site로 구분한다(직접 연 주소는 none).
    const site = req.headers['sec-fetch-site'];
    if (path.startsWith('/api/') && site && site !== 'same-origin' && site !== 'none') throw new HttpError(403, '허용되지 않은 요청입니다.');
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
      const font = KATEX_FONT.exec(rel);
      const file = VENDOR[rel] ?? (font ? `node_modules/katex/dist/fonts/${font[1]}` : /^\/[\w-]+\.\w+$/.test(rel) ? 'public' + rel : null);
      if (file) {
        try {
          const full = join(ROOT, file), info = await stat(full);
          // 바뀌지 않은 파일은 다시 보내지 않는다(304). 화면이 쓰는 라이브러리가 수백 KB라서, 열 때마다 다시 받으면 휴대폰에서 느리다.
          // 첫 화면에는 화면 버전을 적어 보낸다. 다른 화면 파일이 바뀌어도 첫 화면을 새로 받게 표(etag)에도 넣는다.
          const ui = rel === '/index.html' ? await uiTag() : '';
          const head = { etag: `"${info.size.toString(36)}-${Math.round(info.mtimeMs).toString(36)}${ui && '-' + ui}"`, 'cache-control': 'no-cache' };
          if (req.headers['if-none-match'] === head.etag) { res.writeHead(304, head); return res.end(); }
          let data = await readFile(full);
          if (ui) data = Buffer.from(String(data).replace('__UI__', ui));
          res.writeHead(200, { ...head, 'content-type': TYPES[extname(rel)] ?? 'application/octet-stream' });
          return res.end(data);
        } catch (e) { if (e.code !== 'ENOENT') throw e; }
      }
    }
    throw new HttpError(404, '없는 주소입니다.');
  }

  const answer = (viaFar) => (req, res) => { if (viaFar) req.far = true; handle(req, res).catch((e) => {
    if (!e.status) console.error('[http]', req.method, req.url, e);
    if (res.headersSent) return res.destroy();
    // 예상한 오류(잘못된 요청, Ollama가 알려 준 오류)만 내용을 보여 준다. 그 밖의 오류는 파일 경로나 DB 메시지가 섞일 수 있어 로그에만 남긴다.
    const known = e.status || e.expose || e.reported;
    res.writeHead(e.status ?? (known ? 502 : 500), { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: known ? e.message : '서버에서 오류가 났습니다. 잠시 뒤에 다시 시도해 주세요.' }));
  }); };
  // server: 이 컴퓨터에서 여는 문. far: 다른 기기용 문(같은 화면과 API를 주지만, 이 컴퓨터에서만 되는 일은 받지 않는다).
  const server = http.createServer(answer(false)), far = http.createServer(answer(true));
  return { server, far, store, jobs, setup, backup, awake, push };
}

const portFree = (port) => new Promise((resolve) => {
  const probe = net.createServer();
  probe.once('error', () => resolve(false));
  probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
});
// 포트가 비어 있는지 확인한다. 이미 다른 포켓LLM 서버가 쓰고 있으면 조용히 기다렸다가 넘겨받는다.
// (자동 실행된 서버와 손으로 띄운 서버가 함께 있어도 충돌하지 않게 하기 위함)
export async function waitForPort(port, { interval = 10000, log = console.log } = {}) {
  for (let told = false; ; told = true) {
    if (await portFree(port)) return;
    if (!told) log(`${new Date().toISOString()} ${port}번 포트를 다른 서버가 쓰고 있어 기다립니다.`);
    await new Promise((r) => setTimeout(r, interval));
  }
}
export async function freePort(from, tries = 20) {
  for (let p = from; p < from + tries; p++) if (await portFree(p)) return p;
  throw new Error(`${from}번부터 ${tries}개의 포트가 모두 쓰이고 있습니다.`);
}

// 이 파일을 직접 실행했을 때만 서버를 띄운다. import.meta.main은 Node 22.18부터 있어서, 그보다 옛 버전에서는 경로를 비교한다.
// 윈도우는 드라이브 글자의 대소문자가 다르게 올 수 있어 대소문자를 가리지 않고 비교한다.
const sameFile = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const isMain = import.meta.main ?? (!!process.argv[1] && sameFile(import.meta.url, pathToFileURL(realpathSync(process.argv[1])).href));
if (isMain) {
  const app = process.env.POCKET_HOME; // 설치 앱(desktop/)이 띄웠을 때만 있다
  // 대화 파일과 백업은 이 계정만 읽게 만든다(같은 컴퓨터의 다른 계정이 파일을 직접 열지 못하게). 윈도우와 exFAT 같은 디스크에는 해당이 없다.
  if (process.platform !== 'win32') process.umask(0o077);
  // 코드와 데이터를 외장 드라이브에 둘 수 있다. 드라이브가 빠지면 종료해서, 다시 연결됐을 때 새로 시작되게 한다(scripts/service.sh).
  // 파일을 여는 방식으로 확인하지 않는다: macOS의 접근 허용 확인에 걸리면 서버 전체가 멈출 수 있다.
  setInterval(() => {
    if (existsSync(join(ROOT, 'server.mjs'))) return;
    console.error(`${new Date().toISOString()} 서버 파일이 보이지 않아(드라이브 연결이 끊겼을 수 있습니다) 서버를 종료합니다.`);
    process.exit(1);
  }, 10000);
  let port = Number(process.env.PORT ?? 8787);
  // 설치 앱은 기다리지 않고 비어 있는 다음 번호를 쓴다. 이 번호를 다른 프로그램이 쓰고 있어도 앱이 열려야 한다.
  if (app) port = await freePort(port); else await waitForPort(port);
  const shell = app ? connectShell() : null;
  // 데이터베이스는 포트를 차지한 뒤에 연다. 기다리는 서버가 실행 중인 서버의 답변을 '중단'으로 표시하면 안 된다.
  // BACKUP_KEEP: 설정 화면에서 정하지 않았을 때 남겨 둘 백업 개수(기본 7, 0이면 꺼진 채로 시작한다). BACKUP_DIR: 백업을 둘 폴더(기본은 DB 옆의 backups).
  const keep = Number(process.env.BACKUP_KEEP ?? 7);
  const { server, far, setup, backup, awake } = createApp({
    dbPath: process.env.DB_PATH ?? join(app ?? join(ROOT, 'data'), 'pocket.db'), ollamaUrl: process.env.OLLAMA_URL,
    setup: app ? { home: app, linkBin: process.env.POCKET_LINK || null, shell } : {},
    backup: { keep: Number.isInteger(keep) && keep >= 0 ? Math.min(keep, 60) : 7, ...(process.env.BACKUP_DIR ? { dir: process.env.BACKUP_DIR } : {}) },
  });
  server.on('error', (e) => { console.error(`${new Date().toISOString()} 서버 오류: ${e.message}`); process.exit(1); });
  // 이 컴퓨터 안에서만 듣는다. 휴대폰 접속은 tailscale serve가 암호화해서 넘겨준다.
  server.listen(port, '127.0.0.1', () => {
    console.log(`${new Date().toISOString()} 포켓LLM: http://localhost:${port} (pid ${process.pid})`);
    shell?.send({ type: 'ready', url: `http://localhost:${port}` });
    setup.boot().catch((e) => console.error('[setup]', e));
    backup.start();
  });
  // 다른 기기용 문. Tailscale이 넘겨주는 요청을 이 포트로 받는다(기본은 PORT 다음 번호, REMOTE_PORT=0이면 열지 않는다).
  // 설치 앱은 휴대폰 연결 프로그램(link/)이 요청마다 누구인지 확인해서 넘겨주므로 열지 않는다.
  const remote = app ? 0 : Number(process.env.REMOTE_PORT ?? port + 1);
  if (Number.isInteger(remote) && remote > 0 && remote < 65536 && remote !== port) {
    let told = false;
    far.on('error', (e) => {
      if (!told) console.error(`${new Date().toISOString()} 다른 기기용 포트 ${remote}번을 열지 못해 기다립니다(${e.code}). 이 포트가 열려야 휴대폰에서 접속됩니다.`);
      told = true; setTimeout(() => far.listen(remote, '127.0.0.1'), 10000).unref();
    });
    far.on('listening', () => console.log(`${new Date().toISOString()} 다른 기기용 포트: ${remote}`));
    far.listen(remote, '127.0.0.1');
  }
  process.on('exit', () => awake.close());
  if (shell) {
    let going = false;
    const quit = async () => { if (going) return; going = true; await setup.close(); process.exit(0); };
    shell.onClose = quit; process.on('SIGTERM', quit); process.on('SIGINT', quit);
  }
}

// 설치 앱(맥의 메뉴 막대 앱, 윈도우의 작업 표시줄 앱)과 주고받는 통로.
// 앱으로 보내는 것: 표준 출력에 "@pocket {JSON}" 한 줄(ready, autostart, 그리고 윈도우에서 잠들지 않게 해 달라는 awake). 앱이 보내는 것: 표준 입력에 "autostart on|off" 한 줄. 표준 입력이 닫히면 앱이 꺼진 것이다.
// autostart의 quiet: 사용자가 누른 것이 아니라 처음 켤 때 넣는 기본값이라는 표시. 앱은 이때 시스템 설정 창을 띄우지 않는다.
// onReport: 앱이 지금의 자동 실행 상태를 알려 왔을 때 부른다(lib/setup.mjs가 처음 한 번 켜 두는 데 쓴다).
function connectShell() {
  const shell = { autostart: null, onReport: () => {}, onClose: () => process.exit(0), send: (m) => process.stdout.write(`@pocket ${JSON.stringify(m)}\n`),
    setAutostart(on, { quiet = false } = {}) { shell.autostart = on; shell.send({ type: 'autostart', on, ...(quiet ? { quiet: true } : {}) }); } };
  createInterface({ input: process.stdin }).on('line', (line) => { const m = /^autostart (on|off)$/.exec(line.trim()); if (m) { shell.autostart = m[1] === 'on'; shell.onReport(); } }).on('close', () => shell.onClose());
  process.stdout.on('error', () => {});
  return shell;
}
