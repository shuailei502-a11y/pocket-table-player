'use strict';
const CACHE = 'local-player-7.7.1';
const scope = self.registration.scope;
const url = name => new URL(name, scope).href;
const assets = [
  './', './index.html', './player.js','./keyboard.js', './compat.js', './fflate.js',
  './love.js', './love.wasm', './manifest.webmanifest', './icon.png',
  './addons.js', './modprofile.js', './library-ui.js', './vorbis.js', './vorbis.LICENSE.txt'
].map(url);
const lookup = {ignoreVary: true};

async function install() {
  const cache = await caches.open(CACHE);
  // Cache.addAll commits one batch. A failed request leaves the active shell intact.
  await cache.addAll(assets.map(src => new Request(src, {
    mode: 'same-origin', cache: 'no-store', credentials: 'same-origin'
  })));
  // A hosting fallback can mask a missing asset with a 200 HTML response.
  for (const src of assets) {
    const r = await cache.match(src, lookup);
    if (!r || !r.ok || (r.url && new URL(r.url).origin !== self.location.origin))
      throw new Error('离线文件不可用 ' + src);
    if (src !== scope && src !== url('./index.html') &&
        /text\/html/i.test(r.headers.get('content-type') || ''))
      throw new Error('静态文件返回了网页 ' + src);
    if (src === url('./love.wasm')) {
      const bytes = new Uint8Array(await r.arrayBuffer());
      if (bytes.length < 8 || bytes[0] !== 0 || bytes[1] !== 97 ||
          bytes[2] !== 115 || bytes[3] !== 109)
        throw new Error('离线运行时格式错误');
    }
  }
  await self.skipWaiting();
}

async function clearOldShells() {
  for (const name of await caches.keys()) {
    if (!/^local-player-(?:[1-7]|7\.[1234567]|7\.4\.1|7\.6\.[12345])$/.test(name)) continue;
    const old = await caches.open(name);
    const requests = await old.keys();
    // Another player installed on this origin may use the same cache name.
    if (!['./player.js','./love.wasm','./index.html'].every(
      file => requests.some(req => req.url === url(file)))) continue;
    const local = requests.filter(req => assets.includes(req.url));
    if (local.length === requests.length) await caches.delete(name);
    else for (const req of local) await old.delete(req);
  }
}

self.addEventListener('install', event => event.waitUntil(install()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  await self.clients.claim();
  await clearOldShells().catch(() => console.warn('旧版离线资源暂未清理'));
})()));

self.addEventListener('fetch', event => {
  const req = event.request;
  const target = new URL(req.url);
  if (req.method !== 'GET' || target.origin !== self.location.origin ||
      !target.href.startsWith(scope)) {
    event.respondWith(Response.error());
    return;
  }
  target.search = '';
  target.hash = '';
  const src = req.mode === 'navigate' ? scope : target.href;
  if (!assets.includes(src)) {
    event.respondWith(new Response('', {status: 404}));
    return;
  }
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(src, lookup);
    if (cached) return cached;
    // Repair an evicted entry only from the same local shell URL.
    const fresh = await fetch(src, {mode: 'same-origin', cache: 'no-store'});
    if (fresh.ok) await cache.put(src, fresh.clone()).catch(() => {});
    return fresh;
  })().catch(() => Response.error()));
});
