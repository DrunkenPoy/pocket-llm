const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter((k) => k != null)); return n; };
const icon = (name) => { const t = document.createElement('template'); t.innerHTML = `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`; return t.content.firstChild; };
const iconBtn = (name, label, onclick) => { const b = el('button', { type: 'button', className: 'icon', onclick }, icon(name)); b.setAttribute('aria-label', label); return b; };

const S = { models: [], loaded: [], conv: null, messages: [], model: null, think: null, webSearch: false, photos: [], live: null, sending: false, view: 0 };
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} } };

async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch('/api' + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body) });
  } catch { throw new Error('맥에 연결할 수 없습니다. 맥이 켜져 있는지, 휴대폰의 Tailscale이 연결되어 있는지 확인하세요.'); }
  const data = await res.json().catch(() => ({}));
  // 포켓LLM 서버가 꺼져 있으면 Tailscale이 대신 502~504를 돌려준다.
  const down = !data.error && res.status >= 502 && res.status <= 504;
  if (!res.ok) throw Object.assign(new Error(down ? '맥의 포켓LLM 서버가 꺼져 있습니다. 맥에 외장하드가 연결되어 있는지 확인하세요.' : data.error ?? `서버 오류 (${res.status})`), { status: res.status });
  return data;
}
function notice(msg) { $('notice').textContent = msg ?? ''; $('notice').hidden = !msg; }
const attempt = (fn) => async (...a) => { try { const r = await fn(...a); notice(); return r; } catch (e) { notice(e.message); } };

/* ---------- 모델과 생각 강도 ---------- */
const THINK = new Map([[false, ['끄기', '바로 답합니다']], ['none', ['끄기', '바로 답합니다']], ['minimal', ['최소', '아주 짧게 생각합니다']], ['low', ['낮음', '빠르게 답합니다']], ['medium', ['보통', '속도와 정확도의 균형']], ['high', ['높음', '어려운 질문에 좋습니다']], ['xhigh', ['매우 높음', '오래 걸립니다']], ['max', ['최대', '가장 오래 걸립니다']], [true, ['켜기', '생각한 뒤 답합니다']]]);
const shortName = (n) => n.replace(/:latest$/, '');
const gb = (n) => (n / 1e9).toFixed(1) + 'GB';
const curModel = () => S.models.find((m) => m.name === S.model);

function syncControls() {
  const m = curModel(), busy = !!S.live;
  $('modelName').textContent = m ? shortName(m.name) : S.models.length ? '모델 선택' : '모델 없음';
  $('photoBtn').disabled = !m?.vision;
  $('webBtn').disabled = !m?.tools;
  $('webBtn').setAttribute('aria-pressed', !!(S.webSearch && m?.tools));
  $('thinkBtn').hidden = !m?.thinkValues.length;
  $('thinkLabel').textContent = `생각 ${THINK.get(S.think)?.[0] ?? S.think ?? ''}`.trim();
  const btn = $('sendBtn');
  btn.querySelector('use').setAttribute('href', busy ? '#i-stop' : '#i-send');
  btn.setAttribute('aria-label', busy ? '답변 중지' : '보내기');
  btn.disabled = busy ? false : S.sending || !m || !($('input').value.trim() || S.photos.length);
}
function pickModel(name, think) {
  S.model = name;
  const m = curModel();
  S.think = m ? (m.thinkValues.includes(think) ? think : m.defaultThink) : null;
  syncControls();
}
async function refreshState() {
  const st = await api('/state');
  S.models = st.models; S.loaded = st.loaded;
  if (!curModel()) {
    const saved = store.get('model');
    pickModel(S.models.some((m) => m.name === saved) ? saved : st.defaultModel);
  } else syncControls();
}
// 이미 있는 대화의 설정은 서버에도 저장해, 다른 기기에서 열어도 같게 보인다.
const saveSettings = () => S.conv && api(`/conversations/${S.conv.id}`, { method: 'PATCH', body: { model: S.model, think: S.think, webSearch: S.webSearch } }).catch((e) => notice(e.message));

function openSheet(...nodes) { $('sheetBody').replaceChildren(...nodes); if (!$('sheet').open) $('sheet').showModal(); }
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
      catch (err) { closeSheet(); notice(err.message); }
    } });
    return option(shortName(m.name), live ? `메모리에 올라감, ${gb(live.size)} 사용 중` : gb(m.size), m.name === S.model, () => { pickModel(m.name, S.think); store.set('model', m.name); saveSettings(); closeSheet(); }, off);
  });
  openSheet(el('h2', { textContent: '모델' }), el('p', { className: 'hint', textContent: '한 번에 하나만 메모리에 올립니다. 바꾸면 첫 답변까지 1분 정도 걸릴 수 있습니다.' }), ...rows);
}
$('modelBtn').onclick = async () => { modelSheet(); try { await refreshState(); if ($('sheet').open) modelSheet(); notice(); } catch (e) { closeSheet(); notice(e.message); } };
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
DOMPurify.addHook('afterSanitizeAttributes', (n) => { if (n.tagName === 'A') { n.target = '_blank'; n.rel = 'noopener noreferrer'; } });
function renderMarkdown(target, text) {
  target.innerHTML = DOMPurify.sanitize(marked.parse(text), { FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'img', 'svg', 'video', 'audio'], FORBID_ATTR: ['style', 'id'] });
  for (const pre of target.querySelectorAll('pre')) {
    const code = pre.querySelector('code') ?? pre;
    const lang = /language-([\w+#-]+)/.exec(code.className)?.[1] ?? '코드';
    const box = el('div', { className: 'code' });
    pre.replaceWith(box);
    box.append(el('div', { className: 'code-head' }, el('span', { textContent: lang }), el('button', { type: 'button', textContent: '복사', onclick: (e) => copy(code.textContent, e.currentTarget) })), pre);
  }
  for (const t of target.querySelectorAll('table')) { const w = el('div', { className: 'table' }); t.replaceWith(w); w.append(t); }
}
async function copy(text, btn) {
  try { await navigator.clipboard.writeText(text); }
  catch { const t = el('textarea', { value: text }); document.body.append(t); t.select(); document.execCommand('copy'); t.remove(); }
  const old = [...btn.childNodes]; btn.replaceChildren('복사됨'); btn.style.fontSize = '12px';
  setTimeout(() => { btn.replaceChildren(...old); btn.style.fontSize = ''; }, 1300);
}
const PHASE = { queued: '다른 답변이 끝나기를 기다리는 중', loading: '모델 준비 중', thinking: '생각하는 중', searching: '웹 검색 중' };

function userView(m) {
  return el('div', { className: 'user' },
    m.images.length ? el('div', { className: 'photos' }, ...m.images.map((id) => el('img', { src: `/api/images/${id}`, alt: '보낸 사진' }))) : null,
    m.content ? el('div', { className: 'text-body', textContent: m.content }) : null);
}
function assistantView(m) {
  const phase = el('div', { className: 'phase' }); phase.setAttribute('role', 'status');
  const thinkBody = el('div', { className: 'think-body' });
  const think = el('details', { className: 'think' }, el('summary', { textContent: '생각 과정' }), thinkBody);
  const md = el('div', { className: 'md' });
  const tail = el('div');
  const root = el('div', { className: 'assistant' }, think, md, phase, tail);
  let last = null;
  const view = {
    root, m,
    update(ph) {
      const m = view.m;
      think.hidden = !m.thinking.trim();
      if (thinkBody.textContent !== m.thinking) thinkBody.textContent = m.thinking;
      if (last !== m.content) { renderMarkdown(md, m.content); last = m.content; }
      const running = m.status === 'streaming';
      phase.hidden = !running || !ph || ph.phase === 'writing';
      if (!phase.hidden) phase.textContent = (PHASE[ph.phase] ?? '') + (ph.detail ? `: ${ph.detail}` : '');
      tail.replaceChildren();
      if (m.sources.length) tail.append(el('details', { className: 'sources' }, el('summary', { textContent: `찾아본 페이지 ${m.sources.length}개` }), el('ol', {}, ...m.sources.map((s) => el('li', {}, el('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer', textContent: s.title || s.url }))))));
      if (m.status === 'error') tail.append(el('div', { className: 'err', textContent: m.error }));
      if (m.status === 'stopped') tail.append(el('div', { className: 'stopped', textContent: '답변을 중지했습니다.' }));
      if (m.stats?.truncated) tail.append(el('div', { className: 'stopped', textContent: '길이 한도에 닿아 답변이 끊겼습니다.' }));
      if (running) return;
      const foot = el('div', { className: 'foot' });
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
  if (!S.messages.length) $('messages').replaceChildren(el('div', { className: 'empty' }, el('h1', { textContent: '무엇을 도와드릴까요?' }), el('p', { textContent: '대화는 이 맥에서만 처리하고 저장합니다.' })));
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
function detach() { S.live?.es.close(); clearTimeout(S.live?.timer); S.live = null; }
function attach(cid) {
  detach();
  const es = new EventSource(`/api/conversations/${cid}/stream`);
  const live = S.live = { es, cid, phase: { phase: 'loading' }, timer: null, view: null };
  const mine = () => S.live === live;
  const paint = () => { live.timer = null; if (mine()) live.view?.update(live.phase); };
  const soon = () => { live.timer ??= setTimeout(paint, 80); };
  const on = (type, fn) => es.addEventListener(type, (e) => { if (mine()) fn(JSON.parse(e.data)); });
  on('snapshot', ({ message, phase }) => {
    const i = S.messages.findIndex((m) => m.id === message.id);
    if (i < 0) return reload(cid);
    S.messages[i] = message;
    live.view = views.get(message.id); live.view.m = message; live.phase = phase;
    notice(); paint();
  });
  on('phase', (p) => { live.phase = p; soon(); });
  on('delta', ({ c, t }) => { const m = live.view?.m; if (!m) return; m.content += c; m.thinking += t; soon(); });
  on('sources', (s) => { if (live.view) live.view.m.sources = s; soon(); });
  on('done', (message) => {
    const v = live.view; detach();
    const i = S.messages.findIndex((m) => m.id === message.id);
    if (i >= 0) S.messages[i] = message;
    if (v) { v.m = message; v.update(); }
    syncControls();
  });
  on('idle', () => { detach(); reload(cid); });
  es.onerror = () => { // 끊기면 EventSource가 스스로 다시 잇고, snapshot으로 이어받는다.
    if (!mine()) return;
    if (es.readyState === EventSource.CLOSED) { detach(); syncControls(); reload(cid); }
    else notice('연결이 끊겨 다시 잇는 중입니다. 답변은 맥에서 계속 만들어지고 있습니다.');
  };
  syncControls();
}

/* ---------- 대화 ---------- */
async function reload(cid) {
  const view = S.view;
  try {
    const c = await api(`/conversations/${cid}`);
    if (view === S.view && S.conv?.id === cid) show(c);
  } catch (e) {
    if (view !== S.view) return;
    if (e.status === 404) newChat(); else notice(e.message);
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
const openConv = attempt(async (id) => {
  const view = ++S.view;
  const c = await api(`/conversations/${id}`);
  if (view !== S.view) return;
  stick = true; show(c); $('drawer').close();
});
function newChat() {
  S.view++; detach();
  S.conv = null; S.messages = []; S.webSearch = false; // 웹 검색은 새 대화마다 꺼진 상태로 시작
  store.set('conv', null);
  const saved = store.get('model');
  if (S.models.some((m) => m.name === saved)) pickModel(saved);
  stick = true; renderAll(); syncControls(); $('drawer').close();
}
$('newBtn').onclick = $('drawerNew').onclick = () => { newChat(); notice(); $('input').focus(); };

const send = attempt(async () => {
  const input = $('input'), text = input.value.trim(), photos = S.photos;
  if (S.sending || (!text && !photos.length)) return;
  S.sending = true; syncControls();
  const view = S.view;
  try {
    const r = await api('/chat', { method: 'POST', body: { conversationId: S.conv?.id, text, images: photos.map(({ mime, data }) => ({ mime, data })), model: S.model, think: S.think, webSearch: S.webSearch } });
    input.value = ''; S.photos = []; drawThumbs(); grow();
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
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); if (!S.live) send(); }
});

/* ---------- 사진 ---------- */
$('photoBtn').onclick = () => $('file').click();
$('file').onchange = attempt(async () => {
  const files = [...$('file').files]; $('file').value = '';
  const room = 5 - S.photos.length;
  for (const f of files.slice(0, room)) S.photos.push(await shrink(f));
  drawThumbs(); syncControls();
  if (files.length > room) throw new Error('사진은 한 번에 5장까지 보낼 수 있습니다.');
});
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
  $('thumbs').hidden = !S.photos.length;
  $('thumbs').replaceChildren(...S.photos.map((p, i) => { const b = el('button', { type: 'button', onclick: () => { S.photos.splice(i, 1); drawThumbs(); syncControls(); } }, el('img', { src: p.src, alt: '' })); b.setAttribute('aria-label', `사진 ${i + 1} 빼기`); return b; }));
}

/* ---------- 대화 목록 ---------- */
async function drawList() {
  const list = await api('/conversations');
  const day = 864e5, today = new Date().setHours(0, 0, 0, 0);
  const group = (t) => t >= today ? '오늘' : t >= today - day ? '어제' : t >= today - 7 * day ? '지난 7일' : '이전';
  const nodes = []; let g;
  for (const c of list) {
    if (group(c.updatedAt) !== g) nodes.push(el('h2', { textContent: g = group(c.updatedAt) }));
    nodes.push(el('div', { className: 'conv' + (c.id === S.conv?.id ? ' on' : '') }, el('button', { type: 'button', textContent: c.title, onclick: () => openConv(c.id) }), c.active ? el('span', { className: 'live', title: '답변 만드는 중' }) : null, iconBtn('more', `${c.title} 관리`, () => manage(c))));
  }
  $('convList').replaceChildren(...(nodes.length ? nodes : [el('p', { className: 'none', textContent: '아직 대화가 없습니다.' })]));
}
$('menuBtn').onclick = () => { $('drawer').showModal(); attempt(drawList)(); };
function manage(c) {
  openSheet(el('h2', { textContent: c.title }),
    option('이름 바꾸기', '', false, () => {
      const inp = el('input', { value: c.title, maxLength: 100, ariaLabel: '대화 이름' });
      openSheet(el('h2', { textContent: '이름 바꾸기' }), inp, option('저장', '', true, async () => { closeSheet(); await attempt(() => api(`/conversations/${c.id}`, { method: 'PATCH', body: { title: inp.value } }))(); attempt(drawList)(); }));
      inp.focus();
    }),
    dangerOption('대화 삭제', () => openSheet(el('h2', { textContent: '이 대화를 삭제할까요?' }), el('p', { className: 'hint', textContent: '삭제하면 되돌릴 수 없습니다.' }),
      dangerOption('삭제', async () => {
        closeSheet();
        await attempt(async () => { await api(`/conversations/${c.id}`, { method: 'DELETE' }); if (S.conv?.id === c.id) { newChat(); $('drawer').showModal(); } await drawList(); })();
      }), option('취소', '', false, closeSheet))));
}
function dangerOption(t, fn) { const o = option(t, '', false, fn); o.classList.add('danger'); return o; }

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
  if (S.conv && !S.sending) reload(S.conv.id);
  refreshState().then(() => S.live || notice(), (e) => notice(e.message));
});
renderAll();
attempt(async () => { await refreshState(); const last = store.get('conv'); if (last) { S.conv = { id: last }; await reload(last); } })();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
