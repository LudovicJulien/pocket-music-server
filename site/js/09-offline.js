/* Songs, albums and playlists kept on the phone, to listen without the board (sw.js answers from them).
   bm_off maps each kept song to the file it was downloaded from, and bm_offs to its size in bytes. bm_offc lists
   what each profile asked for on this phone, so that songs added later to an album or a playlist come too, and that
   changing profile removes nothing. The browser only offers caches
   to a secure page: HTTPS, or localhost. */
const CAN_KEEP_OFFLINE = 'caches' in window && isSecureContext && 'serviceWorker' in navigator;
const OFFLINE_CACHE = 'bm-music';
const DOWNLOAD_TRIES = 3,
  DOWNLOAD_RETRY_MS = 2000,
  OFFLINE_JOBS_SHOWN = 5,
  BYTES_PER_MB = 1048576;
let offlineFiles = store.get('bm_off', {}),
  offlineLists = store.get('bm_offc', {}),
  offlineCollections = [],
  offlineSizes = store.get('bm_offs', {}),
  offlineJobs = [],
  offlineBusy = false,
  boardDown = false;
/* songs that could not be downloaded, with the file asked for: they wait for a new try, or for the board to rename it */
const offlineFailed = new Map();
/* what was asked for since the app opened, told once it is all on the phone */
const offlineAwaited = new Set();
icons.dl = strokeIcon('<path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/>');
const absoluteUrl = p => new URL(p, location.href).href;
function saveOffline() {
  store.set('bm_off', offlineFiles);
  offlineLists[profile.id] = offlineCollections;
  store.set('bm_offc', offlineLists);
  store.set('bm_offs', offlineSizes);
}

/* what the current profile asked for; a list from before libraries were separate is its own */
function openOfflineList() {
  if (Array.isArray(offlineLists)) offlineLists = { [profile.id]: offlineLists };
  offlineCollections = offlineLists[profile.id] || [];
}

/* 'song:<id>', 'album:<key>' or 'playlist:<id>' */
const songKey = track => 'song:' + track.id;
function offlineTracks(key, library = { tracks, playlists, byId }) {
  const i = key.indexOf(':'),
    kind = key.slice(0, i),
    id = key.slice(i + 1);
  if (kind === 'song') return library.byId.has(id) ? [library.byId.get(id)] : null;
  if (kind === 'album') {
    const a = albumsOf(library.tracks).find(x => x.key === id);
    return a ? a.tracks : null;
  }
  if (kind === 'playlist') {
    const p = library.playlists.find(x => x.id === id);
    return p ? p.tracks.map(t => library.byId.get(t)).filter(Boolean) : null;
  }
  return null;
}
function offlineName(key) {
  const [first] = offlineTracks(key) || [];
  if (key.startsWith('playlist:')) return playlists.find(p => 'playlist:' + p.id === key).name;
  if (!first) return '';
  return key.startsWith('album:') ? first.album || first.title : first.title;
}
function offlineState(key) {
  const tr = offlineTracks(key) || [],
    n = tr.filter(t => offlineFiles[t.id] === fileOf(t)).length,
    kept = offlineCollections.includes(key);
  const waiting = new Set(offlineJobs.map(t => t.id));
  return {
    n,
    total: tr.length,
    kept,
    busy: kept && tr.some(t => waiting.has(t.id)),
    failed: kept && tr.some(t => offlineFailed.has(t.id)),
  };
}
function offlineLabel(key) {
  const s = offlineState(key);
  if (s.busy) return `${icons.dl}${s.n}/${s.total}`;
  if (s.failed) return `${icons.rep}Retry ${s.n}/${s.total}`;
  return s.kept && s.n === s.total ? `${icons.check}Downloaded` : `${icons.dl}Download`;
}
const offlineButton = key =>
  CAN_KEEP_OFFLINE
    ? `<button class="btn dlb${offlineState(key).kept ? ' on' : ''}" data-dl="${escapeHtml(key)}">${offlineLabel(key)}</button>`
    : '';

/* The song menu's entry. A song that came with an album or a playlist is removed there, not from its own menu. */
function songOfflineItem(track) {
  const key = songKey(track);
  if (offlineFailed.has(track.id)) return ['dl', 'Retry download', icons.rep, '', 'The last try failed'];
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
  if (offlineFailed.has(track.id)) return retryOffline([track.id]);
  if (offlineCollections.includes(key)) return dropOffline(key);
  toast(
    boardDown ? 'The board can’t be reached. The download will start once it answers.' : `Downloading “${track.title}”`,
  );
  addOffline(key);
}

/* buttons and rows follow the downloads without the page being drawn again */
function paintOffline() {
  if (document.body.dataset.v === 'downloads') return paintDownloads();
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

/* A song from the board, asked for again when the board is overloaded. Throws when it is out of reach. */
async function fetchSong(file) {
  for (let tries = 1; ; tries++) {
    const r = await fetch(file, { cache: 'no-store' });
    if (r.ok) return { type: r.headers.get('Content-Type') || 'audio/mp4', blob: await r.blob() };
    const mayPass = r.status === 429 || r.status >= 500;
    if (!mayPass || tries === DOWNLOAD_TRIES) return null;
    await new Promise(done => setTimeout(done, DOWNLOAD_RETRY_MS));
  }
}
/* Keeps one song on the phone, with its pictures. Returns false when the board is out of reach. */
async function keepOffline(cache, track, asked) {
  const file = fileOf(track);
  if (!file || offlineFiles[track.id] === file) return true;
  let song;
  try {
    song = await fetchSong(file);
  } catch {
    setBoardDown(true);
    if (asked) toast('Downloads paused: the board can’t be reached.');
    return false;
  }
  // removed by the person while it was coming
  if (!offlineJobs.some(t => t.id === track.id)) return true;
  if (!song) {
    offlineFailed.set(track.id, file);
    return true;
  }
  await cache.put(absoluteUrl(file), new Response(song.blob, { headers: { 'Content-Type': song.type } }));
  const old = offlineFiles[track.id];
  offlineFiles[track.id] = file;
  offlineSizes[track.id] = song.blob.size;
  saveOffline();
  if (old && old !== file) cache.delete(absoluteUrl(old));
  for (const img of [track.large || track.cover, track.card, track.thumb]) if (img) cache.add(img).catch(() => {});
  return true;
}

/* tells when a song, an album or a playlist just asked for is all on the phone */
function announceOffline() {
  for (const key of offlineAwaited) {
    const s = offlineState(key);
    if (!s.total || s.n < s.total) continue;
    offlineAwaited.delete(key);
    toast(`“${offlineName(key)}” is downloaded`);
  }
}
function announceFailures(ids) {
  if (!ids.length) return;
  const track = byId.get(ids[0]);
  const what = ids.length === 1 && track ? `“${track.title}”` : songCount(ids.length);
  toast(`Couldn’t download ${what}. Tap to try again`, () => retryOffline(ids));
}
function retryOffline(ids) {
  ids.forEach(id => offlineFailed.delete(id));
  offlineCollections.filter(k => offlineTracks(k)?.some(t => ids.includes(t.id))).forEach(k => offlineAwaited.add(k));
  toast(boardDown ? 'The board can’t be reached. The download will start once it answers.' : 'Trying again…');
  syncOffline(true);
  paintOffline();
}
/* the phone refused a song, most often for want of space: the ones that follow would fail too */
function stopOfflineJobs(error) {
  offlineJobs.forEach(t => offlineFailed.set(t.id, fileOf(t)));
  offlineJobs = [];
  toast(
    error.name === 'QuotaExceededError'
      ? 'Downloads stopped: no space left on this phone.'
      : 'Download failed: ' + error.message,
  );
}

/* one song at a time, so that playback keeps the Wi-Fi it needs */
async function runOfflineJobs(asked) {
  if (offlineBusy || !CAN_KEEP_OFFLINE || boardDown) return;
  offlineBusy = true;
  paintOffline();
  const failed = [];
  try {
    const cache = await caches.open(OFFLINE_CACHE);
    while (offlineJobs.length) {
      const { id } = offlineJobs[0];
      if (!(await keepOffline(cache, byId.get(id) || offlineJobs[0], asked))) break;
      // the list may have been made again meanwhile, without this song or in another order
      offlineJobs = offlineJobs.filter(t => t.id !== id);
      if (offlineFailed.has(id)) failed.push(id);
      paintOffline();
      announceOffline();
    }
    announceFailures(failed);
  } catch (e) {
    stopOfflineJobs(e);
  } finally {
    offlineBusy = false;
    paintOffline();
  }
}

/* songs wanted by what is kept, fetched again when the board renamed their file */
function syncOffline(asked) {
  /* the library may arrive before the profile is chosen */
  if (!CAN_KEEP_OFFLINE || !profile || profile.id === 'local') return;
  const want = new Map();
  offlineLists[profile.id] = offlineCollections;
  for (const [pid, keys] of Object.entries(offlineLists)) {
    const library = libraryOf(pid);
    offlineLists[pid] = keys.filter(k => offlineTracks(k, library));
    offlineLists[pid].forEach(k => offlineTracks(k, library).forEach(t => want.set(t.id, t)));
  }
  offlineCollections = offlineLists[profile.id];
  const gone = Object.keys(offlineFiles).filter(id => !want.has(id));
  const goneUrls = gone.map(id => absoluteUrl(offlineFiles[id]));
  gone.forEach(id => {
    delete offlineFiles[id];
    delete offlineSizes[id];
  });
  offlineFailed.forEach((file, id) => {
    if (!want.has(id) || fileOf(want.get(id)) !== file) offlineFailed.delete(id);
  });
  if (goneUrls.length) caches.open(OFFLINE_CACHE).then(c => goneUrls.forEach(url => c.delete(url)));
  offlineJobs = [...want.values()].filter(t => offlineFiles[t.id] !== fileOf(t) && !offlineFailed.has(t.id));
  saveOffline();
  runOfflineJobs(asked);
}

function addOffline(key) {
  offlineCollections.push(key);
  offlineAwaited.add(key);
  saveOffline();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  syncOffline(true);
  paintOffline();
  announceOffline();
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
  offlineAwaited.delete(key);
  offlineCollections = offlineCollections.filter(k => k !== key);
  syncOffline();
  paintOffline();
  toast('Download removed');
}

document.addEventListener('click', e => {
  const b = e.target.closest('[data-dl]');
  if (b) {
    e.preventDefault();
    const k = b.dataset.dl;
    const { failed, busy } = offlineState(k);
    if (failed && !busy) retryOffline(offlineTracks(k).flatMap(t => (offlineFailed.has(t.id) ? [t.id] : [])));
    else if (offlineCollections.includes(k)) removeOffline(k);
    else addOffline(k);
    return;
  }
  const drop = e.target.closest('[data-offdrop]');
  if (drop) return removeOffline(drop.dataset.offdrop);
  const cancel = e.target.closest('[data-offcancel]');
  if (cancel) return dropOffline(cancel.dataset.offcancel);
  if (e.target.closest('[data-offretry]')) return retryOffline([...offlineFailed.keys()]);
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
  offlineLists = {};
  offlineFiles = {};
  offlineSizes = {};
  offlineJobs = [];
  offlineFailed.clear();
  offlineAwaited.clear();
  saveOffline();
  await caches.delete(OFFLINE_CACHE);
  toast('Downloads removed');
  rerender();
}

/* The library page lists what plays without the board */
PAGES.downloads = () => {
  const tr = tracks.filter(t => offlineFiles[t.id]);
  measureOffline();
  const title = '<h1 class="vt">Downloaded</h1>';
  if (!tr.length && !offlineJobs.length && !offlineFailed.size)
    return `${title}<p class="sub">Tap Download in the ⋯ menu of a song, or on the page of an album or a playlist, to listen without the board.</p>`;
  const list = tr.length ? `<h2 class="sec">Songs</h2>${playButtons()}${trackList(tr)}` : '';
  return `${title}<p class="sub" id="offuse">${downloadsSummary(tr)}</p>${Object.entries(DOWNLOADS_PARTS)
    .map(([id, view]) => `<div id="${id}">${view()}</div>`)
    .join('')}${list}
  <div class="btns" style="margin-top:22px"><button class="btn outred" data-offclear>${icons.trash}Remove all downloads</button></div>`;
};
/* the parts above the list of songs */
const DOWNLOADS_PARTS = {
  'off-jobs': offlineJobsView,
  'off-failed': offlineFailedView,
  'off-space': offlineCollectionsView,
};
const downloadsSummary = tr => `${songCount(tr.length)} · ${offlineSpace(tr)}`;
/* what each part shows, to leave alone the ones that stay the same */
const drawnParts = new WeakMap();
/* Songs may arrive several a second: only what changed is drawn. */
function paintDownloads() {
  const list = $('#view .list'),
    tr = tracks.filter(t => offlineFiles[t.id]);
  if (!list || !tr.length) return rerender();
  $('#offuse').textContent = downloadsSummary(tr);
  for (const [id, view] of Object.entries(DOWNLOADS_PARTS)) {
    const part = $('#' + id),
      html = view();
    if (drawnParts.get(part) === html) continue;
    part.innerHTML = html;
    drawnParts.set(part, html);
  }
  updateTrackList(list, tr);
}
const songCount = n => `${n} song${n === 1 ? '' : 's'}`;
const offlineSpace = tr => formatSpace(tr.reduce((sum, t) => sum + (offlineSizes[t.id] || 0), 0) / BYTES_PER_MB);
const offlineRow = (cover, name, note, action) =>
  `<div class="sr">${cover}<div class="m"><div><b>${name}</b></div><div class="note" style="margin:0">${note}</div></div>${action || '<span></span>'}</div>`;
function offlineJobsView() {
  if (!offlineJobs.length) return '';
  const status = i => (boardDown ? 'Waiting for the board' : i === 0 && offlineBusy ? 'Downloading…' : 'Waiting');
  const rows = offlineJobs
    .slice(0, OFFLINE_JOBS_SHOWN)
    .map((t, i) => offlineRow(coverHtml(t, 'sm'), escapeHtml(t.title), status(i)));
  const more = offlineJobs.length - rows.length;
  return `<h2 class="sec">In progress</h2><div id="offjobs">${rows.join('')}</div>${more > 0 ? `<p class="note">and ${more} more</p>` : ''}`;
}
function offlineFailedView() {
  const failed = [...offlineFailed.keys()].filter(id => byId.has(id)).map(id => byId.get(id));
  if (!failed.length) return '';
  const cancel = t =>
    offlineCollections.includes(songKey(t))
      ? `<button type="button" class="hx" data-offcancel="${escapeHtml(songKey(t))}" aria-label="Cancel the download of ${escapeHtml(t.title)}">${icons.x}</button>`
      : '';
  return `<div class="hhead"><h2 class="sec">Not downloaded</h2><button type="button" class="lk" data-offretry>Try again</button></div><div id="offfailed">${failed
    .map(t => offlineRow(coverHtml(t, 'sm'), escapeHtml(t.title), 'The download failed', cancel(t)))
    .join('')}</div>`;
}
/* the space each album and playlist takes, the largest first, then the songs downloaded one by one */
function offlineCollectionsView() {
  const kept = key => offlineTracks(key).filter(t => offlineFiles[t.id]);
  const bytes = tr => tr.reduce((sum, t) => sum + (offlineSizes[t.id] || 0), 0);
  const known = offlineCollections.filter(k => offlineTracks(k));
  const groups = known
    .filter(k => !k.startsWith('song:'))
    .map(key => ({ key, songs: kept(key) }))
    .sort((a, b) => bytes(b.songs) - bytes(a.songs));
  const rows = groups.map(({ key, songs }) =>
    offlineRow(
      offlineCover(key),
      `<a href="#${key.slice(0, key.indexOf(':'))}/${encodeURIComponent(key.slice(key.indexOf(':') + 1))}">${escapeHtml(offlineName(key))}</a>`,
      `${songCount(songs.length)} · ${offlineSpace(songs)}`,
      `<button type="button" class="btn" data-offdrop="${escapeHtml(key)}">Remove</button>`,
    ),
  );
  const singles = known.filter(k => k.startsWith('song:')).flatMap(kept);
  if (singles.length)
    rows.push(
      offlineRow(
        coverHtml(singles[0], 'sm'),
        'Downloaded one by one',
        `${songCount(singles.length)} · ${offlineSpace(singles)}`,
      ),
    );
  return rows.length ? `<h2 class="sec">Space used</h2><div id="offspace">${rows.join('')}</div>` : '';
}
function offlineCover(key) {
  const playlist = playlists.find(p => 'playlist:' + p.id === key);
  return playlist ? playlistCover(playlist, 'sm') : coverHtml(offlineTracks(key)[0] || {}, 'sm');
}
/* songs downloaded before their size was noted */
async function measureOffline() {
  const ids = Object.keys(offlineFiles).filter(id => !(id in offlineSizes));
  if (!ids.length) return;
  const cache = await caches.open(OFFLINE_CACHE);
  for (const id of ids) {
    const kept = offlineFiles[id] && (await cache.match(absoluteUrl(offlineFiles[id])));
    offlineSizes[id] = kept ? (await kept.blob()).size : 0;
  }
  saveOffline();
  paintOffline();
}
PARENT_PAGE.downloads = 'library';
PAGE_TITLES.downloads = 'Downloaded';
LIBRARY_PAGES.add('downloads');

addEventListener('offline', () => setBoardDown(true));
addEventListener('online', () => loadLibrary());
