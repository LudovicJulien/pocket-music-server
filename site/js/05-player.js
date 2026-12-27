/* Playback: audio elements, preloading, lock screen, Now Playing and the queue panel. */
const skeletonCards = n => `<div class="sk-grid">${'<div class="sk sk-card"></div>'.repeat(n)}</div>`;
function skeleton(kind) {
  return kind === 'rows'
    ? '<div class="sk sk-r"></div>'.repeat(5)
    : `<div class="sk sk-hero"></div><div class="sk sk-line"></div>${skeletonCards(6)}<div class="sk sk-line"></div>${skeletonCards(6)}`;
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
    const bs = nowPlaying.classList.contains('open')
      ? currentTrack() && currentTrack().id === id
        ? [$('#nfav')]
        : []
      : $$(`[data-fav="${CSS.escape(id)}"]`);
    bs.forEach(b => {
      burst(b);
      replay(b, 'pop');
    });
  }
  haptic(was ? 'soft' : 'hard');
  favs.has(id) ? favs.delete(id) : favs.add(id);
  saveListening();
  $$(`[data-fav="${CSS.escape(id)}"]`).forEach(b => b.classList.toggle('on', favs.has(id)));
  if (currentTrack() && currentTrack().id === id) showTrack();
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
    loadLibrary().then(ch => {
      if (ch && !/^#(add|search)/.test(location.hash)) {
        rerender();
        showTrack();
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
  if (!lm || Date.parse(lm) === Date.parse(document.lastModified) || session.get('bm_upd') === lm) return;
  const go = () => {
    session.set('bm_upd', lm);
    location.reload();
  }; /* one reload per version, never a loop */
  const a = document.activeElement,
    busy =
      $('.mdl:not(.out),.menuw:not(.out)') ||
      document.body.classList.contains('who-open') ||
      (a && a.matches('input,textarea'));
  if (document.hidden || busy) return;
  if (audio.paused && !crossfade) go();
  else toast('New version available. Tap to reload', go);
}
let failedInARow = 0;
function listenTo(a) {
  a.addEventListener('ended', () => {
    if (a !== audio) return;
    if (crossfade) {
      endCrossfade();
      return;
    }
    repeat === 2 ? ((counted = false), (audio.currentTime = 0), audio.play()) : next(true);
  });
  a.addEventListener('pause', () => {
    if (a !== audio) return;
    allowSleep();
    if (crossfade && !audio.ended) cancelCrossfade();
    saveResume(true);
    showTrack();
  });
  a.addEventListener('play', () => {
    if (a === audio) {
      yieldToSong();
      if (keepAwakeTone) keepAwake();
      showTrack();
    }
  });
  a.addEventListener('seeking', () => {
    lastPosition = null;
    if (a === audio && crossfade) cancelCrossfade();
  });
  a.addEventListener('error', async () => {
    if (a !== audio) {
      if (crossfade && a === crossfade.b) cancelCrossfade();
      return;
    }
    const track = currentTrack();
    if (!track) return;
    /* the board may have replaced the file (volume normalised): reload the library and resume at the same position */
    if (retryFile !== track.id) {
      retryFile = track.id;
      const pos = a.currentTime || 0;
      await loadLibrary();
      const f = fileOf(track);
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
    if (++failedInARow >= 4) {
      failedInARow = 0;
      audio.pause();
      showTrack();
      return toast('Several songs could not be played. Playback stopped.');
    }
    toast('Can’t play “' + track.title + '”');
    setTimeout(() => next(true), 800);
  });
  a.addEventListener('playing', () => {
    if (a === audio) failedInARow = 0;
  });
  a.addEventListener('timeupdate', () => {
    if (a !== audio) return;
    const d = audio.duration || (currentTrack() && currentTrack().duration) || 0,
      p = d ? (audio.currentTime / d) * 1000 : 0;
    if (!restoring) {
      if (!counted && currentTrack() && !audio.paused && audio.currentTime >= Math.min(30, (d || 60) * 0.5)) {
        counted = true;
        bumpPlay(currentTrack());
      }
      saveResume(false);
    }
    const ct = audio.currentTime;
    if (!audio.paused && lastPosition != null) {
      const dt = ct - lastPosition;
      if (dt > 0 && dt < 2.5) addListen(dt);
    }
    lastPosition = ct;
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
        $(x).textContent = formatTime(audio.currentTime);
        $(y).textContent = timeLabel(y, d, audio.currentTime);
      }
    });
    if (
      crossfadeSeconds &&
      !crossfade &&
      !audio.paused &&
      !restoring &&
      repeat !== 2 &&
      audio.duration &&
      audio.duration > crossfadeSeconds * 2 + 2
    ) {
      const rem = audio.duration - audio.currentTime;
      if (rem <= crossfadeSeconds + 10) prepareCrossfade();
      if (rem <= crossfadeSeconds) startCrossfade();
    }
    if (!crossfade && !audio.paused && !restoring && audio.currentTime > 5) preloadNext();
  });
}
listenTo(audio);

const nextIndex = () => (queueIndex + 1 < queue.length ? queueIndex + 1 : repeat === 1 && queue.length ? 0 : -1);
/* The next track is downloaded whole while the current one plays, so it starts at once even if the Wi-Fi drops.
   It is kept as a blob because iOS ignores preload on audio elements. If anything fails, the player streams as usual. */
const PRELOAD_MAX_S = 900; /* longer tracks would take too much memory on a phone */
let preload = { file: '', url: '', ctl: null },
  oldPreloads = [];
const sourceOf = t => {
  const f = fileOf(t);
  return preload.url && preload.file === f ? preload.url : f;
};
/* enough of the current track is loaded for the download not to slow it down */
function buffered() {
  const track = audio,
    t = track.currentTime,
    b = track.buffered;
  if (!track.duration) return false;
  for (let i = 0; i < b.length; i++)
    if (b.start(i) <= t + 0.5 && b.end(i) >= Math.min(t + 20, track.duration - 1)) return true;
  return false;
}
async function preloadNext() {
  const ni = nextIndex(),
    track = queue[ni];
  if (!track || ni === queueIndex || repeat === 2 || !((track.duration || 0) <= PRELOAD_MAX_S)) return;
  const file = fileOf(track);
  if (preload.file === file || !buffered()) return;
  if (preload.ctl) preload.ctl.abort();
  if (preload.url) oldPreloads.push(preload.url);
  /* a blob still loaded in a player is freed on a later call */
  oldPreloads = oldPreloads.filter(u => {
    if (audio.src === u || (spareAudio && spareAudio.src === u)) return true;
    URL.revokeObjectURL(u);
    return false;
  });
  const p = (preload = { file, url: '', ctl: new AbortController() });
  try {
    const r = await fetch(file, { signal: p.ctl.signal, priority: 'low' });
    if (!r.ok) return;
    const b = await r.blob();
    if (preload === p) p.url = URL.createObjectURL(b);
  } catch {
    // preloading was cancelled or failed: the song then plays from the network
  } finally {
    p.ctl = null;
  }
}
function ensureSpare() {
  if (!spareAudio) {
    spareAudio = new Audio();
    spareAudio.preload = 'auto';
    listenTo(spareAudio);
  }
  return spareAudio;
}
function prepareCrossfade() {
  const ni = nextIndex();
  if (ni < 0) return;
  const t = queue[ni],
    b = ensureSpare();
  if (b.dataset.tid !== t.id) {
    b.dataset.tid = t.id;
    b.volume = 0;
    b.src = sourceOf(t);
    bestEffort(() => b.load());
  }
}
function startCrossfade() {
  if (crossfade) return;
  const ni = nextIndex();
  if (ni < 0) return;
  prepareCrossfade();
  const b = ensureSpare(),
    rem = audio.duration - audio.currentTime;
  crossfade = { b, ni, dur: Math.max(1, Math.min(crossfadeSeconds, rem)), t0: performance.now(), timer: 0 };
  b.volume = 0;
  bestEffort(() => (b.currentTime = 0));
  const pr = b.play();
  if (pr && pr.catch) pr.catch(() => cancelCrossfade());
  crossfade.timer = setInterval(crossfadeStep, 50);
}
function crossfadeStep() {
  if (!crossfade) return;
  const p = Math.min(1, (performance.now() - crossfade.t0) / (crossfade.dur * 1000));
  bestEffort(() => {
    audio.volume = volume * Math.cos((p * Math.PI) / 2);
    crossfade.b.volume = volume * Math.sin((p * Math.PI) / 2);
  });
  if (p >= 1) endCrossfade();
}
function endCrossfade() {
  if (!crossfade) return;
  const b = crossfade.b,
    ni = crossfade.ni;
  clearInterval(crossfade.timer);
  crossfade = null;
  const old = audio;
  audio = b;
  spareAudio = old;
  bestEffort(() => {
    old.pause();
    old.removeAttribute('src');
    old.load();
  });
  old.dataset.tid = '';
  b.dataset.tid = '';
  lastPosition = null;
  bestEffort(() => (b.volume = volume));
  queueIndex = ni;
  counted = false;
  showTrack();
  saveResume(true);
}
function cancelCrossfade() {
  if (!crossfade) return;
  clearInterval(crossfade.timer);
  const b = crossfade.b;
  crossfade = null;
  bestEffort(() => {
    b.pause();
    b.removeAttribute('src');
    b.load();
  });
  b.dataset.tid = '';
  bestEffort(() => (audio.volume = volume));
}
const duration = () => audio.duration || (currentTrack() && currentTrack().duration) || 0;
/* until a restored track has loaded, the position to apply is the one in listening.resume */
function seekTo(t) {
  cancelCrossfade();
  if (restoring && listening.resume) listening.resume.t = t;
  else audio.currentTime = t;
}
/* The range input alone needs its thumb to be grabbed on iOS: follow the finger anywhere on the bar, seek on release. */
function watchScrubber(sel, tsel) {
  const e = $(sel),
    box = e.parentNode;
  let on = false;
  const show = v => {
    e.value = v;
    e.style.setProperty('--p', v / 10 + '%');
    $(tsel).textContent = formatTime((v / 1000) * duration());
    if (sel === '#nseek') $('#ntd').textContent = timeLabel('#ntd', duration(), (v / 1000) * duration());
  };
  const at = x => {
    const r = e.getBoundingClientRect();
    show(Math.max(0, Math.min(1, (x - r.left) / r.width)) * 1000);
  };
  box.addEventListener('pointerdown', ev => {
    if (!currentTrack() || !duration() || !ev.isPrimary || ev.button > 0) return;
    on = e.dragging = true;
    box.classList.add('scrub');
    bestEffort(() => box.setPointerCapture(ev.pointerId));
    haptic('soft');
    at(ev.clientX);
  });
  box.addEventListener('pointermove', ev => {
    if (on && ev.isPrimary) at(ev.clientX);
  });
  const end = ok => {
    if (!on) return;
    on = e.dragging = false;
    box.classList.remove('scrub');
    if (ok) seekTo((e.value / 1000) * duration());
  };
  box.addEventListener('pointerup', ev => {
    if (ev.isPrimary) end(true);
  });
  box.addEventListener('pointercancel', () => end(false));
  /* keyboard */
  e.addEventListener('input', () => {
    show(+e.value);
    seekTo((e.value / 1000) * duration());
  });
}
watchScrubber('#seek', '#tc');
watchScrubber('#nseek', '#ntc');
const VOLUME_SLIDERS = ['#vol', '#nvol'];
function showVolume() {
  VOLUME_SLIDERS.forEach(s => {
    const e = $(s);
    e.value = volume;
    e.style.setProperty('--p', volume * 100 + '%');
  });
}
VOLUME_SLIDERS.forEach(s =>
  $(s).addEventListener('input', e => {
    volume = +e.target.value;
    if (!crossfade) {
      bestEffort(() => (audio.volume = volume));
    }
    showVolume();
    store.set('vol', volume);
  }),
);
{
  bestEffort(() => (audio.volume = volume));
  showVolume();
}

const MARQUEE_SPEED = 28; /* px per second */
const marqueeObserver = window.ResizeObserver ? new ResizeObserver(es => es.forEach(e => fitMarquee(e.target))) : null;
function fitMarquee(el) {
  const i = el.firstElementChild;
  if (!i) return;
  el.classList.remove('mq-on');
  const d = i.offsetWidth - el.clientWidth;
  if (d > 2 && !matchMedia('(prefers-reduced-motion:reduce)').matches) {
    el.style.setProperty('--mqd', -(d + 22) + 'px');
    el.style.setProperty('--mqt', Math.max(6, (d + 22) / MARQUEE_SPEED / 0.72).toFixed(1) + 's');
    el.classList.add('mq-on');
  }
}
function setMarquee(sel, text) {
  const el = $(sel);
  if (!el) return;
  if (el.dataset.v === text && el.firstElementChild) return;
  el.dataset.v = text;
  el.innerHTML = '<span class="mq-in"></span>';
  el.firstElementChild.textContent = text;
  if (marqueeObserver && !el.dataset.ro) {
    el.dataset.ro = 1;
    marqueeObserver.observe(el);
  }
  requestAnimationFrame(() => fitMarquee(el));
}

let themeOn = store.get('theme', true),
  lastTint = null;
const colorCanvas = document.createElement('canvas');
colorCanvas.width = colorCanvas.height = 1;
const colorContext = colorCanvas.getContext('2d', { willReadFrequently: true });
function rgbOf(col) {
  try {
    colorContext.clearRect(0, 0, 1, 1);
    colorContext.fillStyle = '#000';
    colorContext.fillStyle = col;
    colorContext.fillRect(0, 0, 1, 1);
    const d = colorContext.getImageData(0, 0, 1, 1).data;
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

function swapNowPlaying() {
  ['#ncv', '.np-meta'].forEach(sel => {
    const e = $(sel);
    if (!e) return;
    e.classList.remove('swap');
    void e.offsetWidth;
    e.classList.add('swap');
  });
}
function showTrack() {
  const track = currentTrack(),
    pl = !audio.paused && !!track;
  document.body.classList.toggle('is-playing', pl);
  const icon = pl ? icons.pause : icons.play;
  $('#play').innerHTML = icon;
  $('#nplay').innerHTML = icon;
  if (showTrack.pl !== undefined && showTrack.pl !== pl) ['#play', '#nplay'].forEach(s => replay($(s), 'pp'));
  showTrack.pl = pl;
  $('#pcv').innerHTML = track
    ? coverHtml(track, '', 'thumb')
    : `<div class="cv" style="width:50px;background:#2c2c2e"><span>${icons.note}</span></div>`;
  setMarquee('#pt', track ? track.title : 'Nothing playing');
  setMarquee('#pa', track ? track.artist : ' ');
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
    $(s).innerHTML = repeat === 2 ? icons.rep1 : icons.rep;
  });
  if (track) {
    if ($('#ncv').dataset.id !== track.id) {
      $('#ncv').innerHTML = coverHtml(track).replace(' loading="lazy"', '');
      $('#ncv').dataset.id = track.id;
    }
    if (swapNowPlaying.id !== track.id) {
      const first = swapNowPlaying.id == null;
      swapNowPlaying.id = track.id;
      if (!first) swapNowPlaying();
    }
    setMarquee('#nt', track.title);
    setMarquee('#na', track.artist);
    $('#nfav').innerHTML = icons.heart;
    $('#nfav').classList.toggle('on', favs.has(track.id));
    $('#nfav svg').style.fill = favs.has(track.id) ? 'currentColor' : 'none';
    tintFor(track).then(c => {
      if (currentTrack() === track) {
        $('#np').style.setProperty('--npc', darkened(c, 88));
        applyTheme(c);
      }
    });
  }
  $$('.row').forEach(r => r.classList.toggle('playing', !!track && r.dataset.id === track.id));
  renderQueue();
  mediaSession();
}
/* where the queue comes from: a playlist, the whole library, or the album or artist most of it belongs to */
function queueFrom() {
  const n = listOrder.length;
  if (!n) return '';
  const ids = new Set(listOrder.map(t => t.id));
  const p = playlists.find(p => p.tracks && p.tracks.length === n && p.tracks.every(id => ids.has(id)));
  if (p) return p.name;
  if (n > 1 && n === tracks.length) return 'your library';
  for (const [key, name] of [
    [albumKey, track => track.album || track.title],
    [track => track.artist || '', track => track.artist],
  ]) {
    const m = new Map();
    listOrder.forEach(t => m.set(key(t), (m.get(key(t)) || 0) + 1));
    const t = listOrder.find(t => m.get(key(t)) > n / 2);
    if (t) return name(t) || '';
  }
  return '';
}
/* only what comes next: the current song is in the header, and Previous goes back */
function renderQueue() {
  topUpQueue();
  const q = $('#qpanel'),
    from = queueFrom(),
    at = autoAt(),
    only = at === queueIndex + 1 && at < queue.length,
    SIM = 'Similar songs from your library';
  $('#qtitle').textContent = only ? 'Autoplay' : 'Continue Listening';
  $('#qfrom').textContent = only ? SIM : from ? 'From ' + from : '';
  if (queueIndex + 1 >= queue.length) {
    q.innerHTML = `<p class="note" style="margin:0">${queue.length ? (repeat === 1 ? 'The queue starts again after this song.' : 'This is the last song.') : 'Nothing here yet.'}</p>`;
    return;
  }
  q.innerHTML = queue
    .slice(queueIndex + 1)
    .map(
      (track, i) =>
        `${!only && queueIndex + 1 + i === at ? `<div class="qh"><h3>Autoplay</h3><p>${SIM}</p></div>` : ''}<div class="qi" data-qi="${queueIndex + 1 + i}" role="button" tabindex="0">${coverHtml(track, '', 'thumb')}<div class="qt"><div class="t">${escapeHtml(track.title)}</div><div class="a">${escapeHtml(track.artist)}</div></div><span class="grip" data-grip role="img" aria-label="Drag to move">${icons.grip}</span></div>`,
    )
    .join('');
}
function dropQueue(from, to) {
  const c = currentTrack(),
    [m] = queue.splice(from, 1);
  queue.splice(to, 0, m);
  queueIndex = c ? queue.indexOf(c) : queueIndex;
  /* an added song moved among the chosen ones becomes one of them */
  let own = queue.length - 1;
  while (own > queueIndex && autoIds.has(queue[own].id)) own--;
  queue.slice(queueIndex + 1, own + 1).forEach(t => {
    if (autoIds.delete(t.id)) listOrder.push(t);
  });
  if (!shuffle) listOrder = queue.filter(t => !autoIds.has(t.id));
  renderQueue();
  saveResume(true);
}
/* Lock screen on iPhone: no page handlers for play and pause, the system drives the audio element itself.
   In a home-screen app that is not enough: once paused, the app loses the right to make sound until it is opened, and Play gives
   a song that does not move (WebKit bug 243258). A Web Audio tone, too low and too faint to hear, keeps that right during a
   pause, for AWAKE_MAX at most. It has to be Web Audio: the lock screen would show a second audio element as playing. */
if (IS_IOS) bestEffort(() => (navigator.audioSession.type = 'playback'));
const AWAKE_MAX = 18e5,
  IS_HOME_SCREEN_APP = IS_IOS && navigator.standalone === true;
let keepAwakeTone = null,
  toneTimer = 0;
/* called from a tap the first time, which iOS requires */
function keepAwake() {
  if (!IS_HOME_SCREEN_APP) return;
  clearTimeout(toneTimer);
  bestEffort(() => {
    if (!keepAwakeTone) {
      keepAwakeTone = new AudioContext();
      const o = keepAwakeTone.createOscillator(),
        g = keepAwakeTone.createGain();
      o.frequency.value = 30;
      g.gain.value = 0.0008;
      o.connect(g).connect(keepAwakeTone.destination);
      o.start();
    }
    if (keepAwakeTone.state !== 'running') keepAwakeTone.resume().catch(() => {});
  });
}
function allowSleep() {
  if (!keepAwakeTone) return;
  clearTimeout(toneTimer);
  toneTimer = setTimeout(() => {
    if (audio.paused) keepAwakeTone.suspend().catch(() => {});
  }, AWAKE_MAX);
}
/* a song started without a tap, or interrupted by a call: the next tap puts it right */
if (IS_HOME_SCREEN_APP)
  document.addEventListener(
    'click',
    () => {
      if (!audio.paused && (!keepAwakeTone || keepAwakeTone.state !== 'running')) keepAwake();
    },
    true,
  );
function resume() {
  if (!currentTrack()) return;
  keepAwake();
  audio.play().catch(() => {});
}
function mediaSession() {
  if (!('mediaSession' in navigator)) return;
  const track = currentTrack();
  if (!track) return;
  bestEffort(() => {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artist,
      album: track.album || '',
      artwork: track.cover ? [{ src: new URL(track.cover, location.href).href, sizes: '512x512' }] : [],
    });
    navigator.mediaSession.playbackState = audio.paused ? 'paused' : 'playing';
    if (!IS_IOS) {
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

const onClick = (id, fn) => $(id).addEventListener('click', fn);
$('#shuf').innerHTML = icons.shuf;
$('#nshuf').innerHTML = icons.shuf;
$('#prev').innerHTML = $('#nprev').innerHTML = icons.rw;
$('#next').innerHTML = $('#nnext').innerHTML = icons.ff;
$('#xfbtn').innerHTML = icons.xf;
$('#np-xf').innerHTML = icons.xf;
if (!CAN_SET_VOLUME) {
  $('#xfbtn').style.display = 'none';
  $('#np-xf').style.display = 'none';
}
$('#qbtn').innerHTML = icons.queue;
$('#np-q').innerHTML = icons.ql;
$('#vic').innerHTML = $('#nvh').innerHTML = icons.vol;
$('#nvl').innerHTML = icons.volL;
$('#np-air').innerHTML = icons.air;
/* iOS keeps the volume to its own buttons: a slider would do nothing there */
$('#nvolr').hidden = !CAN_SET_VOLUME;
if (!CAN_SET_VOLUME) $('#nvolr').style.display = 'none';
/* the system's list of speakers, Safari only */
if (typeof audio.webkitShowPlaybackTargetPicker === 'function')
  $('#np-air').onclick = () => audio.webkitShowPlaybackTargetPicker();
else $('#np-air').style.display = 'none';
$('#nfav').innerHTML = icons.heart;
$('#nmore').innerHTML = icons.more;
['#play', '#nplay'].forEach(s => onClick(s, togglePlay));
['#prev', '#nprev'].forEach(s => onClick(s, prev));
['#next', '#nnext'].forEach(s => onClick(s, () => next(false)));
['#shuf', '#nshuf'].forEach(s => onClick(s, () => setShuffle(!shuffle)));
['#rep', '#nrep'].forEach(s =>
  onClick(s, () => {
    repeat = (repeat + 1) % 3;
    if (repeat) dropAuto();
    showTrack();
  }),
);
onClick('#ninf', () => setEndless(!endless || repeat > 0));
$('#ninf').innerHTML = icons.inf;
onClick('#nfav', () => {
  if (currentTrack()) toggleFav(currentTrack().id);
});
['#xfbtn', '#np-xf'].forEach(sel => onClick(sel, () => crossfadeMenu($(sel))));
showCrossfade();
onClick('#nmore', () => {
  if (currentTrack()) openMenu(currentTrack().id, $('#nmore').getBoundingClientRect(), {});
});
const nowPlaying = $('#np'),
  flyingCover = $('#nfly'),
  nowPlayingShade = $('#npshade');

/* The sheet has one position, p: 0 is the mini player, 1 the full screen. The sheet slides, the cover travels between
   its small and large places, the page darkens. All three are linear in p, so a finger can hold the sheet anywhere,
   and the same easing on three transform or opacity animations keeps them together without any work per frame. */
const sheet = { p: 0, h: 1, x: 0, y: 0, k: 1, cover: false, anims: [], flip: [] };
function stopSheet() {
  sheet.flip.forEach(a => a.cancel());
  sheet.flip = [];
}
const sheetPose = p => [
  [nowPlaying, { transform: `translateY(${(1 - p) * sheet.h}px)` }],
  [
    flyingCover,
    {
      transform: sheet.cover
        ? `translate(${(1 - p) * sheet.x}px,${(1 - p) * sheet.y}px) scale(${sheet.k + (1 - sheet.k) * p})`
        : 'none',
    },
  ],
  [nowPlayingShade, { opacity: String(p * 0.6) }],
];
function drawSheet(p) {
  sheet.p = p = Math.max(0, Math.min(1, p));
  sheetPose(p).forEach(([e, st]) => Object.assign(e.style, st));
}
/* stop where the sheet is now, and measure both covers */
function grabSheet() {
  stopSheet();
  if (sheet.anims.length) {
    sheet.p = Math.max(0, Math.min(1, 1 - new DOMMatrix(getComputedStyle(nowPlaying).transform).m42 / sheet.h));
    sheet.anims.forEach(a => a.cancel());
    sheet.anims = [];
  }
  nowPlaying.classList.add('moving');
  nowPlayingShade.classList.add('on');
  nowPlaying.style.transform = flyingCover.style.transform = 'none';
  const a = $('#pcv .cv'),
    b = $('#ncv .cv'),
    A = a && a.getBoundingClientRect(),
    B = b && b.getBoundingClientRect();
  sheet.h = nowPlaying.offsetHeight || 1;
  sheet.cover = !!(A && B && A.width && B.width);
  nowPlaying.classList.toggle('cover', sheet.cover);
  if (sheet.cover) {
    sheet.k = A.width / B.width;
    sheet.x = A.left + A.width / 2 - B.left - B.width / 2;
    sheet.y = A.top + A.height / 2 - B.top - B.height / 2 - sheet.h;
  }
  drawSheet(sheet.p);
  return sheet.p;
}
function restSheet(p) {
  sheet.anims.forEach(a => a.cancel());
  sheet.anims = [];
  sheet.p = p;
  nowPlaying.classList.remove('moving', 'cover');
  nowPlayingShade.classList.remove('on');
  [nowPlaying, flyingCover].forEach(e => (e.style.transform = ''));
  nowPlayingShade.style.opacity = p ? '.6' : '';
}
function glideSheet(to) {
  const from = grabSheet();
  nowPlaying.classList.toggle('open', !!to);
  if (from === to || matchMedia('(prefers-reduced-motion:reduce)').matches) {
    restSheet(to);
    return;
  }
  const end = sheetPose(to),
    duration = (to ? 440 : 380) * (0.55 + 0.45 * Math.abs(to - from));
  sheet.anims = sheetPose(from).map(([e, st], i) =>
    e.animate([st, end[i][1]], { duration, easing: 'cubic-bezier(.32,.72,0,1)', fill: 'both' }),
  );
  sheet.anims[0].onfinish = () => restSheet(to);
}
/* the cover and the title travel between the two layouts, the rest fades in */
function showQueuePanel(on) {
  if (nowPlaying.classList.contains('q') === on) return;
  const move = [$('#ncv .cv'), $('.np-meta')].filter(Boolean),
    was = move.map(e => e.getBoundingClientRect());
  stopSheet();
  nowPlaying.classList.toggle('q', on);
  $('#np-q').classList.toggle('on', on);
  if (on) $('#qpanel').scrollTop = 0;
  if (
    !nowPlaying.classList.contains('open') ||
    nowPlaying.classList.contains('moving') ||
    !PHONE.matches ||
    matchMedia('(prefers-reduced-motion:reduce)').matches
  )
    return;
  const opt = { duration: 380, easing: 'cubic-bezier(.32,.72,0,1)' };
  sheet.flip = [
    [flyingCover, 0],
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
    sheet.flip.push(
      $('.npq').animate(
        [
          { opacity: 0, transform: 'translateY(28px)' },
          { opacity: 1, transform: 'none' },
        ],
        opt,
      ),
    );
}
function setNowPlaying(open, q) {
  if (nowPlaying.classList.contains('open') === !!open) return;
  if (open) showQueuePanel(!!q);
  glideSheet(open ? 1 : 0);
  $(open ? '#close-np' : '#open-np').focus({ preventScroll: true });
}
function openNowPlaying(q) {
  if (currentTrack()) setNowPlaying(true, q);
}

onClick('#open-np', () => openNowPlaying());
$('#open-np').addEventListener('keydown', e => {
  if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    openNowPlaying();
  }
});
['#pa', '#na'].forEach(s => {
  const el = $(s);
  const go = e => {
    e.stopPropagation();
    if (!currentTrack()) return;
    openMenu(currentTrack().id, el.getBoundingClientRect(), { nav: true });
  };
  el.addEventListener('click', go);
  el.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      go(e);
    }
  });
});
onClick('#qbtn', () => openNowPlaying(true));
onClick('#np-q', () => showQueuePanel(!nowPlaying.classList.contains('q')));
onClick('#close-np', () => setNowPlaying(false));
$('#qpanel').addEventListener('click', e => {
  if (e.target.closest('[data-grip]')) return;
  const b = e.target.closest('[data-qi]');
  if (b) {
    queueIndex = +b.dataset.qi;
    playTrack(currentTrack());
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
    haptic('soft');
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
          haptic();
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
sortable($('#qpanel'), '.qi', $('#qpanel'), (f, t) => dropQueue(f + queueIndex + 1, t + queueIndex + 1));

function openModal(o) {
  return new Promise(resolve => {
    const w = document.createElement('div');
    w.className = 'mdl';
    w.innerHTML = `<div class="mdl-bg"></div><div class="mdl-box${o.danger ? ' danger' : ''}" role="dialog" aria-modal="true" aria-label="${escapeHtml(o.title)}">${o.icon ? `<div class="mdl-ic">${o.icon}</div>` : ''}<h3>${escapeHtml(o.title)}</h3><div class="mdl-body">${o.html || ''}</div><div class="mdl-err" role="alert"></div><div class="mdl-act">${(o.actions || []).map((a, i) => `<button type="button" class="btn ${a.cls || ''}" data-ma="${i}"${a.focus ? ' autofocus' : ''}>${escapeHtml(a.label)}</button>`).join('')}</div></div>`;
    const box = $('.mdl-box', w),
      errEl = $('.mdl-err', w),
      prev = document.activeElement;
    let busy = false;
    const close = v => {
      document.removeEventListener('keydown', kd, true);
      closeSheet(w);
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
