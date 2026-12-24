import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp, hostAllowed, waitForPort } from '../server.mjs';
import { openStore } from '../lib/db.mjs';
import { parseResults, isPublicAddress, fetchPublic, htmlToText } from '../lib/search.mjs';

const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 가짜 Ollama: 받은 요청을 기록하고, 정해 둔 대본대로 답한다.
async function fakeOllama() {
  const f = { chats: [], unloaded: [], loaded: new Set(), script: [], slow: false };
  const models = {
    'muse:30b': { capabilities: ['completion', 'vision', 'tools', 'thinking'], thinking: { values: ['low', 'medium', 'high', 'xhigh'], default: 'xhigh' } },
    'ink:26b': { capabilities: ['completion', 'vision', 'tools', 'thinking'], thinking: { values: [false, 'none', 'low', 'high'], default: 'high' } },
    'plain:1b': { capabilities: ['completion'] },
    'embed:1b': { capabilities: ['embedding'] },
  };
  const srv = http.createServer(async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    const b = raw ? JSON.parse(raw) : {};
    const json = (o) => res.end(JSON.stringify(o));
    if (req.url === '/api/tags') return json({ models: Object.keys(models).map((name) => ({ name, digest: models[name].digest ?? 'd', size: 2e10 })) });
    if (req.url === '/api/show') return json(models[b.model]);
    if (req.url === '/api/ps') return json({ models: [...f.loaded].map((name) => ({ name, size: 2e10 })) });
    if (req.url === '/api/generate') { f.unloaded.push(b.model); f.loaded.delete(b.model); return json({ done: true }); }
    if (req.url === '/api/chat') {
      f.chats.push(b); f.loaded.add(b.model);
      if (f.failChat) { res.statusCode = 500; return json({ error: f.failChat }); }
      const chunks = f.script.shift() ?? [{ content: '안녕' }, { content: '하세요' }];
      for (const m of chunks) {
        if (res.destroyed) return;
        if (m.error) return res.end(JSON.stringify({ error: m.error }) + '\n');
        if (m.drop) { await sleep(40); return res.destroy(); } // 앞 조각이 전달된 뒤에 끊는다
        if (m.end) return res.end();
        res.write(JSON.stringify({ message: { role: 'assistant', content: '', ...m }, done: false }) + '\n');
        if (f.slow) await sleep(40);
      }
      return res.end(JSON.stringify({ message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', eval_count: 10, eval_duration: 1e9 }) + '\n');
    }
    res.statusCode = 404; res.end('{}');
  });
  f.models = models;
  f.url = `http://127.0.0.1:${await listen(srv)}`;
  f.close = () => srv.close();
  return f;
}

async function setup(t, opts = {}) {
  const ollama = await fakeOllama();
  const app = createApp({ dbPath: ':memory:', ollamaUrl: ollama.url, search: opts.search ?? (async () => []) });
  const port = await listen(app.server);
  t.after(() => { app.server.closeAllConnections(); app.server.close(); ollama.close(); });
  const base = `http://127.0.0.1:${port}`;
  const api = async (path, method = 'GET', body, headers = {}) => {
    const res = await fetch(base + '/api' + path, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const done = async (cid) => { for (let i = 0; i < 200 && app.jobs.isActive(cid); i++) await sleep(10); return (await api(`/conversations/${cid}`)).body; };
  return { ollama, app, api, base, done };
}

test('대화: 답변과 생각 과정이 저장되고, 생각 강도를 항상 명시한다', async (t) => {
  const { ollama, api, done } = await setup(t);
  ollama.script.push([{ thinking: '음' }, { content: '첫 ' }, { content: '답변' }]);
  const r = await api('/chat', 'POST', { text: '안녕  반가워', model: 'muse:30b' });
  assert.equal(r.status, 200);
  assert.equal(r.body.conversation.title, '안녕 반가워');
  const c = await done(r.body.conversation.id);
  assert.deepEqual(c.messages.map((m) => [m.role, m.content, m.status]), [['user', '안녕  반가워', 'done'], ['assistant', '첫 답변', 'done']]);
  assert.equal(c.messages[1].thinking, '음');
  assert.equal(c.messages[1].stats.tokensPerSec, 10);
  assert.equal(ollama.chats[0].think, 'low', 'muse는 생략하면 xhigh라 low를 보내야 한다');
  assert.equal(ollama.chats[0].tools, undefined, '웹 검색은 기본으로 꺼져 있다');
  assert.equal(ollama.chats[0].messages[0].role, 'system');

  // 이어지는 대화는 앞의 내용을 함께 보낸다
  const r2 = await api('/chat', 'POST', { conversationId: c.id, text: '계속', think: 'high' });
  await done(c.id);
  assert.deepEqual(ollama.chats[1].messages.slice(1).map((m) => m.content), ['안녕  반가워', '첫 답변', '계속']);
  assert.equal(ollama.chats[1].think, 'high');
  assert.equal(r2.body.conversation.think, 'high');
});

test('모델 목록: 대화용 모델만, 생각 기본값은 빠른 쪽', async (t) => {
  const { api } = await setup(t);
  const { body } = await api('/state');
  assert.deepEqual(body.models.map((m) => [m.name, m.defaultThink]), [['muse:30b', 'low'], ['ink:26b', 'low'], ['plain:1b', null]]);
  assert.deepEqual(body.models[1].thinkValues, [false, 'low', 'high']);
  assert.equal((await api('/chat', 'POST', { text: 'x', model: 'nope' })).status, 400);
});

test('모델은 한 번에 하나만: 다른 모델을 먼저 내린다', async (t) => {
  const { ollama, api, done } = await setup(t);
  ollama.loaded.add('ink:26b');
  const r = await api('/chat', 'POST', { text: 'hi', model: 'muse:30b' });
  await done(r.body.conversation.id);
  assert.deepEqual(ollama.unloaded, ['ink:26b']);
  assert.equal((await api('/models/unload', 'POST', { model: 'muse:30b' })).status, 200);
  assert.deepEqual(ollama.unloaded, ['ink:26b', 'muse:30b']);
});

test('웹 검색: 도구 호출 → 검색 → 결과를 넣어 다시 답변, 출처 저장', async (t) => {
  const queries = [];
  const { ollama, api, done } = await setup(t, { search: async (q) => { queries.push(q); return [{ title: '기상청', url: 'https://weather.example/', snippet: '맑음', text: '서울 맑음 3도' }]; } });
  ollama.script.push([{ thinking: '검색 필요' }, { tool_calls: [{ function: { name: 'web_search', arguments: { query: '서울 날씨' } } }] }], [{ content: '맑고 3도입니다 [1]' }]);
  const r = await api('/chat', 'POST', { text: '서울 날씨', model: 'ink:26b', webSearch: true });
  const c = await done(r.body.conversation.id);
  assert.deepEqual(queries, ['서울 날씨']);
  assert.equal(ollama.chats[0].tools[0].function.name, 'web_search');
  const second = ollama.chats[1].messages;
  assert.equal(second.at(-2).tool_calls.length, 1);
  assert.deepEqual([second.at(-1).role, second.at(-1).tool_name], ['tool', 'web_search']);
  assert.match(second.at(-1).content, /\[1\] 기상청\nhttps:\/\/weather\.example\/\n서울 맑음 3도/);
  assert.equal(c.messages[1].content, '맑고 3도입니다 [1]');
  assert.deepEqual(c.messages[1].sources, [{ title: '기상청', url: 'https://weather.example/' }]);
  assert.equal(c.webSearch, true);
});

test('웹 검색 실패는 답변을 멈추지 않고, 검색 횟수에는 한도가 있다', async (t) => {
  let n = 0;
  const { ollama, api, done } = await setup(t, { search: async () => { n++; throw new Error('제한'); } });
  const call = [{ tool_calls: [{ function: { name: 'web_search', arguments: { query: 'q' } } }] }];
  ollama.script.push(call, call, call, call, [{ content: '끝' }]);
  const r = await api('/chat', 'POST', { text: 'q', model: 'ink:26b', webSearch: true });
  const c = await done(r.body.conversation.id);
  assert.equal(n, 3);
  assert.equal(ollama.chats.length, 4);
  assert.equal(ollama.chats[3].tools, undefined, '한도 뒤에는 도구 없이 답하게 한다');
  assert.match(ollama.chats[1].messages.at(-1).content, /Search failed: 제한/);
  assert.equal(c.messages[1].status, 'error', '끝까지 내용이 없으면 오류로 알린다');
});

test('중지: 그때까지의 답변을 남긴다. 실시간 스트림은 재연결해도 전체를 준다', async (t) => {
  const { ollama, api, base, app } = await setup(t);
  ollama.slow = true;
  ollama.script.push(Array.from({ length: 100 }, (_, i) => ({ content: `${i} ` })));
  const r = await api('/chat', 'POST', { text: '길게', model: 'plain:1b' });
  const cid = r.body.conversation.id;
  assert.equal((await api('/chat', 'POST', { conversationId: cid, text: '또' })).status, 409);
  await sleep(250);
  const res = await fetch(`${base}/api/conversations/${cid}/stream`);
  const reader = res.body.getReader();
  let text = '';
  while (!/event: delta/.test(text)) text += new TextDecoder().decode((await reader.read()).value);
  const snap = JSON.parse(/event: snapshot\ndata: (.*)\n/.exec(text)[1]);
  assert.match(snap.message.content, /^0 1 2 /, '늦게 연결해도 앞부분을 받는다');
  assert.equal((await api(`/conversations/${cid}/stop`, 'POST')).body.stopped, true);
  while (!/event: done/.test(text)) { const { value, done } = await reader.read(); if (done) break; text += new TextDecoder().decode(value); }
  assert.match(text, /event: done/);
  await app.jobs.idle();
  const m = (await api(`/conversations/${cid}`)).body.messages[1];
  assert.equal(m.status, 'stopped');
  assert.ok(m.content.startsWith('0 1 2 ') && m.content.length < 300);
  assert.equal(ollama.chats[0].think, undefined, '생각 기능이 없는 모델에는 think를 보내지 않는다');
});

test('대기 중인 답변은 바로 취소되고, 삭제한 대화는 남지 않는다', async (t) => {
  const { ollama, api, app } = await setup(t);
  ollama.slow = true;
  ollama.script.push(Array.from({ length: 30 }, () => ({ content: 'a' })));
  const a = await api('/chat', 'POST', { text: '1', model: 'plain:1b' });
  const b = await api('/chat', 'POST', { text: '2', model: 'plain:1b' });
  const list = (await api('/conversations')).body;
  assert.deepEqual(list.map((c) => c.active), [true, true]);
  await api(`/conversations/${b.body.conversation.id}/stop`, 'POST');
  assert.equal((await api(`/conversations/${b.body.conversation.id}`)).body.messages[1].status, 'stopped');
  assert.equal((await api(`/conversations/${a.body.conversation.id}`, 'DELETE')).status, 200);
  await app.jobs.idle();
  assert.equal(ollama.chats.length, 1, '취소한 대기 작업은 Ollama를 부르지 않는다');
  assert.deepEqual((await api('/conversations')).body.map((c) => c.id), [b.body.conversation.id]);
});

test('사진: 저장하고 모델에 base64로 넘긴다. 못 보는 모델은 거절', async (t) => {
  const { ollama, api, base, done } = await setup(t);
  const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
  assert.equal((await api('/chat', 'POST', { text: 'x', model: 'plain:1b', images: [{ mime: 'image/png', data: png }] })).status, 400);
  assert.equal((await api('/chat', 'POST', { text: 'x', model: 'ink:26b', images: [{ mime: 'image/svg+xml', data: png }] })).status, 400);
  const r = await api('/chat', 'POST', { text: '', model: 'ink:26b', images: [{ mime: 'image/png', data: png }] });
  await done(r.body.conversation.id);
  assert.deepEqual(ollama.chats[0].messages[1].images, [png]);
  const img = await fetch(`${base}/api/images/${r.body.user.images[0]}`);
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.equal(Buffer.from(await img.arrayBuffer()).toString('base64'), png);
});

test('다시 만들기, 이름 바꾸기, 설정 저장', async (t) => {
  const { ollama, api, done } = await setup(t);
  const r = await api('/chat', 'POST', { text: 'q', model: 'ink:26b' });
  const cid = r.body.conversation.id;
  await done(cid);
  ollama.script.push([{ content: '새 답' }]);
  await api(`/conversations/${cid}/regenerate`, 'POST', { model: 'muse:30b' });
  const c = await done(cid);
  assert.deepEqual(c.messages.map((m) => m.content), ['q', '새 답']);
  assert.equal(c.messages[1].model, 'muse:30b');
  assert.deepEqual(ollama.chats[1].messages.slice(1).map((m) => m.content), ['q']);
  const p = await api(`/conversations/${cid}`, 'PATCH', { title: ' 새 이름 ', think: 'xhigh', webSearch: true });
  assert.deepEqual([p.body.title, p.body.think, p.body.webSearch, p.body.updatedAt], ['새 이름', 'xhigh', true, c.updatedAt]);
});

test('접근 제한: 허용된 주소와 같은 출처만', async (t) => {
  const { api, base } = await setup(t);
  for (const [h, ok] of [['localhost:8787', true], ['127.0.0.1:8787', true], ['mac.tail1234.ts.net', true], ['evil.com', false], ['192.168.0.5:8787', false], ['ts.net.evil.com', false], ['', false]]) assert.equal(hostAllowed(h), ok, h);
  assert.equal((await api('/chat', 'POST', { text: 'x', model: 'ink:26b' }, { origin: 'https://evil.com' })).status, 403);
  assert.equal((await api('/state', 'GET', undefined, { 'tailscale-funnel-request': '?1' })).status, 403);
  const form = await fetch(base + '/api/chat', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{"text":"x"}' });
  assert.equal(form.status, 415);
  assert.equal((await fetch(base + '/..%2fserver.mjs')).status, 404);
  assert.equal((await fetch(base + '/api/nope')).status, 404);
  const page = await fetch(base + '/');
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
  assert.match(await page.text(), /포켓LLM/);
  assert.equal((await fetch(base + '/vendor/marked.js')).status, 200);
});

test('서버가 꺼졌다 켜지면 만들던 답변은 중단으로 표시한다', () => {
  const path = `${process.env.TMPDIR ?? '/tmp/'}pocket-test-${process.pid}.db`;
  let s = openStore(path);
  const c = s.createConversation({ title: 't', model: 'm', think: false, webSearch: false });
  const m = s.addMessage({ conversationId: c.id, role: 'assistant', status: 'streaming' });
  s.saveMessage({ ...m, content: '절반' });
  s.close();
  s = openStore(path);
  const after = s.getMessage(m.id);
  assert.deepEqual([after.status, after.content], ['error', '절반']);
  s.deleteConversation(c.id);
  assert.equal(s.getMessage(m.id), undefined);
  s.close();
});

test('검색: 결과 해석, 광고 제외, 사설 주소 차단', async () => {
  const html = `<div class="result results_links results_links_deep result--ad"><a rel="nofollow" class="result__a" href="//duckduckgo.com/y.js?ad=1">광고</a></div>
  <div class="result results_links results_links_deep web-result"><h2><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa%3Fb%3D1&amp;rut=x">제목 &amp; <b>굵게</b></a></h2><a class="result__snippet" href="x">요약 &#x27;글&#x27;</a></div>
  <div class="result results_links results_links_deep web-result"><a class="result__a" href="https://direct.example/">직접</a></div>
  <div class="result results_links web-result"><a class="result__a" href="javascript:alert(1)">나쁨</a></div>`;
  assert.deepEqual(parseResults(html), [{ title: '제목 & 굵게', url: 'https://example.com/a?b=1', snippet: "요약 '글'" }, { title: '직접', url: 'https://direct.example/', snippet: '' }]);
  assert.equal(htmlToText('<p>가<script>x()</script>나</p><style>a{}</style><div>다&nbsp;라</div>'), '가 나\n다 라');
  for (const ip of ['127.0.0.1', '10.0.0.1', '192.168.0.1', '172.20.1.1', '169.254.169.254', '100.100.100.100', '0.0.0.0', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '2002:7f00:1::']) assert.equal(isPublicAddress(ip), false, ip);
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700::1111']) assert.equal(isPublicAddress(ip), true, ip);
  await assert.rejects(fetchPublic('http://127.0.0.1:11434/api/tags'), /사설 주소/);
  await assert.rejects(fetchPublic('http://localhost:11434/api/tags'), /사설 주소/);
  await assert.rejects(fetchPublic('http://[::1]:11434/'), /사설 주소/);
  await assert.rejects(fetchPublic('file:///etc/passwd'), /지원하지 않는/);
});

test('포트를 다른 서버가 쓰고 있으면 기다렸다가 넘겨받는다', async () => {
  const busy = http.createServer(); const port = await listen(busy);
  const logs = []; let ready = false;
  const waiting = waitForPort(port, { interval: 30, log: (l) => logs.push(l) }).then(() => { ready = true; });
  await sleep(120);
  assert.equal(ready, false);
  assert.equal(logs.length, 1, '기다린다는 말은 한 번만 남긴다');
  busy.close(); await waiting;
  assert.equal(ready, true);
  await waitForPort(port, { log: () => assert.fail('비어 있으면 바로 지나간다') });
});

test('모델을 지우거나 업데이트해도 서버를 다시 켤 필요가 없고, 지난 대화는 남는다', async (t) => {
  const { ollama, api, done } = await setup(t);
  const r = await api('/chat', 'POST', { text: '안녕', model: 'ink:26b', think: 'high' });
  const cid = r.body.conversation.id;
  await done(cid);

  // 삭제: 목록에서 바로 사라진다
  delete ollama.models['ink:26b'];
  assert.deepEqual((await api('/state')).body.models.map((m) => m.name), ['muse:30b', 'plain:1b']);
  // 그 모델로 나눈 대화는 그대로 읽을 수 있다
  const kept = (await api(`/conversations/${cid}`)).body;
  assert.deepEqual([kept.model, kept.messages.length, kept.messages[1].model], ['ink:26b', 2, 'ink:26b']);
  // 지워진 모델로는 이어 쓸 수 없고, 이유를 알려준다
  const refused = await api('/chat', 'POST', { conversationId: cid, text: '계속' });
  assert.deepEqual([refused.status, refused.body.error], [400, '설치되지 않은 모델입니다: ink:26b']);
  assert.equal((await api(`/conversations/${cid}/regenerate`, 'POST', {})).status, 400);
  assert.equal((await api(`/conversations/${cid}`)).body.messages.length, 2, '거절된 요청은 대화를 건드리지 않는다');
  // 다른 모델을 고르면 같은 대화를 이어 간다. 그 모델에 없는 생각 강도는 기본값으로 바뀐다
  const moved = await api('/chat', 'POST', { conversationId: cid, text: '계속', model: 'muse:30b' });
  assert.deepEqual([moved.status, moved.body.conversation.model, moved.body.conversation.think], [200, 'muse:30b', 'high']);
  await done(cid);
  assert.deepEqual(ollama.chats.at(-1).messages.slice(1).map((m) => m.content), ['안녕', '안녕하세요', '계속']);

  // 업데이트(같은 이름, 새 내용): 바뀐 기능을 다시 읽는다
  ollama.models['muse:30b'] = { digest: 'new', capabilities: ['completion', 'thinking'], thinking: { values: [false, true], default: true } };
  const m = (await api('/state')).body.models.find((x) => x.name === 'muse:30b');
  assert.deepEqual([m.vision, m.tools, m.thinkValues, m.defaultThink], [false, false, [false, true], false]);
  // 대화에 저장된 'high'는 이제 없는 값이므로 기본값(끄기)으로 보낸다
  await api('/chat', 'POST', { conversationId: cid, text: '또' });
  await done(cid);
  assert.equal(ollama.chats.at(-1).think, false);

  // 새로 설치한 모델도 바로 보인다
  ollama.models['new:7b'] = { capabilities: ['completion'] };
  assert.ok((await api('/state')).body.models.some((x) => x.name === 'new:7b'));
});

test('메모리가 모자랄 때: 이유를 알려주고, 그때까지의 답변은 남긴다', async (t) => {
  const { ollama, api, done } = await setup(t);
  const ask = async (text) => { const r = await api('/chat', 'POST', { text, model: 'plain:1b' }); return (await done(r.body.conversation.id)).messages[1]; };
  const HINT = /메모리가 부족할 때 흔히 생기는 오류입니다/, DROPPED = /^답변 도중 모델과의 연결이 끊겼습니다\. 메모리가 부족해 모델이 종료됐을 수 있습니다/;

  // 1) 모델을 올리지 못함
  ollama.failChat = 'model requires more system memory (22.3 GiB) than is available (9.1 GiB)';
  let m = await ask('a');
  assert.deepEqual([m.status, m.content], ['error', '']);
  assert.match(m.error, /^Ollama 오류 \(500\): model requires more system memory \(22\.3 GiB\) than is available \(9\.1 GiB\)/);
  assert.match(m.error, HINT);
  ollama.failChat = 'something unrelated';
  assert.doesNotMatch((await ask('a2')).error, HINT);
  ollama.failChat = null;

  // 2) 답변 도중 Ollama가 오류를 알림
  ollama.script.push([{ content: '절반까지 ' }, { error: 'llama runner process has terminated: signal: killed' }]);
  m = await ask('b');
  assert.deepEqual([m.status, m.content], ['error', '절반까지 ']);
  assert.match(m.error, /signal: killed/); assert.match(m.error, HINT);

  // 3) 답변 도중 연결이 끊김 (모델 프로세스가 죽음)
  ollama.script.push([{ content: '여기까지 ' }, { drop: true }]);
  m = await ask('c');
  assert.deepEqual([m.status, m.content], ['error', '여기까지 ']);
  assert.match(m.error, DROPPED);

  // 4) 마무리 신호 없이 끝남: 잘린 답변을 정상 완료로 보여주지 않는다
  ollama.script.push([{ content: '끝이 없는 ' }, { end: true }]);
  m = await ask('d');
  assert.deepEqual([m.status, m.content], ['error', '끝이 없는 ']);
  assert.match(m.error, DROPPED);

  // 오류 뒤에도 다음 질문은 정상으로 처리한다
  m = await ask('e');
  assert.deepEqual([m.status, m.content, m.error], ['done', '안녕하세요', null]);
});
