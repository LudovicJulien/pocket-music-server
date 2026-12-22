/* Albums and playlists kept on the phone, to listen without the board (sw.js answers from them).
   bm_off maps each kept song to the file it was downloaded from, and bm_offc lists the albums and playlists kept,
   so that songs added to them later come too. The browser only offers caches to a secure page: HTTPS, or localhost. */
const OFF_OK = 'caches' in window && isSecureContext && 'serviceWorker' in navigator;
const OFF_CACHE = 'bm-music';
let offMap = store.get('bm_off', {}),
  offCol = store.get('bm_offc', []),
  offJobs = [],
  offBusy = false,
  boardDown = false;
ic.dl = S('<path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/>');
const absUrl = p => new URL(p, location.href).href;
function offSave() {
  store.set('bm_off', offMap);
  store.set('bm_offc', offCol);
}

/* 'album:<key>' or 'playlist:<id>' */
function offTracks(key) {
  const i = key.indexOf(':'),
    kind = key.slice(0, i),
    id = key.slice(i + 1);
  if (kind === 'album') {
    const a = albumsOf(lib).find(x => x.key === id);
    return a ? a.tracks : null;
  }
  if (kind === 'playlist') {
    const p = playlists.find(x => x.id === id);
    return p ? pTracks(p) : null;
  }
  return null;
}
function offState(key) {
  const tr = offTracks(key) || [],
    n = tr.filter(t => offMap[t.id] === fileOf(t)).length,
    kept = offCol.includes(key);
  return { n, total: tr.length, kept, busy: kept && n < tr.length && (offBusy || offJobs.length > 0) };
}
function offLabel(key) {
  const s = offState(key);
  return s.busy
    ? `${ic.dl}${s.n}/${s.total}`
    : s.kept && s.n === s.total
      ? `${ic.check}Downloaded`
      : `${ic.dl}Download`;
}
const offBtn = key =>
  OFF_OK
    ? `<button class="btn dlb${offState(key).kept ? ' on' : ''}" data-dl="${esc(key)}">${offLabel(key)}</button>`
    : '';

/* buttons and rows follow the downloads without the page being drawn again */
function offPaint() {
  $$('[data-dl]').forEach(b => {
    b.innerHTML = offLabel(b.dataset.dl);
    b.classList.toggle('on', offCol.includes(b.dataset.dl));
  });
  $$('#view .row').forEach(r => r.classList.toggle('dl', !!offMap[r.dataset.id]));
}
function setBoardDown(v) {
  if (boardDown === v) return;
  boardDown = v;
  document.body.classList.toggle('cut', v);
  if (v && Object.keys(offMap).length) toast('The board can’t be reached. Downloaded songs still play.');
  if (!v) offRun();
}

/* Keeps one song on the phone, with its pictures. Returns false when the board is out of reach. */
async function offKeep(cache, track, asked) {
  const file = fileOf(track);
  if (!file || offMap[track.id] === file) return true;
  let r;
  try {
    r = await fetch(file, { cache: 'no-store' });
  } catch {
    setBoardDown(true);
    if (asked) toast('Downloads paused: the board can’t be reached.');
    return false;
  }
  if (!r.ok) return true;
  await cache.put(absUrl(file), r);
  const old = offMap[track.id];
  offMap[track.id] = file;
  offSave();
  if (old && old !== file) cache.delete(absUrl(old));
  for (const img of [track.cover, track.card, track.thumb]) if (img) cache.add(img).catch(() => {});
  return true;
}

/* one song at a time, so that playback keeps the Wi-Fi it needs */
async function offRun(asked) {
  if (offBusy || !OFF_OK || boardDown) return;
  offBusy = true;
  offPaint();
  try {
    const cache = await caches.open(OFF_CACHE);
    while (offJobs.length) {
      if (!(await offKeep(cache, byId.get(offJobs[0].id) || offJobs[0], asked))) break;
      offJobs.shift();
      offPaint();
    }
  } catch (e) {
    if (asked) toast('Download failed: ' + e.message);
  } finally {
    offBusy = false;
    offPaint();
  }
}

/* songs wanted by the albums and playlists kept, fetched again when the board renamed their file */
function offSync() {
  if (!OFF_OK) return;
  offCol = offCol.filter(k => offTracks(k));
  const want = new Map();
  offCol.forEach(k => offTracks(k).forEach(t => want.set(t.id, t)));
  const gone = Object.keys(offMap).filter(id => !want.has(id));
  if (gone.length)
    caches.open(OFF_CACHE).then(c =>
      gone.forEach(id => {
        c.delete(absUrl(offMap[id]));
        delete offMap[id];
        offSave();
      }),
    );
  offJobs = [...want.values()].filter(t => offMap[t.id] !== fileOf(t));
  offSave();
  offRun();
}

async function offAdd(key) {
  offCol.push(key);
  offSave();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  offSync();
  offRun(true);
  offPaint();
}
async function offRemove(key) {
  const ok = await modal({
    title: 'Remove the download?',
    html: '<p>The songs stay on the board. They will no longer play without it.</p>',
    actions: [
      { label: 'Cancel', cancel: true },
      { label: 'Remove', cls: 'red', primary: true },
    ],
  });
  if (!ok) return;
  offCol = offCol.filter(k => k !== key);
  offSync();
  offPaint();
  toast('Download removed');
}

document.addEventListener('click', e => {
  const b = e.target.closest('[data-dl]');
  if (b) {
    e.preventDefault();
    const k = b.dataset.dl;
    offCol.includes(k) ? offRemove(k) : offAdd(k);
    return;
  }
  if (e.target.closest('[data-offclear]')) offClear();
});
async function offClear() {
  const ok = await modal({
    title: 'Remove all downloads?',
    html: '<p>The songs stay on the board.</p>',
    actions: [
      { label: 'Cancel', cancel: true },
      { label: 'Remove all', cls: 'red', primary: true },
    ],
  });
  if (!ok) return;
  offCol = [];
  offMap = {};
  offJobs = [];
  offSave();
  await caches.delete(OFF_CACHE);
  toast('Downloads removed');
  rerender();
}

/* The library page lists what plays without the board */
V.downloads = () => {
  const tr = lib.filter(t => offMap[t.id]);
  setTimeout(async () => {
    const e = $('#offuse');
    if (e && navigator.storage && navigator.storage.estimate) {
      const s = await navigator.storage.estimate();
      e.textContent = fmtSpace(Math.round((s.usage || 0) / 1048576)) + ' used on this phone';
    }
  }, 0);
  if (!tr.length)
    return `<h1 class="vt">Downloaded</h1><p class="sub">Open an album or a playlist and tap Download to listen to it without the board.</p>`;
  return `<h1 class="vt">Downloaded</h1><p class="sub">${tr.length} song${tr.length === 1 ? '' : 's'} · <span id="offuse"></span></p>${actions()}${list(tr)}
  <div class="btns" style="margin-top:22px"><button class="btn outred" data-offclear>${ic.trash}Remove all downloads</button></div>`;
};
PARENT.downloads = 'library';
VTITLE.downloads = 'Downloaded';
LIBV.add('downloads');

addEventListener('offline', () => setBoardDown(true));
addEventListener('online', () => loadLib());
