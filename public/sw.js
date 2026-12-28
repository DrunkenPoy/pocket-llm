// 앱 화면만 저장해 둔다. 서버에 연결되지 않아도 앱이 열리고 안내를 보여줄 수 있다. 대화 내용은 저장하지 않는다.
const CACHE = 'pocket-v1';
const SHELL = ['/', '/style.css', '/app.js', '/math.js', '/setup.js', '/vendor/marked.js', '/vendor/purify.js', '/vendor/highlight.js', '/vendor/katex.js', '/vendor/katex.css', '/vendor/qrcode.js', '/icon-192.png', '/manifest.webmanifest'];
self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL))); });
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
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
  e.respondWith((async () => {
    const cached = await caches.match(e.request);
    const fresh = fetch(e.request).then((r) => {
      deadUntil = 0;
      if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(e.request, copy))); }
      return r;
    });
    if (!cached) return fresh;
    if (Date.now() < deadUntil) { fresh.catch(() => {}); return cached; }
    // 새 화면을 먼저 받아 보되, Tailscale이 꺼져 있으면 응답 없이 오래 기다리게 되므로 잠깐만 기다리고 저장해 둔 화면을 보여 준다.
    const late = new Promise((_, reject) => setTimeout(reject, 2500));
    try { return await Promise.race([fresh, late]); } catch { deadUntil = Date.now() + 15000; fresh.catch(() => {}); return cached; }
  })());
});
