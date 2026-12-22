/* Playback: audio elements, preloading, lock screen, Now Playing and the queue panel. */
const skCards = n => `<div class="sk-grid">${'<div class="sk sk-card"></div>'.repeat(n)}</div>`;
function skel(kind) {
  return kind === 'rows'
    ? '<div class="sk sk-r"></div>'.repeat(5)
    : `<div class="sk sk-hero"></div><div class="sk sk-line"></div>${skCards(6)}<div class="sk sk-line"></div>${skCards(6)}`;
}
function replay(el, cls) {
  if (!el) return;
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
  clearTimeout(el['_' + cls]);
  el['_' + cls] = setTimeout(() => el.classList.remove(cls), 700);
}
function burst(el) {
  const r = el.getBoundingClientRect();
  if (!r.width || r.bottom < 0 || r.top > innerHeight) return;
  const b = document.createElement('div');
  b.className = 'burst';
  b.style.left = r.left + r.width / 2 + 'px';
  b.style.top = r.top + r.height / 2 + 'px';
  b.innerHTML = Array.from(
    { length: 8 },
    (_, i) => `<i style="--a:${i * 45}deg;--c:${i % 2 ? '#fff' : 'var(--accent)'}"></i>`,
  ).join('');
  document.body.appendChild(b);
  setTimeout(() => b.remove(), 700);
}
function toggleFav(id) {
  const was = favs.has(id);
  if (!was) {
    const bs = np.classList.contains('open')
      ? cur() && cur().id === id
        ? [$('#nfav')]
        : []
      : $$(`[data-fav="${CSS.escape(id)}"]`);
    bs.forEach(b => {
      burst(b);
      replay(b, 'pop');
    });
  }
  hap(was ? 'soft' : 'hard');
  favs.has(id) ? favs.delete(id) : favs.add(id);
  pdSave();
  $$(`[data-fav="${CSS.escape(id)}"]`).forEach(b => b.classList.toggle('on', favs.has(id)));
  if (cur() && cur().id === id) ui();
  if ((location.hash || '').startsWith('#favs')) route();
}
const flushAll = () => {
  saveResume(true);
  if (!localOnly()) pushNow(true);
};
addEventListener('pagehide', flushAll);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) flushAll();
  else {
    resync();
    checkUpdate();
    /* music may have been added from another phone meanwhile */
    loadLib().then(ch => {
      if (ch && !/^#(add|search)/.test(location.hash)) {
        rerender();
        ui();
      }
    });
  }
});
/* A home-screen app is suspended, not restarted, so it can keep running an old page for days.
   On return, compare this page's date with the server's and reload unless that would interrupt something. */
async function checkUpdate() {
  let lm;
  try {
    const r = await fetch('./', { method: 'HEAD', cache: 'no-store' });
    lm = r.ok && r.headers.get('Last-Modified');
  } catch (e) {
    return;
  }
  if (!lm || Date.parse(lm) === Date.parse(document.lastModified) || sess.get('bm_upd') === lm) return;
  const go = () => {
    sess.set('bm_upd', lm);
    location.reload();
  }; /* one reload per version, never a loop */
  const a = document.activeElement,
    busy =
      $('.mdl:not(.out),.menuw:not(.out)') ||
      document.body.classList.contains('who-open') ||
      (a && a.matches('input,textarea'));
  if (document.hidden || busy) return;
  if (audio.paused && !xf) go();
  else toast('New version available. Tap to reload', go);
}
let errRun = 0;
function wire(a) {
  a.addEventListener('ended', () => {
    if (a !== audio) return;
    if (xf) {
      xfDone();
      return;
    }
    repeat === 2 ? ((counted = false), (audio.currentTime = 0), audio.play()) : next(true);
  });
  a.addEventListener('pause', () => {
    if (a !== audio) return;
    doze();
    if (xf && !audio.ended) xfCancel();
    saveResume(true);
    ui();
  });
  a.addEventListener('play', () => {
    if (a === audio) {
      if (tone) awake();
      ui();
    }
  });
  a.addEventListener('seeking', () => {
    lastCT = null;
    if (a === audio && xf) xfCancel();
  });
  a.addEventListener('error', async () => {
    if (a !== audio) {
      if (xf && a === xf.b) xfCancel();
      return;
    }
    const c = cur();
    if (!c) return;
    /* the board may have replaced the file (volume normalised): reload the library and resume at the same position */
    if (errRetry !== c.id) {
      errRetry = c.id;
      const pos = a.currentTime || 0;
      await loadLib();
      const f = fileOf(c);
      if (f && !a.src.endsWith(f)) {
        a.src = f;
        if (pos)
          a.addEventListener(
            'loadedmetadata',
            () => {
              bestEffort(() => (a.currentTime = pos));
            },
            { once: true },
          );
        a.play().catch(() => {});
        return;
      }
    }
    /* the board is probably unreachable: do not run through the whole library */
    if (++errRun >= 4) {
      errRun = 0;
      audio.pause();
      ui();
      return toast('Several songs could not be played. Playback stopped.');
    }
    toast('Can’t play “' + c.title + '”');
    setTimeout(() => next(true), 800);
  });
  a.addEventListener('playing', () => {
    if (a === audio) errRun = 0;
  });
  a.addEventListener('timeupdate', () => {
    if (a !== audio) return;
    const d = audio.duration || (cur() && cur().duration) || 0,
      p = d ? (audio.currentTime / d) * 1000 : 0;
    if (!restoring) {
      if (!counted && cur() && !audio.paused && audio.currentTime >= Math.min(30, (d || 60) * 0.5)) {
        counted = true;
        bumpPlay(cur());
      }
      saveResume(false);
    }
    const ct = audio.currentTime;
    if (!audio.paused && lastCT != null) {
      const dt = ct - lastCT;
      if (dt > 0 && dt < 2.5) addListen(dt);
    }
    lastCT = ct;
    [
      ['#seek', '#tc', '#td'],
      ['#nseek', '#ntc', '#ntd'],
    ].forEach(([s, x, y]) => {
      const e = $(s);
      if (!e.dragging) {
        e.value = p;
        e.style.setProperty('--p', p / 10 + '%');
      }
      if (!e.dragging) {
        $(x).textContent = fmt(audio.currentTime);
        $(y).textContent = endT(y, d, audio.currentTime);
      }
    });
    if (
      xfade &&
      !xf &&
      !audio.paused &&
      !restoring &&
      repeat !== 2 &&
      audio.duration &&
      audio.duration > xfade * 2 + 2
    ) {
      const rem = audio.duration - audio.currentTime;
      if (rem <= xfade + 10) xfPrep();
      if (rem <= xfade) xfStart();
    }
    if (!xf && !audio.paused && !restoring && audio.currentTime > 5) preloadNext();
  });
}
wire(audio);

const nextIdx = () => (qi + 1 < queue.length ? qi + 1 : repeat === 1 && queue.length ? 0 : -1);
/* The next track is downloaded whole while the current one plays, so it starts at once even if the Wi-Fi drops.
   It is kept as a blob because iOS ignores preload on audio elements. If anything fails, the player streams as usual. */
const PRE_MAX_S = 900; /* longer tracks would take too much memory on a phone */
let pre = { file: '', url: '', ctl: null },
  preOld = [];
const srcOf = t => {
  const f = fileOf(t);
  return pre.url && pre.file === f ? pre.url : f;
};
/* enough of the current track is loaded for the download not to slow it down */
function buffered() {
  const a = audio,
    t = a.currentTime,
    b = a.buffered;
  if (!a.duration) return false;
  for (let i = 0; i < b.length; i++)
    if (b.start(i) <= t + 0.5 && b.end(i) >= Math.min(t + 20, a.duration - 1)) return true;
  return false;
}
async function preloadNext() {
  const ni = nextIdx(),
    t = queue[ni];
  if (!t || ni === qi || repeat === 2 || !((t.duration || 0) <= PRE_MAX_S)) return;
  const file = fileOf(t);
  if (pre.file === file || !buffered()) return;
  if (pre.ctl) pre.ctl.abort();
  if (pre.url) preOld.push(pre.url);
  /* a blob still loaded in a player is freed on a later call */
  preOld = preOld.filter(u => {
    if (audio.src === u || (spare && spare.src === u)) return true;
    URL.revokeObjectURL(u);
    return false;
  });
  const p = (pre = { file, url: '', ctl: new AbortController() });
  try {
    const r = await fetch(file, { signal: p.ctl.signal, priority: 'low' });
    if (!r.ok) return;
    const b = await r.blob();
    if (pre === p) p.url = URL.createObjectURL(b);
  } catch {
    // preloading was cancelled or failed: the song then plays from the network
  } finally {
    p.ctl = null;
  }
}
function ensureSpare() {
  if (!spare) {
    spare = new Audio();
    spare.preload = 'auto';
    wire(spare);
  }
  return spare;
}
function xfPrep() {
  const ni = nextIdx();
  if (ni < 0) return;
  const t = queue[ni],
    b = ensureSpare();
  if (b.dataset.tid !== t.id) {
    b.dataset.tid = t.id;
    b.volume = 0;
    b.src = srcOf(t);
    bestEffort(() => b.load());
  }
}
function xfStart() {
  if (xf) return;
  const ni = nextIdx();
  if (ni < 0) return;
  xfPrep();
  const b = ensureSpare(),
    rem = audio.duration - audio.currentTime;
  xf = { b, ni, dur: Math.max(1, Math.min(xfade, rem)), t0: performance.now(), timer: 0 };
  b.volume = 0;
  bestEffort(() => (b.currentTime = 0));
  const pr = b.play();
  if (pr && pr.catch) pr.catch(() => xfCancel());
  xf.timer = setInterval(xfTick, 50);
}
function xfTick() {
  if (!xf) return;
  const p = Math.min(1, (performance.now() - xf.t0) / (xf.dur * 1000));
  bestEffort(() => {
    audio.volume = vol * Math.cos((p * Math.PI) / 2);
    xf.b.volume = vol * Math.sin((p * Math.PI) / 2);
  });
  if (p >= 1) xfDone();
}
function xfDone() {
  if (!xf) return;
  const b = xf.b,
    ni = xf.ni;
  clearInterval(xf.timer);
  xf = null;
  const old = audio;
  audio = b;
  spare = old;
  bestEffort(() => {
    old.pause();
    old.removeAttribute('src');
    old.load();
  });
  old.dataset.tid = '';
  b.dataset.tid = '';
  lastCT = null;
  bestEffort(() => (b.volume = vol));
  qi = ni;
  counted = false;
  ui();
  saveResume(true);
}
function xfCancel() {
  if (!xf) return;
  clearInterval(xf.timer);
  const b = xf.b;
  xf = null;
  bestEffort(() => {
    b.pause();
    b.removeAttribute('src');
    b.load();
  });
  b.dataset.tid = '';
  bestEffort(() => (audio.volume = vol));
}
const durOf = () => audio.duration || (cur() && cur().duration) || 0;
/* until a restored track has loaded, the position to apply is the one in PD.resume */
function seekTo(t) {
  xfCancel();
  if (restoring && PD.resume) PD.resume.t = t;
  else audio.currentTime = t;
}
/* The range input alone needs its thumb to be grabbed on iOS: follow the finger anywhere on the bar, seek on release. */
function scrub(sel, tsel) {
  const e = $(sel),
    box = e.parentNode;
  let on = false;
  const show = v => {
    e.value = v;
    e.style.setProperty('--p', v / 10 + '%');
    $(tsel).textContent = fmt((v / 1000) * durOf());
    if (sel === '#nseek') $('#ntd').textContent = endT('#ntd', durOf(), (v / 1000) * durOf());
  };
  const at = x => {
    const r = e.getBoundingClientRect();
    show(Math.max(0, Math.min(1, (x - r.left) / r.width)) * 1000);
  };
  box.addEventListener('pointerdown', ev => {
    if (!cur() || !durOf() || !ev.isPrimary || ev.button > 0) return;
    on = e.dragging = true;
    box.classList.add('scrub');
    bestEffort(() => box.setPointerCapture(ev.pointerId));
    hap('soft');
    at(ev.clientX);
  });
  box.addEventListener('pointermove', ev => {
    if (on && ev.isPrimary) at(ev.clientX);
  });
  const end = ok => {
    if (!on) return;
    on = e.dragging = false;
    box.classList.remove('scrub');
    if (ok) seekTo((e.value / 1000) * durOf());
  };
  box.addEventListener('pointerup', ev => {
    if (ev.isPrimary) end(true);
  });
  box.addEventListener('pointercancel', () => end(false));
  /* keyboard */
  e.addEventListener('input', () => {
    show(+e.value);
    seekTo((e.value / 1000) * durOf());
  });
}
scrub('#seek', '#tc');
scrub('#nseek', '#ntc');
const VOLS = ['#vol', '#nvol'];
function volUi() {
  VOLS.forEach(s => {
    const e = $(s);
    e.value = vol;
    e.style.setProperty('--p', vol * 100 + '%');
  });
}
VOLS.forEach(s =>
  $(s).addEventListener('input', e => {
    vol = +e.target.value;
    if (!xf) {
      bestEffort(() => (audio.volume = vol));
    }
    volUi();
    store.set('vol', vol);
  }),
);
{
  bestEffort(() => (audio.volume = vol));
  volUi();
}

const MQ_SPEED = 28; /* px per second */
const mqRO = window.ResizeObserver ? new ResizeObserver(es => es.forEach(e => mqFit(e.target))) : null;
function mqFit(el) {
  const i = el.firstElementChild;
  if (!i) return;
  el.classList.remove('mq-on');
  const d = i.offsetWidth - el.clientWidth;
  if (d > 2 && !matchMedia('(prefers-reduced-motion:reduce)').matches) {
    el.style.setProperty('--mqd', -(d + 22) + 'px');
    el.style.setProperty('--mqt', Math.max(6, (d + 22) / MQ_SPEED / 0.72).toFixed(1) + 's');
    el.classList.add('mq-on');
  }
}
function mqSet(sel, text) {
  const el = $(sel);
  if (!el) return;
  if (el.dataset.v === text && el.firstElementChild) return;
  el.dataset.v = text;
  el.innerHTML = '<span class="mq-in"></span>';
  el.firstElementChild.textContent = text;
  if (mqRO && !el.dataset.ro) {
    el.dataset.ro = 1;
    mqRO.observe(el);
  }
  requestAnimationFrame(() => mqFit(el));
}

let themeOn = store.get('theme', true),
  lastTint = null;
const _c2 = document.createElement('canvas');
_c2.width = _c2.height = 1;
const _x2 = _c2.getContext('2d', { willReadFrequently: true });
function rgbOf(col) {
  try {
    _x2.clearRect(0, 0, 1, 1);
    _x2.fillStyle = '#000';
    _x2.fillStyle = col;
    _x2.fillRect(0, 0, 1, 1);
    const d = _x2.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2]];
  } catch (e) {
    return [255, 15, 51];
  }
}
function hslOf([r, g, b]) {
  r /= 255;
  g /= 255;
  b /= 255;
  const mx = Math.max(r, g, b),
    mn = Math.min(r, g, b),
    d = mx - mn;
  let h = 0;
  if (d) {
    h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h = Math.round(h * 60);
    if (h < 0) h += 360;
  }
  const l = (mx + mn) / 2,
    sat = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
  return [h, sat, l];
}
const hueOfHex = c => hslOf(rgbOf(c))[0];
function applyTheme(col) {
  const root = document.documentElement;
  lastTint = col || lastTint;
  document.body.classList.toggle('theme-off', !themeOn);
  if (!themeOn || !lastTint) {
    root.style.removeProperty('--accent');
    root.style.removeProperty('--accent-hi');
    root.style.removeProperty('--amb');
    return;
  }
  const rgb = rgbOf(lastTint),
    [h, sat] = hslOf(rgb);
  root.style.setProperty('--amb', `rgb(${rgb[0]} ${rgb[1]} ${rgb[2]})`);
  /* grey and red covers get the red of the app, the most vivid one */
  if (sat < 0.2 || h >= 345 || h <= 12) {
    root.style.removeProperty('--accent');
    root.style.removeProperty('--accent-hi');
  } else {
    root.style.setProperty('--accent-hi', 'color-mix(in srgb,var(--accent) 78%,#fff)');
    root.style.setProperty(
      '--accent',
      `hsl(${h} ${Math.round(Math.min(90, Math.max(68, sat * 100 + 25)))}% ${h >= 45 && h <= 200 ? 42 : 57}%)`,
    );
  }
}

function npSwap() {
  ['#ncv', '.np-meta'].forEach(sel => {
    const e = $(sel);
    if (!e) return;
    e.classList.remove('swap');
    void e.offsetWidth;
    e.classList.add('swap');
  });
}
function ui() {
  const t = cur(),
    pl = !audio.paused && !!t;
  document.body.classList.toggle('is-playing', pl);
  const icon = pl ? ic.pause : ic.play;
  $('#play').innerHTML = icon;
  $('#nplay').innerHTML = icon;
  if (ui.pl !== undefined && ui.pl !== pl) ['#play', '#nplay'].forEach(s => replay($(s), 'pp'));
  ui.pl = pl;
  $('#pcv').innerHTML = t
    ? cv(t, '', 'thumb')
    : `<div class="cv" style="width:50px;background:#2c2c2e"><span>${ic.note}</span></div>`;
  mqSet('#pt', t ? t.title : 'Nothing playing');
  mqSet('#pa', t ? t.artist : ' ');
  ['#shuf', '#nshuf'].forEach(s => {
    $(s).classList.toggle('on', shuffle);
  });
  {
    const on = endless && !repeat;
    $('#ninf').classList.toggle('on', on);
    $('#ninf').setAttribute('aria-pressed', on);
  }
  ['#rep', '#nrep'].forEach(s => {
    $(s).classList.toggle('on', repeat > 0);
    $(s).innerHTML = repeat === 2 ? ic.rep1 : ic.rep;
  });
  if (t) {
    if ($('#ncv').dataset.id !== t.id) {
      $('#ncv').innerHTML = cv(t).replace(' loading="lazy"', '');
      $('#ncv').dataset.id = t.id;
    }
    if (npSwap.id !== t.id) {
      const first = npSwap.id == null;
      npSwap.id = t.id;
      if (!first) npSwap();
    }
    mqSet('#nt', t.title);
    mqSet('#na', t.artist);
    $('#nfav').innerHTML = ic.heart;
    $('#nfav').classList.toggle('on', favs.has(t.id));
    $('#nfav svg').style.fill = favs.has(t.id) ? 'currentColor' : 'none';
    tintFor(t).then(c => {
      if (cur() === t) {
        $('#np').style.setProperty('--npc', dim(c, 88));
        applyTheme(c);
      }
    });
  }
  $$('.row').forEach(r => r.classList.toggle('playing', !!t && r.dataset.id === t.id));
  renderQueue();
  mediaSession();
}
/* where the queue comes from: a playlist, the whole library, or the album or artist most of it belongs to */
function queueFrom() {
  const n = base.length;
  if (!n) return '';
  const ids = new Set(base.map(t => t.id));
  const p = playlists.find(p => p.tracks && p.tracks.length === n && p.tracks.every(id => ids.has(id)));
  if (p) return p.name;
  if (n > 1 && n === lib.length) return 'your library';
  for (const [key, name] of [
    [albumKey, t => t.album || t.title],
    [t => t.artist || '', t => t.artist],
  ]) {
    const m = new Map();
    base.forEach(t => m.set(key(t), (m.get(key(t)) || 0) + 1));
    const t = base.find(t => m.get(key(t)) > n / 2);
    if (t) return name(t) || '';
  }
  return '';
}
/* only what comes next: the current song is in the header, and Previous goes back */
function renderQueue() {
  topUp();
  const q = $('#qpanel'),
    from = queueFrom(),
    at = autoAt(),
    only = at === qi + 1 && at < queue.length,
    SIM = 'Similar songs from your library';
  $('#qtitle').textContent = only ? 'Autoplay' : 'Continue Listening';
  $('#qfrom').textContent = only ? SIM : from ? 'From ' + from : '';
  if (qi + 1 >= queue.length) {
    q.innerHTML = `<p class="note" style="margin:0">${queue.length ? (repeat === 1 ? 'The queue starts again after this song.' : 'This is the last song.') : 'Nothing here yet.'}</p>`;
    return;
  }
  q.innerHTML = queue
    .slice(qi + 1)
    .map(
      (t, i) =>
        `${!only && qi + 1 + i === at ? `<div class="qh"><h3>Autoplay</h3><p>${SIM}</p></div>` : ''}<div class="qi" data-qi="${qi + 1 + i}" role="button" tabindex="0">${cv(t, '', 'thumb')}<div class="qt"><div class="t">${esc(t.title)}</div><div class="a">${esc(t.artist)}</div></div><span class="grip" data-grip role="img" aria-label="Drag to move">${ic.grip}</span></div>`,
    )
    .join('');
}
function dropQueue(from, to) {
  const c = cur(),
    [m] = queue.splice(from, 1);
  queue.splice(to, 0, m);
  qi = c ? queue.indexOf(c) : qi;
  /* an added song moved among the chosen ones becomes one of them */
  let own = queue.length - 1;
  while (own > qi && autoIds.has(queue[own].id)) own--;
  queue.slice(qi + 1, own + 1).forEach(t => {
    if (autoIds.delete(t.id)) base.push(t);
  });
  if (!shuffle) base = queue.filter(t => !autoIds.has(t.id));
  renderQueue();
  saveResume(true);
}
/* Lock screen on iPhone: no page handlers for play and pause, the system drives the audio element itself.
   In a home-screen app that is not enough: once paused, the app loses the right to make sound until it is opened, and Play gives
   a song that does not move (WebKit bug 243258). A Web Audio tone, too low and too faint to hear, keeps that right during a
   pause, for AWAKE_MAX at most. It has to be Web Audio: the lock screen would show a second audio element as playing. */
if (IOS) bestEffort(() => (navigator.audioSession.type = 'playback'));
const AWAKE_MAX = 18e5,
  PINNED = IOS && navigator.standalone === true;
let tone = null,
  toneT = 0;
/* called from a tap the first time, which iOS requires */
function awake() {
  if (!PINNED) return;
  clearTimeout(toneT);
  bestEffort(() => {
    if (!tone) {
      tone = new AudioContext();
      const o = tone.createOscillator(),
        g = tone.createGain();
      o.frequency.value = 30;
      g.gain.value = 0.0008;
      o.connect(g).connect(tone.destination);
      o.start();
    }
    if (tone.state !== 'running') tone.resume().catch(() => {});
  });
}
function doze() {
  if (!tone) return;
  clearTimeout(toneT);
  toneT = setTimeout(() => {
    if (audio.paused) tone.suspend().catch(() => {});
  }, AWAKE_MAX);
}
/* a song started without a tap, or interrupted by a call: the next tap puts it right */
if (PINNED)
  document.addEventListener(
    'click',
    () => {
      if (!audio.paused && (!tone || tone.state !== 'running')) awake();
    },
    true,
  );
function resume() {
  if (!cur()) return;
  awake();
  audio.play().catch(() => {});
}
function mediaSession() {
  if (!('mediaSession' in navigator)) return;
  const t = cur();
  if (!t) return;
  bestEffort(() => {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title,
      artist: t.artist,
      album: t.album || '',
      artwork: t.cover ? [{ src: new URL(t.cover, location.href).href, sizes: '512x512' }] : [],
    });
    navigator.mediaSession.playbackState = audio.paused ? 'paused' : 'playing';
    if (!IOS) {
      navigator.mediaSession.setActionHandler('play', resume);
      navigator.mediaSession.setActionHandler('pause', () => audio.pause());
    }
    navigator.mediaSession.setActionHandler('previoustrack', prev);
    navigator.mediaSession.setActionHandler('nexttrack', () => next(false));
    navigator.mediaSession.setActionHandler('seekto', e => {
      audio.currentTime = e.seekTime;
    });
  });
}

const bind = (id, fn) => $(id).addEventListener('click', fn);
$('#shuf').innerHTML = ic.shuf;
$('#nshuf').innerHTML = ic.shuf;
$('#prev').innerHTML = $('#nprev').innerHTML = ic.rw;
$('#next').innerHTML = $('#nnext').innerHTML = ic.ff;
$('#xfbtn').innerHTML = ic.xf;
$('#np-xf').innerHTML = ic.xf;
if (!VOLOK) {
  $('#xfbtn').style.display = 'none';
  $('#np-xf').style.display = 'none';
}
$('#qbtn').innerHTML = ic.queue;
$('#np-q').innerHTML = ic.ql;
$('#vic').innerHTML = $('#nvh').innerHTML = ic.vol;
$('#nvl').innerHTML = ic.volL;
$('#np-air').innerHTML = ic.air;
/* iOS keeps the volume to its own buttons: a slider would do nothing there */
$('#nvolr').hidden = !VOLOK;
if (!VOLOK) $('#nvolr').style.display = 'none';
/* the system's list of speakers, Safari only */
if (typeof audio.webkitShowPlaybackTargetPicker === 'function')
  $('#np-air').onclick = () => audio.webkitShowPlaybackTargetPicker();
else $('#np-air').style.display = 'none';
$('#nfav').innerHTML = ic.heart;
$('#nmore').innerHTML = ic.more;
['#play', '#nplay'].forEach(s => bind(s, toggle));
['#prev', '#nprev'].forEach(s => bind(s, prev));
['#next', '#nnext'].forEach(s => bind(s, () => next(false)));
['#shuf', '#nshuf'].forEach(s => bind(s, () => setShuffle(!shuffle)));
['#rep', '#nrep'].forEach(s =>
  bind(s, () => {
    repeat = (repeat + 1) % 3;
    if (repeat) dropAuto();
    ui();
  }),
);
bind('#ninf', () => setEndless(!endless || repeat > 0));
$('#ninf').innerHTML = ic.inf;
bind('#nfav', () => {
  if (cur()) toggleFav(cur().id);
});
['#xfbtn', '#np-xf'].forEach(sel => bind(sel, () => xfMenu($(sel))));
xfUi();
bind('#nmore', () => {
  if (cur()) openMenu(cur().id, $('#nmore').getBoundingClientRect(), {});
});
const np = $('#np'),
  nfly = $('#nfly'),
  shade = $('#npshade');

/* The sheet has one position, p: 0 is the mini player, 1 the full screen. The sheet slides, the cover travels between
   its small and large places, the page darkens. All three are linear in p, so a finger can hold the sheet anywhere,
   and the same easing on three transform or opacity animations keeps them together without any work per frame. */
const NP = { p: 0, h: 1, x: 0, y: 0, k: 1, cover: false, anims: [], flip: [] };
function npStill() {
  NP.flip.forEach(a => a.cancel());
  NP.flip = [];
}
const npPose = p => [
  [np, { transform: `translateY(${(1 - p) * NP.h}px)` }],
  [
    nfly,
    {
      transform: NP.cover
        ? `translate(${(1 - p) * NP.x}px,${(1 - p) * NP.y}px) scale(${NP.k + (1 - NP.k) * p})`
        : 'none',
    },
  ],
  [shade, { opacity: String(p * 0.6) }],
];
function npDraw(p) {
  NP.p = p = Math.max(0, Math.min(1, p));
  npPose(p).forEach(([e, st]) => Object.assign(e.style, st));
}
/* stop where the sheet is now, and measure both covers */
function npGrab() {
  npStill();
  if (NP.anims.length) {
    NP.p = Math.max(0, Math.min(1, 1 - new DOMMatrix(getComputedStyle(np).transform).m42 / NP.h));
    NP.anims.forEach(a => a.cancel());
    NP.anims = [];
  }
  np.classList.add('moving');
  shade.classList.add('on');
  np.style.transform = nfly.style.transform = 'none';
  const a = $('#pcv .cv'),
    b = $('#ncv .cv'),
    A = a && a.getBoundingClientRect(),
    B = b && b.getBoundingClientRect();
  NP.h = np.offsetHeight || 1;
  NP.cover = !!(A && B && A.width && B.width);
  np.classList.toggle('cover', NP.cover);
  if (NP.cover) {
    NP.k = A.width / B.width;
    NP.x = A.left + A.width / 2 - B.left - B.width / 2;
    NP.y = A.top + A.height / 2 - B.top - B.height / 2 - NP.h;
  }
  npDraw(NP.p);
  return NP.p;
}
function npRest(p) {
  NP.anims.forEach(a => a.cancel());
  NP.anims = [];
  NP.p = p;
  np.classList.remove('moving', 'cover');
  shade.classList.remove('on');
  [np, nfly].forEach(e => (e.style.transform = ''));
  shade.style.opacity = p ? '.6' : '';
}
function npGlide(to) {
  const from = npGrab();
  np.classList.toggle('open', !!to);
  if (from === to || matchMedia('(prefers-reduced-motion:reduce)').matches) {
    npRest(to);
    return;
  }
  const end = npPose(to),
    duration = (to ? 440 : 380) * (0.55 + 0.45 * Math.abs(to - from));
  NP.anims = npPose(from).map(([e, st], i) =>
    e.animate([st, end[i][1]], { duration, easing: 'cubic-bezier(.32,.72,0,1)', fill: 'both' }),
  );
  NP.anims[0].onfinish = () => npRest(to);
}
/* the cover and the title travel between the two layouts, the rest fades in */
function npQueue(on) {
  if (np.classList.contains('q') === on) return;
  const move = [$('#ncv .cv'), $('.np-meta')].filter(Boolean),
    was = move.map(e => e.getBoundingClientRect());
  npStill();
  np.classList.toggle('q', on);
  $('#np-q').classList.toggle('on', on);
  if (on) $('#qpanel').scrollTop = 0;
  if (
    !np.classList.contains('open') ||
    np.classList.contains('moving') ||
    !MQ.matches ||
    matchMedia('(prefers-reduced-motion:reduce)').matches
  )
    return;
  const opt = { duration: 380, easing: 'cubic-bezier(.32,.72,0,1)' };
  NP.flip = [
    [nfly, 0],
    [move[1], 1],
  ].map(([e, i]) => {
    const a = was[i],
      b = move[i].getBoundingClientRect(),
      k = i ? 1 : a.width / b.width;
    const x = i ? a.left - b.left : a.left + a.width / 2 - b.left - b.width / 2,
      y = i ? a.top - b.top : a.top + a.height / 2 - b.top - b.height / 2;
    return e.animate([{ transform: `translate(${x}px,${y}px) scale(${k})` }, { transform: 'none' }], opt);
  });
  if (on)
    NP.flip.push(
      $('.npq').animate(
        [
          { opacity: 0, transform: 'translateY(28px)' },
          { opacity: 1, transform: 'none' },
        ],
        opt,
      ),
    );
}
function npSet(open, q) {
  if (np.classList.contains('open') === !!open) return;
  if (open) npQueue(!!q);
  npGlide(open ? 1 : 0);
  $(open ? '#close-np' : '#open-np').focus({ preventScroll: true });
}
function openNp(q) {
  if (cur()) npSet(true, q);
}

bind('#open-np', () => openNp());
$('#open-np').addEventListener('keydown', e => {
  if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    openNp();
  }
});
['#pa', '#na'].forEach(s => {
  const el = $(s);
  const go = e => {
    e.stopPropagation();
    if (!cur()) return;
    openMenu(cur().id, el.getBoundingClientRect(), { nav: true });
  };
  el.addEventListener('click', go);
  el.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      go(e);
    }
  });
});
bind('#qbtn', () => openNp(true));
bind('#np-q', () => npQueue(!np.classList.contains('q')));
bind('#close-np', () => npSet(false));
$('#qpanel').addEventListener('click', e => {
  if (e.target.closest('[data-grip]')) return;
  const b = e.target.closest('[data-qi]');
  if (b) {
    qi = +b.dataset.qi;
    playTrack(cur());
  }
});
$('#qpanel').addEventListener('keydown', e => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-qi]')) {
    e.preventDefault();
    e.target.click();
  }
});

function sortable(root, itemSel, scroller, onDrop) {
  root.addEventListener('pointerdown', e => {
    const gr = e.target.closest('[data-grip]');
    if (!gr || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const item = gr.closest(itemSel);
    if (!item || !root.contains(item)) return;
    const items = [...root.querySelectorAll(itemSel)],
      from = items.indexOf(item);
    if (items.length < 2) return;
    e.preventDefault();
    e.stopPropagation();
    hap('soft');
    const sr = () => scroller.getBoundingClientRect(),
      tops = items.map(i => i.getBoundingClientRect().top - sr().top + scroller.scrollTop),
      hs = items.map(i => i.getBoundingClientRect().height),
      step = Math.min(...[from, from + 1].filter(k => k > 0 && k < items.length).map(k => tops[k] - tops[k - 1]));
    const y0 = e.clientY,
      s0 = scroller.scrollTop;
    let y = y0,
      to = from,
      raf = 0,
      ended = false;
    item.classList.add('dragging');
    root.classList.add('sorting');
    bestEffort(() => gr.setPointerCapture(e.pointerId));
    const layout = () => {
      const dy = y - y0 + (scroller.scrollTop - s0);
      item.style.transform = `translateY(${dy}px)`;
      const c = tops[from] + dy + hs[from] / 2;
      let n = 0;
      items.forEach((it, k) => {
        if (k !== from && tops[k] + hs[k] / 2 < c) n++;
      });
      to = n;
      items.forEach((it, k) => {
        if (k === from) return;
        let sh = 0;
        if (from < to && k > from && k <= to) sh = -step;
        else if (from > to && k >= to && k < from) sh = step;
        it.style.transform = sh ? `translateY(${sh}px)` : '';
      });
    };
    const tick = () => {
      if (ended) return;
      const r = sr(),
        edge = 56;
      let v = 0;
      if (y < r.top + edge) v = -Math.ceil((r.top + edge - y) / 6);
      else if (y > r.bottom - edge) v = Math.ceil((y - (r.bottom - edge)) / 6);
      if (v) {
        const b4 = scroller.scrollTop;
        scroller.scrollTop += v;
        if (scroller.scrollTop !== b4) layout();
      }
      raf = requestAnimationFrame(tick);
    };
    const move = ev => {
      y = ev.clientY;
      layout();
    };
    const finish = cancel => {
      if (ended) return;
      ended = true;
      cancelAnimationFrame(raf);
      ['pointermove', 'pointerup', 'pointercancel', 'lostpointercapture'].forEach((n, i) =>
        gr.removeEventListener(n, [move, up, cn, cn][i]),
      );
      const dest = cancel ? from : to;
      item.classList.add('settle');
      item.style.transform = `translateY(${tops[dest] - tops[from]}px)`;
      setTimeout(() => {
        items.forEach(it => {
          it.classList.remove('dragging', 'settle');
          it.style.transform = '';
        });
        root.classList.remove('sorting');
        if (!cancel && dest !== from) {
          hap();
          onDrop(from, dest);
        }
      }, 150);
    };
    const up = () => finish(false),
      cn = () => finish(true);
    gr.addEventListener('pointermove', move);
    gr.addEventListener('pointerup', up);
    gr.addEventListener('pointercancel', cn);
    gr.addEventListener('lostpointercapture', cn);
    layout();
    raf = requestAnimationFrame(tick);
  });
}
sortable($('#qpanel'), '.qi', $('#qpanel'), (f, t) => dropQueue(f + qi + 1, t + qi + 1));

function modal(o) {
  return new Promise(resolve => {
    const w = document.createElement('div');
    w.className = 'mdl';
    w.innerHTML = `<div class="mdl-bg"></div><div class="mdl-box${o.danger ? ' danger' : ''}" role="dialog" aria-modal="true" aria-label="${esc(o.title)}">${o.icon ? `<div class="mdl-ic">${o.icon}</div>` : ''}<h3>${esc(o.title)}</h3><div class="mdl-body">${o.html || ''}</div><div class="mdl-err" role="alert"></div><div class="mdl-act">${(o.actions || []).map((a, i) => `<button type="button" class="btn ${a.cls || ''}" data-ma="${i}"${a.focus ? ' autofocus' : ''}>${esc(a.label)}</button>`).join('')}</div></div>`;
    const box = $('.mdl-box', w),
      errEl = $('.mdl-err', w),
      prev = document.activeElement;
    let busy = false;
    const close = v => {
      document.removeEventListener('keydown', kd, true);
      leave(w);
      if (!$('.mdl:not(.out)')) document.body.classList.remove('mdl-open');
      bestEffort(() => prev && prev.focus && prev.focus({ preventScroll: true }));
      resolve(v);
    };
    const lock = on => $$('[data-ma]', box).forEach(b => (b.disabled = on));
    const run = async i => {
      const a = o.actions[i];
      if (a.cancel) {
        close(null);
        return;
      }
      if (busy) return;
      busy = true;
      errEl.textContent = '';
      lock(true);
      try {
        const v = o.submit ? await o.submit(box, a) : true;
        close(v == null ? true : v);
      } catch (e) {
        errEl.textContent = e.message || 'Error';
        lock(false);
        busy = false;
      }
    };
    const kd = e => {
      if (!w.isConnected) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        close(null);
      } else if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'file') {
        e.preventDefault();
        const i = o.actions.findIndex(a => a.primary);
        if (i >= 0) run(i);
      }
    };
    document.addEventListener('keydown', kd, true);
    $('.mdl-bg', w).onclick = () => close(null);
    $$('[data-ma]', box).forEach(b => (b.onclick = () => run(+b.dataset.ma)));
    document.body.appendChild(w);
    document.body.classList.add('mdl-open');
    pullable(w);
    if (o.setup) o.setup(box, close);
    const f =
      $('input[autofocus]', box) || $('button[autofocus]', box) || $('input[type=text]', box) || $('[data-ma]', box);
    f && f.focus({ preventScroll: true });
  });
}
