/* BeagleMusic's service worker: the app opens and plays downloaded songs without the board.

   shell   the page, app.css and app.js, the manifest and icons. The page comes from the network first, so a new
           version shows at once; from the cache when the board does not answer within a few seconds.
   media   covers, thumbnails and photos, kept as they are shown: their names change with their content.
   music   songs downloaded for offline listening, with their covers. Only the page adds to it or removes from it
           (see 09-offline.js), so nothing here ever deletes a song the person chose to keep.

   Songs are answered from the music cache even with the board online, which saves the Wi-Fi. The audio element asks
   for parts of a file (Range); the answer is cut from the cached file. */
'use strict';
const SHELL = 'bm-shell-1',
  MEDIA = 'bm-media-1',
  MUSIC = 'bm-music';
const KEEP = new Set([SHELL, MEDIA, MUSIC]);
const MEDIA_MAX = 1500;
const BOARD_WAIT_MS = 3500;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e =>
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (!KEEP.has(k)) await caches.delete(k);
      await self.clients.claim();
    })(),
  ),
);

self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const u = new URL(r.url);
  if (u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  const p = u.pathname;
  if (r.mode === 'navigate' || p === '/' || p === '/index.html') return e.respondWith(page(r));
  if (p === '/library.json') return e.respondWith(fresh(r, SHELL));
  if (p.startsWith('/music/')) return e.respondWith(song(r));
  if (/^\/(covers|thumbs|artists|playlists)\//.test(p)) return e.respondWith(image(r));
  if (/^\/app\.(css|js)$/.test(p)) return e.respondWith(kept(r, SHELL));
  if (p === '/sw.js') return;
  e.respondWith(fresh(r, SHELL));
});

/* The board, or what the cache holds when it takes too long or cannot be reached. A copy says so in X-BM-Cache:
   the page then knows that the board is out of reach (see loadLib). */
async function fresh(r, name) {
  const c = await caches.open(name);
  const net = fetch(r).then(res => {
    if (res.ok) c.put(r, res.clone());
    return res;
  });
  const old = await c.match(r);
  if (!old) return net;
  const copy = () => {
    const h = new Headers(old.headers);
    h.set('X-BM-Cache', '1');
    return new Response(old.body, { status: old.status, headers: h });
  };
  return Promise.race([net.catch(copy), new Promise(ok => setTimeout(() => ok(copy()), BOARD_WAIT_MS))]);
}

/* the page is stored under / whatever its address, and the files it names replace the previous versions */
async function page(r) {
  const c = await caches.open(SHELL),
    key = new Request('/');
  const net = fetch(r).then(async res => {
    if (res.ok && res.type === 'basic') {
      await c.put(key, res.clone());
      prune(c, await res.clone().text());
    }
    return res;
  });
  const old = await c.match(key);
  if (!old) return net;
  return Promise.race([net.catch(() => old), new Promise(ok => setTimeout(() => ok(old), BOARD_WAIT_MS))]);
}
async function prune(c, html) {
  const used = new Set((html.match(/app\.(css|js)\?v=[0-9a-f]+/g) || []).map(s => '/' + s));
  for (const k of await c.keys()) {
    const u = new URL(k.url);
    if (/^\/app\.(css|js)$/.test(u.pathname) && !used.has(u.pathname + u.search)) c.delete(k);
  }
}

/* named after their content: once stored, never asked again */
async function kept(r, name) {
  const c = await caches.open(name),
    old = await c.match(r);
  if (old) return old;
  const res = await fetch(r);
  if (res.ok) c.put(r, res.clone());
  return res;
}

async function image(r) {
  const m = await caches.match(r, { cacheName: MUSIC });
  if (m) return m;
  const c = await caches.open(MEDIA),
    old = await c.match(r);
  if (old) return old;
  const res = await fetch(r);
  if (res.ok) {
    await c.put(r, res.clone());
    if (Math.random() < 0.05) trim(c);
  }
  return res;
}
async function trim(c) {
  const ks = await c.keys();
  for (const k of ks.slice(0, Math.max(0, ks.length - MEDIA_MAX))) await c.delete(k);
}

async function song(r) {
  const c = await caches.open(MUSIC),
    hit = await c.match(r.url);
  if (!hit) return fetch(r);
  const range = r.headers.get('range');
  if (!range) return hit;
  const blob = await hit.blob(),
    size = blob.size,
    m = /bytes=(\d*)-(\d*)/.exec(range);
  if (!m) return hit;
  let start, end;
  if (m[1] === '') {
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || start > end)
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  return new Response(blob.slice(start, end + 1), {
    status: 206,
    headers: {
      'Content-Type': hit.headers.get('Content-Type') || 'audio/mp4',
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
    },
  });
}
