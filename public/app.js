import { mathMarkdown, prepareMath } from './math.js';
import { createSetupUI, qrCanvas } from './setup.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter((k) => k != null)); return n; };
const icon = (name) => { const t = document.createElement('template'); t.innerHTML = `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`; return t.content.firstChild; };
const iconBtn = (name, label, onclick) => { const b = el('button', { type: 'button', className: 'icon', onclick }, icon(name)); b.setAttribute('aria-label', label); return b; };

const S = { models: [], loaded: [], conv: null, messages: [], model: null, think: null, webSearch: false, photos: [], files: [], live: null, sending: false, view: 0 };
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} } };

// 서버가 도는 컴퓨터를 부르는 말. 서버가 알려 준 것을 기억해 두었다가, 연결이 안 될 때의 안내에도 쓴다.
const HOSTS = { darwin: '맥', win32: 'PC' };
const host = () => HOSTS[store.get('platform')] ?? '컴퓨터';
// 이 기기의 이름(처음 열 때 지어 둔다). 서버는 질문을 보낸 기기에 답변 알림을 보낸다.
let device = null;
const deviceId = () => device ??= (() => {
  let d = store.get('device');
  if (!/^[\w-]{8,64}$/.test(d ?? '')) { d = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''); store.set('device', d); }
  return d;
})();
// 조회 요청 보내기. 앱이 뒤에 있는 사이 연결이 조용히 죽어 있으면, 브라우저는 그 죽은 연결에 다시 보내고 답을 기다리기만 한다.
// 크롬은 10초 넘게 조용하던 연결에 새 요청이 실릴 때에만 연결이 살아 있는지 확인하고, 10초 안에 답이 없으면 연결을 버린 뒤
// 기다리던 요청들을 새 연결로 다시 보내 준다. 그래서 첫 요청은 끊지 않고 두고, 그 확인이 되도록 일찍 시작되게 2.5초마다 하나씩 더 보낸다
// (전에는 6초에 끊고 4초 뒤 다시 보내서, 재 보니 되살아나는 데 17초가 걸렸다). cache: 'no-store'가 없으면 같은 주소의 요청은
// 브라우저가 앞의 것이 끝날 때까지 줄을 세워서 실제로는 나가지 않는다.
// 요청이 기다릴 틈도 없이 바로 실패하면 정말 닿지 않는 것이므로 세 번 만에 그만둔다.
const GET_AGAIN = [2500, 5000, 7500, 10000, 12500], GET_LIMIT = 22000;
function get(url) {
  return new Promise((resolve, reject) => {
    const alive = new Set(), timers = new Set(); let over = false, fails = 0;
    const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); };
    const end = (fn, v) => { if (over) return; over = true; for (const t of timers) clearTimeout(t); for (const c of alive) c.abort(); fn(v); };
    const one = (limit) => {
      if (over) return;
      const c = new AbortController(); alive.add(c);
      if (limit) later(() => c.abort(), limit);
      fetch(url, { signal: c.signal, cache: 'no-store' }).then((r) => { alive.delete(c); end(resolve, r); }, () => { // 답한 요청은 끊지 않는다(본문을 아직 읽어야 한다)
        alive.delete(c);
        if (over || c.signal.aborted) return; // 우리가 끊은 것
        if (++fails >= 3) return end(reject);
        if (!alive.size) later(() => one(5000), 700);
      });
    };
    one(0);
    for (const at of GET_AGAIN) later(() => one(5000), at);
    later(() => end(reject), GET_LIMIT);
  });
}
// 앱으로 막 돌아왔을 때는 다시 연결하는 데 몇 초가 걸릴 수 있다. 그동안에는 '연결할 수 없습니다' 대신 다시 연결하는 중이라고만 알린다.
let wakeUntil = 0, rejoining = false;
const waking = () => { wakeUntil = Date.now() + GET_LIMIT + 1000; };
const rejoinText = () => `다시 연결하는 중입니다.${S.live ? ` 답변은 ${host()}에서 계속 만들어지고 있습니다.` : ''}`;
async function api(path, { method = 'GET', body } = {}) {
  let res;
  // 서버가 응답하지 않으면 한참 기다리게 되므로, 조회는 3.5초가 지나면 연결 안내부터 보여 준다.
  // 보내기는 파일을 올리느라 오래 걸릴 수 있어 끊지 않는다.
  const isGet = method === 'GET', slow = isGet && setTimeout(() => { if (Date.now() < wakeUntil && $('offline').hidden) { rejoining = true; notice(rejoinText()); } else offline(true); }, 3500);
  try {
    res = isGet ? await get('/api' + path) : await fetch('/api' + path, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), 'x-pocket-device': deviceId() }, body: body && JSON.stringify(body) });
  } catch { throw Object.assign(new Error(`${host()}에 연결할 수 없습니다.`), { offline: true }); } finally { clearTimeout(slow); }
  if (!$('offline').hidden) offline(false);
  if (rejoining) { rejoining = false; notice(); }
  const data = await res.json().catch(() => ({}));
  // 포켓LLM 서버가 꺼져 있으면 Tailscale이 대신 502~504를 돌려준다.
  const down = !data.error && res.status >= 502 && res.status <= 504;
  if (!res.ok) throw Object.assign(new Error(down ? `${host()}의 포켓LLM 서버가 꺼져 있습니다. 서버를 다시 켜 주세요. 코드를 외장 드라이브에 두었다면 연결되어 있는지도 확인하세요.` : data.error ?? `서버 오류 (${res.status})`), { status: res.status });
  return data;
}
const NO_MODELS = "AI 모델이 없습니다. 포켓LLM이 설치된 컴퓨터에서 왼쪽 위 메뉴의 '모델 받기'로 받아 주세요.";
// 다른 알릴 것이 없는 동안에는, 모델이 하나도 없다는 안내를 계속 보여 준다.
let noModels = false;
function notice(msg) { msg ||= noModels ? NO_MODELS : ''; $('notice').textContent = msg; $('notice').hidden = !msg; }
// 연결이 안 되는 경우는 따로 안내한다(Tailscale 열기, 자동으로 다시 연결).
const report = (e) => { if (e.offline) offline(true); else notice(e.message); };
const attempt = (fn) => async (...a) => { try { const r = await fn(...a); notice(); return r; } catch (e) { report(e); } };

/* ---------- 모델과 생각 강도 ---------- */
const THINK = new Map([[false, ['끄기', '바로 답합니다']], ['none', ['끄기', '바로 답합니다']], ['minimal', ['최소', '아주 짧게 생각합니다']], ['low', ['낮음', '빠르게 답합니다']], ['medium', ['보통', '속도와 정확도의 균형']], ['high', ['높음', '어려운 질문에 좋습니다']], ['xhigh', ['매우 높음', '오래 걸립니다']], ['max', ['최대', '가장 오래 걸립니다']], [true, ['켜기', '생각한 뒤 답합니다']]]);
const shortName = (n) => n.replace(/:latest$/, '');
// 메모리는 맥이 표시하는 단위(32GB 맥 = 32)에 맞춘다.
const gb = (n) => { const g = n / 2 ** 30; return (g >= 10 ? Math.round(g) : g.toFixed(1)) + 'GB'; };
const curModel = () => S.models.find((m) => m.name === S.model);

function syncControls() {
  const m = curModel(), busy = !!S.live;
  $('modelName').textContent = m ? shortName(m.name) : S.models.length ? '모델 선택' : '모델 없음';
  $('modelWarn').hidden = m?.fit !== 'short';
  $('attachBtn').disabled = !m;
  $('webBtn').disabled = !m?.tools;
  $('webBtn').setAttribute('aria-pressed', !!(S.webSearch && m?.tools));
  $('thinkBtn').hidden = !m?.thinkValues.length;
  $('thinkLabel').textContent = `생각 ${THINK.get(S.think)?.[0] ?? S.think ?? ''}`.trim();
  const btn = $('sendBtn');
  btn.querySelector('use').setAttribute('href', busy ? '#i-stop' : '#i-send');
  btn.setAttribute('aria-label', busy ? '답변 중지' : '보내기');
  btn.disabled = busy ? false : S.sending || !m || !($('input').value.trim() || S.photos.length || S.files.length);
  attachNote();
}
function pickModel(name, think) {
  S.model = name;
  const m = curModel();
  S.think = m ? (m.thinkValues.includes(think) ? think : m.defaultThink) : null;
  syncControls();
}
function setPlatform(name) { if (name && name !== store.get('platform')) { store.set('platform', name); if (!S.messages.length) renderAll(); } }
// 이 화면을 받았을 때의 화면 버전(서버가 첫 화면에 적어 준다). 서버가 알려 주는 지금 버전과 다르면 화면 파일이 바뀐 것이다.
// 휴대폰에 설치한 앱은 한번 열면 며칠씩 화면을 다시 받지 않으므로, 알아챘을 때 스스로 새로 받는다.
// 읽던 화면이 갑자기 바뀌지 않게, 처음 열 때와 앱으로 돌아올 때만 확인한다. 쓰던 글이나 진행 중인 답변이 있으면 건드리지 않고 다음에 다시 본다.
const UI = document.querySelector('meta[name="pocket-ui"]')?.content;
const tried = { get: () => { try { return sessionStorage.getItem('uiTried'); } catch { return null; } }, set: (v) => { try { sessionStorage.setItem('uiTried', v); } catch {} } };
const inUse = () => !!(S.live || S.sending || S.editing || $('input').value || S.photos.length || S.files.length || document.querySelector('dialog[open]'));
const refill = () => new Promise((resolve) => { // 저장해 둔 화면 파일을 모두 새로 받게 한다(느린 연결에서 예전 파일이 다시 나오지 않게)
  const sw = navigator.serviceWorker?.controller; if (!sw) return resolve();
  const ch = new MessageChannel(), t = setTimeout(resolve, 8000);
  ch.port1.onmessage = () => { clearTimeout(t); resolve(); };
  sw.postMessage({ refresh: true }, [ch.port2]);
});
let updating = false, uiNow = null;
async function checkUi() {
  const now = uiNow;
  if (!now || !UI || UI === '__UI__' || now === UI || updating) return;
  if (tried.get() === now) return notice('새 버전이 있습니다. 앱을 완전히 닫았다가 다시 열면 적용됩니다.'); // 새로 받아 봤는데도 예전 화면이다
  if (inUse()) return;
  updating = true; tried.set(now);
  await refill();
  location.reload();
}
async function refreshState() {
  const st = await api('/state');
  uiNow = st.ui;
  S.models = st.models; S.loaded = st.loaded; S.memory = st.memory;
  setPlatform(st.platform);
  // 처음 설치한 사람은 모델이 하나도 없을 수 있다. 받는 방법을 알려 주고, 받으면 안내를 내린다.
  const had = noModels; noModels = !S.models.length;
  if (noModels || had) notice();
  if (!curModel()) {
    const saved = store.get('model');
    pickModel(S.models.some((m) => m.name === saved) ? saved : st.defaultModel);
  } else syncControls();
}
// 이미 있는 대화의 설정은 서버에도 저장해, 다른 기기에서 열어도 같게 보인다.
const saveSettings = () => S.conv && api(`/conversations/${S.conv.id}`, { method: 'PATCH', body: { model: S.model, think: S.think, webSearch: S.webSearch } }).catch(report);

function openSheet(...nodes) { $('sheetBody').replaceChildren(...nodes.filter(Boolean)); if (!$('sheet').open) $('sheet').showModal(); }
const closeSheet = () => $('sheet').close();
function option(title, sub, on, onclick, extra) {
  return el('div', { className: 'opt' + (on ? ' on' : '') }, el('button', { type: 'button', onclick }, el('b', { textContent: title }), sub ? el('small', { textContent: sub }) : null), extra);
}
function modelSheet() {
  const rows = S.models.map((m) => {
    const live = S.loaded.find((l) => l.name === m.name);
    const off = live && el('button', { type: 'button', className: 'text', textContent: '내리기', onclick: async (e) => {
      const b = e.currentTarget; b.disabled = true; b.textContent = '내리는 중';
      try { await api('/models/unload', { method: 'POST', body: { model: m.name } }); await refreshState(); modelSheet(); }
      catch (err) { closeSheet(); report(err); }
    } });
    const note = live ? `메모리에 올라감, ${gb(live.size)} 사용 중` : `약 ${gb(m.needs)} 필요` + (m.fit === 'short' ? ' · 메모리 부족, 매우 느릴 수 있음' : m.fit === 'tight' ? ' · 메모리 빠듯함' : '');
    const row = option(shortName(m.name), note, m.name === S.model, () => { pickModel(m.name, S.think); store.set('model', m.name); saveSettings(); closeSheet(); }, off);
    if (m.fit === 'short' || m.fit === 'tight') row.classList.add(m.fit);
    return row;
  });
  const mem = S.memory?.available != null ? `지금 여유 메모리 약 ${gb(S.memory.available)} (전체 ${gb(S.memory.total)}). ` : '';
  openSheet(el('h2', { textContent: '모델' }), el('p', { className: 'hint', textContent: mem + '한 번에 하나만 올리며, 올라가 있던 모델은 먼저 내립니다. 바꾸면 첫 답변까지 1분 정도 걸릴 수 있습니다.' }), ...rows,
    setupUI.local ? option('다른 모델 받기', '', false, () => { closeSheet(); attempt(setupUI.models)(); }) : null);
}
$('modelBtn').onclick = async () => { modelSheet(); try { await refreshState(); if ($('sheet').open) modelSheet(); notice(); } catch (e) { closeSheet(); report(e); } };
$('thinkBtn').onclick = () => openSheet(el('h2', { textContent: '생각 강도' }), el('p', { className: 'hint', textContent: '높을수록 꼼꼼하지만 느립니다.' }),
  ...curModel().thinkValues.map((v) => { const [t, d] = THINK.get(v) ?? [String(v), '']; return option(t, d, v === S.think, () => { S.think = v; syncControls(); saveSettings(); closeSheet(); }); }));
$('webBtn').onclick = () => { S.webSearch = !S.webSearch; syncControls(); saveSettings(); };
for (const d of [$('sheet'), $('drawer')]) d.addEventListener('click', (e) => {
  if (e.target !== d) return;
  const r = d.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) d.close();
});

/* ---------- 메시지 표시 ---------- */
marked.use({ gfm: true, breaks: true });
// "1~4도", "12~15시" 같은 범위 표기가 취소선이 되지 않도록, 물결표 두 개(~~글~~)만 취소선으로 본다.
marked.use({ tokenizer: { del(src) {
  const m = /^~~(?=[^\s~])([\s\S]*?[^\s~])~~(?!~)/.exec(src);
  if (m) return { type: 'del', raw: m[0], text: m[1], tokens: this.lexer.inlineTokens(m[1]) };
} } });
marked.use(mathMarkdown);
// 수식과 코드 색칠은 위험한 HTML을 걸러 낸 뒤의 화면에 그린다(두 라이브러리가 만드는 HTML은 글자를 스스로 안전하게 바꾼다).
// 답변이 흐르는 동안 같은 수식과 코드를 80ms마다 다시 그리게 되므로, 한 번 만든 결과를 기억해 둔다.
const mathCache = new Map(), codeCache = new Map();
function remember(cache, key, limit, make) {
  let v = cache.get(key);
  if (v !== undefined) { cache.delete(key); cache.set(key, v); return v; } // 방금 쓴 것을 맨 뒤로 보내, 오래 안 쓴 것부터 버린다
  try { v = make(); } catch { v = null; }
  if (cache.size >= limit) cache.delete(cache.keys().next().value);
  cache.set(key, v);
  return v;
}
// 그리지 못하는 수식(문법이 틀렸거나 라이브러리를 못 불러왔을 때)은 원래 글자 그대로 둔다.
function drawMath(n) {
  const tex = n.dataset.tex, display = n.classList.contains('block');
  if (!window.katex || !tex || tex.length > 4000) return;
  // trust: false면 링크나 그림을 넣는 명령을 쓰지 못한다. maxExpand와 maxSize는 끝없이 늘어나는 매크로와 화면을 덮는 상자를 막는다.
  const html = remember(mathCache, (display ? 'D' : 'I') + tex, 300, () => katex.renderToString(tex, { displayMode: display, throwOnError: true, strict: 'ignore', trust: false, maxExpand: 300, maxSize: 20 }));
  if (html) { n.innerHTML = html; n.classList.add('ok'); }
}
// 언어가 적혀 있고 아는 언어일 때만 색칠한다(언어를 짐작하게 하면 긴 코드에서 느리다).
function paintCode(code, name) {
  const text = code.textContent;
  if (!window.hljs?.getLanguage(name) || text.length > 60000) return;
  const html = remember(codeCache, name + '\n' + text, 40, () => hljs.highlight(text, { language: name, ignoreIllegals: true }).value);
  if (html != null) code.innerHTML = html;
}
DOMPurify.addHook('afterSanitizeAttributes', (n) => { if (n.tagName === 'A') { n.target = '_blank'; n.rel = 'noopener noreferrer'; } });
// class는 이 화면이 쓰는 것(수식 자리, 코드 언어)만 남긴다. 답변이 앱의 모양을 흉내 내지 못하게 한다.
DOMPurify.addHook('uponSanitizeAttribute', (n, data) => {
  if (data.attrName === 'class') data.attrValue = data.attrValue.split(/\s+/).filter((c) => c === 'tex' || c === 'block' || /^language-[\w+#-]+$/.test(c)).join(' ');
});
// 바깥 주소를 불러올 수 있는 태그와 속성은 CSP가 막아 주지만, 여기서도 뺀다.
const FORBID_TAGS = ['style', 'form', 'input', 'button', 'textarea', 'select', 'option', 'optgroup', 'datalist', 'fieldset', 'legend', 'label', 'img', 'picture', 'source', 'track', 'map', 'area', 'svg', 'video', 'audio', 'canvas', 'dialog', 'template', 'marquee'];
const FORBID_ATTR = ['style', 'id', 'name', 'background', 'src', 'srcset', 'poster'];
function renderMarkdown(target, text) {
  prepareMath(text);
  target.innerHTML = DOMPurify.sanitize(marked.parse(text), { USE_PROFILES: { html: true }, FORBID_TAGS, FORBID_ATTR });
  for (const pre of target.querySelectorAll('pre')) {
    const code = pre.querySelector('code') ?? pre;
    const name = /language-([\w+#-]+)/.exec(code.className)?.[1], lang = name ?? '코드';
    if (name) paintCode(code, name);
    const box = el('div', { className: 'code' });
    pre.replaceWith(box);
    box.append(el('div', { className: 'code-head' }, el('span', { textContent: lang }), el('button', { type: 'button', textContent: '복사', onclick: (e) => copy(code.textContent, e.currentTarget) })), pre);
  }
  for (const n of target.querySelectorAll('.tex')) drawMath(n);
  for (const t of target.querySelectorAll('table')) { const w = el('div', { className: 'table' }); t.replaceWith(w); w.append(t); }
}
async function copy(text, btn) {
  try { await navigator.clipboard.writeText(text); }
  catch { const t = el('textarea', { value: text }); document.body.append(t); t.select(); document.execCommand('copy'); t.remove(); }
  const old = [...btn.childNodes]; btn.replaceChildren('복사됨'); btn.style.fontSize = '12px';
  setTimeout(() => { btn.replaceChildren(...old); btn.style.fontSize = ''; }, 1300);
}
const PHASE = { queued: '다른 답변이 끝나기를 기다리는 중', loading: '모델 준비 중', reading: '모델을 준비하고 첨부 파일을 읽는 중', thinking: '생각하는 중', searching: '웹 검색 중' };
const fmtElapsed = (ms) => { const s = Math.floor(ms / 1000); return s < 60 ? `${s}초` : `${Math.floor(s / 60)}분 ${s % 60}초`; };
// 지금 모델보다 확실히 작은 모델 가운데 가장 작은 것
function smallerModel(name) {
  const cur = S.models.find((m) => m.name === name);
  const alt = S.models.filter((m) => cur && m.size < cur.size * 0.8).sort((a, b) => a.size - b.size)[0];
  return alt ? shortName(alt.name) : null;
}
function phaseHint(ph, model) {
  const alt = smallerModel(model), tip = alt ? ` 중지하고 더 작은 모델(${alt})을 골라 보세요.` : '';
  if (ph.fit === 'short') return '여유 메모리가 이 모델에 많이 모자랍니다. 답이 매우 늦거나 나오지 않을 수 있습니다.' + tip;
  if (ph.slow && ph.attached) return '첨부한 내용이 길면 읽는 데 1~2분 걸릴 수 있습니다. 메모리가 부족하면 더 오래 걸립니다.';
  if (ph.slow) return '모델 준비가 오래 걸리고 있습니다. 큰 모델을 처음 올릴 때는 1~2분 걸릴 수 있고, 메모리가 부족하면 더 오래 걸립니다.' + tip;
  if (ph.fit === 'tight') return '여유 메모리가 빠듯해서 첫 답변이 평소보다 늦을 수 있습니다.';
  return '';
}

// 첨부 파일이 모델에 얼마나 전달되는지
const count = (n) => n.toLocaleString('ko-KR');
function fileNote(f) {
  const base = [f.kind, f.detail].filter(Boolean).join(' · ');
  const state = !f.used ? '분량 한도로 읽지 못함' : f.used < f.chars ? `앞부분 ${Math.max(1, Math.floor(f.used / f.chars * 100))}%만 읽음` : `${count(f.chars)}자`;
  return `${base} · ${state}`;
}
function fileChip(f) {
  const b = el('button', { type: 'button', className: 'file' + (f.used < f.chars ? ' part' : ''), onclick: () => showFile(f) }, icon('file'), el('span', {}, el('b', { textContent: f.name }), el('small', { textContent: fileNote(f) })));
  b.setAttribute('aria-label', `${f.name}, ${fileNote(f)}. 읽은 내용 보기`);
  return b;
}
const showFile = attempt(async (f) => {
  openSheet(el('h2', { textContent: f.name }), el('p', { className: 'hint', textContent: '읽은 내용을 불러오는 중입니다.' }));
  let d;
  try { d = await api(`/files/${f.id}`); } catch (e) { closeSheet(); throw e; }
  const how = !d.used ? '분량 한도 때문에 이 파일의 내용은 모델에 전달되지 않습니다.'
    : d.used < d.chars ? `전체 ${count(d.chars)}자 가운데 앞 ${count(d.used)}자까지만 모델에 전달됩니다.` : `전체 ${count(d.chars)}자가 모델에 전달됩니다.`;
  if ($('sheet').open) openSheet(el('h2', { textContent: d.name }), el('p', { className: 'hint', textContent: `${[d.kind, d.detail].filter(Boolean).join(' · ')}. 파일에서 읽어 낸 글자입니다. ${how}` }),
    el('div', { className: 'filetext', textContent: d.text + (d.more ? '\n\n… (이하 줄임)' : ''), tabIndex: 0 }));
});

/* ---------- 버전 넘기기, 질문 고쳐 보내기 ---------- */
// 질문을 고쳐 보내거나 답변을 다시 만들어도 예전 것은 남는다. 화살표로 오간다.
function versionNav(m) {
  const all = m.versions ?? [], i = all.indexOf(m.id);
  if (all.length < 2 || i < 0) return null;
  const arrow = (d, name, label) => { const b = iconBtn(name, label, () => selectVersion(all[i + d])); b.disabled = !all[i + d]; return b; };
  const count = el('span', { textContent: `${i + 1}/${all.length}` }); count.setAttribute('aria-label', `${all.length}개 가운데 ${i + 1}번째`);
  return el('span', { className: 'versions' }, arrow(-1, 'prev', '이전 버전'), count, arrow(1, 'next', '다음 버전'));
}
const selectVersion = attempt(async (id) => {
  if (S.live) throw new Error('답변이 끝난 뒤에 다른 버전을 볼 수 있습니다.');
  const cid = S.conv.id, view = S.view;
  const c = await api(`/conversations/${cid}/select`, { method: 'POST', body: { messageId: id } });
  if (view !== S.view || S.conv?.id !== cid) return;
  S.editing = null; stick = false; show(c); // 보던 자리에 그대로 둔다
});
S.editing = null; // 고치는 중인 질문 { id, text }. 화면을 다시 그려도 쓰던 글이 남게 여기에 둔다.
const fitHeight = (ta) => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; };
function startEdit(m) {
  if (S.live) return notice('답변이 끝난 뒤에 고칠 수 있습니다.');
  S.editing = { id: m.id, text: m.content };
  renderAll();
  // 휴대폰에서 키보드가 올라오려면 누른 그 자리에서 바로 초점을 줘야 한다.
  const ta = $('messages').querySelector('.editor textarea');
  if (!ta) return;
  fitHeight(ta); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
  ta.scrollIntoView({ block: 'nearest' });
  setTimeout(() => { if (document.activeElement === ta) ta.scrollIntoView({ block: 'nearest' }); }, 400); // 키보드가 올라온 뒤에 한 번 더
}
function stopEdit() { S.editing = null; renderAll(); }
const submitEdit = attempt(async (m) => {
  if (S.live || S.sending || !S.conv || S.editing?.id !== m.id) return;
  const cid = S.conv.id, view = S.view;
  S.sending = true; syncControls();
  try {
    await api(`/conversations/${cid}/edit`, { method: 'POST', body: { messageId: m.id, text: S.editing.text, model: S.model, think: S.think, webSearch: S.webSearch } });
    S.editing = null;
    if (view === S.view && S.conv?.id === cid) { stick = true; await reload(cid); }
  } finally { S.sending = false; syncControls(); }
});
function editor(m) {
  const ed = S.editing;
  const ta = el('textarea', { value: ed.text, rows: 1 }); ta.setAttribute('aria-label', '질문 고치기');
  const empty = () => !ta.value.trim() && !m.images.length && !m.files?.length;
  const save = el('button', { type: 'button', className: 'btn', textContent: '보내기', disabled: empty() });
  save.onclick = async () => { save.disabled = true; await submitEdit(m); if (S.editing === ed) save.disabled = empty(); };
  ta.oninput = () => { ed.text = ta.value; fitHeight(ta); save.disabled = empty(); };
  ta.onkeydown = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); stopEdit(); }
    // 키보드가 달린 컴퓨터에서는 Enter로 보낸다(한글을 조합하는 중의 Enter는 빼고).
    else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229 && matchMedia('(pointer: fine)').matches) { e.preventDefault(); if (!save.disabled) save.click(); }
  };
  requestAnimationFrame(() => fitHeight(ta));
  return el('div', { className: 'editor' }, ta, el('div', { className: 'row' },
    el('small', { textContent: '고쳐 보내면 답변을 새로 만듭니다. 예전 질문과 답변은 화살표로 다시 볼 수 있습니다.' }),
    el('button', { type: 'button', className: 'btn ghost', textContent: '취소', onclick: stopEdit }), save));
}
function photoButton(all, i, label) {
  const b = el('button', { type: 'button', className: 'photo', onclick: () => openViewer(all, i) }, el('img', { src: all[i], alt: '' }));
  b.setAttribute('aria-label', `${label} ${i + 1} 크게 보기`);
  return b;
}
function userView(m) {
  const srcs = m.images.map((id) => `/api/images/${id}`);
  const photos = srcs.length ? el('div', { className: 'photos' }, ...srcs.map((_, i) => photoButton(srcs, i, '보낸 사진'))) : null;
  const files = m.files?.length ? el('div', { className: 'files' }, ...m.files.map(fileChip)) : null;
  if (S.editing?.id === m.id) return tagged(el('div', { className: 'user editing' }, photos, files, editor(m)), m);
  let body = null, more = null;
  if (m.content) {
    const long = m.content.length > 1200 || m.content.split('\n').length > 16;
    body = el('div', { className: 'text-body' + (long ? ' clamp' : ''), textContent: m.content });
    if (long) {
      more = el('button', { type: 'button', className: 'more', textContent: '더 보기', onclick: () => { const folded = body.classList.toggle('clamp'); more.textContent = folded ? '더 보기' : '접기'; more.setAttribute('aria-expanded', !folded); } });
      more.setAttribute('aria-expanded', 'false');
    }
  }
  const foot = el('div', { className: 'foot' }, versionNav(m),
    m.content ? iconBtn('copy', '보낸 글 복사', (e) => copy(m.content, e.currentTarget)) : null,
    iconBtn('edit', '고쳐서 다시 보내기', () => startEdit(m)));
  return tagged(el('div', { className: 'user' }, photos, files, body, more, foot), m);
}
// 검색에서 찾은 메시지로 바로 갈 수 있게 메시지마다 id를 적어 둔다.
function tagged(node, m) { node.dataset.id = m.id; return node; }
function assistantView(m) {
  // 흐른 시간은 매초 바뀌므로 화면 낭독기가 읽지 않게 따로 둔다.
  const label = el('span'), timer = el('span', { className: 'elapsed' }); timer.setAttribute('aria-hidden', 'true');
  const phase = el('div', { className: 'phase' }, label, timer); phase.setAttribute('role', 'status');
  const hint = el('div', { className: 'phase-hint', hidden: true }); hint.setAttribute('role', 'status');
  const thinkBody = el('div', { className: 'think-body' });
  const think = el('details', { className: 'think' }, el('summary', { textContent: '생각 과정' }), thinkBody);
  const md = el('div', { className: 'md' });
  const tail = el('div');
  const root = tagged(el('div', { className: 'assistant' }, think, md, phase, hint, tail), m);
  let last = null;
  const view = {
    root, m,
    paintPhase() {
      const ph = view.ph, show = view.m.status === 'streaming' && !!ph && ph.phase !== 'writing';
      phase.hidden = !show;
      const waiting = show && (ph.phase === 'loading' || ph.phase === 'queued') && ph.startedAt;
      const elapsed = waiting ? Date.now() - ph.startedAt : 0;
      const text = show ? (PHASE[ph.phase === 'loading' && ph.attached ? 'reading' : ph.phase] ?? '') + (ph.detail ? `: ${ph.detail}` : '') : '';
      if (label.textContent !== text) label.textContent = text;
      timer.textContent = elapsed >= 5000 ? ` · ${fmtElapsed(elapsed)}` : '';
      const h = show && ph.phase === 'loading' ? phaseHint(ph, view.m.model) : '';
      hint.hidden = !h;
      if (hint.textContent !== h) hint.textContent = h;
    },
    update(ph) {
      const m = view.m;
      think.hidden = !m.thinking.trim();
      if (thinkBody.textContent !== m.thinking) thinkBody.textContent = m.thinking;
      if (last !== m.content) { renderMarkdown(md, m.content); last = m.content; }
      const running = m.status === 'streaming';
      view.ph = ph; view.paintPhase();
      tail.replaceChildren();
      if (m.sources.length) tail.append(el('details', { className: 'sources' }, el('summary', { textContent: `찾아본 페이지 ${m.sources.length}개` }), el('ol', {}, ...m.sources.map((s) => el('li', {}, el('a', { href: /^https?:\/\//i.test(s.url) ? s.url : '#', target: '_blank', rel: 'noopener noreferrer', textContent: s.title || s.url }))))));
      if (m.status === 'error') tail.append(el('div', { className: 'err', textContent: m.error }));
      if (m.status === 'stopped') tail.append(el('div', { className: 'stopped', textContent: '답변을 중지했습니다.' }));
      if (m.stats?.truncated) tail.append(el('div', { className: 'stopped', textContent: '길이 한도에 닿아 답변이 끊겼습니다.' }));
      if (running) return;
      const foot = el('div', { className: 'foot' }, versionNav(m));
      if (m.content) foot.append(iconBtn('copy', '답변 복사', (e) => copy(m.content, e.currentTarget)));
      if (S.messages.at(-1)?.id === m.id) foot.append(iconBtn('redo', '답변 다시 만들기', regenerate));
      foot.append(el('span', { textContent: [shortName(m.model ?? ''), m.stats?.tokensPerSec && `초당 ${m.stats.tokensPerSec}토큰`].filter(Boolean).join(', ') }));
      tail.append(foot);
    },
  };
  return view;
}
let views = new Map();
function renderAll() {
  views = new Map();
  if (!S.messages.length) $('messages').replaceChildren(el('div', { className: 'empty' }, el('h1', { textContent: '무엇을 도와드릴까요?' }), el('p', { textContent: `대화는 내 ${host()}에서만 처리하고 저장합니다.` }), installCard()));
  else $('messages').replaceChildren(...S.messages.map((m) => {
    if (m.role === 'user') return userView(m);
    const v = assistantView(m); views.set(m.id, v); v.update(); return v.root;
  }));
}

/* ---------- 스크롤 ---------- */
const sc = $('scroll');
let stick = true;
const atBottom = () => sc.scrollHeight - sc.scrollTop - sc.clientHeight < 60;
const toBottom = () => { sc.scrollTop = sc.scrollHeight; };
sc.addEventListener('scroll', () => { stick = atBottom(); $('toBottom').hidden = stick; }, { passive: true });
$('toBottom').onclick = () => { stick = true; toBottom(); };
new ResizeObserver(() => { if (stick) toBottom(); }).observe($('messages'));
new ResizeObserver(() => { document.documentElement.style.setProperty('--composer-h', $('composer').offsetHeight + 'px'); if (stick) toBottom(); }).observe($('composer'));

/* ---------- 실시간 답변 ---------- */
const STREAM_QUIET = 12000; // 서버는 5초마다 살아 있다는 신호를 보낸다
function detach() { S.live?.es.close(); clearTimeout(S.live?.timer); clearTimeout(S.live?.lost); clearInterval(S.live?.tick); S.live = null; }
function attach(cid) {
  detach();
  const es = new EventSource(`/api/conversations/${cid}/stream`);
  const live = S.live = { es, cid, phase: { phase: 'loading' }, timer: null, view: null, heard: Date.now(), lost: null };
  const mine = () => S.live === live;
  const stamp = (p) => ({ ...p, startedAt: Date.now() - (p.elapsed ?? 0) });
  live.tick = setInterval(() => {
    if (!mine()) return;
    live.view?.paintPhase();
    // 한동안 아무 신호도 없으면 연결이 조용히 죽은 것이다(끊겼다는 알림조차 오지 않는다). 대화를 다시 읽어 새로 잇는다.
    if (Date.now() - live.heard > STREAM_QUIET && document.visibilityState === 'visible') { live.heard = Date.now(); waking(); reload(cid); }
  }, 1000);
  const paint = () => { live.timer = null; if (mine()) live.view?.update(live.phase); };
  const soon = () => { live.timer ??= setTimeout(paint, 80); };
  const on = (type, fn) => es.addEventListener(type, (e) => { if (!mine()) return; live.heard = Date.now(); clearTimeout(live.lost); live.lost = null; fn(JSON.parse(e.data)); });
  on('ping', () => {});
  on('snapshot', ({ message, phase }) => {
    const i = S.messages.findIndex((m) => m.id === message.id);
    if (i < 0) return reload(cid);
    S.messages[i] = message;
    live.view = views.get(message.id); live.view.m = message; live.phase = stamp(phase);
    notice(); paint();
  });
  on('phase', (p) => { live.phase = stamp(p); soon(); });
  on('delta', ({ c, t }) => { const m = live.view?.m; if (!m) return; m.content += c; m.thinking += t; soon(); });
  on('sources', (s) => { if (live.view) live.view.m.sources = s; soon(); });
  on('done', (message) => {
    const v = live.view; detach();
    const i = S.messages.findIndex((m) => m.id === message.id);
    if (i >= 0) S.messages[i] = message;
    if (v) { v.m = message; v.update(); }
    syncControls();
    notifyDone(message);
    refreshState().catch(() => {}); // 올라간 모델과 여유 메모리가 바뀌었다
  });
  on('idle', () => { detach(); settle(cid); });
  es.onerror = () => { // 끊기면 EventSource가 스스로 다시 잇고, snapshot으로 이어받는다.
    if (!mine()) return;
    if (es.readyState === EventSource.CLOSED) { detach(); syncControls(); settle(cid); }
    // 금방 다시 이어지면 아무 말도 하지 않는다. 화면을 보고 있는데 한동안 이어지지 않을 때만 알린다.
    else live.lost ??= setTimeout(() => { live.lost = null; if (mine() && es.readyState !== EventSource.OPEN && document.visibilityState === 'visible') notice(rejoinText()); }, 1500);
  };
  syncControls();
}

/* ---------- 대화 ---------- */
// 답변을 기다리던 연결이 끝났을 때(잇기 전에 답변이 끝났거나, 끊겼다가 돌아왔을 때) 대화를 다시 읽는다.
// 그 사이에 답변이 끝나 있었으면 '끝났다'는 신호를 받지 못한 것이므로 여기서 알린다.
async function settle(cid) {
  await reload(cid);
  const last = S.messages.at(-1);
  if (S.conv?.id === cid && !S.live && last?.role === 'assistant' && last.status !== 'streaming') notifyDone(last);
}
async function reload(cid) {
  const view = S.view;
  try {
    const c = await api(`/conversations/${cid}`);
    if (view === S.view && S.conv?.id === cid) show(c);
  } catch (e) {
    if (view !== S.view) return;
    if (e.status === 404) newChat(); else report(e);
  }
}
function show(c) {
  detach();
  S.conv = c; S.messages = c.messages; S.webSearch = c.webSearch;
  store.set('conv', c.id);
  pickModel(c.model, c.think);
  renderAll();
  if (c.active) attach(c.id);
  if (stick) toBottom();
  syncControls();
}
// focus: 검색에서 찾은 메시지. 주면 맨 아래 대신 그 메시지가 보이는 자리로 간다.
const openConv = attempt(async (id, focus) => {
  const view = ++S.view;
  const c = await api(`/conversations/${id}`);
  if (view !== S.view) return;
  S.editing = null; stick = !focus; show(c); $('drawer').close();
  if (focus) reveal(focus);
});
function reveal(id) {
  const n = [...$('messages').children].find((x) => x.dataset.id === id);
  if (!n) { stick = true; return toBottom(); }
  n.scrollIntoView({ block: 'center' });
  stick = atBottom(); $('toBottom').hidden = stick;
  n.classList.add('found'); setTimeout(() => n.classList.remove('found'), 2500);
}
function newChat() {
  S.view++; detach();
  S.editing = null; S.conv = null; S.messages = []; S.webSearch = false; // 웹 검색은 새 대화마다 꺼진 상태로 시작
  store.set('conv', null);
  const saved = store.get('model');
  if (S.models.some((m) => m.name === saved)) pickModel(saved);
  stick = true; renderAll(); syncControls(); $('drawer').close();
}
$('newBtn').onclick = $('drawerNew').onclick = () => { newChat(); notice(); $('input').focus(); };

const send = attempt(async () => {
  const input = $('input'), text = input.value.trim(), photos = S.photos, files = S.files;
  if (S.sending || (!text && !photos.length && !files.length)) return;
  S.sending = true; syncControls();
  const view = S.view;
  try {
    const r = await api('/chat', { method: 'POST', body: { conversationId: S.conv?.id, text, images: photos.map(({ mime, data }) => ({ mime, data })), files: files.map(({ name, data }) => ({ name, data })), model: S.model, think: S.think, webSearch: S.webSearch } });
    input.value = ''; S.photos = []; S.files = []; drawThumbs(); grow();
    if (view !== S.view) return;
    if (!S.messages.length) $('messages').replaceChildren();
    // 이전 답변의 '다시 만들기' 버튼을 없앤다.
    const prev = views.get(S.messages.at(-1)?.id);
    S.conv = r.conversation; store.set('conv', r.conversation.id);
    S.messages.push(r.user, r.assistant);
    prev?.update();
    const v = assistantView(r.assistant); views.set(r.assistant.id, v);
    $('messages').append(userView(r.user), v.root); v.update({ phase: 'loading' });
    stick = true; toBottom(); attach(r.conversation.id);
  } finally { S.sending = false; syncControls(); }
});
const regenerate = attempt(async () => {
  if (S.live || !S.conv) return;
  const id = S.conv.id;
  await api(`/conversations/${id}/regenerate`, { method: 'POST', body: { model: S.model, think: S.think, webSearch: S.webSearch } });
  if (S.conv?.id === id) { stick = true; await reload(id); }
});
$('composer').onsubmit = (e) => {
  e.preventDefault();
  if (S.live) attempt(() => api(`/conversations/${S.live.cid}/stop`, { method: 'POST' }))(); else send();
};
const input = $('input');
function grow() { input.style.height = 'auto'; input.style.height = input.scrollHeight + 'px'; }
input.addEventListener('input', () => { grow(); syncControls(); });
// 키보드가 달린 컴퓨터에서는 Enter로 보낸다. 휴대폰에서는 줄바꿈이다.
input.addEventListener('keydown', (e) => {
  // 한글을 조합하는 중의 Enter는 글자를 확정하는 데 쓰이므로 보내지 않는다(keyCode 229는 Safari용).
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229 && matchMedia('(pointer: fine)').matches) { e.preventDefault(); if (!S.live) send(); }
});

/* ---------- 사진과 파일 첨부 ---------- */
const MAX_PHOTOS = 5, MAX_FILES = 10, MAX_FILE = 20 * 2 ** 20, MAX_TOTAL = 24 * 2 ** 20;
const isPhoto = (f) => f.type.startsWith('image/') ? f.type !== 'image/svg+xml' : /\.(jpe?g|png|gif|webp|heic|heif|bmp)$/i.test(f.name);
const size = (n) => n >= 2 ** 20 ? (n / 2 ** 20).toFixed(1) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB';
const toBase64 = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result.slice(r.result.indexOf(',') + 1));
  r.onerror = () => reject(new Error(`"${file.name}" 파일을 읽을 수 없습니다.`));
  r.readAsDataURL(file);
});
// 사진은 줄여서 모델이 직접 보게 하고, 그 밖의 파일은 맥에서 글자를 읽어 낸다. 문제가 있는 것은 빼고 이유를 모아 알린다.
const addFiles = attempt(async (list) => {
  const skipped = [];
  for (const f of list) {
    try {
      if (isPhoto(f)) {
        if (!curModel()?.vision) throw new Error('지금 고른 모델은 사진을 볼 수 없습니다');
        if (S.photos.length >= MAX_PHOTOS) throw new Error(`사진은 한 번에 ${MAX_PHOTOS}장까지 보낼 수 있습니다`);
        S.photos.push(await shrink(f));
      } else {
        if (/^(audio|video)\//.test(f.type)) throw new Error('소리나 영상 파일은 읽을 수 없습니다');
        if (S.files.length >= MAX_FILES) throw new Error(`파일은 한 번에 ${MAX_FILES}개까지 보낼 수 있습니다`);
        if (f.size > MAX_FILE) throw new Error('한 파일은 20MB까지 보낼 수 있습니다');
        if (S.files.reduce((sum, x) => sum + x.size, f.size) > MAX_TOTAL) throw new Error('첨부 파일을 모두 합쳐 24MB까지 보낼 수 있습니다');
        S.files.push({ name: f.name, size: f.size, data: await toBase64(f) });
      }
    } catch (e) { skipped.push(`"${f.name}": ${e.message}`); }
    drawThumbs(); syncControls();
  }
  if (skipped.length) throw new Error(skipped.join('. ') + '.');
});
$('attachBtn').onclick = () => $('file').click();
$('file').onchange = () => { const files = [...$('file').files]; $('file').value = ''; addFiles(files); };
// 컴퓨터에서는 끌어다 놓거나 붙여 넣어도 첨부된다.
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
addEventListener('dragenter', (e) => { if (hasFiles(e)) { e.preventDefault(); dragDepth++; $('app').classList.add('drop'); } });
addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
addEventListener('dragleave', () => { if (dragDepth && !--dragDepth) $('app').classList.remove('drop'); });
addEventListener('drop', (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth = 0; $('app').classList.remove('drop'); addFiles([...e.dataTransfer.files]); });
$('input').addEventListener('paste', (e) => { const files = [...(e.clipboardData?.files ?? [])]; if (files.length) { e.preventDefault(); addFiles(files); } });
// 보내기 전에 알려 둘 것: 올리는 중인지, 지금 모델이 긴 파일을 읽을 수 있는지
function attachNote() {
  const m = curModel(), n = $('attachNote');
  const roomy = (x) => x.attach?.by === 'context' || x.attach?.tokens >= 4000;
  const tight = !!m && S.files.length > 0 && !roomy(m);
  const alt = tight ? S.models.filter((x) => x.size < m.size && roomy(x)).sort((a, b) => a.size - b.size)[0] : null;
  const text = S.sending && (S.files.length || S.photos.length) ? '첨부한 것을 보내서 읽는 중입니다.'
    : !tight ? '' : '지금 여유 메모리로는 이 모델이 긴 파일을 읽기 어렵습니다. ' + (alt ? `파일을 읽힐 때는 ${shortName(alt.name)} 모델이 알맞습니다.` : `${host()}에서 다른 앱을 닫아 메모리를 비워 보세요.`);
  n.hidden = !text; n.classList.toggle('warn', tight && !S.sending);
  if (n.textContent !== text) n.textContent = text;
}
async function shrink(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url;
    try { await img.decode(); } catch { throw new Error('이 사진은 열 수 없는 형식입니다.'); }
    const k = Math.min(1, 1568 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = el('canvas', { width: Math.max(1, Math.round(img.naturalWidth * k)), height: Math.max(1, Math.round(img.naturalHeight * k)) });
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
    const src = c.toDataURL('image/jpeg', 0.86); // 위치 정보(EXIF)도 이때 사라진다
    return { mime: 'image/jpeg', data: src.split(',')[1], src };
  } finally { URL.revokeObjectURL(url); }
}
function drawThumbs() {
  $('thumbs').hidden = !S.photos.length && !S.files.length;
  const remove = (list, i) => () => { list.splice(i, 1); drawThumbs(); syncControls(); };
  $('thumbs').replaceChildren(
    ...S.photos.map((p, i) => {
      const view = el('button', { type: 'button', className: 'view', onclick: () => openViewer(S.photos.map((x) => x.src), i) }, el('img', { src: p.src, alt: '' })); view.setAttribute('aria-label', `붙인 사진 ${i + 1} 크게 보기`);
      const x = el('button', { type: 'button', className: 'x', textContent: '×', onclick: remove(S.photos, i) }); x.setAttribute('aria-label', `사진 ${i + 1} 빼기`);
      return el('div', { className: 'thumb' }, view, x);
    }),
    ...S.files.map((f, i) => { const b = el('button', { type: 'button', className: 'filechip', onclick: remove(S.files, i) }, icon('file'), el('span', {}, el('b', { textContent: f.name }), el('small', { textContent: size(f.size) }))); b.setAttribute('aria-label', `${f.name} 빼기`); return b; }));
}

/* ---------- 사진 크게 보기 ---------- */
// 사진을 누르면 화면 가득 보여 준다. 두 손가락으로 벌리거나, 빠르게 두 번 누르거나, 마우스 휠로 확대한다.
// 확대하지 않았을 때 옆으로 밀면 다음 사진, 아래로 밀면 닫힌다. 휴대폰의 뒤로 가기와 Esc로도 닫힌다(dialog가 처리한다).
const viewer = $('viewer'), stage = $('viewStage'), vimg = $('viewImg');
const V = { list: [], i: 0, s: 1, x: 0, y: 0, pts: new Map(), drag: null, pinch: null, tap: null };
function place(smooth = false) {
  vimg.classList.toggle('smooth', smooth);
  vimg.style.transform = `translate(${V.x}px, ${V.y}px) scale(${V.s})`;
  stage.dataset.zoom = V.s.toFixed(2);
}
// 확대한 사진이 화면 밖으로 달아나지 않게 한다.
function bound() {
  const mx = Math.max(0, (vimg.clientWidth * V.s - stage.clientWidth) / 2), my = Math.max(0, (vimg.clientHeight * V.s - stage.clientHeight) / 2);
  V.x = Math.min(mx, Math.max(-mx, V.x)); V.y = Math.min(my, Math.max(-my, V.y));
}
// (px, py): 확대하는 동안 화면에서 제자리에 있어야 하는 점
function zoomAt(scale, px, py, smooth = false) {
  const s = Math.min(5, Math.max(1, scale)), r = stage.getBoundingClientRect();
  const dx = px - (r.left + r.width / 2), dy = py - (r.top + r.height / 2);
  V.x = dx - (s / V.s) * (dx - V.x); V.y = dy - (s / V.s) * (dy - V.y); V.s = s;
  bound(); place(smooth);
}
function unzoom(smooth = true) { V.s = 1; V.x = V.y = 0; place(smooth); }
function showPhoto(i) {
  V.i = i; unzoom(false);
  const n = V.list.length;
  vimg.src = V.list[i]; vimg.alt = n > 1 ? `사진 ${i + 1}` : '사진';
  $('viewCount').textContent = n > 1 ? `${i + 1}/${n}` : '';
  $('viewPrev').hidden = i <= 0; $('viewNext').hidden = i >= n - 1;
}
function openViewer(list, i = 0) { V.list = list; V.pts.clear(); V.drag = V.pinch = V.tap = null; showPhoto(i); viewer.showModal(); }
function step(d) { const i = V.i + d; if (i >= 0 && i < V.list.length) showPhoto(i); else unzoom(); }
stage.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  stage.setPointerCapture(e.pointerId);
  V.pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (V.pts.size === 1) V.drag = { x0: e.clientX, y0: e.clientY, moved: false, axis: null, onPhoto: e.target === vimg };
  else if (V.pts.size === 2) {
    const [a, b] = [...V.pts.values()];
    V.drag = null; V.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, s: V.s, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
  }
});
stage.addEventListener('pointermove', (e) => {
  const p = V.pts.get(e.pointerId);
  if (!p) return;
  const dx = e.clientX - p.x, dy = e.clientY - p.y;
  p.x = e.clientX; p.y = e.clientY;
  if (V.pinch && V.pts.size >= 2) {
    const [a, b] = [...V.pts.values()], mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    V.x += mx - V.pinch.mx; V.y += my - V.pinch.my; V.pinch.mx = mx; V.pinch.my = my;
    return zoomAt(V.pinch.s * Math.hypot(a.x - b.x, a.y - b.y) / V.pinch.d, mx, my);
  }
  const g = V.drag;
  if (!g) return;
  if (!g.moved && Math.hypot(e.clientX - g.x0, e.clientY - g.y0) < 8) return;
  g.moved = true;
  if (V.s > 1) { V.x += dx; V.y += dy; bound(); }
  else {
    g.axis ??= Math.abs(e.clientX - g.x0) > Math.abs(e.clientY - g.y0) ? 'x' : 'y';
    if (g.axis === 'x') V.x = e.clientX - g.x0; else V.y = Math.max(0, e.clientY - g.y0);
  }
  place();
});
function lift(e) {
  if (!V.pts.delete(e.pointerId)) return;
  if (V.pinch) {
    if (V.pts.size < 2) { V.pinch = null; if (V.s < 1.05) unzoom(); else { bound(); place(true); } }
    return;
  }
  const g = V.drag; V.drag = null;
  if (!g) return;
  if (g.moved) {
    if (V.s > 1) return;
    const dx = e.clientX - g.x0, dy = e.clientY - g.y0;
    if (g.axis === 'x' && Math.abs(dx) > 56) return step(dx < 0 ? 1 : -1);
    if (g.axis === 'y' && dy > 90) return viewer.close();
    return unzoom();
  }
  if (e.type === 'pointercancel') return;
  // 그냥 누른 경우: 사진 밖이면 닫고, 사진을 빠르게 두 번 누르면 확대하거나 되돌린다.
  if (!g.onPhoto) return viewer.close();
  const t = V.tap; V.tap = { at: Date.now(), x: e.clientX, y: e.clientY };
  if (!t || V.tap.at - t.at > 320 || Math.hypot(e.clientX - t.x, e.clientY - t.y) > 32) return;
  V.tap = null;
  if (V.s > 1) unzoom(); else zoomAt(2.5, e.clientX, e.clientY, true);
}
stage.addEventListener('pointerup', lift);
stage.addEventListener('pointercancel', lift);
stage.addEventListener('wheel', (e) => { e.preventDefault(); zoomAt(V.s * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)), e.clientX, e.clientY); }, { passive: false });
viewer.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') step(-1); else if (e.key === 'ArrowRight') step(1); });
$('viewPrev').onclick = () => step(-1);
$('viewNext').onclick = () => step(1);
$('viewClose').onclick = () => viewer.close();
viewer.addEventListener('close', () => { V.list = []; vimg.removeAttribute('src'); });

/* ---------- 대화 목록 ---------- */
let listSeq = 0; // 늦게 온 응답이 더 새 목록을 덮지 않게 한다
async function drawList() {
  const seq = ++listSeq, list = await api('/conversations');
  if (seq !== listSeq) return;
  const day = 864e5, today = new Date().setHours(0, 0, 0, 0);
  const group = (t) => t >= today ? '오늘' : t >= today - day ? '어제' : t >= today - 7 * day ? '지난 7일' : '이전';
  const nodes = []; let g;
  for (const c of list) {
    if (group(c.updatedAt) !== g) nodes.push(el('h2', { textContent: g = group(c.updatedAt) }));
    nodes.push(el('div', { className: 'conv' + (c.id === S.conv?.id ? ' on' : '') }, el('button', { type: 'button', textContent: c.title, onclick: () => openConv(c.id) }), c.active ? el('span', { className: 'live', title: '답변 만드는 중' }) : null, iconBtn('more', `${c.title} 관리`, () => manage(c))));
  }
  $('convList').replaceChildren(...(nodes.length ? nodes : [el('p', { className: 'none', textContent: '아직 대화가 없습니다.' })]));
}
// 검색: 제목과, 지금 보이는 질문과 답변에서 찾는다. 결과를 누르면 그 글이 있는 자리로 간다.
async function drawSearch(q) {
  const seq = ++listSeq, { results } = await api('/search?q=' + encodeURIComponent(q));
  if (seq !== listSeq) return;
  const nodes = results.map((r) => {
    const s = r.snippet, who = r.role === 'user' ? '질문: ' : '';
    const b = el('button', { type: 'button', onclick: () => openConv(r.id, r.messageId) }, el('b', { textContent: r.title }),
      s ? el('small', {}, who + s.before, s.match ? el('mark', { textContent: s.match }) : null, s.after) : null);
    return el('div', { className: 'conv hit' + (r.id === S.conv?.id ? ' on' : '') }, b);
  });
  $('convList').replaceChildren(...(nodes.length ? [el('h2', { textContent: `찾은 대화 ${results.length}개` }), ...nodes] : [el('p', { className: 'none', textContent: '찾은 대화가 없습니다.' })]));
}
const drawDrawer = () => { const q = $('convSearch').value.trim(); return q ? drawSearch(q) : drawList(); };
let searchTimer = null;
$('convSearch').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(attempt(drawDrawer), 200); });
$('menuBtn').onclick = () => { $('drawer').showModal(); attempt(drawDrawer)(); };
function manage(c) {
  openSheet(el('h2', { textContent: c.title }),
    option('이름 바꾸기', '', false, () => {
      const inp = el('input', { value: c.title, maxLength: 100, ariaLabel: '대화 이름' });
      openSheet(el('h2', { textContent: '이름 바꾸기' }), inp, option('저장', '', true, async () => { closeSheet(); await attempt(() => api(`/conversations/${c.id}`, { method: 'PATCH', body: { title: inp.value } }))(); attempt(drawDrawer)(); }));
      inp.focus();
    }),
    dangerOption('대화 삭제', () => openSheet(el('h2', { textContent: '이 대화를 삭제할까요?' }), el('p', { className: 'hint', textContent: '삭제하면 되돌릴 수 없습니다.' }),
      dangerOption('삭제', async () => {
        closeSheet();
        await attempt(async () => { await api(`/conversations/${c.id}`, { method: 'DELETE' }); if (S.conv?.id === c.id) { newChat(); $('drawer').showModal(); } await drawDrawer(); })();
      }), option('취소', '', false, closeSheet))));
}
function dangerOption(t, fn) { const o = option(t, '', false, fn); o.classList.add('danger'); return o; }

/* ---------- 연결이 끊겼을 때 ---------- */
// 밖에서는 Tailscale이 켜져 있어야 맥에 닿는다. 웹 화면에서 Tailscale을 직접 켤 수는 없어서, 앱을 여는 길과 켜 두는 방법을 안내한다.
const DEVICE = /Android/i.test(navigator.userAgent) ? 'android' : /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) ? 'ios'
  : /Windows/.test(navigator.userAgent) ? 'windows' : /Macintosh/.test(navigator.userAgent) ? 'mac' : 'desktop';
const PHONE = DEVICE === 'android' || DEVICE === 'ios';
// 아이패드는 컴퓨터용 Safari인 척하므로(Macintosh) 아이폰이라고 적혀 있지 않은 애플 기기는 아이패드로 본다.
const IPAD = DEVICE === 'ios' && !/iPhone|iPod/.test(navigator.userAgent);
const APPLE = IPAD ? '아이패드' : '아이폰';
const LINKS = {
  // 안드로이드: Tailscale 앱(1.104 이상)의 기기 화면을 연다. 앱이 없으면 Play 스토어로 간다.
  android: 'intent://navigate/main/devices#Intent;scheme=tailscale;package=com.tailscale.ipn;S.browser_fallback_url=https%3A%2F%2Fplay.google.com%2Fstore%2Fapps%2Fdetails%3Fid%3Dcom.tailscale.ipn;end',
  // 아이폰: Tailscale 앱을 바로 여는 주소가 공개되어 있지 않다. App Store 화면의 '열기'로 열거나, 사용자가 만든 단축어를 실행한다.
  appStore: 'https://apps.apple.com/app/id1470499037',
  shortcut: 'shortcuts://run-shortcut?name=' + encodeURIComponent('Tailscale 켜기'),
  windows: 'https://tailscale.com/download/windows',
};
let retryTimer = null;
function offline(on) {
  if (on && retryTimer) return; // 이미 안내하고 있다
  $('offline').hidden = !on;
  clearInterval(retryTimer); retryTimer = null;
  if (!on) return;
  notice();
  $('offlineTitle').textContent = `${host()}에 연결할 수 없습니다.`;
  $('offlineText').textContent = `${DEVICE === 'ios' ? APPLE : PHONE ? '휴대폰' : '이 컴퓨터'}의 Tailscale이 꺼져 있으면 켜 주세요. 켜지면 자동으로 다시 연결합니다.`;
  $('tsOpen').hidden = DEVICE !== 'android'; $('tsOpen').href = LINKS.android;
  retryTimer = setInterval(() => { if (document.visibilityState === 'visible') reconnect(); }, 4000);
}
let reconnecting = null; // 한 번에 하나만 묻는다(조회 하나가 오래 기다릴 수 있으므로 겹치지 않게)
function reconnect() {
  return reconnecting ??= (async () => {
    try { await refreshState(); } catch { return false; } finally { reconnecting = null; } // 연결되면 api()가 안내를 내린다
    if (S.conv && !S.sending) reload(S.conv.id);
    return true;
  })();
}
$('retryBtn').onclick = async (e) => {
  const b = e.currentTarget; b.disabled = true; b.textContent = '확인하는 중';
  if (!(await reconnect())) await new Promise((r) => setTimeout(r, 600));
  b.disabled = false; b.textContent = '다시 연결';
};
const linkOption = (title, sub, href) => el('div', { className: 'opt' }, el('a', { href, rel: 'noopener', ...(href.startsWith('https:') ? { target: '_blank' } : {}) }, el('b', { textContent: title }), el('small', { textContent: sub })));
const steps = (...items) => el('ol', { className: 'steps' }, ...items.map(([head, body]) => el('li', {}, el('b', { textContent: head }), ' ' + body)));
function connectSheet() {
  const nodes = [el('h2', { textContent: 'Tailscale 연결' }), el('p', { className: 'hint', textContent: `집 밖에서는 Tailscale이 켜져 있어야 ${host()}에 연결됩니다. 켜고 돌아오면 자동으로 다시 연결합니다.` })];
  if (DEVICE === 'android') nodes.push(
    linkOption('Tailscale 앱 열기', '앱에서 연결 스위치를 켜세요', LINKS.android),
    el('p', { className: 'hint', textContent: '한 번 해 두면 편한 설정' }),
    steps(['늘 켜 두기:', '휴대폰 설정 → 네트워크 및 인터넷 → VPN → Tailscale 옆 톱니바퀴 → 연결 상태 유지 VPN(Always-on VPN).'],
      ['한 번에 켜기:', '빠른 설정 창(화면 위에서 쓸어내림)에 Tailscale 타일을 추가해 두세요.']));
  else if (DEVICE === 'ios') nodes.push(
    linkOption('Tailscale 앱 열기', "App Store 화면이 뜨면 '열기'를 누르세요", LINKS.appStore),
    linkOption('단축어로 바로 켜기', "'Tailscale 켜기'라는 단축어를 만들어 두었을 때", LINKS.shortcut),
    el('p', { className: 'hint', textContent: '한 번 해 두면 편한 설정' }),
    steps(['자동 연결(추천):', 'Tailscale 앱 → 오른쪽 위 프로필 사진 → VPN On Demand를 켜 두면, 이 앱을 열 때 Tailscale이 알아서 연결됩니다.'],
      ['단축어:', "단축어 앱 → 새 단축어 → Tailscale의 '연결(Connect)' 동작 추가 → 이름을 'Tailscale 켜기'로 저장."]));
  else if (DEVICE === 'windows') nodes.push(
    linkOption('Tailscale 받기 (처음 한 번)', '설치한 뒤 휴대폰과 같은 계정으로 로그인하세요', LINKS.windows),
    steps(['켜기:', '작업 표시줄 오른쪽 끝의 Tailscale 아이콘(안 보이면 ∧ 안에 있습니다)을 눌러 연결(Connect)하세요.'],
      ['앱처럼 쓰기:', "Edge나 Chrome 주소창 오른쪽의 설치 아이콘을 누르거나, 왼쪽 위 메뉴의 '이 기기에 앱으로 설치'를 누르면 시작 메뉴에 포켓LLM이 생깁니다."]));
  else nodes.push(steps(['맥:', '화면 위 메뉴 막대의 Tailscale 아이콘에서 연결하세요.'], ['윈도우:', '작업 표시줄 오른쪽 끝의 Tailscale 아이콘을 눌러 연결(Connect)하세요.']));
  if (installCan()) nodes.push(option(INSTALL_NAME, PHONE ? '주소창 없이 앱처럼 열립니다' : '주소창 없이 따로 뜨는 창으로 엽니다', false, installStart));
  nodes.push(el('p', { className: 'hint', textContent: '다른 기기에서 열 때 쓰는 주소 (같은 Tailscale 계정으로 로그인한 기기만 열 수 있습니다)' }),
    el('div', { className: 'addr', textContent: location.origin }),
    option('주소 복사', '', false, (e) => copy(location.origin, e.currentTarget.querySelector('b'))));
  openSheet(...nodes);
}
$('tsHelp').onclick = $('helpBtn').onclick = connectSheet;

/* ---------- 홈 화면에 앱으로 추가 ---------- */
// 휴대폰과 태블릿: 브라우저 탭으로 열었으면 첫 화면과 메뉴에서 홈 화면에 추가하는 길을 안내한다. 안드로이드의 Chrome은 설치할 수
// 있다고 알려 주면(beforeinstallprompt) 버튼 하나로 설치한다. 아이폰과 아이패드에는 그런 방법이 없어서 Safari에서 누를 것을
// 차례로 보여 준다. 컴퓨터(Edge, Chrome)는 브라우저가 알려 줄 때만 메뉴에 설치 버튼을 보여 준다.
let installEvt = null, installDone = false;
const INSTALL_NAME = PHONE ? '홈 화면에 앱으로 추가' : '이 기기에 앱으로 설치';
// 이미 홈 화면의 앱으로 열렸는가(주소창 없이 따로 뜬 창)
const standalone = () => navigator.standalone === true || ['standalone', 'fullscreen', 'minimal-ui', 'window-controls-overlay'].some((m) => matchMedia(`(display-mode: ${m})`).matches);
const installCan = () => !installDone && !standalone() && (PHONE || !!installEvt);
// 다른 앱 안에 뜬 화면(메신저나 포털 앱에서 주소를 눌렀을 때)에서는 홈 화면에 추가할 수 없다. 아이폰에서는 Safari라는 표시가 없으면 그런 화면이다.
const UA = navigator.userAgent;
const INAPP = /KAKAOTALK|NAVER\(inapp|DaumApps|Instagram|FBAN|FBAV|FB_IAB|Line\/|; wv\)/.test(UA) || (DEVICE === 'ios' && !/Safari\//.test(UA));
const BROWSER = INAPP ? 'inapp' : DEVICE === 'ios' ? (/CriOS|FxiOS|EdgiOS|OPiOS/.test(UA) ? 'other' : 'safari') : /SamsungBrowser/.test(UA) ? 'samsung' : /Firefox|EdgA|OPR\//.test(UA) ? 'other' : 'chrome';
const CHROME = `intent://${location.host}/#Intent;scheme=https;package=com.android.chrome;end`; // 안드로이드에서 같은 주소를 Chrome으로 연다
function installSync() {
  $('installBtn').hidden = !installCan(); $('installBtn').textContent = INSTALL_NAME;
  const slot = document.querySelector('.empty'); // 첫 화면의 안내 카드
  if (slot) { slot.querySelector('.install-card')?.remove(); const card = installCard(); if (card) slot.append(card); }
}
function installCard() {
  if (!PHONE || !installCan() || store.get('installLater') === '1') return null;
  return el('div', { className: 'install-card' }, el('img', { src: '/icon-192.png', alt: '' }),
    el('div', {}, el('b', { textContent: '홈 화면에 추가해서 앱처럼 쓰기' }),
      el('small', { textContent: DEVICE === 'ios' ? `주소창 없이 열립니다. ${APPLE}에서는 이렇게 추가한 앱에서만 답변 알림을 받을 수 있습니다.` : '주소창 없이 열리고, 닫아 두어도 답변 알림을 받을 수 있습니다.' }),
      el('div', { className: 'row' }, el('button', { type: 'button', className: 'btn', textContent: installEvt ? '설치하기' : '추가하는 방법', onclick: installStart }),
        el('button', { type: 'button', className: 'btn ghost', textContent: '나중에', onclick: () => { store.set('installLater', '1'); installSync(); } }))));
}
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; installSync(); if ($('sheet').open && $('installTitle')) installSheet(); });
addEventListener('appinstalled', () => {
  installEvt = null; installDone = true; store.set('installLater', '1'); installSync();
  if (PHONE && (!$('sheet').open || $('installTitle') || $('installedTitle'))) installedSheet(true);
});
async function install() {
  const evt = installEvt; if (!evt) return installSheet();
  installEvt = null; closeSheet(); $('drawer').close();
  let outcome = null;
  try { await evt.prompt(); outcome = (await evt.userChoice)?.outcome; } catch { /* 이미 한 번 쓴 요청이거나 브라우저가 창을 띄우지 못했다 */ }
  if (outcome === 'accepted') { installDone = true; store.set('installLater', '1'); }
  installSync();
  if (!PHONE) return; // 컴퓨터에서는 설치하면 브라우저가 앱 창을 바로 띄운다
  if (outcome === 'accepted') { if (!$('installedTitle')) installedSheet(false); }
  else if (outcome == null) installSheet(); // 설치 창이 뜨지 않았다: 브라우저 메뉴로 하는 방법을 보여 준다
}
const installStart = () => (installEvt ? install() : installSheet());
function installedSheet(done) {
  const title = el('h2', { id: 'installedTitle', textContent: done ? '설치했습니다' : '설치하고 있습니다' });
  openSheet(title, el('p', { className: 'hint', textContent: `${done ? '홈 화면이나 앱 목록에 포켓LLM 아이콘이 생겼습니다.' : '잠시 뒤 홈 화면이나 앱 목록에 포켓LLM 아이콘이 생깁니다.'} 다음부터는 그 아이콘으로 여세요. 답변 알림은 왼쪽 메뉴 → 설정에서 켭니다.` }),
    option('확인', '', false, closeSheet));
}
// 누를 단추를 그림으로 보여 준다(글만으로는 찾기 어려운 공유, 메뉴 단추)
// 바로 뒤에 이름이 글로 나오면 그림은 읽어 주지 않게 하고(label 없음), 그림만 있을 때는 이름을 붙인다.
const key = (name, label) => { const k = el('span', { className: 'key' }, icon(name)); if (label) { k.setAttribute('role', 'img'); k.setAttribute('aria-label', label); } else k.setAttribute('aria-hidden', 'true'); return k; };
const strong = (text) => el('b', { textContent: text });
const aside = (...kids) => el('small', {}, ...kids); // 단계 아래에 작게 붙이는 말
const guide = (...items) => el('ol', { className: 'guide' }, ...items.map((kids) => el('li', {}, el('span', {}, ...kids))));
function installSheet() {
  closeDrawer();
  const hint = (text) => el('p', { className: 'hint', textContent: text });
  const addr = () => [el('div', { className: 'addr', textContent: location.origin }), option('주소 복사', '', false, (e) => copy(location.origin, e.currentTarget.querySelector('b')))];
  const open = ['홈 화면에 생긴 ', strong('포켓LLM'), ' 아이콘으로 엽니다.'];
  const nodes = [el('h2', { id: 'installTitle', textContent: '홈 화면에 앱으로 추가' })];
  if (DEVICE === 'ios') {
    nodes.push(hint(`홈 화면에 포켓LLM 아이콘이 생기고, 주소창 없이 앱처럼 열립니다. ${APPLE}에서는 이렇게 추가한 앱에서만 답변 알림을 켤 수 있습니다.`));
    if (BROWSER === 'inapp') nodes.push(say('지금은 다른 앱 안에서 열린 화면이라 홈 화면에 추가할 수 없습니다. Safari에서 열어 주세요.'),
      guide(['화면의 메뉴(', key('more', '점 세 개 단추'), ' 또는 ', key('share', '공유 단추'), ')에서 ', strong('Safari로 열기'), '를 누릅니다.', aside('없으면 아래 주소를 복사해 Safari 주소창에 붙여 넣습니다.')],
        ['Safari에서 포켓LLM이 열리면 첫 화면의 ', strong('홈 화면에 추가해서 앱처럼 쓰기'), '를 누릅니다.']), ...addr());
    else if (BROWSER === 'safari') nodes.push(guide(
      [IPAD ? 'Safari 화면 위, 주소창 옆의 ' : 'Safari 화면 아래의 ', key('share'), strong('공유'), ' 버튼을 누릅니다.', aside('안 보이면 주소창 옆의 ', key('more', '점 세 개 단추'), '를 먼저 누른 뒤 공유를 누릅니다.')],
      ['목록을 아래로 내려 ', key('addbox'), strong('홈 화면에 추가'), '를 누릅니다.', aside("목록에 없으면 '더 보기'를 먼저 누릅니다.")],
      ['오른쪽 위의 ', strong('추가'), '를 누릅니다.', aside('스위치가 보이면 켜진 그대로 둡니다.')], open));
    else nodes.push(guide(['주소창 옆이나 메뉴 안의 ', key('share'), strong('공유'), '를 누릅니다.'],
      [key('addbox'), strong('홈 화면에 추가'), '를 누릅니다.', aside("목록에 없으면 '더 보기'를 먼저 누릅니다.")], [strong('추가'), '를 누릅니다.'], open),
      hint("'홈 화면에 추가'가 보이지 않으면 아래 주소를 Safari로 열어서 해 주세요."), ...addr());
  } else {
    nodes.push(hint('홈 화면에 포켓LLM 아이콘이 생기고, 주소창 없이 앱처럼 열립니다. 앱을 닫아 두어도 답변 알림을 받을 수 있습니다.'));
    const chrome = (sub) => linkOption(BROWSER === 'inapp' ? 'Chrome으로 열기' : 'Chrome으로 열어서 설치하기', sub, CHROME);
    if (installEvt) nodes.push(el('div', { className: 'cta' }, el('button', { type: 'button', className: 'btn', textContent: '설치하기', onclick: install })),
      hint('눌러도 설치 창이 뜨지 않으면 아래 순서로 합니다.'));
    if (BROWSER === 'inapp') nodes.push(say('지금은 다른 앱 안에서 열린 화면이라 홈 화면에 추가할 수 없습니다. Chrome에서 열어 주세요.'),
      chrome("Chrome에서 열리면 첫 화면의 '설치하기'를 누르세요"), ...addr());
    else if (BROWSER === 'samsung') nodes.push(guide(['화면 아래 오른쪽의 ', key('menu'), strong('메뉴'), '를 누릅니다.'], [strong('현재 페이지 추가'), '를 누릅니다.'],
      [strong('홈 화면'), '을 고르고 ', strong('추가'), '를 누릅니다.', aside("'설치'라고 나오기도 합니다.")], open), chrome('Chrome에서는 버튼 하나로 설치됩니다'));
    else if (BROWSER === 'other') nodes.push(guide(['브라우저의 메뉴(', key('kebab', '점 세 개 단추'), ' 또는 ', key('menu', '줄 세 개 단추'), ')를 누릅니다.'],
      [strong('홈 화면에 추가'), '를 누릅니다.', aside("'앱 설치'나 '휴대폰에 추가'라고 나오기도 합니다.")], open), chrome('Chrome에서는 버튼 하나로 설치됩니다'));
    else nodes.push(guide(['Chrome 오른쪽 위의 ', key('kebab'), strong('메뉴'), '를 누릅니다.'], [strong('홈 화면에 추가'), '를 누릅니다.', aside("'앱 설치'라고 나오기도 합니다.")],
      [strong('설치'), '를 누릅니다.'], ['홈 화면이나 앱 목록에 생긴 ', strong('포켓LLM'), ' 아이콘으로 엽니다.']),
      hint('이미 설치했다면 홈 화면이나 앱 목록에서 포켓LLM을 찾아 여세요.'));
  }
  openSheet(...nodes);
}
const closeDrawer = () => { if ($('drawer').open) $('drawer').close(); };
$('installBtn').onclick = () => { closeDrawer(); installStart(); };
installSync();
addEventListener('online', () => { waking(); if (!$('offline').hidden) reconnect(); });

/* ---------- 처음 준비와 휴대폰 연결 (public/setup.js) ---------- */
const setupUI = createSetupUI({ $, el, api, copy, report, host, onPlatform: setPlatform, onReady: () => refreshState().catch(report) });
$('getModelBtn').onclick = () => { $('drawer').close(); attempt(setupUI.models)(); };

/* ---------- 휴대폰에서 열기 (QR 코드) ---------- */
// 컴퓨터 화면에 QR 코드를 띄운다. 휴대폰 카메라로 찍으면 포켓LLM이 열리고, 대화를 보고 있었다면 그 대화가 열린다.
// 주소: 테일넷 주소로 연 화면이면 그 주소 그대로, 서버가 도는 컴퓨터에서 연 화면(localhost)이면 서버에 물어본다.
const phoneSheet = attempt(async () => {
  const title = () => el('h2', { textContent: '휴대폰에서 열기' });
  let base = location.hostname.endsWith('.ts.net') ? location.origin : null, info = null;
  if (!base) {
    openSheet(title(), el('p', { className: 'hint', textContent: '휴대폰에서 열 주소를 확인하고 있습니다.' }));
    try { info = await api('/setup/phone'); } catch (e) { closeSheet(); throw e; }
    if (!$('sheet').open) return; // 기다리는 동안 닫았다
    base = info.url;
  }
  // 설치 앱인데 휴대폰 연결을 아직 끝내지 않았다면 그 화면으로 보낸다.
  if (!base && info.link != null) { closeSheet(); return setupUI.phone(); }
  if (!base) return openSheet(title(), el('p', { className: 'hint', textContent: `아직 휴대폰과 연결되어 있지 않습니다. 이 ${host()}에서 Tailscale을 연결한 뒤 다시 눌러 주세요.` }),
    steps(['연결하기:', `Tailscale을 설치해 로그인하고, 터미널에서 tailscale serve --bg ${info.serve ?? (location.port || 80)} 을 실행합니다.`], ['자세한 방법:', "README.ko.md의 '휴대폰과 다른 PC에서 쓰기'에 있습니다."]));
  const conv = S.conv?.id && S.messages.length ? S.conv.id : null;
  openSheet(title(), el('p', { className: 'hint', textContent: `휴대폰 카메라로 QR 코드를 찍으면 ${conv ? '지금 보는 대화가' : '포켓LLM이'} 휴대폰에서 열립니다. 휴대폰의 Tailscale이 켜져 있어야 합니다. 열린 화면의 '홈 화면에 추가해서 앱처럼 쓰기'를 누르면 앱으로 설치할 수 있습니다.` }),
    el('div', { className: 'qr-box' }, qrCanvas(`${base}/${conv ? '#c=' + conv : ''}`)), el('div', { className: 'addr', textContent: base }),
    option('주소 복사', '', false, (e) => copy(base, e.currentTarget.querySelector('b'))),
    info?.link != null ? option('휴대폰 연결 설정', 'Tailscale 계정, 자동으로 켜기', false, () => { closeSheet(); attempt(setupUI.phone)(); }) : null);
});
$('qrBtn').hidden = $('phoneBtn').hidden = PHONE; // 휴대폰에서는 찍을 기기가 자기 자신이라 숨긴다
$('qrBtn').onclick = phoneSheet;
$('phoneBtn').onclick = () => { $('drawer').close(); phoneSheet(); };
// QR 코드로 넘겨받은 대화(#c=…). 읽은 뒤에는 주소에서 지워, 새로 고치거나 홈 화면에 추가할 때 따라가지 않게 한다.
function takeLink() {
  const m = /^#c=([\w-]{1,80})$/.exec(location.hash);
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  return m ? m[1] : null;
}
addEventListener('hashchange', () => { const id = takeLink(); if (id) openConv(id); });

/* ---------- 설정: 내 지시문, 답변 알림, 대화 백업 ---------- */
const oneLine = (t) => { const s = t.replace(/\s+/g, ' ').trim(); return s.length > 60 ? s.slice(0, 60) + '…' : s; };
const when = (t) => {
  const d = new Date(t), today = new Date().setHours(0, 0, 0, 0), time = d.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
  return t >= today ? `오늘 ${time}` : t >= today - 864e5 ? `어제 ${time}` : `${d.toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' })} ${time}`;
};
const say = (text, bad) => el('p', { className: 'say' + (bad ? ' bad' : ''), textContent: text });
const settingsSheet = attempt(async () => {
  const title = () => el('h2', { textContent: '설정' });
  openSheet(title(), el('p', { className: 'hint', textContent: '불러오는 중입니다.' }));
  let st, bk;
  try { [st, bk] = await Promise.all([api('/settings'), api('/backup')]); } catch (e) { closeSheet(); throw e; }
  if (!$('sheet').open) return;
  openSheet(title(),
    option('내 지시문', st.instructions ? oneLine(st.instructions) : '모든 대화에 적용할 지시를 적어 둡니다', false, () => instructionsSheet(st)),
    option('답변 알림', notifyNote(), notifyOn(), toggleNotify),
    option('대화 백업', backupNote(bk), false, () => backupSheet(bk)),
    pushCan() && notifyCan() && el('p', { className: 'hint', textContent: `답변 알림은 브라우저 회사(구글, 애플 등)의 알림 서버를 거쳐 옵니다. 어느 대화인지(제목)만 이 기기에서만 풀 수 있게 암호화해 보내고, 답변 내용은 보내지 않습니다.` }));
});
$('settingsBtn').onclick = () => { $('drawer').close(); settingsSheet(); };

// 내 지시문: 모든 대화의 답변에 함께 전달된다. 서버에 저장하므로 어느 기기에서 고쳐도 같다.
function instructionsSheet(st) {
  const ta = el('textarea', { value: st.instructions, maxLength: st.maxInstructions, rows: 6, placeholder: '예: 항상 존댓말로 답해 줘. 코드는 파이썬으로 써 줘.' }); ta.setAttribute('aria-label', '내 지시문');
  const counter = el('small', { className: 'count' }), err = say('', true); err.hidden = true; err.setAttribute('role', 'alert');
  const paint = () => { counter.textContent = `${count(ta.value.length)} / ${count(st.maxInstructions)}자`; };
  const save = el('button', { type: 'button', className: 'btn', textContent: '저장' });
  save.onclick = async () => {
    save.disabled = true; err.hidden = true;
    try { await api('/settings', { method: 'PUT', body: { instructions: ta.value } }); settingsSheet(); }
    catch (e) { err.textContent = e.message; err.hidden = false; save.disabled = false; }
  };
  ta.oninput = paint; paint();
  openSheet(el('h2', { textContent: '내 지시문' }),
    el('p', { className: 'hint', textContent: '여기에 적은 내용은 모든 대화에서 AI에게 함께 전달됩니다. 저장한 뒤에 만드는 답변부터 적용되고, 어느 기기에서 열어도 같습니다. 비워서 저장하면 꺼집니다.' }),
    el('div', { className: 'field' }, ta, el('div', { className: 'row' }, counter, el('button', { type: 'button', className: 'btn ghost', textContent: '취소', onclick: settingsSheet }), save)), err);
}

// 답변 알림: 답변이 끝났을 때 이 화면을 보고 있지 않으면 기기의 알림으로 알려 준다. 기기마다 따로 켠다.
// 휴대폰은 앱을 뒤로 보내면 곧 재워 버려서 화면 혼자서는 알릴 수 없다. 그래서 브라우저의 푸시를 쓴다: 브라우저에서 알림 주소를 받아
// 서버에 등록해 두면, 서버가 답변이 끝났을 때 브라우저 회사의 알림 서버를 거쳐 이 기기를 깨운다(lib/push.mjs, sw.js의 push).
// 푸시를 쓸 수 없는 브라우저에서는 전처럼 앱이 뒤에 열려 있는 동안에만 화면이 직접 알린다.
const notifyCan = () => 'Notification' in window;
const notifyOn = () => notifyCan() && store.get('notify') === '1' && Notification.permission === 'granted';
function notifyNote() {
  if (!notifyCan()) return DEVICE !== 'ios' ? '이 브라우저에서는 쓸 수 없습니다' : installCan() ? `${APPLE}에서는 홈 화면에 추가한 앱에서만 쓸 수 있습니다 · 눌러서 추가하는 방법 보기` : `이 ${APPLE}에서는 쓸 수 없습니다(iOS 16.4 이상이어야 합니다)`;
  if (Notification.permission === 'denied') return '브라우저 설정에서 이 사이트의 알림이 막혀 있습니다. 허용한 뒤 다시 눌러 주세요';
  if (!notifyOn()) return '꺼짐 · 답변이 끝나면 이 기기에 알립니다';
  return store.get('push') === '1' ? '켜짐 · 앱을 닫아 두어도 이 기기에 알립니다' : '켜짐 · 앱이 뒤에 열려 있는 동안에만 알립니다';
}
const pushCan = () => 'PushManager' in window && 'serviceWorker' in navigator;
const within = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('시간 초과')), ms))]);
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
// 브라우저에서 알림 주소를 받아 서버에 등록한다. hello: 확인 알림을 실제 푸시로 보내 달라고 한다. 푸시로 알릴 수 있게 됐으면 true.
async function pushOn(hello = false) {
  if (!pushCan()) return false;
  try {
    const reg = await within(navigator.serviceWorker.ready, 3000);
    const { key } = await api('/push');
    let sub = await reg.pushManager.getSubscription();
    // 다른 서버의 열쇠로 받아 둔 주소면 버리고 새로 받는다(서버를 옮겼거나 대화 파일을 새로 만들었을 때)
    const theirs = sub?.options?.applicationServerKey;
    if (sub && theirs && b64u(theirs) !== key) { await sub.unsubscribe(); sub = null; }
    sub ??= await within(reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(key) }), 15000);
    const r = await api('/push/on', { method: 'POST', body: { device: deviceId(), subscription: sub.toJSON(), hello } });
    return !hello || r.sent === 'sent';
  } catch { return false; }
}
async function pushOff() {
  store.set('push', null);
  try { const reg = await within(navigator.serviceWorker.ready, 3000); await (await reg.pushManager.getSubscription())?.unsubscribe(); } catch { /* 받아 둔 주소가 없다 */ }
  api('/push/off', { method: 'POST', body: { device: deviceId() } }).catch(() => {});
}
// 알림을 켜 둔 기기는 열 때마다 서버에 다시 등록한다(서버가 주소를 잃었거나 브라우저가 주소를 바꿨을 수 있다).
const pushKeep = () => { if (notifyOn()) pushOn().then((ok) => store.set('push', ok ? '1' : null)); };
async function showNote(title, body, tag, data = {}) {
  const opts = { body, tag, icon: '/icon-192.png', data };
  try { // 안드로이드는 서비스 워커를 거쳐야만 알림을 띄울 수 있다
    const reg = await Promise.race([navigator.serviceWorker?.ready, new Promise((r) => setTimeout(r, 1500))]);
    if (reg?.showNotification) return await reg.showNotification(title, opts);
  } catch { /* 아래 방법으로 */ }
  try { const n = new Notification(title, opts); n.onclick = () => { window.focus(); n.close(); if (data.conv && S.conv?.id !== data.conv) openConv(data.conv); }; } catch { /* 알림을 띄울 수 없는 브라우저 */ }
}
let notifyBusy = false;
const toggleNotify = attempt(async (e) => {
  if (notifyBusy) return;
  if (!notifyCan() && DEVICE === 'ios' && installCan()) return installSheet();
  const small = e?.currentTarget?.querySelector('small');
  if (notifyOn()) { store.set('notify', null); pushOff(); }
  else if (notifyCan()) {
    // 허락을 묻는 방식이 브라우저마다 달라서(옛 Safari는 결과를 돌려주지 않는다) 묻고 난 뒤의 상태를 본다.
    if (Notification.permission !== 'granted') { try { await Notification.requestPermission(); } catch { /* 물을 수 없는 브라우저 */ } }
    if (Notification.permission === 'granted' && !notifyOn()) {
      store.set('notify', '1');
      // 브라우저에서 알림 주소를 받는 데 몇 초 걸릴 수 있다(처음 켤 때 특히). 그동안 누른 것이 먹었음을 보여 주고, 또 눌러도 꺼지지 않게 한다.
      notifyBusy = true; if (small) small.textContent = '켜는 중입니다…';
      try {
        // 확인 알림은 되도록 실제 푸시로 받아 본다(서버가 보내고 sw.js가 띄운다). 푸시를 쓸 수 없으면 화면이 직접 띄운다.
        const pushed = await pushOn(true);
        store.set('push', pushed ? '1' : null);
        if (!pushed) showNote('포켓LLM 알림을 켰습니다', '답변이 끝나면 이렇게 알려 드립니다.', 'hello');
      } finally { notifyBusy = false; }
    }
  }
  await settingsSheet();
});
function notifyDone(m) {
  if (!notifyOn() || m.status === 'stopped' || (document.visibilityState === 'visible' && document.hasFocus())) return;
  showNote(m.status === 'error' ? '답변을 만들지 못했습니다' : '답변이 끝났습니다', S.conv?.title ?? '', `answer-${m.conversationId}`, { conv: m.conversationId });
}
// 알림을 눌렀을 때 서비스 워커(sw.js)가 어느 대화인지 알려 준다.
navigator.serviceWorker?.addEventListener('message', (e) => { const id = e.data?.open; if (typeof id === 'string' && /^[\w-]{1,80}$/.test(id) && S.conv?.id !== id) openConv(id); });

// 대화 백업: 서버가 하루에 한 번 만든다(lib/backup.mjs). 여기서는 상태를 보여 주고, 원하면 지금 만든다.
// 설정(켜기, 보관 개수, 다른 디스크)은 서버가 도는 컴퓨터에서 연 화면에서만 바꿀 수 있다(b.local).
const big = (n) => n >= 1e9 ? (n / 1e9).toFixed(n >= 1e10 ? 0 : 1) + 'GB' : size(n);
const fact = (name, ...value) => el('li', {}, el('b', { textContent: name }), ...value);
function extraNote(x) {
  if (!x?.on) return '꺼짐';
  if (x.error) return x.error;
  return x.at ? `켜짐 · ${when(x.at)}에 확인 · ${x.count}개 보관 중` : '켜짐 · 곧 확인합니다';
}
function backupNote(b) {
  if (!b.enabled) return '쓸 수 없습니다';
  if (b.error || b.extra?.error) return b.error || b.extra.error;
  if (!b.on) return '자동 백업 꺼짐' + (b.last ? ` · 마지막 백업 ${when(b.last.at)}` : '');
  return b.last ? `마지막 백업 ${when(b.last.at)} · ${b.count}개 보관 중${b.extra?.on ? ' · 다른 디스크에도 저장' : ''}` : '아직 없습니다. 켜 둔 지 1분쯤 지나면 처음 만듭니다';
}
function backupSheet(b, note, bad) {
  const title = el('h2', { textContent: '대화 백업' });
  if (!b.enabled) return openSheet(title, el('p', { className: 'hint', textContent: '이 서버에서는 백업을 쓸 수 없습니다.' }), option('뒤로', '', false, settingsSheet));
  const now = option('지금 백업하기', '', false, async () => {
    const btn = now.querySelector('button'); btn.disabled = true; btn.querySelector('b').textContent = '백업하는 중입니다';
    try { const r = await api('/backup', { method: 'POST' }); if ($('sheet').open) backupSheet(r, r.made ? '방금 백업했습니다.' : '마지막 백업 뒤로 바뀐 것이 없어 새로 만들지 않았습니다.'); }
    catch (e) { if ($('sheet').open) backupSheet(b, e.message, true); }
  });
  const toggle = async (e) => {
    e.currentTarget.disabled = true;
    try { const r = await api('/backup', { method: 'PUT', body: { on: !b.on } }); if ($('sheet').open) backupSheet(r); }
    catch (err) { if ($('sheet').open) backupSheet(b, err.message, true); }
  };
  openSheet(title,
    el('p', { className: 'hint', textContent: `하루에 한 번, 대화가 바뀐 날에만 대화 전체(사진 포함)의 복사본을 만들고 최근 ${b.keep}개를 남깁니다. 복사본은 ${host()}에 저장됩니다.` }),
    el('ul', { className: 'facts' },
      fact('마지막 백업', b.last ? `${when(b.last.at)} (${size(b.last.size)})` : '아직 없음'),
      fact('보관 중', `${b.count}개${b.count ? `, 모두 ${size(b.size)}` : ''}`),
      b.dir ? fact('폴더', el('code', { textContent: b.dir })) : null,
      b.extraDir ? fact('다른 디스크', el('code', { textContent: b.extraDir })) : null,
      b.local ? null : fact('자동 백업', b.on ? '켜짐' : '꺼짐'),
      b.local ? null : fact('다른 디스크에도 저장', extraNote(b.extra))),
    note || b.error ? say(note || b.error, bad || (!note && !!b.error)) : null,
    b.local ? option('자동 백업', b.on ? '켜짐 · 하루에 한 번 만듭니다' : '꺼짐 · 아래 버튼을 누를 때만 만듭니다', b.on, toggle) : null,
    b.local ? option('보관 개수', `최근 ${b.keep}개`, false, () => keepSheet(b)) : null,
    b.local ? option('다른 디스크에도 저장', extraNote(b.extra), b.extra.on && !b.extra.error, () => extraSheet(b)) : null,
    now, option('뒤로', '', false, settingsSheet),
    el('p', { className: 'hint', textContent: "백업으로 되돌리는 방법은 README.ko.md의 '대화 백업'에 있습니다." + (b.local ? '' : ` 백업 설정은 ${host()}에서 연 포켓LLM 화면에서 바꿀 수 있습니다.`) }));
}
function keepSheet(b) {
  const pick = (n) => async () => { try { const r = await api('/backup', { method: 'PUT', body: { keep: n } }); if ($('sheet').open) backupSheet(r); } catch (e) { if ($('sheet').open) backupSheet(b, e.message, true); } };
  openSheet(el('h2', { textContent: '보관 개수' }),
    el('p', { className: 'hint', textContent: '대화가 바뀐 날마다 복사본이 하나씩 생깁니다. 줄이면 다음에 백업을 만들 때 오래된 것부터 지웁니다.' }),
    ...[...new Set([3, 7, 14, 30, b.keep])].sort((x, y) => x - y).map((n) => option(`최근 ${n}개`, '', n === b.keep, pick(n))),
    option('뒤로', '', false, () => backupSheet(b)));
}
// 다른 디스크에도 저장: 대화가 있는 디스크와 다른 디스크를 서버가 찾아 주고, 고르면 그 디스크에 폴더를 만들어 복사해 둔다.
const PATH_HINT = { darwin: '/Volumes/디스크 이름/포켓LLM 백업', win32: 'E:\\포켓LLM 백업' };
const extraSaved = (r, path) => {
  if (!path) return ['다른 디스크에는 더 저장하지 않습니다. 이미 복사해 둔 파일은 그대로 있습니다.', false];
  if (r.extra.error) return [r.extra.error, true];
  return [r.sameDisk ? '저장했습니다. 다만 대화와 같은 디스크에 있는 폴더라서, 디스크가 고장 나면 함께 잃습니다.' : '이제 이곳에도 똑같이 복사합니다.', false];
};
async function extraSheet(b, note, bad) {
  const title = () => el('h2', { textContent: '다른 디스크에도 저장' });
  const intro = () => el('p', { className: 'hint', textContent: '백업을 만들 때마다 여기서 고른 곳에도 똑같이 복사합니다. 대화가 있는 디스크가 고장 나거나 없어져도 복사본이 남습니다.' });
  openSheet(title(), intro(), el('p', { className: 'hint', textContent: '디스크를 찾는 중입니다.' }));
  let places;
  try { places = (await api('/backup/places')).places; } catch (e) { if ($('sheet').open) backupSheet(b, e.message, true); return; }
  if (!$('sheet').open) return;
  const pick = (path) => async (e) => {
    const btn = e.currentTarget; btn.disabled = true; btn.querySelector('b').textContent = path ? '확인하는 중입니다' : '끄는 중입니다';
    try { const r = await api('/backup', { method: 'PUT', body: { extra: path } }); if ($('sheet').open) backupSheet(r, ...extraSaved(r, path)); }
    catch (err) { if ($('sheet').open) extraSheet(b, err.message, true); }
  };
  const rows = places.map((p) => {
    const name = p.kind === 'home' ? `${host()}의 홈 폴더` : p.label;
    if (!p.readOnly) return option(name, `여유 ${big(p.free)} · ${p.path}`, p.path === b.extraDir, pick(p.path));
    const row = option(name, '읽기 전용 디스크라 쓸 수 없습니다', false, null); row.querySelector('button').disabled = true; return row;
  });
  openSheet(title(), intro(),
    b.extraDir ? el('ul', { className: 'facts' }, fact('지금 폴더', el('code', { textContent: b.extraDir })), fact('상태', extraNote(b.extra))) : null,
    note ? say(note, bad) : null,
    rows.length ? null : el('p', { className: 'hint', textContent: '대화와 다른 디스크가 보이지 않습니다. 외장 디스크를 연결한 뒤 다시 열거나, 아래에서 폴더 위치를 직접 적어 주세요.' }),
    ...rows,
    option('폴더 위치 직접 적기', '클라우드에 올라가는 폴더나 네트워크 디스크도 됩니다', false, () => pathSheet(b)),
    b.extraDir ? option('끄기', '', false, pick('')) : null,
    option('뒤로', '', false, () => backupSheet(b)));
}
function pathSheet(b) {
  const input = el('input', { type: 'text', value: b.extraDir ?? '', placeholder: PATH_HINT[store.get('platform')] ?? '/mnt/disk/포켓LLM 백업', autocomplete: 'off', spellcheck: false });
  input.setAttribute('aria-label', '폴더 위치'); input.setAttribute('autocapitalize', 'off');
  const err = say('', true); err.hidden = true; err.setAttribute('role', 'alert');
  const save = el('button', { type: 'button', className: 'btn', textContent: '저장' });
  save.onclick = async () => {
    const path = input.value.trim();
    if (!path) return input.focus();
    save.disabled = true; save.textContent = '확인하는 중'; err.hidden = true;
    try { const r = await api('/backup', { method: 'PUT', body: { extra: path } }); if ($('sheet').open) backupSheet(r, ...extraSaved(r, path)); }
    catch (e) { err.textContent = e.message; err.hidden = false; save.disabled = false; save.textContent = '저장'; }
  };
  input.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) save.click(); };
  openSheet(el('h2', { textContent: '폴더 위치 직접 적기' }),
    el('p', { className: 'hint', textContent: `${host()}에 있는 폴더의 위치를 맨 앞부터 적어 주세요. 없는 폴더는 새로 만듭니다.` }),
    el('div', { className: 'field' }, input, el('div', { className: 'row' }, el('button', { type: 'button', className: 'btn ghost', textContent: '취소', onclick: () => extraSheet(b) }), save)), err);
}

/* ---------- 화면 높이(키보드)와 시작 ---------- */
const vv = window.visualViewport;
function fit() {
  const kb = window.innerHeight - vv.height > 120;
  document.documentElement.style.setProperty('--vh', kb ? vv.height + 'px' : '100dvh');
  document.body.classList.toggle('kb', kb);
  if (kb) window.scrollTo(0, 0);
}
vv?.addEventListener('resize', fit);

// 앱으로 돌아왔을 때, 화면이 꺼진 동안 진행된 내용을 받아온다.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  waking();
  if (S.live) S.live.heard = Date.now(); // 아래에서 다시 읽으니, 신호가 없었다고 한 번 더 읽지 않게
  if (S.conv && !S.sending) reload(S.conv.id);
  refreshState().then(() => { S.live || notice(); checkUi(); }, report);
});
renderAll();
attempt(async () => { if (await setupUI.check().catch(() => false)) return; await refreshState(); checkUi(); pushKeep(); const last = takeLink() ?? store.get('conv'); if (last) { S.conv = { id: last }; await reload(last); } })();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
