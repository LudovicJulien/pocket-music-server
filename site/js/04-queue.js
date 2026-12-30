/* The queue, Autoplay, play counts and each profile's listening data. */
let playCounts = {},
  counted = false;

/* Autoplay: near the end of the queue, similar songs from the library are added after it, so the music goes on.
   autoIds holds the songs added this way: they always come last, and are not part of base. */
let endless = store.get('endless', true);
const autoIds = new Set(),
  AUTO_MIN = 5,
  AUTO_FILL = 10;
const artistKeys = track =>
  String(track.artist || '')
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
    const p = playCounts[t.id] || { n: 0, last: 0 },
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
function topUpQueue() {
  if (!endless || repeat || crossfade || !currentTrack()) return;
  const left = queue.length - queueIndex - 1;
  if (left >= AUTO_MIN) return;
  /* a song can come back once enough others have played since */
  const skip = new Set(
    queue.slice(Math.max(0, queueIndex - Math.min(20, Math.floor(tracks.length / 2)))).map(t => t.id),
  );
  const add = similar(
    tracks.filter(t => !skip.has(t.id)),
    queue.slice(Math.max(0, queueIndex - 4), queueIndex + 1),
    AUTO_FILL - left,
  );
  if (!add.length) return;
  /* each song is in the queue once: the copy played earlier goes */
  const ids = new Set(add.map(t => t.id)),
    c = currentTrack();
  queue = queue.filter(t => !ids.has(t.id));
  listOrder = listOrder.filter(t => !ids.has(t.id));
  queueIndex = queue.indexOf(c);
  add.forEach(t => autoIds.add(t.id));
  queue.push(...add);
}
/* position of the first added song still to come */
const autoAt = () => {
  const i = queue.findIndex((t, k) => k > queueIndex && autoIds.has(t.id));
  return i < 0 ? queue.length : i;
};
function dropAuto() {
  const i = autoAt();
  if (i >= queue.length) return;
  cancelCrossfade();
  queue.splice(i).forEach(t => autoIds.delete(t.id));
}
function setEndless(v) {
  endless = v;
  store.set('endless', v);
  if (v) repeat = 0;
  else dropAuto();
  showTrack();
  saveResume(true);
  toast(v ? 'Autoplay on' : 'Autoplay off');
}

const PROFILE_COLORS = ['#ff0f33', '#ff9f0a', '#ffd60a', '#30d158', '#40c8e0', '#0a84ff', '#bf5af2', '#ff6482'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
let profiles = store.get('bm_profiles', []),
  profile = null,
  listening = { favs: [], plays: {}, hist: [], resume: null, yr: {}, ts: 0 },
  pushTimer = 0,
  listeningDirty = false,
  lastFlush = 0,
  lastPosition = null;
const localOnly = () => !profile || profile.id === 'local';
const luminance = c => {
  const n = parseInt(String(c).slice(1), 16),
    r = (n >> 16) & 255,
    g = (n >> 8) & 255,
    b = n & 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
};
const profileColors = c => `--pc:${c};--pt:${luminance(c) > 0.68 ? '#1c1c1e' : '#fff'}`;
/* The buttons, icons and links of the app take the profile's colour. Text on it turns dark on the light ones. */
const LIGHT_ACCENT = 0.55;
function applyAccent(color) {
  const root = document.documentElement.style;
  root.setProperty('--accent', color);
  root.setProperty('--accent-hi', 'color-mix(in srgb,var(--accent) 78%,#fff)');
  root.setProperty('--on-accent', luminance(color) > LIGHT_ACCENT ? '#1c1c1e' : '#fff');
}
const initialOf = n => Array.from(String(n || '?').trim())[0]?.toUpperCase() || '?';
function loadLocalListening() {
  const c = store.get('pd:' + profile.id, null);
  listening = Object.assign({ favs: [], plays: {}, hist: [], resume: null, yr: {}, ts: 0 }, c || {});
  const rs = store.get('rs:' + profile.id, null);
  if (rs && (!listening.resume || (rs.ts || 0) >= (listening.resume.ts || 0))) listening.resume = rs;
  if (!listening.plays || typeof listening.plays !== 'object') listening.plays = {};
  if (!listening.yr || typeof listening.yr !== 'object') listening.yr = {};
  if (!Array.isArray(listening.hist)) listening.hist = [];
  favs = new Set(listening.favs || []);
  playCounts = listening.plays;
}
function saveListening() {
  listening.favs = [...favs];
  listening.plays = playCounts;
  listening.ts = Date.now();
  store.set('pd:' + profile.id, listening);
  schedulePush(3000);
}
function schedulePush(ms) {
  if (localOnly()) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => pushNow(false), ms);
}
async function pushNow(beacon) {
  if (localOnly() || profile.deleted) return;
  clearTimeout(pushTimer);
  pushTimer = 0;
  const body = JSON.stringify({
      ts: listening.ts,
      favs: [...favs],
      plays: playCounts,
      hist: listening.hist,
      resume: listening.resume,
      yr: listening.yr,
    }),
    url = 'api/profile-data?id=' + profile.id;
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
    const x = await fetch('api/profile-data?id=' + profile.id, { cache: 'no-store' });
    if (x.status === 404) return { gone: true };
    if (!x.ok) return {};
    r = await x.json();
  } catch (e) {
    return {};
  }
  const out = {};
  if ((r.ts || 0) > (listening.ts || 0)) {
    listening.favs = r.favs || [];
    listening.plays = r.plays || {};
    listening.hist = r.hist || [];
    listening.yr = r.yr || {};
    listening.ts = r.ts;
    favs = new Set(listening.favs);
    playCounts = listening.plays;
    store.set('pd:' + profile.id, listening);
    out.main = true;
  } else if ((r.ts || 0) < (listening.ts || 0)) schedulePush(500);
  const lr = listening.resume,
    rr = r.resume;
  if (rr && (!lr || (rr.ts || 0) > (lr.ts || 0))) {
    listening.resume = rr;
    store.set('rs:' + profile.id, rr);
    out.resume = true;
  } else if (lr && (!rr || (lr.ts || 0) > (rr.ts || 0))) schedulePush(500);
  return out;
}
function applySync(r) {
  if (!r) return;
  if (r.main) {
    rerender();
    showTrack();
  }
  if (r.resume && audio.paused && !crossfade) restorePosition(true);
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
    store.set('bm_profiles', profiles);
    return true;
  } catch (e) {
    return false;
  }
}
function renderMe() {
  if (!profile) return;
  applyAccent(profile.color);
  ['#me-av', '#me2-av'].forEach(s => {
    const e = $(s);
    e.style.cssText = profileColors(profile.color);
    e.textContent = initialOf(profile.name);
  });
  $('#me-name').textContent = profile.name;
}

const dayKey = d =>
  d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
function thisYear() {
  const y = String(new Date().getFullYear());
  return listening.yr[y] || (listening.yr[y] = { sec: 0, n: 0, t: {}, ar: {}, h: Array(24).fill(0), d: {} });
}
function addListen(dt) {
  const y = thisYear(),
    n = new Date(),
    k = dayKey(n);
  y.sec += dt;
  y.h[n.getHours()] += dt;
  y.d[k] = (y.d[k] || 0) + dt;
  listeningDirty = true;
}
function bumpPlay(track) {
  const id = track.id,
    p = playCounts[id] || (playCounts[id] = { n: 0, last: 0 });
  p.n++;
  p.last = Date.now();
  const y = thisYear(),
    a = track.artist || 'Unknown artist';
  y.n++;
  y.t[id] = (y.t[id] || 0) + 1;
  y.ar[a] = (y.ar[a] || 0) + 1;
  saveListening();
}

let restoring = false,
  restoreAction = null,
  lastSave = 0;
function saveResume(force) {
  const t = currentTrack();
  if (!t || restoring || !profile) return;
  const n = Date.now();
  if (!force && n - lastSave < 3000) return;
  lastSave = n;
  let q = queue.map(x => x.id),
    b = listOrder.map(x => x.id),
    i = queueIndex;
  if (q.length > 400) {
    const st = Math.max(0, Math.min(queueIndex - 50, q.length - 400));
    q = q.slice(st, st + 400);
    i = queueIndex - st;
    b = q.filter(id => !autoIds.has(id));
  }
  listening.resume = { q, b, i, t: +(audio.currentTime || 0).toFixed(1), sh: shuffle, rp: repeat, ts: n };
  store.set('rs:' + profile.id, listening.resume);
  if (force) {
    listeningDirty = false;
    listening.ts = n;
    store.set('pd:' + profile.id, listening);
    schedulePush(1500);
  } else if (listeningDirty && n - lastFlush > 60000) {
    lastFlush = n;
    listeningDirty = false;
    listening.ts = n;
    store.set('pd:' + profile.id, listening);
    schedulePush(8000);
  }
}
function restorePosition(force) {
  const r = listening.resume;
  if (!r || !Array.isArray(r.q)) return;
  if (!force && currentTrack()) return;
  if (force && !audio.paused) return;
  if (restoring && restoreAction) {
    audio.removeEventListener('loadedmetadata', restoreAction);
    restoring = false;
    restoreAction = null;
  }
  cancelCrossfade();
  const cid = r.q[r.i],
    track = byId.get(cid);
  if (!track) return;
  queue = r.q.map(id => byId.get(id)).filter(Boolean);
  queueIndex = queue.findIndex(x => x.id === cid);
  if (queueIndex < 0) return;
  listOrder = (r.b || r.q).map(id => byId.get(id)).filter(Boolean);
  if (!listOrder.length) listOrder = queue.slice();
  autoIds.clear();
  {
    const own = new Set(listOrder.map(t => t.id));
    queue.forEach(t => {
      if (!own.has(t.id)) autoIds.add(t.id);
    });
  }
  shuffle = !!r.sh;
  repeat = (r.rp | 0) % 3;
  restoring = true;
  audio.src = fileOf(track);
  restoreAction = () => {
    restoring = false;
    restoreAction = null;
    bestEffort(() => (audio.currentTime = Math.max(0, Math.min(r.t || 0, (audio.duration || 1e9) - 1))));
  };
  audio.addEventListener('loadedmetadata', restoreAction, { once: true });
  /* show the position before the audio has loaded */
  const d = track.duration || 0,
    pp = d ? Math.min(1000, ((r.t || 0) / d) * 1000) : 0;
  [
    ['#seek', '#tc', '#td'],
    ['#nseek', '#ntc', '#ntd'],
  ].forEach(([a, b, c]) => {
    const e = $(a);
    e.value = pp;
    e.style.setProperty('--p', pp / 10 + '%');
    $(b).textContent = formatTime(r.t || 0);
    $(c).textContent = timeLabel(c, d, r.t || 0);
  });
  showTrack();
}
function playTrack(t) {
  /* without the board, only downloaded songs play: go on to the next one */
  if (boardDown && CAN_KEEP_OFFLINE && !offlineFiles[t.id]) {
    const j = queue.findIndex((x, i) => i > queueIndex && offlineFiles[x.id]);
    if (j < 0) {
      toast('Not downloaded, and the board can’t be reached.');
      showTrack();
      return;
    }
    queueIndex = j;
    t = queue[j];
  }
  keepAwake();
  lastPosition = null;
  cancelCrossfade();
  if (restoring) {
    audio.removeEventListener('loadedmetadata', restoreAction);
    restoring = false;
    restoreAction = null;
  }
  counted = false;
  retryFile = '';
  audio.src = sourceOf(t);
  audio.play().catch(() => {});
  showTrack();
  saveResume(true);
}
function playList(tr, id) {
  if (!tr.length) return;
  setQueue(tr, id || tr[0].id);
  playTrack(currentTrack());
}
function next(auto) {
  if (!queue.length) return;
  if (queueIndex + 1 < queue.length) {
    queueIndex++;
    playTrack(currentTrack());
  } else if (repeat === 1) {
    queueIndex = 0;
    playTrack(currentTrack());
  } else if (auto) {
    audio.pause();
    audio.currentTime = 0;
    showTrack();
  }
}
function prev() {
  if (!queue.length) return;
  if (audio.currentTime > 3 || queueIndex === 0) {
    audio.currentTime = 0;
    return;
  }
  queueIndex--;
  playTrack(currentTrack());
}
function togglePlay() {
  haptic('soft');
  if (!currentTrack()) {
    if (tracks.length) playList(tracks);
    return;
  }
  audio.paused ? resume() : audio.pause();
}
function setShuffle(v) {
  dropAuto();
  shuffle = v;
  const c = currentTrack();
  if (c && autoIds.delete(c.id)) listOrder.push(c);
  if (queue.length) {
    if (shuffle) {
      queue = shuffled(listOrder, c && c.id);
      queueIndex = 0;
    } else {
      queue = listOrder.slice();
      queueIndex = Math.max(
        0,
        queue.findIndex(t => c && t.id === c.id),
      );
    }
  }
  showTrack();
}
/* haptics: vibration on Android, the switch control's tick on iPhone */
let hapticsOn = store.get('hap', true);
const hapticSwitch = document.createElement('label');
hapticSwitch.setAttribute('aria-hidden', 'true');
hapticSwitch.style.cssText = 'position:fixed;left:-99px;top:-99px;opacity:0;pointer-events:none';
hapticSwitch.innerHTML = '<input type="checkbox" switch tabindex="-1" style="font-size:16px">';
document.body.appendChild(hapticSwitch);
function haptic(k) {
  if (!hapticsOn) return;
  try {
    if (navigator.vibrate) {
      navigator.vibrate(k === 'hard' ? 20 : k === 'soft' ? 7 : 12);
      return;
    }
    hapticSwitch.click();
  } catch {
    // no vibration on this phone
  }
}
