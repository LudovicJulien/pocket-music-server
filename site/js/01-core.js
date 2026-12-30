/* Helpers, icons, the board's API and the library. */
/* An error on a phone is sent to the board, which lists it in its status panel (Add page). Each one once, five at most
   per visit; a board out of reach is not an error of the page. */
const errSent = new Set();
function reportError(message, where) {
  message = String(message || '').slice(0, 300);
  const k = message + '|' + where;
  if (!message || errSent.has(k) || errSent.size >= 5 || /^(Load failed|Failed to fetch|NetworkError)/.test(message))
    return;
  errSent.add(k);
  bestEffort(() => {
    fetch('api/page-error', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      keepalive: true,
      body: JSON.stringify({ message, where, page: location.hash || '#', agent: navigator.userAgent }),
    }).catch(() => {});
  });
}
/* Browser calls that throw where they do not apply: setting the volume on an iPhone, storage in private browsing,
   seeking before a song has loaded, an API this browser lacks. The page works without them. */
function bestEffort(action) {
  try {
    return action();
  } catch {
    return undefined;
  }
}
addEventListener('error', e => {
  if (e.message)
    reportError(e.message, (e.filename || '').replace(location.origin, '') + ':' + e.lineno + ':' + e.colno);
});
addEventListener('unhandledrejection', e => {
  const r = e.reason;
  reportError(
    (r && r.message) || String(r),
    r && r.stack
      ? String(r.stack)
          .split('\n')
          .find(l => /:\d+:\d+/.test(l)) || ''
      : 'promise',
  );
});
const $ = (s, e = document) => e.querySelector(s),
  $$ = (s, e = document) => [...e.querySelectorAll(s)];
const escapeHtml = s =>
  String(s == null ? '' : s).replace(
    /[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const formatTime = s => {
  s = Math.max(0, Math.floor(s || 0));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
};
/* Now Playing counts down, the bar at the bottom shows the length */
const timeLabel = (sel, d, t) => (sel === '#ntd' ? '-' + formatTime(d - t) : formatTime(d));
const foldText = s =>
  String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
const store = {
  get(k, d) {
    try {
      const v = localStorage.getItem(k);
      return v == null ? d : JSON.parse(v);
    } catch (e) {
      return d;
    }
  },
  set(k, v) {
    bestEffort(() => localStorage.setItem(k, JSON.stringify(v)));
  },
};
/* The last known library, as text, to open the app before the board answers or without it. In IndexedDB: a large
   library would not fit in localStorage, which Safari limits to about 5 MB. The database is opened for each use, as
   iOS may cut a connection while the app is in the background. */
const LIBRARY_STORE = 'library',
  LIBRARY_KEY = 'last',
  LIBRARY_READ_MS = 1000;
const settled = request =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
async function withLibraryStore(mode, use) {
  const opening = indexedDB.open('beaglemusic', 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore(LIBRARY_STORE);
  const db = await settled(opening);
  try {
    const transaction = db.transaction(LIBRARY_STORE, mode);
    const finished = new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error);
    });
    const [result] = await Promise.all([settled(use(transaction.objectStore(LIBRARY_STORE))), finished]);
    return result;
  } finally {
    db.close();
  }
}
async function saveLibraryCopy(raw) {
  try {
    await withLibraryStore('readwrite', kept => kept.put(raw, LIBRARY_KEY));
    localStorage.removeItem('bm_lib');
  } catch {
    // no IndexedDB here: a library of ordinary size still fits in localStorage
    store.set('bm_lib', JSON.parse(raw));
  }
}
async function readLibraryCopy() {
  /* where earlier versions kept it, and where it goes without IndexedDB */
  const old = store.get('bm_lib', null);
  if (old) {
    const raw = JSON.stringify(old);
    saveLibraryCopy(raw);
    return raw;
  }
  try {
    const reading = withLibraryStore('readonly', kept => kept.get(LIBRARY_KEY));
    return (await Promise.race([reading, sleep(LIBRARY_READ_MS)])) || null;
  } catch {
    return null;
  }
}
const session = {
  get(k) {
    try {
      return sessionStorage.getItem(k) || '';
    } catch (e) {
      return '';
    }
  },
  set(k, v) {
    bestEffort(() => sessionStorage.setItem(k, v));
  },
};
const strokeIcon = (d, x = '') =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" ${x}>${d}</svg>`;
const fillIcon = d => `<svg viewBox="0 0 24 24" fill="currentColor">${d}</svg>`;
const icons = {
  play: fillIcon('<path d="M7 4.6v14.8c0 .8.9 1.3 1.6.8l11-7.4a1 1 0 0 0 0-1.6l-11-7.4C7.9 3.3 7 3.8 7 4.6z"/>'),
  pause: fillIcon(
    '<rect x="5.5" y="4" width="4.6" height="16" rx="1.3"/><rect x="13.9" y="4" width="4.6" height="16" rx="1.3"/>',
  ),
  prev: fillIcon(
    '<path d="M6 5h2.2v14H6zM20 5.7v12.6a.8.8 0 0 1-1.2.7L9 12.7a.8.8 0 0 1 0-1.4L18.8 5a.8.8 0 0 1 1.2.7z"/>',
  ),
  next: fillIcon(
    '<path d="M15.8 5H18v14h-2.2zM4 5.7v12.6c0 .6.7 1 1.2.7L15 12.7a.8.8 0 0 0 0-1.4L5.2 5A.8.8 0 0 0 4 5.7z"/>',
  ),
  rw: fillIcon(
    '<path d="M11.300 6.300v11.400c0 .7-.8 1.100-1.400.7l-8.200-5.700a.85.85 0 0 1 0-1.400l8.200-5.700c.6-.4 1.400 0 1.400.7zM22.600 6.300v11.400c0 .7-.8 1.100-1.400.7L13 12.700a.85.85 0 0 1 0-1.400l8.200-5.700c.6-.4 1.400 0 1.400.7z"/>',
  ),
  ff: fillIcon(
    '<path d="M1.400 6.300v11.400c0 .7.8 1.100 1.400.7l8.200-5.700a.85.85 0 0 0 0-1.400L2.800 5.600c-.6-.4-1.400 0-1.400.7zM12.700 6.300v11.400c0 .7.8 1.100 1.400.7l8.200-5.700a.85.85 0 0 0 0-1.400l-8.200-5.700c-.6-.4-1.400 0-1.400.7z"/>',
  ),
  homeF: fillIcon(
    '<path d="M10.900 3.300 4 9c-.6.5-1 1.200-1 2v8.200C3 20.200 3.800 21 4.800 21h4c.4 0 .7-.3.7-.7v-4.600c0-.4.3-.7.7-.7h3.600c.4 0 .7.3.7.7v4.600c0 .4.3.7.7.7h4c1 0 1.800-.8 1.800-1.800V11c0-.8-.4-1.500-1-2l-6.900-5.700a1.700 1.700 0 0 0-2.200 0z"/>',
  ),
  libF: fillIcon(
    '<rect x="8" y="2" width="8" height="1.500" rx=".75"/><rect x="6" y="4.700" width="12" height="1.500" rx=".75"/><path fill-rule="evenodd" d="M7 7.500h10a2.500 2.500 0 0 1 2.500 2.500v9.500A2.500 2.500 0 0 1 17 22H7a2.500 2.500 0 0 1-2.500-2.500V10A2.500 2.500 0 0 1 7 7.500zm8.200 2.400-4.400.9c-.4.100-.7.400-.7.800v4.500a2 2 0 1 0 1.300 1.900v-4l3.100-.6v2.400a2 2 0 1 0 1.300 1.900v-7.100c0-.4-.3-.8-.6-.7z"/>',
  ),
  shuf: strokeIcon(
    '<path d="M3 7h3.5c2 0 3.3 1 4.4 3l2.2 4c1.1 2 2.4 3 4.4 3H21M3 17h3.5c1.3 0 2.3-.5 3.1-1.4M13.4 8.3C14.3 7.4 15.3 7 16.5 7H21M18.5 4.5 21 7l-2.5 2.5M18.5 14.5 21 17l-2.5 2.5"/>',
  ),
  rep: strokeIcon(
    '<path d="M4 11V9.5A3.5 3.5 0 0 1 7.5 6H20M17 3l3 3-3 3M20 13v1.5a3.5 3.5 0 0 1-3.5 3.5H4M7 21l-3-3 3-3"/>',
  ),
  rep1: strokeIcon(
    '<path d="M4 11V9.5A3.5 3.5 0 0 1 7.5 6H20M17 3l3 3-3 3M20 13v1.5a3.5 3.5 0 0 1-3.5 3.5H4M7 21l-3-3 3-3M11.5 10.5l1.3-.8v5"/>',
  ),
  heart: strokeIcon('<path d="M12 20.3s-8-4.6-8-10.4A4.4 4.4 0 0 1 12 7.6a4.4 4.4 0 0 1 8 2.3c0 5.8-8 10.4-8 10.4z"/>'),
  queue: strokeIcon('<path d="M4 6h16M4 12h16M4 18h8M16 15.5v5l4-2.5z"/>'),
  ql: strokeIcon(
    '<path d="M9.500 6H20M9.500 12H20M9.500 18H20"/><path d="M4.800 6h.01M4.800 12h.01M4.800 18h.01" stroke-width="2.800"/>',
  ),
  vol: strokeIcon(
    '<path d="M4 9.5v5h3.5l4.5 4v-13l-4.5 4z" fill="currentColor"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11"/>',
  ),
  volL: strokeIcon('<path d="M8 9.5v5h3.5l4.5 4v-13l-4.5 4z" fill="currentColor"/>'),
  air: strokeIcon(
    '<path d="M7.200 17.300a7.800 7.800 0 1 1 9.600 0M9.300 14.300a4 4 0 1 1 5.400 0"/><path d="M12 14.800l4 5.700H8z" fill="currentColor"/>',
  ),
  down: strokeIcon('<path d="M5 9l7 7 7-7"/>'),
  home: strokeIcon('<path d="M4 11l8-7 8 7v8.5a.5.5 0 0 1-.5.5H15v-6H9v6H4.5a.5.5 0 0 1-.5-.5z"/>'),
  note: strokeIcon('<path d="M9 18V6l11-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>'),
  disc: strokeIcon('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.5"/>'),
  user: strokeIcon('<circle cx="12" cy="8" r="4"/><path d="M4.5 20c.8-3.6 3.7-5.5 7.5-5.5s6.700 1.900 7.500 5.500"/>'),
  plus: strokeIcon('<path d="M12 5v14M5 12h14"/>'),
  search: strokeIcon('<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>'),
  trash: strokeIcon('<path d="M5 7h14M10 7V4.5h4V7M7 7l1 12.5h8L17 7"/>'),
  more: fillIcon(
    '<circle cx="5.5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="18.5" cy="12" r="1.8"/>',
  ),
  list: strokeIcon('<path d="M4 6h16M4 12h10M4 18h7M17.5 13.5v6M14.5 16.5h6"/>'),
  minus: strokeIcon('<path d="M5 12h14"/>'),
  grip: strokeIcon('<path d="M5 8h14M5 12h14M5 16h14"/>'),
  x: strokeIcon('<path d="M6 6l12 12M18 6L6 18"/>'),
  pnext: strokeIcon('<path d="M10.5 6H20M10.5 12H20M10.5 18H20"/><path d="M3.5 3.6v4.8L7.4 6z" fill="currentColor"/>'),
  plast: strokeIcon(
    '<path d="M10.5 6H20M10.5 12H20M10.5 18H20"/><path d="M3.5 15.6v4.8L7.4 18z" fill="currentColor"/>',
  ),
  link: strokeIcon(
    '<path d="M10 14a4 4 0 0 0 5.700 0l3.200-3.200a4 4 0 0 0-5.700-5.700L12 6.300M14 10a4 4 0 0 0-5.700 0l-3.200 3.200a4 4 0 0 0 5.700 5.700l1.200-1.200"/>',
  ),
  ext: strokeIcon(
    '<path d="M13.5 4.5H19.5V10.5M19 5l-8 8M17.5 14v3.5a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2H10"/>',
  ),
  inf: strokeIcon('<path d="M6.5 8.5a3.5 3.5 0 1 0 0 7c4.5 0 6.5-7 11-7a3.5 3.5 0 1 1 0 7c-4.5 0-6.5-7-11-7z"/>'),
  xf: strokeIcon('<path d="M3 15c3-8 6-8 9 0s6 8 9 0"/><path d="M3 9c3 8 6 8 9 0s6-8 9 0" opacity=".5"/>'),
  check: strokeIcon('<path d="M5 12.5l4.5 4.5L19 7"/>'),
  lib: strokeIcon('<path d="M5 4v16M9.5 4v16M14 4.6l5 14.8"/>'),
  back: strokeIcon('<path d="M15 5l-7 7 7 7"/>'),
  chev: strokeIcon('<path d="M9 5l7 7-7 7"/>'),
  edit: strokeIcon('<path d="M5 19l1-4L16.500 4.500a2 2 0 0 1 3 3L9 18z"/>'),
  warn: strokeIcon('<path d="M12 4.500L2.800 19.500h18.400z"/><path d="M12 10v4.500M12 17.200v.3"/>'),
};
$('#logo').innerHTML = icons.note;
$('#ic-search').innerHTML = icons.search;
$('#ic-search2').innerHTML = icons.search;
const SIDE_NAV = [
  ['#home', 'Home', 'home'],
  ['#songs', 'Songs', 'note'],
  ['#favs', 'Favourites', 'heart'],
  ['#albums', 'Albums', 'disc'],
  ['#artists', 'Artists', 'user'],
  ['#playlists', 'Playlists', 'list'],
  ['#add', 'Add', 'plus'],
];
$('#nav').innerHTML = SIDE_NAV.map(n => `<a href="${n[0]}" data-r="${n[0].slice(1)}">${icons[n[2]]}${n[1]}</a>`).join(
  '',
);
const DOCK_TABS = [
  ['#home', 'Home', 'homeF'],
  ['#library', 'Library', 'libF'],
  ['#add', 'Add', 'plus'],
];
$('#tabbar').innerHTML =
  `<div class="tbp glass"><i class="ind" aria-hidden="true"></i>${DOCK_TABS.map(n => `<a href="${n[0]}" data-r="${n[0].slice(1)}">${icons[n[2]]}<span>${n[1]}</span></a>`).join('')}</div><div class="tbs glass"><a href="#search" data-r="search" aria-label="Search">${icons.search}</a></div>`;

let tracks = [],
  artistImg = {},
  playlists = [],
  byId = new Map(),
  favs = new Set();
let listOrder = [],
  queue = [],
  queueIndex = -1,
  shuffle = false,
  repeat = 0,
  listedTracks = [];
let audio = $('#audio'),
  spareAudio = null,
  volume = store.get('vol', 0.8),
  crossfade = null;
/* iPhone ignores volume set from script: no crossfade there */
const IS_IOS =
  /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1);
const IS_HOME_SCREEN_APP = IS_IOS && navigator.standalone === true;
/* iOS ignores the volume set by a page, yet reads it back as if it had worked: testing is not enough there */
const CAN_SET_VOLUME =
  !IS_IOS &&
  (() => {
    try {
      const a = new Audio();
      a.volume = 0.5;
      return a.volume === 0.5;
    } catch (e) {
      return false;
    }
  })();
let crossfadeSeconds = CAN_SET_VOLUME ? +store.get('xf', 4) || 0 : 0;
const currentTrack = () => queue[queueIndex] || null;
/* latest file of a track: the board renames it when it normalises the volume */
const fileOf = t => (byId.get(t.id) || t).file;
let retryFile = '';

/* a number that stays the same for the same text: it picks colours, and the daily choice of songs */
const hashOf = s => {
  let h = 0;
  for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
};
const hueOf = s => hashOf(s) % 360;
/* Pages are rebuilt on every visit. A cover that was already shown is kept, and put back as is: it neither loads, decodes
   nor fades in again. watchCover() fills and uses this. */
const keptCovers = new Map(),
  KEPT_MAX = 80;
/* a cover that cannot load gives way to the colours behind it; the page's security policy rules out inline onerror */
document.addEventListener(
  'error',
  e => {
    if (e.target.matches && e.target.matches('img[data-opt]')) e.target.remove();
  },
  true,
);
const coverImg = src =>
  `<img src="${escapeHtml(src)}" alt="" ${keptCovers.has(src) ? 'class="ok known" decoding="sync"' : 'loading="lazy" decoding="async"'} data-opt>`;
/* The board makes copies of each cover: thumb (128 px) for rows, card (400 px) for cards, both picked by fit, and
   large, the cover at full size in WebP, lighter than the cover itself, for everything else.
   Until the image arrives, the square shows the cover's average colour. A full-size cover not loaded yet is laid
   over its card when that one is already known, so a page opened from a card never shows an empty square. */
const COLOR_RE = /^#[0-9a-f]{6}$/i;
function coverHtml(track, cls, fit) {
  const h = hueOf((track.title || '') + (track.artist || ''));
  const bg = COLOR_RE.test(track.color || '')
    ? track.color
    : `linear-gradient(135deg,hsl(${h} 72% 58%),hsl(${(h + 55) % 360} 70% 36%))`;
  fit = fit || (cls === 'sm' ? 'thumb' : '');
  const src =
    fit === 'thumb' && track.thumb
      ? track.thumb
      : fit === 'card' && track.card
        ? track.card
        : track.large || track.cover;
  const under = !fit && track.card && keptCovers.has(track.card) && !keptCovers.has(src) ? coverImg(track.card) : '';
  return `<div class="cv ${cls || ''}" style="background:${bg}">${src ? under + coverImg(src) : `<span>${icons.note}</span>`}</div>`;
}
function toast(m, tap) {
  const e = $('#toast');
  e.textContent = m;
  e.onclick = tap || null;
  e.classList.toggle('tap', !!tap);
  e.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => e.classList.remove('show'), tap ? 8000 : 3200);
}
function avatarHtml(name, cls) {
  const im = (artistImg[name] || {}).image,
    h = hueOf(name || '?');
  const ini =
    String(name || '?')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map(w => Array.from(w)[0])
      .join('')
      .toUpperCase() || '?';
  const bg = `linear-gradient(135deg,hsl(${h} 72% 58%),hsl(${(h + 55) % 360} 70% 36%))`;
  return `<div class="cv av ${cls || ''}" style="background:${bg}"><b>${escapeHtml(ini)}</b>${im ? coverImg(im) : ''}</div>`;
}
const albumKey = track => (track.artist || '') + '\u0001' + (track.album || track.title);
/* Grouping a list of songs goes over every one of them: the groups of a list are kept until it is replaced, as
   setLibrary() replaces the whole library. Callers only read them. */
const groupings = { albums: new WeakMap(), artists: new WeakMap() };
function groupedOnce(cache, tr, group) {
  if (!cache.has(tr)) cache.set(tr, group(tr));
  return cache.get(tr);
}
const albumsOf = tr => groupedOnce(groupings.albums, tr, groupAlbums),
  artistsOf = tr => groupedOnce(groupings.artists, tr, groupArtists);
function groupAlbums(tr) {
  const m = new Map();
  tr.forEach(track => {
    const k = albumKey(track);
    if (!m.has(k)) m.set(k, { key: k, name: track.album || track.title, artist: track.artist, tracks: [] });
    m.get(k).tracks.push(track);
  });
  return [...m.values()];
}
function groupArtists(tr) {
  const m = new Map();
  tr.forEach(track => {
    const k = track.artist || 'Unknown artist';
    if (!m.has(k)) m.set(k, { name: k, tracks: [] });
    m.get(k).tracks.push(track);
  });
  return [...m.values()];
}
const tintCache = new Map();
function tintFor(track) {
  const h = hueOf((track.title || '') + (track.artist || '')),
    fb = `hsl(${h} 62% 40%)`;
  if (tintCache.has(track.id)) return Promise.resolve(tintCache.get(track.id));
  /* measured by the board when it made the thumbnails */
  if (COLOR_RE.test(track.color || '')) {
    const n = parseInt(track.color.slice(1), 16),
      col = `rgb(${[n >> 16, (n >> 8) & 255, n & 255].map(v => Math.round(v * 0.8)).join(',')})`;
    tintCache.set(track.id, col);
    return Promise.resolve(col);
  }
  if (!track.cover) return Promise.resolve(fb);
  return new Promise(res => {
    const im = new Image();
    im.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = c.height = 8;
        const x = c.getContext('2d');
        x.drawImage(im, 0, 0, 8, 8);
        const d = x.getImageData(0, 0, 8, 8).data;
        let r = 0,
          g = 0,
          b = 0,
          n = 0;
        for (let i = 0; i < d.length; i += 4) {
          r += d[i];
          g += d[i + 1];
          b += d[i + 2];
          n++;
        }
        const col = `rgb(${Math.round((r / n) * 0.8)},${Math.round((g / n) * 0.8)},${Math.round((b / n) * 0.8)})`;
        tintCache.set(track.id, col);
        res(col);
      } catch (e) {
        res(fb);
      }
    };
    im.onerror = () => res(fb);
    im.src = track.cover;
  });
}

let libraryJson = '',
  /* every song and playlist of the board, whoever has them: tracks, playlists and byId only hold the profile's own */
  board = { tracks: [], playlists: [], byId: new Map() };
/* "owners" maps each profile that has a song or a playlist to when it was added. The board fills it in when it starts:
   without it, or without profiles, everything is everyone's. */
const belongsTo = (item, pid) => !item.owners || pid === 'local' || pid in item.owners;
/* a profile's part of the board, the latest added songs last */
function libraryOf(pid) {
  const addedAt = t => (t.owners || {})[pid] || 0,
    own = board.tracks.filter(t => belongsTo(t, pid)).sort((a, b) => addedAt(a) - addedAt(b));
  return {
    tracks: own,
    playlists: board.playlists.filter(p => belongsTo(p, pid)),
    byId: new Map(own.map(t => [t.id, t])),
  };
}
function setLibrary(d) {
  const all = (d.tracks || []).filter(track => track && track.id && track.file);
  board = {
    tracks: all,
    playlists: Array.isArray(d.playlists) ? d.playlists.filter(playlist => playlist && playlist.id) : [],
    byId: new Map(all.map(t => [t.id, t])),
  };
  artistImg = d.artists || {};
  openLibrary();
}
/* shows the library of the current profile */
function openLibrary() {
  ({ tracks, playlists, byId } = libraryOf(profile ? profile.id : 'local'));
  const total = tracks.reduce((a, track) => a + (track.duration || 0), 0);
  $('#foot').textContent = tracks.length
    ? `${tracks.length} song${tracks.length === 1 ? '' : 's'} · ${Math.round(total / 60)} min`
    : '';
}
/* true when the library changed; when the board cannot be reached, the last known one stays */
/* also tells whether the board answers, which decides what can play (see 09-offline.js) */
async function loadLibrary() {
  try {
    const r = await fetch('library.json', { cache: 'no-cache' });
    setBoardDown(!r.ok || r.headers.get('X-BM-Cache') === '1');
    if (!r.ok) return false;
    const body = await r.json(),
      raw = JSON.stringify(body);
    if (raw === libraryJson) return false;
    setLibrary(body);
    libraryJson = raw;
    saveLibraryCopy(raw);
    syncOffline();
    return true;
  } catch (e) {
    setBoardDown(true);
    return false;
  }
}
/* the address of a request about the current profile's library */
const ofProfile = path => `${path}${path.includes('?') ? '&' : '?'}profile=${encodeURIComponent(profile.id)}`;
async function api(p, o) {
  o = o || {};
  const h = Object.assign({}, o.headers || {});
  const r = await fetch('api/' + p, Object.assign({}, o, { headers: h }));
  let d = {};
  try {
    d = await r.json();
  } catch {
    // an answer that is not JSON (nginx's own error pages): the status code below says what went wrong
  }
  if (!r.ok)
    throw new Error(
      d.error || (r.status === 429 ? 'Too many requests to the board. Try again in a moment.' : 'Error ' + r.status),
    );
  return d;
}
