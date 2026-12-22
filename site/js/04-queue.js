/* The queue, Autoplay, play counts and each profile's listening data. */
let plays = {},
  counted = false;

/* Autoplay: near the end of the queue, similar songs from the library are added after it, so the music goes on.
   autoIds holds the songs added this way: they always come last, and are not part of base. */
let endless = store.get('endless', true);
const autoIds = new Set(),
  AUTO_MIN = 5,
  AUTO_FILL = 10;
const artistKeys = t =>
  String(t.artist || '')
    .toLowerCase()
    .split(/\s*(?:,|&|\/|;|\bfeat\b\.?|\bft\b\.?|\bx\b)\s*/)
    .filter(Boolean);
/* closest first: same artists as the last songs, then same playlists, favourites and most played; chance varies the result */
function similar(pool, seeds, n) {
  const now = Date.now(),
    near = new Map(),
    ids = new Set(seeds.map(t => t.id));
  seeds.forEach(t => artistKeys(t).forEach(a => near.set(a, (near.get(a) || 0) + 1 / seeds.length)));
  const pls = playlists.map(p => new Set(p.tracks || [])).filter(p => [...ids].some(id => p.has(id)));
  const c = pool.map(t => {
    const p = plays[t.id] || { n: 0, last: 0 },
      ar = artistKeys(t);
    return {
      t,
      ar,
      s:
        ar.reduce((m, a) => Math.max(m, near.get(a) || 0), 0) * 2 +
        (ar.some(a => near.has(a)) ? 1 : 0) +
        (pls.some(x => x.has(t.id)) ? 1.5 : 0) +
        (favs.has(t.id) ? 0.7 : 0) +
        Math.min(1, Math.log2(1 + p.n) / 4) -
        (now - p.last < 216e5 ? 2 : 0) +
        Math.random() * 1.5,
    };
  });
  const out = [],
    used = new Map();
  let last = seeds.length ? artistKeys(seeds[seeds.length - 1]) : [];
  while (out.length < n && c.length) {
    let b = 0,
      bs = -1e9;
    c.forEach((x, i) => {
      const v =
        x.s -
        (x.ar.some(a => last.includes(a)) ? 1.5 : 0) -
        0.5 * x.ar.reduce((m, a) => Math.max(m, used.get(a) || 0), 0);
      if (v > bs) {
        bs = v;
        b = i;
      }
    });
    const [x] = c.splice(b, 1);
    out.push(x.t);
    last = x.ar;
    x.ar.forEach(a => used.set(a, (used.get(a) || 0) + 1));
  }
  return out;
}
function topUp() {
  if (!endless || repeat || xf || !cur()) return;
  const left = queue.length - qi - 1;
  if (left >= AUTO_MIN) return;
  /* a song can come back once enough others have played since */
  const skip = new Set(queue.slice(Math.max(0, qi - Math.min(20, Math.floor(lib.length / 2)))).map(t => t.id));
  const add = similar(
    lib.filter(t => !skip.has(t.id)),
    queue.slice(Math.max(0, qi - 4), qi + 1),
    AUTO_FILL - left,
  );
  if (!add.length) return;
  /* each song is in the queue once: the copy played earlier goes */
  const ids = new Set(add.map(t => t.id)),
    c = cur();
  queue = queue.filter(t => !ids.has(t.id));
  base = base.filter(t => !ids.has(t.id));
  qi = queue.indexOf(c);
  add.forEach(t => autoIds.add(t.id));
  queue.push(...add);
}
/* position of the first added song still to come */
const autoAt = () => {
  const i = queue.findIndex((t, k) => k > qi && autoIds.has(t.id));
  return i < 0 ? queue.length : i;
};
function dropAuto() {
  const i = autoAt();
  if (i >= queue.length) return;
  xfCancel();
  queue.splice(i).forEach(t => autoIds.delete(t.id));
}
function setEndless(v) {
  endless = v;
  store.set('endless', v);
  if (v) repeat = 0;
  else dropAuto();
  ui();
  saveResume(true);
  toast(v ? 'Autoplay on' : 'Autoplay off');
}

const PCOLORS = ['#ff0f33', '#ff9f0a', '#ffd60a', '#30d158', '#40c8e0', '#0a84ff', '#bf5af2', '#ff6482'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
let profiles = [],
  me = null,
  PD = { favs: [], plays: {}, hist: [], resume: null, yr: {}, ts: 0 },
  pushT = 0,
  pdDirty = false,
  lastFlush = 0,
  lastCT = null;
const localOnly = () => !me || me.id === 'local';
const lum = c => {
  const n = parseInt(String(c).slice(1), 16),
    r = (n >> 16) & 255,
    g = (n >> 8) & 255,
    b = n & 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
};
const avStyle = c => `--pc:${c};--pt:${lum(c) > 0.68 ? '#1c1c1e' : '#fff'}`;
const ini = n => Array.from(String(n || '?').trim())[0]?.toUpperCase() || '?';
function pdLoadLocal() {
  const c = store.get('pd:' + me.id, null);
  PD = Object.assign({ favs: [], plays: {}, hist: [], resume: null, yr: {}, ts: 0 }, c || {});
  const rs = store.get('rs:' + me.id, null);
  if (rs && (!PD.resume || (rs.ts || 0) >= (PD.resume.ts || 0))) PD.resume = rs;
  if (!PD.plays || typeof PD.plays !== 'object') PD.plays = {};
  if (!PD.yr || typeof PD.yr !== 'object') PD.yr = {};
  if (!Array.isArray(PD.hist)) PD.hist = [];
  favs = new Set(PD.favs || []);
  plays = PD.plays;
}
function pdSave() {
  PD.favs = [...favs];
  PD.plays = plays;
  PD.ts = Date.now();
  store.set('pd:' + me.id, PD);
  schedulePush(3000);
}
function schedulePush(ms) {
  if (localOnly()) return;
  clearTimeout(pushT);
  pushT = setTimeout(() => pushNow(false), ms);
}
async function pushNow(beacon) {
  if (localOnly()) return;
  clearTimeout(pushT);
  pushT = 0;
  const body = JSON.stringify({ ts: PD.ts, favs: [...favs], plays, hist: PD.hist, resume: PD.resume, yr: PD.yr }),
    url = 'api/profile-data?id=' + me.id;
  try {
    if (beacon && navigator.sendBeacon) navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }));
    else
      await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: body.length < 60000,
      });
  } catch {
    // the phone keeps its copy, newer than the board's, and sends it again with the next change
  }
}
/* the most recent copy of the profile data wins */
async function syncProfile() {
  if (localOnly()) return {};
  let r;
  try {
    const x = await fetch('api/profile-data?id=' + me.id, { cache: 'no-store' });
    if (x.status === 404) return { gone: true };
    if (!x.ok) return {};
    r = await x.json();
  } catch (e) {
    return {};
  }
  const out = {};
  if ((r.ts || 0) > (PD.ts || 0)) {
    PD.favs = r.favs || [];
    PD.plays = r.plays || {};
    PD.hist = r.hist || [];
    PD.yr = r.yr || {};
    PD.ts = r.ts;
    favs = new Set(PD.favs);
    plays = PD.plays;
    store.set('pd:' + me.id, PD);
    out.main = true;
  } else if ((r.ts || 0) < (PD.ts || 0)) schedulePush(500);
  const lr = PD.resume,
    rr = r.resume;
  if (rr && (!lr || (rr.ts || 0) > (lr.ts || 0))) {
    PD.resume = rr;
    store.set('rs:' + me.id, rr);
    out.resume = true;
  } else if (lr && (!rr || (lr.ts || 0) > (rr.ts || 0))) schedulePush(500);
  return out;
}
function applySync(r) {
  if (!r) return;
  if (r.main) {
    rerender();
    ui();
  }
  if (r.resume && audio.paused && !xf) restore(true);
}
async function resync() {
  if (localOnly()) return;
  applySync(await syncProfile());
}
async function loadProfiles() {
  try {
    const r = await fetch('api/profiles', { cache: 'no-store' });
    if (!r.ok) return false;
    profiles = (await r.json()).profiles || [];
    return true;
  } catch (e) {
    return false;
  }
}
function renderMe() {
  if (!me) return;
  ['#me-av', '#me2-av'].forEach(s => {
    const e = $(s);
    e.style.cssText = avStyle(me.color);
    e.textContent = ini(me.name);
  });
  $('#me-name').textContent = me.name;
}

const dayKey = d =>
  d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
function yrOf() {
  const y = String(new Date().getFullYear());
  return PD.yr[y] || (PD.yr[y] = { sec: 0, n: 0, t: {}, ar: {}, h: Array(24).fill(0), d: {} });
}
function addListen(dt) {
  const y = yrOf(),
    n = new Date(),
    k = dayKey(n);
  y.sec += dt;
  y.h[n.getHours()] += dt;
  y.d[k] = (y.d[k] || 0) + dt;
  pdDirty = true;
}
function bumpPlay(t) {
  const id = t.id,
    p = plays[id] || (plays[id] = { n: 0, last: 0 });
  p.n++;
  p.last = Date.now();
  const y = yrOf(),
    a = t.artist || 'Unknown artist';
  y.n++;
  y.t[id] = (y.t[id] || 0) + 1;
  y.ar[a] = (y.ar[a] || 0) + 1;
  pdSave();
}

let restoring = false,
  restoreFn = null,
  lastSave = 0;
function saveResume(force) {
  const t = cur();
  if (!t || restoring || !me) return;
  const n = Date.now();
  if (!force && n - lastSave < 3000) return;
  lastSave = n;
  let q = queue.map(x => x.id),
    b = base.map(x => x.id),
    i = qi;
  if (q.length > 400) {
    const st = Math.max(0, Math.min(qi - 50, q.length - 400));
    q = q.slice(st, st + 400);
    i = qi - st;
    b = q.filter(id => !autoIds.has(id));
  }
  PD.resume = { q, b, i, t: +(audio.currentTime || 0).toFixed(1), sh: shuffle, rp: repeat, ts: n };
  store.set('rs:' + me.id, PD.resume);
  if (force) {
    pdDirty = false;
    PD.ts = n;
    store.set('pd:' + me.id, PD);
    schedulePush(1500);
  } else if (pdDirty && n - lastFlush > 60000) {
    lastFlush = n;
    pdDirty = false;
    PD.ts = n;
    store.set('pd:' + me.id, PD);
    schedulePush(8000);
  }
}
function restore(force) {
  const r = PD.resume;
  if (!r || !Array.isArray(r.q)) return;
  if (!force && cur()) return;
  if (force && !audio.paused) return;
  if (restoring && restoreFn) {
    audio.removeEventListener('loadedmetadata', restoreFn);
    restoring = false;
    restoreFn = null;
  }
  xfCancel();
  const cid = r.q[r.i],
    t = byId.get(cid);
  if (!t) return;
  queue = r.q.map(id => byId.get(id)).filter(Boolean);
  qi = queue.findIndex(x => x.id === cid);
  if (qi < 0) return;
  base = (r.b || r.q).map(id => byId.get(id)).filter(Boolean);
  if (!base.length) base = queue.slice();
  autoIds.clear();
  {
    const own = new Set(base.map(t => t.id));
    queue.forEach(t => {
      if (!own.has(t.id)) autoIds.add(t.id);
    });
  }
  shuffle = !!r.sh;
  repeat = (r.rp | 0) % 3;
  restoring = true;
  audio.src = fileOf(t);
  restoreFn = () => {
    restoring = false;
    restoreFn = null;
    bestEffort(() => (audio.currentTime = Math.max(0, Math.min(r.t || 0, (audio.duration || 1e9) - 1))));
  };
  audio.addEventListener('loadedmetadata', restoreFn, { once: true });
  /* show the position before the audio has loaded */
  const d = t.duration || 0,
    pp = d ? Math.min(1000, ((r.t || 0) / d) * 1000) : 0;
  [
    ['#seek', '#tc', '#td'],
    ['#nseek', '#ntc', '#ntd'],
  ].forEach(([a, b, c]) => {
    const e = $(a);
    e.value = pp;
    e.style.setProperty('--p', pp / 10 + '%');
    $(b).textContent = fmt(r.t || 0);
    $(c).textContent = endT(c, d, r.t || 0);
  });
  ui();
}
function playTrack(t) {
  /* without the board, only downloaded songs play: go on to the next one */
  if (boardDown && OFF_OK && !offMap[t.id]) {
    const j = queue.findIndex((x, i) => i > qi && offMap[x.id]);
    if (j < 0) {
      toast('Not downloaded, and the board can’t be reached.');
      ui();
      return;
    }
    qi = j;
    t = queue[j];
  }
  awake();
  lastCT = null;
  xfCancel();
  if (restoring) {
    audio.removeEventListener('loadedmetadata', restoreFn);
    restoring = false;
    restoreFn = null;
  }
  counted = false;
  errRetry = '';
  audio.src = srcOf(t);
  audio.play().catch(() => {});
  ui();
  saveResume(true);
}
function playList(tr, id) {
  if (!tr.length) return;
  setQueue(tr, id || tr[0].id);
  playTrack(cur());
}
function next(auto) {
  if (!queue.length) return;
  if (qi + 1 < queue.length) {
    qi++;
    playTrack(cur());
  } else if (repeat === 1) {
    qi = 0;
    playTrack(cur());
  } else if (auto) {
    audio.pause();
    audio.currentTime = 0;
    ui();
  }
}
function prev() {
  if (!queue.length) return;
  if (audio.currentTime > 3 || qi === 0) {
    audio.currentTime = 0;
    return;
  }
  qi--;
  playTrack(cur());
}
function toggle() {
  hap('soft');
  if (!cur()) {
    if (lib.length) playList(lib);
    return;
  }
  audio.paused ? resume() : audio.pause();
}
function setShuffle(v) {
  dropAuto();
  shuffle = v;
  const c = cur();
  if (c && autoIds.delete(c.id)) base.push(c);
  if (queue.length) {
    if (shuffle) {
      queue = shuf(base, c && c.id);
      qi = 0;
    } else {
      queue = base.slice();
      qi = Math.max(
        0,
        queue.findIndex(t => c && t.id === c.id),
      );
    }
  }
  ui();
}
/* haptics: vibration on Android, the switch control's tick on iPhone */
let hapOn = store.get('hap', true);
const _hl = document.createElement('label');
_hl.setAttribute('aria-hidden', 'true');
_hl.style.cssText = 'position:fixed;left:-99px;top:-99px;opacity:0;pointer-events:none';
_hl.innerHTML = '<input type="checkbox" switch tabindex="-1" style="font-size:16px">';
document.body.appendChild(_hl);
function hap(k) {
  if (!hapOn) return;
  try {
    if (navigator.vibrate) {
      navigator.vibrate(k === 'hard' ? 20 : k === 'soft' ? 7 : 12);
      return;
    }
    _hl.click();
  } catch {
    // no vibration on this phone
  }
}
