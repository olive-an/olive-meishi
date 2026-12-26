/* 名刺管理のオフライン用。画面（HTML）はいつも最新を取りに行き、つながらないときだけ前回の画面を出す。
   名刺のデータ・写真はここでは扱わない（端末の中のデータベースか、Googleのスプレッドシートにあります）。 */
const CACHE = 'olive-meishi-v1';
self.addEventListener('install', e => { self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;            // Googleやほかのサイトには触らない
  e.respondWith(fetch(req, { cache: 'no-store' }).then(res => {
    if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
    return res;
  }).catch(() => caches.match(req)));
});
