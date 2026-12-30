/* Swipes on the player, the cover flow on shelves, image keeping, then start-up. */
(function () {
  const T = e => e.changedTouches[0];
  let g = null;
  const nc = $('#ncv');
  nowPlaying.addEventListener(
    'touchstart',
    e => {
      if (e.touches.length !== 1 || !nowPlaying.classList.contains('open')) return;
      const q = e.target.closest('.qpanel');
      if (e.target.closest('.prog,input[type=range],[data-grip]') || (q && q.scrollTop > 0)) return;
      g = {
        x: T(e).clientX,
        y: T(e).clientY,
        t: Date.now(),
        mode: '',
        dy: 0,
        dx: 0,
        cover: !!e.target.closest('#ncv') && !nowPlaying.classList.contains('q'),
      };
    },
    { passive: true },
  );
  nowPlaying.addEventListener(
    'touchmove',
    e => {
      if (!g) return;
      const dx = T(e).clientX - g.x,
        dy = T(e).clientY - g.y;
      if (!g.mode) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        g.mode = dy > 0 && Math.abs(dy) > Math.abs(dx) * 1.2 ? 'v' : 'x';
        if (g.mode === 'v') {
          g.p0 = grabSheet();
          g.y0 = dy;
        }
      }
      if (g.mode === 'x' && g.cover) {
        e.preventDefault();
        g.dx = dx;
        const ok = dx < 0 ? canNext() : canPrev(),
          k = ok ? 1 : 0.28,
          x = dx * k;
        nc.classList.add('swipe');
        nc.style.transform = `translateX(${x}px) rotateY(${x / 16}deg) scale(${1 - Math.min(0.12, Math.abs(x) / 1800)})`;
        nc.style.opacity = String(Math.max(0.4, 1 - Math.abs(x) / 500));
        const a = Math.abs(dx) > 70 && ok;
        if (a !== g.armed) {
          g.armed = a;
          if (a) haptic('soft');
        }
        return;
      }
      if (g.mode !== 'v') return;
      e.preventDefault();
      g.dy = Math.max(0, dy);
      drawSheet(g.p0 - (dy - g.y0) / sheet.h);
    },
    { passive: false },
  );
  const endNp = () => {
    if (!g) return;
    const m = g.mode,
      dy = g.dy,
      dx = g.dx,
      cover = g.cover,
      el = Math.max(1, Date.now() - g.t),
      v = dy / el;
    g = null;
    if (m === 'x' && cover) {
      const left = dx < 0,
        go = (Math.abs(dx) > 70 || (Math.abs(dx) > 30 && Math.abs(dx) / el > 0.5)) && (left ? canNext() : canPrev());
      nc.classList.remove('swipe');
      nc.classList.add('snap');
      if (!go) {
        nc.style.transform = '';
        nc.style.opacity = '';
        setTimeout(() => nc.classList.remove('snap'), 340);
        return;
      }
      haptic();
      nc.style.transform = `translateX(${left ? -1 : 1}${Math.round(innerWidth * 0.7)}px) rotateY(${left ? -25 : 25}deg) scale(.85)`;
      nc.style.opacity = '0';
      setTimeout(() => {
        if (left) {
          queueIndex++;
        } else {
          queueIndex--;
        }
        if (left && queueIndex >= queue.length) queueIndex = 0;
        playTrack(currentTrack());
        nc.classList.remove('snap');
        nc.style.transform = `translateX(${left ? 1 : -1}${Math.round(innerWidth * 0.5)}px) rotateY(${left ? 25 : -25}deg) scale(.85)`;
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            nc.classList.add('snap');
            nc.style.transform = '';
            nc.style.opacity = '';
            setTimeout(() => nc.classList.remove('snap'), 340);
          }),
        );
      }, 200);
      return;
    }
    if (m !== 'v') return;
    if (dy > 110 || (dy > 40 && v > 0.6)) {
      haptic();
      setNowPlaying(false);
    } else glideSheet(1);
  };
  nowPlaying.addEventListener('touchend', endNp);
  nowPlaying.addEventListener('touchcancel', endNp);
  const pl = $('#player'),
    info = $('#open-np');
  let s = null,
    lastSwipe = 0;
  const canNext = () => queueIndex + 1 < queue.length || (repeat === 1 && queue.length > 0),
    canPrev = () => queueIndex > 0;
  pl.addEventListener(
    'touchstart',
    e => {
      if (e.touches.length !== 1 || !currentTrack() || e.target.closest('.prog,input[type=range]')) return;
      s = { x: T(e).clientX, y: T(e).clientY, t: Date.now(), mode: '', dx: 0 };
    },
    { passive: true },
  );
  pl.addEventListener(
    'touchmove',
    e => {
      if (!s) return;
      const dx = T(e).clientX - s.x,
        dy = T(e).clientY - s.y;
      if (!s.mode) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        s.mode = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'h' : dy < 0 ? 'u' : 'y';
        if (s.mode === 'u') {
          if (nowPlaying.classList.contains('open')) {
            s = null;
            return;
          }
          showQueuePanel(false);
          s.p0 = grabSheet();
          s.y0 = dy;
        }
      }
      if (s.mode === 'u') {
        e.preventDefault();
        s.dy = Math.min(0, dy);
        drawSheet(s.p0 - (dy - s.y0) / sheet.h);
        const a = -s.dy > 90;
        if (a !== s.armed) {
          s.armed = a;
          if (a) haptic('soft');
        }
        return;
      }
      if (s.mode !== 'h') return;
      e.preventDefault();
      s.dx = dx;
      {
        const a = Math.abs(dx) > 64 && (dx < 0 ? canNext() : canPrev());
        if (a !== s.armed) {
          s.armed = a;
          if (a) haptic('soft');
        }
      }
      const ok = dx < 0 ? canNext() : canPrev(),
        k = ok ? 1 : 0.25;
      info.classList.remove('sw');
      info.style.transform = `translateX(${dx * k}px)`;
      info.style.opacity = String(Math.max(0.35, 1 - Math.abs(dx * k) / 260));
    },
    { passive: false },
  );
  const endPl = () => {
    if (!s) return;
    const m = s.mode,
      dx = s.dx,
      dyy = s.dy || 0,
      v = Math.abs(dx) / Math.max(1, Date.now() - s.t),
      vy = -dyy / Math.max(1, Date.now() - s.t);
    s = null;
    if (m === 'u') {
      lastSwipe = Date.now();
      const go = -dyy > 90 || (-dyy > 30 && vy > 0.5);
      if (go) {
        openNowPlaying();
        haptic();
      } else glideSheet(0);
      return;
    }
    if (m !== 'h') return;
    lastSwipe = Date.now();
    haptic();
    const left = dx < 0,
      go = (Math.abs(dx) > 64 || (Math.abs(dx) > 28 && v > 0.5)) && (left ? canNext() : canPrev());
    info.classList.add('sw');
    if (!go) {
      info.style.transform = '';
      info.style.opacity = '';
      return;
    }
    info.style.transform = `translateX(${left ? -60 : 60}px)`;
    info.style.opacity = '0';
    setTimeout(() => {
      if (left) {
        queueIndex++;
      } else {
        queueIndex--;
      }
      if (left && queueIndex >= queue.length) queueIndex = 0;
      playTrack(currentTrack());
      info.classList.remove('sw');
      info.style.transform = `translateX(${left ? 60 : -60}px)`;
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          info.classList.add('sw');
          info.style.transform = '';
          info.style.opacity = '';
        }),
      );
    }, 150);
  };
  pl.addEventListener('touchend', endPl);
  pl.addEventListener('touchcancel', endPl);
  /* a swipe must not open the full-screen player or the artist menu */
  pl.addEventListener(
    'click',
    e => {
      if (Date.now() - lastSwipe < 400) {
        e.stopPropagation();
        e.preventDefault();
      }
    },
    true,
  );
})();

const CAN_TILT = !matchMedia('(prefers-reduced-motion:reduce)').matches;
const tiltSeen = new WeakSet();
let tiltObserver = null;
/* Where the cards of a shelf sit, read in one go before any of them is tilted: a read after a write would make the
   browser work out its styles again, once per card. */
function measureTilt(sh) {
  const cards = [...sh.querySelectorAll(':scope>.card')];
  if (!PHONE.matches || !cards.length) return { cards, flat: true };
  return {
    cards,
    width: sh.clientWidth,
    left: sh.scrollLeft,
    cardWidth: cards[0].offsetWidth,
    centers: cards.map(c => c.offsetLeft + c.offsetWidth / 2),
  };
}
/* d: 0 for the leftmost card, which stays flat, more toward the right, less for a card leaving on the left */
function tiltOf(d) {
  if (d >= 0) {
    const k = Math.min(d, 1.2);
    return {
      origin: '0% 50%',
      transform: `perspective(700px) rotateY(${(-k * 24).toFixed(2)}deg) scale(${(1 - k * 0.12).toFixed(3)})`,
      opacity: '',
    };
  }
  const k = Math.min(-d, 1);
  return {
    origin: '100% 50%',
    transform: `perspective(700px) rotateY(${(k * 55).toFixed(2)}deg) translateX(${(k * -18).toFixed(1)}px) scale(${(1 - k * 0.15).toFixed(3)})`,
    opacity: (1 - k * 1.1).toFixed(2),
  };
}
function setTilt(card, tilt) {
  card.style.transformOrigin = tilt.origin;
  card.style.transform = tilt.transform;
  card.style.opacity = tilt.opacity;
}
const FLAT = { origin: '', transform: '', opacity: '' };
function applyTilt(m) {
  if (m.flat) return m.cards.forEach(c => setTilt(c, FLAT));
  if (!m.width) return;
  const focal = m.left + m.cardWidth / 2 + 4;
  m.cards.forEach((c, i) => {
    const center = m.centers[i],
      offScreen = center < m.left - m.cardWidth || center > m.left + m.width + m.cardWidth;
    if (!offScreen) setTilt(c, tiltOf((center - focal) / m.width));
    else if (c.style.transform) setTilt(c, FLAT);
  });
}
function drawTilt(sh) {
  applyTilt(measureTilt(sh));
}
function drawTilts(shelves) {
  [...shelves].map(measureTilt).forEach(applyTilt);
}
function bindTilt(root) {
  if (!CAN_TILT) return;
  if (!tiltObserver)
    tiltObserver = new IntersectionObserver(
      es => {
        es.forEach(e => (e.target._cfOn = e.isIntersecting));
        drawTilts(es.filter(e => e.isIntersecting).map(e => e.target));
      },
      { rootMargin: '100px 0px' },
    );
  const fresh = [...(root || document).querySelectorAll('.shelf')].filter(sh => !tiltSeen.has(sh));
  fresh.forEach(watchShelf);
  drawTilts(fresh);
}
function watchShelf(sh) {
  tiltSeen.add(sh);
  sh.classList.add('cf');
  tiltObserver.observe(sh);
  let raf = 0;
  sh.addEventListener(
    'scroll',
    () => {
      if (raf || !sh._cfOn) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        drawTilt(sh);
      });
    },
    { passive: true },
  );
}
addEventListener('resize', () => drawTilts($$('.shelf.cf')), { passive: true });
PHONE.addEventListener && PHONE.addEventListener('change', () => drawTilts($$('.shelf.cf')));

function keepCover(i) {
  i.classList.add('ok');
  const k = i.getAttribute('src');
  keptCovers.delete(k);
  keptCovers.set(k, i);
  if (keptCovers.size > KEPT_MAX) keptCovers.delete(keptCovers.keys().next().value);
}
/* The page kept to be shown behind this one may show the same picture, as an artist's card does: it gets a copy,
   or only the colours and initials under the picture would be left there. */
function leaveCoverBehind(img) {
  if (![...keptUnders.values()].some(under => under.el.contains(img))) return;
  const copy = img.cloneNode();
  copy.decoding = 'sync';
  img.replaceWith(copy);
}
function watchCover(i) {
  if (i.classList.contains('known')) {
    const k = keptCovers.get(i.getAttribute('src'));
    if (k && k !== i && !k.isConnected) {
      leaveCoverBehind(k);
      k.className = 'ok known';
      k.loading = 'eager';
      i.replaceWith(k);
      keepCover(k);
    }
    return;
  }
  if (i.classList.contains('ok')) return;
  if (i.complete && i.naturalWidth) keepCover(i);
  else i.addEventListener('load', () => keepCover(i), { once: true });
}
new MutationObserver(ms =>
  ms.forEach(m =>
    m.addedNodes.forEach(n => {
      if (n.nodeType !== 1) return;
      if (n.matches && n.matches('.cv img')) watchCover(n);
      if (n.querySelectorAll) n.querySelectorAll('.cv img').forEach(watchCover);
    }),
  ),
).observe(document.body, { childList: true, subtree: true });

onClick('#me', () => openMeMenu($('#me')));
onClick('#me2', () => openMeMenu($('#me2')));
$('#view').innerHTML = skeleton();
(async function boot() {
  /* show the last known library at once, then catch up with the board */
  const m0 = store.get('bm_me', null),
    copy = m0 && m0.id !== 'local' ? await readLibraryCopy() : null,
    early = !!copy;
  let sp = null;
  if (early) {
    profile = m0;
    setLibrary(JSON.parse(copy));
    libraryJson = copy;
    openOfflineList();
    loadLocalListening();
    migrateLegacy();
    renderMe();
    restorePosition();
    route();
    showTrack();
    leaveIntro();
    sp = syncProfile();
  }
  const [changed, ok] = await Promise.all([loadLibrary(), loadProfiles()]);
  let m = m0;
  if (ok) {
    const fresh = m && profiles.find(x => x.id === m.id);
    m = fresh || null;
    if (!m) {
      leaveIntro();
      const p = await chooseProfile();
      if (p && p.created) markMigrate(p.id);
      m = p;
    }
    if (m) store.set('bm_me', { id: m.id, name: m.name, color: m.color });
  } else if (!m) m = { id: 'local', name: 'Guest', color: PROFILE_COLORS[5] };
  if (early && (!m || m.id !== m0.id)) {
    if (!m) store.set('bm_me', null);
    location.reload();
    return;
  }
  profile = m;
  if (!profile) profile = { id: 'local', name: 'Guest', color: PROFILE_COLORS[5] };
  if (early) {
    renderMe();
    if (changed || m.name !== m0.name || m.color !== m0.color) {
      rerender();
      showTrack();
    }
    sp.then(applySync);
  } else {
    openLibrary();
    openOfflineList();
    syncOffline();
    loadLocalListening();
    migrateLegacy();
    renderMe();
    sp = syncProfile();
    const first = await Promise.race([sp, sleep(1500).then(() => null)]);
    if (first && first.gone) {
      store.set('bm_me', null);
      location.reload();
      return;
    }
    restorePosition();
    route();
    showTrack();
    leaveIntro();
    if (first === null) sp.then(applySync);
    else if (first.main) {
      showTrack();
    }
  }
  if (CAN_KEEP_OFFLINE) navigator.serviceWorker.register('sw.js').catch(() => {});
  checkUpdate();
  setTimeout(
    () =>
      api('health')
        .then(setHealthDot)
        .catch(() => {}),
    4000,
  );
})();
