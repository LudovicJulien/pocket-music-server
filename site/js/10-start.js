/* Swipes on the player, the cover flow on shelves, image keeping, then start-up. */
(function () {
  const T = e => e.changedTouches[0];
  let g = null;
  const nc = $('#ncv');
  np.addEventListener(
    'touchstart',
    e => {
      if (e.touches.length !== 1 || !np.classList.contains('open')) return;
      const q = e.target.closest('.qpanel');
      if (e.target.closest('.prog,input[type=range],[data-grip]') || (q && q.scrollTop > 0)) return;
      g = {
        x: T(e).clientX,
        y: T(e).clientY,
        t: Date.now(),
        mode: '',
        dy: 0,
        dx: 0,
        cover: !!e.target.closest('#ncv') && !np.classList.contains('q'),
      };
    },
    { passive: true },
  );
  np.addEventListener(
    'touchmove',
    e => {
      if (!g) return;
      const dx = T(e).clientX - g.x,
        dy = T(e).clientY - g.y;
      if (!g.mode) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        g.mode = dy > 0 && Math.abs(dy) > Math.abs(dx) * 1.2 ? 'v' : 'x';
        if (g.mode === 'v') {
          g.p0 = npGrab();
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
          if (a) hap('soft');
        }
        return;
      }
      if (g.mode !== 'v') return;
      e.preventDefault();
      g.dy = Math.max(0, dy);
      npDraw(g.p0 - (dy - g.y0) / NP.h);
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
      hap();
      nc.style.transform = `translateX(${left ? -1 : 1}${Math.round(innerWidth * 0.7)}px) rotateY(${left ? -25 : 25}deg) scale(.85)`;
      nc.style.opacity = '0';
      setTimeout(() => {
        if (left) {
          qi++;
        } else {
          qi--;
        }
        if (left && qi >= queue.length) qi = 0;
        playTrack(cur());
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
      hap();
      npSet(false);
    } else npGlide(1);
  };
  np.addEventListener('touchend', endNp);
  np.addEventListener('touchcancel', endNp);
  const pl = $('#player'),
    info = $('#open-np');
  let s = null,
    lastSwipe = 0;
  const canNext = () => qi + 1 < queue.length || (repeat === 1 && queue.length > 0),
    canPrev = () => qi > 0;
  pl.addEventListener(
    'touchstart',
    e => {
      if (e.touches.length !== 1 || !cur() || e.target.closest('.prog,input[type=range]')) return;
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
          if (np.classList.contains('open')) {
            s = null;
            return;
          }
          npQueue(false);
          s.p0 = npGrab();
          s.y0 = dy;
        }
      }
      if (s.mode === 'u') {
        e.preventDefault();
        s.dy = Math.min(0, dy);
        npDraw(s.p0 - (dy - s.y0) / NP.h);
        const a = -s.dy > 90;
        if (a !== s.armed) {
          s.armed = a;
          if (a) hap('soft');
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
          if (a) hap('soft');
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
        openNp();
        hap();
      } else npGlide(0);
      return;
    }
    if (m !== 'h') return;
    lastSwipe = Date.now();
    hap();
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
        qi++;
      } else {
        qi--;
      }
      if (left && qi >= queue.length) qi = 0;
      playTrack(cur());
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

const CF = matchMedia('(max-width:760px)'),
  CFOK = !matchMedia('(prefers-reduced-motion:reduce)').matches;
const cfSeen = new WeakSet();
let cfIO = null;
function cfDraw(sh) {
  if (!CF.matches) {
    sh.querySelectorAll(':scope>.card').forEach(c => {
      c.style.transform = '';
      c.style.opacity = '';
      c.style.transformOrigin = '';
    });
    return;
  }
  const w = sh.clientWidth,
    sl = sh.scrollLeft,
    cards = sh.querySelectorAll(':scope>.card');
  if (!w || !cards.length) return;
  const cw = cards[0].offsetWidth,
    focal = sl + cw / 2 + 4;
  cards.forEach(c => {
    const ctr = c.offsetLeft + c.offsetWidth / 2,
      d = (ctr - focal) / w; // 0 = leftmost card (flat), >0 toward the right, <0 leaving on the left
    if (ctr < sl - cw || ctr > sl + w + cw || c.classList.contains('vt-hero')) {
      if (c.style.transform) {
        c.style.transform = '';
        c.style.opacity = '';
      }
      return;
    }
    if (d >= 0) {
      const k = Math.min(d, 1.2);
      c.style.transformOrigin = '0% 50%';
      c.style.transform = `perspective(700px) rotateY(${(-k * 24).toFixed(2)}deg) scale(${(1 - k * 0.12).toFixed(3)})`;
      c.style.opacity = '';
    } else {
      const k = Math.min(-d, 1);
      c.style.transformOrigin = '100% 50%';
      c.style.transform = `perspective(700px) rotateY(${(k * 55).toFixed(2)}deg) translateX(${(k * -18).toFixed(1)}px) scale(${(1 - k * 0.15).toFixed(3)})`;
      c.style.opacity = (1 - k * 1.1).toFixed(2);
    }
  });
}
function cfBind(root) {
  if (!CFOK) return;
  if (!cfIO)
    cfIO = new IntersectionObserver(
      es =>
        es.forEach(e => {
          e.target._cfOn = e.isIntersecting;
          if (e.isIntersecting) cfDraw(e.target);
        }),
      { rootMargin: '100px 0px' },
    );
  (root || document).querySelectorAll('.shelf').forEach(sh => {
    if (cfSeen.has(sh)) return;
    cfSeen.add(sh);
    sh.classList.add('cf');
    cfIO.observe(sh);
    let raf = 0;
    sh.addEventListener(
      'scroll',
      () => {
        if (raf || !sh._cfOn) return;
        raf = requestAnimationFrame(() => {
          raf = 0;
          cfDraw(sh);
        });
      },
      { passive: true },
    );
    cfDraw(sh);
  });
}
addEventListener('resize', () => $$('.shelf.cf').forEach(cfDraw), { passive: true });
CF.addEventListener && CF.addEventListener('change', () => $$('.shelf.cf').forEach(cfDraw));

function keepImg(i) {
  i.classList.add('ok');
  const k = i.getAttribute('src');
  kept.delete(k);
  kept.set(k, i);
  if (kept.size > KEPT_MAX) kept.delete(kept.keys().next().value);
}
function watchImg(i) {
  if (i.classList.contains('known')) {
    const k = kept.get(i.getAttribute('src'));
    if (k && k !== i && !k.isConnected) {
      k.className = 'ok known';
      k.loading = 'eager';
      i.replaceWith(k);
      keepImg(k);
    }
    return;
  }
  if (i.classList.contains('ok')) return;
  if (i.complete && i.naturalWidth) keepImg(i);
  else i.addEventListener('load', () => keepImg(i), { once: true });
}
new MutationObserver(ms =>
  ms.forEach(m =>
    m.addedNodes.forEach(n => {
      if (n.nodeType !== 1) return;
      if (n.matches && n.matches('.cv img')) watchImg(n);
      if (n.querySelectorAll) n.querySelectorAll('.cv img').forEach(watchImg);
    }),
  ),
).observe(document.body, { childList: true, subtree: true });

bind('#me', () => openMeMenu($('#me')));
bind('#me2', () => openMeMenu($('#me2')));
$('#view').innerHTML = skel();
(async function boot() {
  /* show the last known library at once, then catch up with the board */
  const m0 = store.get('bm_me', null),
    c0 = store.get('bm_lib', null),
    early = !!(m0 && m0.id !== 'local' && c0);
  let sp = null;
  if (early) {
    setLib(c0);
    libRaw = JSON.stringify(c0);
    me = m0;
    pdLoadLocal();
    migrateLegacy();
    renderMe();
    restore();
    route();
    ui();
    sp = syncProfile();
  }
  const [changed, ok] = await Promise.all([loadLib(), loadProfiles()]);
  let m = m0;
  if (ok) {
    const fresh = m && profiles.find(x => x.id === m.id);
    m = fresh || null;
    if (!m) {
      const p = await chooseProfile();
      if (p && p.created) markMigrate(p.id);
      m = p;
    }
    if (m) store.set('bm_me', { id: m.id, name: m.name, color: m.color });
  } else if (!m) m = { id: 'local', name: 'Guest', color: PCOLORS[5] };
  if (early && (!m || m.id !== m0.id)) {
    if (!m) store.set('bm_me', null);
    location.reload();
    return;
  }
  me = m;
  if (!me) me = { id: 'local', name: 'Guest', color: PCOLORS[5] };
  if (early) {
    renderMe();
    if (changed || m.name !== m0.name || m.color !== m0.color) {
      rerender();
      ui();
    }
    sp.then(applySync);
  } else {
    pdLoadLocal();
    migrateLegacy();
    renderMe();
    sp = syncProfile();
    const first = await Promise.race([sp, sleep(1500).then(() => null)]);
    if (first && first.gone) {
      store.set('bm_me', null);
      location.reload();
      return;
    }
    restore();
    route();
    ui();
    if (first === null) sp.then(applySync);
    else if (first.main) {
      ui();
    }
  }
  if (OFF_OK) navigator.serviceWorker.register('sw.js').catch(() => {});
  checkUpdate();
  setTimeout(
    () =>
      api('health')
        .then(setHealthDot)
        .catch(() => {}),
    4000,
  );
})();
