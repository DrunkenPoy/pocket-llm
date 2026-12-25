// Ollama HTTP API 래퍼
// 메모리가 모자라면 Ollama가 모델을 올리지 못하거나, 답변 도중 모델 프로세스가 종료된다.
const memoryHint = (detail) => /memory|signal: killed|terminated/i.test(detail) ? ' (메모리가 부족할 때 흔히 생기는 오류입니다. 다른 앱을 닫거나 더 작은 모델을 골라 보세요.)' : '';
const DROPPED = '답변 도중 모델과의 연결이 끊겼습니다. 메모리가 부족해 모델이 종료됐을 수 있습니다. 다른 앱을 닫거나 더 작은 모델로 다시 시도해 보세요.';
const reported = (message) => Object.assign(new Error(message), { reported: true });
// 모델에 따로 정해 두지 않았을 때 Ollama가 이 맥에서 쓰는 문맥 길이(2026-12-25, /api/ps로 확인)
const DEFAULT_CTX = 32768;

export function createOllama(base = 'http://127.0.0.1:11434') {
  const infoCache = new Map(); // digest -> 모델 정보

  async function call(path, body, { signal, timeout = 15000 } = {}) {
    let res;
    try {
      res = await fetch(base + path, {
        method: body ? 'POST' : 'GET',
        body: body && JSON.stringify(body),
        signal: signal ?? AbortSignal.timeout(timeout),
      });
    } catch (e) {
      if (signal?.aborted) throw e;
      throw Object.assign(new Error('Ollama에 연결할 수 없습니다. 서버가 도는 컴퓨터에서 Ollama가 켜져 있는지 확인하세요.', { cause: e }), { expose: true });
    }
    if (!res.ok) {
      const text = await res.text();
      let detail = text;
      try { detail = JSON.parse(text).error ?? text; } catch {}
      throw reported(`Ollama 오류 (${res.status}): ${detail}${memoryHint(String(detail))}`);
    }
    return res;
  }
  const json = async (...a) => (await call(...a)).json();

  const loaded = async () => (await json('/api/ps')).models.map((m) => ({ name: m.name, size: m.size, expiresAt: m.expires_at }));

  // 빠르고 안전한 기본값: 'low'가 있으면 low, 없으면 끄기.
  // 특히 muse-glimmer는 생략하면 xhigh로 돌아 매우 느리므로 항상 값을 명시한다.
  function defaultThink(values) {
    if (values.includes('low')) return 'low';
    if (values.includes(false)) return false;
    return values[0] ?? null;
  }

  async function models() {
    const { models: list } = await json('/api/tags');
    const out = await Promise.all(list.map(async (m) => {
      const key = m.name + m.digest;
      if (!infoCache.has(key)) {
        const d = await json('/api/show', { model: m.name });
        // 옛 버전의 Ollama는 모델이 할 수 있는 일(capabilities)을 알려 주지 않는다. 그때는 임베딩 모델만 빼고 대화용으로 본다.
        const caps = d.capabilities ?? (/bert|embed/i.test(`${d.details?.family ?? ''} ${m.name}`) ? [] : ['completion']);
        let values = d.thinking?.values ?? (caps.includes('thinking') ? [false, true] : []);
        if (values.includes(false)) values = values.filter((v) => v !== 'none'); // 'none'은 false와 같은 뜻
        const ctx = +(/^num_ctx\s+(\d+)/m.exec(d.parameters ?? '')?.[1] ?? 0) || DEFAULT_CTX;
        infoCache.set(key, { caps, values, ctx });
      }
      const { caps, values, ctx } = infoCache.get(key);
      return {
        name: m.name, size: m.size, chat: caps.includes('completion'), vision: caps.includes('vision'),
        tools: caps.includes('tools'), thinkValues: values, defaultThink: defaultThink(values), ctx,
      };
    }));
    return out.filter((m) => m.chat);
  }

  const unload = (model) => json('/api/generate', { model, keep_alive: 0 }, { timeout: 60000 });

  // 메모리가 32GB라 큰 모델은 하나만 올린다.
  async function makeRoomFor(model) {
    const others = (await loaded()).filter((m) => m.name !== model);
    for (const m of others) await unload(m.name);
    for (let i = 0; others.length && i < 40; i++) {
      if (!(await loaded()).some((m) => m.name !== model)) break;
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  // 한 줄에 하나씩 오는 JSON을 차례로 돌려준다.
  async function* lines(res) {
    const dec = new TextDecoder();
    const check = (ev) => { if (ev.error) throw reported(`Ollama 오류: ${ev.error}${memoryHint(String(ev.error))}`); return ev; };
    let buf = '';
    for await (const chunk of res.body) {
      buf += dec.decode(chunk, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) yield check(JSON.parse(line));
      }
    }
    // 마지막 줄은 줄바꿈 없이 올 수 있다. 중간에 잘린 줄이면 버린다.
    let rest = null;
    try { rest = JSON.parse(buf); } catch { /* 없거나 잘렸다 */ }
    if (rest) yield check(rest);
  }

  async function* chat(body, signal) {
    const res = await call('/api/chat', { ...body, stream: true }, { signal });
    let finished = false;
    try {
      for await (const ev of lines(res)) { if (ev.done) finished = true; yield ev; }
    } catch (e) {
      if (signal?.aborted || e.reported) throw e;
      throw new Error(DROPPED, { cause: e });
    }
    // 마무리 신호 없이 끝났다면 답변이 잘린 것이다. 정상 완료로 보이게 두지 않는다.
    if (!finished) throw new Error(DROPPED);
  }

  // 모델 받기. 중간에 끊어도 받은 데까지는 남아서, 다시 부르면 이어서 받는다.
  async function* pull(model, signal) {
    const res = await call('/api/pull', { model, stream: true }, { signal });
    let ok = false;
    for await (const ev of lines(res)) { if (ev.status === 'success') ok = true; yield ev; }
    if (!ok) throw new Error('모델을 받다가 끊겼습니다.');
  }
  const version = async () => (await json('/api/version', undefined, { timeout: 2000 })).version;
  const names = async () => (await json('/api/tags')).models.map((m) => m.name);

  return { models, loaded, unload, makeRoomFor, chat, pull, version, names, host: new URL(base).host };
}
