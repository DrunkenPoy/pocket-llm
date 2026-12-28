// 앱 화면만 저장해 둔다. 서버에 연결되지 않아도 앱이 열리고 안내를 보여줄 수 있다. 대화 내용은 저장하지 않는다.
const CACHE = 'pocket-v1';
const SHELL = ['/', '/style.css', '/app.js', '/math.js', '/setup.js', '/vendor/marked.js', '/vendor/purify.js', '/vendor/highlight.js', '/vendor/katex.js', '/vendor/katex.css', '/vendor/qrcode.js', '/icon-192.png', '/manifest.webmanifest'];
self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL))); });
// 화면이 새 버전이 나온 것을 알면, 다시 열기 전에 저장해 둔 화면 파일부터 모두 새로 받아 달라고 부탁한다.
const refill = () => caches.open(CACHE).then((c) => Promise.all(SHELL.map(async (u) => { const r = await fetch(u, { cache: 'reload' }); if (!r.ok) throw new Error(u); await c.put(u, r); })));
self.addEventListener('message', (e) => { if (e.data?.refresh) e.waitUntil(refill().then(() => true, () => false).then((ok) => e.ports[0]?.postMessage({ ok }))); });
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
// 서버가 보낸 답변 알림(푸시). 앱 화면이 닫혀 있어도 브라우저가 이 서비스 워커를 깨워 준다. 담겨 오는 것은 어느 대화인지(제목)뿐이다.
self.addEventListener('push', (e) => {
  let d = {}; try { d = e.data?.json() ?? {}; } catch { /* 풀 수 없는 알림 */ }
  const icon = '/icon-192.png';
  e.waitUntil((async () => {
    if (d.kind === 'hello') return self.registration.showNotification('포켓LLM 알림을 켰습니다', { body: '답변이 끝나면 이렇게 알려 드립니다.', tag: 'hello', icon, data: {} });
    // 이 기기에서 화면을 보고 있으면 알리지 않는다(답변이 화면에 바로 보인다)
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (wins.some((c) => c.visibilityState === 'visible' && c.focused)) return;
    const conv = typeof d.conv === 'string' && /^[\w-]{1,80}$/.test(d.conv) ? d.conv : null;
    // 화면이 직접 띄우는 알림과 같은 이름(tag)을 써서, 둘 다 떠도 하나로 보이게 한다
    await self.registration.showNotification(d.kind === 'error' ? '답변을 만들지 못했습니다' : '답변이 끝났습니다', { body: typeof d.title === 'string' ? d.title.slice(0, 100) : '', tag: conv ? `answer-${conv}` : 'answer', icon, data: { conv } });
  })());
});
// 답변 알림을 누르면 열려 있는 포켓LLM으로 돌아가 그 대화를 연다. 열린 창이 없으면 새로 연다.
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const id = e.notification.data?.conv, conv = typeof id === 'string' && /^[\w-]{1,80}$/.test(id) ? id : null;
  e.waitUntil((async () => {
    const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).find((c) => 'focus' in c);
    if (!open) return self.clients.openWindow(conv ? `/#c=${conv}` : '/');
    await open.focus().catch(() => {});
    if (conv) open.postMessage({ open: conv });
  })());
});
let deadUntil = 0; // 방금 응답이 없었다면, 잠시 동안은 기다리지 않고 저장해 둔 화면을 바로 준다
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  let saved = Promise.resolve();
  const fresh = fetch(e.request).then((r) => {
    deadUntil = 0;
    if (r.ok) { const copy = r.clone(); saved = caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {}); }
    return r;
  });
  // 저장해 둔 화면을 먼저 내준 뒤에 새 파일이 도착해도 끝까지 받아 저장한다. 받는 동안 브라우저가 서비스 워커를 내리지 않게
  // 여기서 잡아 둔다(응답을 내준 뒤에는 waitUntil을 부를 수 없으므로 미리 부른다).
  e.waitUntil(fresh.then(() => saved, () => {}));
  e.respondWith((async () => {
    const cached = await caches.match(e.request);
    if (!cached) return fresh;
    if (Date.now() < deadUntil) return cached;
    // 새 화면을 먼저 받아 보되, Tailscale이 꺼져 있으면 응답 없이 오래 기다리게 되므로 잠깐만 기다리고 저장해 둔 화면을 보여 준다.
    const late = new Promise((_, reject) => setTimeout(reject, 2500));
    try { return await Promise.race([fresh, late]); } catch { deadUntil = Date.now() + 15000; return cached; }
  })());
});
