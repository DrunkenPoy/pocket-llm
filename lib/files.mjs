// 첨부 파일: 글자 꺼내기를 별도 스레드에 맡기고, 모델에 얼마나 넣을지 정한다.
import { Worker } from 'node:worker_threads';
import { neededFor } from './memory.mjs';

export const MAX_FILES = 10;
export const MAX_FILE_BYTES = 20 * 2 ** 20;
export const STORE_CAP = 400_000; // 파일 하나에서 저장해 두는 글자 수 한도
const MEMORY_LIMIT = 2 * 2 ** 30;   // 글자를 꺼내는 동안 서버의 메모리 사용이 이만큼 넘게 늘면 그만둔다

// 파일들을 읽어 [{ ok, kind, detail, text, chars } 또는 { ok: false, error }]를 돌려준다.
// 읽다가 멈추거나 메모리를 너무 쓰는 파일이 서버를 세우지 못하게, 시간과 메모리에 한도를 둔다.
// 한꺼번에 도는 것은 MAX_WORKERS개까지다. 넘는 요청은 차례를 기다리고, 기다리는 줄도 차면 거절한다(여러 번 올려서 코어를 다 붙잡지 못하게).
const MAX_WORKERS = 2, MAX_WAITING = 8;
let running = 0;
const waiting = [];
export const extractLoad = () => ({ running, waiting: waiting.length });
export async function extractFiles(files, options) {
  if (running < MAX_WORKERS) running++;
  else if (waiting.length >= MAX_WAITING) throw Object.assign(new Error('지금 읽고 있는 파일이 많습니다. 잠시 뒤에 다시 올려 주세요.'), { status: 429 });
  else await new Promise((go) => waiting.push(go)); // 끝난 쪽이 자리를 그대로 넘겨준다
  try { return await extractNow(files, options); }
  finally { const next = waiting.shift(); if (next) next(); else running--; }
}
function extractNow(files, { timeout = 90000, memory = MEMORY_LIMIT, poll = 50, rss = () => process.memoryUsage.rss() } = {}) {
  return new Promise((resolve, reject) => {
    const base = rss();
    const worker = new Worker(new URL('./extract-worker.mjs', import.meta.url), { workerData: { files, cap: STORE_CAP }, resourceLimits: { maxOldGenerationSizeMb: 1536 } });
    let settled = false;
    const end = (fn, value) => { if (settled) return; settled = true; clearTimeout(timer); clearInterval(guard); worker.terminate(); fn(value); };
    // resourceLimits는 자바스크립트 객체가 쓰는 메모리만 막는다. 압축을 풀거나 파일을 복사하는 버퍼는 그 밖에 있어서, 실제 메모리 사용을 따로 지켜본다.
    const guard = setInterval(() => { if (rss() - base > memory) end(reject, new Error('파일을 읽는 데 메모리를 너무 많이 써서 중단했습니다.')); }, poll);
    const timer = setTimeout(() => end(reject, new Error('파일을 읽는 데 너무 오래 걸려 중단했습니다.')), timeout);
    worker.once('message', (results) => end(resolve, results));
    worker.once('error', (e) => end(reject, new Error(e?.code === 'ERR_WORKER_OUT_OF_MEMORY' ? '파일이 너무 커서 읽을 수 없습니다.' : '파일을 읽는 중 오류가 났습니다.', { cause: e })));
    worker.once('exit', () => end(reject, new Error('파일을 읽는 중 오류가 났습니다.')));
  });
}

// 글자 수로 토큰 수를 어림한다. 2026-12-25에 모델 두 가지로 재서 넉넉한 쪽에 맞췄다:
// 한글은 글자당 0.6~1.0토큰(사이 빈칸까지 쳐서 1.2), 숫자·기호·줄바꿈은 1, 영문 글자는 0.25, 빈칸은 0.
const cost = (c) => c > 127 ? 1.2 : c === 32 ? 0 : (c >= 65 && c <= 90) || (c >= 97 && c <= 122) ? 0.25 : 1;
export function estTokens(text) {
  let t = 0;
  for (let i = 0; i < text.length; i++) t += cost(text.charCodeAt(i));
  return Math.ceil(t);
}
// 토큰 한도 안에 들어가는 글자 수. 되도록 줄이 끝나는 곳에서 끊는다.
export function fitChars(text, tokens) {
  let t = 0, i = 0;
  for (; i < text.length; i++) { t += cost(text.charCodeAt(i)); if (t > tokens) break; }
  if (i >= text.length) return text.length;
  const line = text.lastIndexOf('\n', i);
  if (line > i - 400 && line > 0) return line;
  return i > 0 && text.charCodeAt(i - 1) >= 0xd800 && text.charCodeAt(i - 1) <= 0xdbff ? i - 1 : i;
}

const RESERVE = 12000;       // 지시문, 앞선 대화, 생각, 답변에 남겨 두는 토큰
const SEARCH_RESERVE = 8000; // 웹 검색 결과에 남겨 두는 토큰
const SAFETY = 2 * 2 ** 30;  // 맥이 버벅이지 않게 남겨 두는 메모리
const MIN_PIECE = 300;       // 이보다 적게 들어갈 바에는 빼고, 뺐다고 알린다
// 입력 1토큰을 읽을 때 더 쓰는 메모리(어림). 22GB짜리 모델에서 1천 토큰에 1GB 가까이 늘어나는 것을 쟀다.
// 2026-12-25에 여유 4.5GB에서 9,870토큰을 읽히자 스왑이 13GB까지 늘고 맥이 멈추다시피 했다.
// gemma4:12b는 2만 토큰에서도 늘지 않았지만, 모자란 쪽보다 넉넉한 쪽이 안전하므로 같은 식을 쓴다.
const bytesPerToken = (model) => model.size / 25000;

// 첨부 파일에 쓸 수 있는 토큰 수. 문맥 길이와 여유 메모리 가운데 더 좁은 쪽을 따른다.
export function attachBudget(model, memory, loaded, webSearch) {
  const byContext = Math.max(2000, (model.ctx ?? 32768) - RESERVE - (webSearch ? SEARCH_RESERVE : 0));
  if (memory?.available == null) return { tokens: byContext, by: 'context' };
  const up = loaded.some((l) => l.name === model.name);
  const others = loaded.filter((l) => l.name !== model.name).reduce((sum, l) => sum + l.size, 0); // 곧 내릴 모델이 쓰던 메모리
  const room = memory.available + others - (up ? 0 : neededFor(model.size)) - SAFETY;
  const byMemory = Math.max(0, Math.floor(room / bytesPerToken(model)));
  return byMemory < byContext ? { tokens: byMemory, by: 'memory' } : { tokens: byContext, by: 'context' };
}

// 대화에 붙은 파일마다 모델에 넣을 글자 수(used)를 정해 저장한다. 최근 메시지의 파일부터 채우고, 남는 만큼만 예전 파일에 준다.
export function planFiles(store, conversationId, tokens) {
  let left = tokens;
  for (const m of store.listMessages(conversationId).filter((x) => x.files.length).reverse()) {
    const files = [...m.files].sort((a, b) => a.tokens - b.tokens);
    files.forEach((f, i) => {
      const share = Math.floor(left / (files.length - i));
      let used = 0;
      if (f.tokens <= share) { used = Math.min(f.chars, STORE_CAP); left -= f.tokens; }
      else if (share >= MIN_PIECE) { used = fitChars(store.fileText(f.id), share); left -= share; }
      if (used !== f.used) store.setFileUsed(f.id, used);
    });
  }
}

// 모델에 보내는 모양. 파일 내용 안의 글이 태그를 닫는 것처럼 보이지 않게 한다.
export function fileBlock(f) {
  const label = [f.kind, f.detail].filter(Boolean).join(', ');
  const head = `<file name="${f.name.replace(/["<>\n\r]/g, ' ')}" type="${label}">`;
  if (!f.used) return `${head}\n(이 파일의 내용은 분량 한도 때문에 포함되지 않았다.)\n</file>`;
  const body = f.text.slice(0, f.used).replace(/<(\/?)file\b/gi, '<$1 file');
  const note = f.used < f.chars ? `\n(전체 ${f.chars.toLocaleString('ko-KR')}자 가운데 앞 ${f.used.toLocaleString('ko-KR')}자만 포함되었다.)` : '';
  return `${head}\n${body}\n</file>${note}`;
}
