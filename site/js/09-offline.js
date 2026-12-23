/* Songs, albums and playlists kept on the phone, to listen without the board (sw.js answers from them).
   bm_off maps each kept song to the file it was downloaded from, and bm_offc lists what was asked for,
   so that songs added later to an album or a playlist come too. The browser only offers caches to a secure page: HTTPS, or localhost. */
const CAN_KEEP_OFFLINE = 'caches' in window && isSecureContext && 'serviceWorker' in navigator;
const OFFLINE_CACHE = 'bm-music';
let offlineFiles = store.get('bm_off', {}),
  offlineCollections = store.get('bm_offc', []),
  offlineJobs = [],
  offlineBusy = false,
  boardDown = false;
icons.dl = strokeIcon('<path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/>');
const absoluteUrl = p => new URL(p, location.href).href;
function saveOffline() {
  store.set('bm_off', offlineFiles);
  store.set('bm_offc', offlineCollections);
}

/* 'song:<id>', 'album:<key>' or 'playlist:<id>' */
const songKey = track => 'song:' + track.id;
function offlineTracks(key) {
  const i = key.indexOf(':'),
    kind = key.slice(0, i),
    id = key.slice(i + 1);
  if (kind === 'song') return byId.has(id) ? [byId.get(id)] : null;
  if (kind === 'album') {
    const a = albumsOf(tracks).find(x => x.key === id);
    return a ? a.tracks : null;
  }
  if (kind === 'playlist') {
    const p = playlists.find(x => x.id === id);
    return p ? playlistTracks(p) : null;
  }
  return null;
}
function offlineState(key) {
  const tr = offlineTracks(key) || [],
    n = tr.filter(t => offlineFiles[t.id] === fileOf(t)).length,
    kept = offlineCollections.includes(key);
  return { n, total: tr.length, kept, busy: kept && n < tr.length && (offlineBusy || offlineJobs.length > 0) };
}
function offlineLabel(key) {
  const s = offlineState(key);
  return s.busy
    ? `${icons.dl}${s.n}/${s.total}`
    : s.kept && s.n === s.total
      ? `${icons.check}Downloaded`
      : `${icons.dl}Download`;
}
const offlineButton = key =>
  CAN_KEEP_OFFLINE
    ? `<button class="btn dlb${offlineState(key).kept ? ' on' : ''}" data-dl="${escapeHtml(key)}">${offlineLabel(key)}</button>`
    : '';

/* The song menu's entry. A song that came with an album or a playlist is removed there, not from its own menu. */
function songOfflineItem(track) {
  const key = songKey(track);
  if (offlineCollections.includes(key))
    return offlineFiles[track.id] === fileOf(track)
      ? ['dl', 'Remove download', icons.minus]
      : ['dl', 'Cancel download', icons.x];
  const parent = offlineCollections.find(k => (offlineTracks(k) || []).some(t => t.id === track.id));
  if (parent)
    return ['dl', 'Keep on this phone', icons.dl, '', `Already comes with its ${parent.slice(0, parent.indexOf(':'))}`];
  return ['dl', 'Download', icons.dl];
}
function toggleSongOffline(track) {
  if (!CAN_KEEP_OFFLINE) return toast('Downloads need the secure address (https://) of the board.');
  const key = songKey(track);
  if (offlineCollections.includes(key)) return dropOffline(key);
  addOffline(key);
  if (offlineFiles[track.id] === fileOf(track)) toast('Kept on this phone');
  else if (boardDown) toast('The board can’t be reached. The download will start once it answers.');
  else toast(`Downloading “${track.title}”`);
}

/* buttons and rows follow the downloads without the page being drawn again */
function paintOffline() {
  $$('[data-dl]').forEach(b => {
    b.innerHTML = offlineLabel(b.dataset.dl);
    b.classList.toggle('on', offlineCollections.includes(b.dataset.dl));
  });
  $$('#view .row').forEach(r => r.classList.toggle('dl', !!offlineFiles[r.dataset.id]));
}
function setBoardDown(v) {
  if (boardDown === v) return;
  boardDown = v;
  document.body.classList.toggle('cut', v);
  if (v && Object.keys(offlineFiles).length) toast('The board can’t be reached. Downloaded songs still play.');
  if (!v) runOfflineJobs();
}

/* Keeps one song on the phone, with its pictures. Returns false when the board is out of reach. */
async function keepOffline(cache, track, asked) {
  const file = fileOf(track);
  if (!file || offlineFiles[track.id] === file) return true;
  let r;
  try {
    r = await fetch(file, { cache: 'no-store' });
  } catch {
    setBoardDown(true);
    if (asked) toast('Downloads paused: the board can’t be reached.');
    return false;
  }
  if (!r.ok) return true;
  await cache.put(absoluteUrl(file), r);
  const old = offlineFiles[track.id];
  offlineFiles[track.id] = file;
  saveOffline();
  if (old && old !== file) cache.delete(absoluteUrl(old));
  for (const img of [track.large || track.cover, track.card, track.thumb]) if (img) cache.add(img).catch(() => {});
  return true;
}

/* one song at a time, so that playback keeps the Wi-Fi it needs */
async function runOfflineJobs(asked) {
  if (offlineBusy || !CAN_KEEP_OFFLINE || boardDown) return;
  offlineBusy = true;
  paintOffline();
  try {
    const cache = await caches.open(OFFLINE_CACHE);
    while (offlineJobs.length) {
      const { id } = offlineJobs[0];
      if (!(await keepOffline(cache, byId.get(id) || offlineJobs[0], asked))) break;
      // the list may have been made again meanwhile, without this song or in another order
      offlineJobs = offlineJobs.filter(t => t.id !== id);
      paintOffline();
    }
  } catch (e) {
    if (asked) toast('Download failed: ' + e.message);
  } finally {
    offlineBusy = false;
    paintOffline();
  }
}

/* songs wanted by what is kept, fetched again when the board renamed their file */
function syncOffline(asked) {
  if (!CAN_KEEP_OFFLINE) return;
  offlineCollections = offlineCollections.filter(k => offlineTracks(k));
  const want = new Map();
  offlineCollections.forEach(k => offlineTracks(k).forEach(t => want.set(t.id, t)));
  const gone = Object.keys(offlineFiles).filter(id => !want.has(id));
  const goneUrls = gone.map(id => absoluteUrl(offlineFiles[id]));
  gone.forEach(id => delete offlineFiles[id]);
  if (goneUrls.length) caches.open(OFFLINE_CACHE).then(c => goneUrls.forEach(url => c.delete(url)));
  offlineJobs = [...want.values()].filter(t => offlineFiles[t.id] !== fileOf(t));
  saveOffline();
  runOfflineJobs(asked);
}

function addOffline(key) {
  offlineCollections.push(key);
  saveOffline();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  syncOffline(true);
  paintOffline();
}
async function removeOffline(key) {
  const ok = await openModal({
    title: 'Remove the download?',
    html: '<p>The songs stay on the board. They will no longer play without it.</p>',
    actions: [
      { label: 'Cancel', cancel: true },
      { label: 'Remove', cls: 'red', primary: true },
    ],
  });
  if (ok) dropOffline(key);
}
function dropOffline(key) {
  offlineCollections = offlineCollections.filter(k => k !== key);
  syncOffline();
  paintOffline();
  toast('Download removed');
  if (location.hash === '#downloads') rerender();
}

document.addEventListener('click', e => {
  const b = e.target.closest('[data-dl]');
  if (b) {
    e.preventDefault();
    const k = b.dataset.dl;
    offlineCollections.includes(k) ? removeOffline(k) : addOffline(k);
    return;
  }
  if (e.target.closest('[data-offclear]')) clearOffline();
});
async function clearOffline() {
  const ok = await openModal({
    title: 'Remove all downloads?',
    html: '<p>The songs stay on the board.</p>',
    actions: [
      { label: 'Cancel', cancel: true },
      { label: 'Remove all', cls: 'red', primary: true },
    ],
  });
  if (!ok) return;
  offlineCollections = [];
  offlineFiles = {};
  offlineJobs = [];
  saveOffline();
  await caches.delete(OFFLINE_CACHE);
  toast('Downloads removed');
  rerender();
}

/* The library page lists what plays without the board */
PAGES.downloads = () => {
  const tr = tracks.filter(t => offlineFiles[t.id]);
  setTimeout(async () => {
    const e = $('#offuse');
    if (e && navigator.storage && navigator.storage.estimate) {
      const s = await navigator.storage.estimate();
      e.textContent = formatSpace(Math.round((s.usage || 0) / 1048576)) + ' used on this phone';
    }
  }, 0);
  if (!tr.length)
    return `<h1 class="vt">Downloaded</h1><p class="sub">Tap Download in the ⋯ menu of a song, or on the page of an album or a playlist, to listen without the board.</p>`;
  return `<h1 class="vt">Downloaded</h1><p class="sub">${tr.length} song${tr.length === 1 ? '' : 's'} · <span id="offuse"></span></p>${playButtons()}${trackList(tr)}
  <div class="btns" style="margin-top:22px"><button class="btn outred" data-offclear>${icons.trash}Remove all downloads</button></div>`;
};
PARENT_PAGE.downloads = 'library';
PAGE_TITLES.downloads = 'Downloaded';
LIBRARY_PAGES.add('downloads');

addEventListener('offline', () => setBoardDown(true));
addEventListener('online', () => loadLibrary());
