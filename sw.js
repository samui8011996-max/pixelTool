/* 離線也能開：先拿網路的（有更新馬上看到），斷網才用快取。改了檔案把 V 加一。 */
const V = 'pixel-studio-v28';
const FILES = ['./', 'index.html', 'editor.css', 'app.css', 'Cubic_11.ttf',
  'js/paintkit.js', 'js/editor.js', 'js/assets.js', 'js/psd.js', 'furniture/data.js', 'furniture/cabinfun.js', 'js/app.js',
  'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'favicon.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  if (new URL(e.request.url).pathname.includes('/api/')) return;   // 雲端備份不要快取
  e.respondWith(fetch(e.request).then(r => {
    const c = r.clone(); caches.open(V).then(x => x.put(e.request, c)); return r;
  }).catch(() => caches.match(e.request)));
});
