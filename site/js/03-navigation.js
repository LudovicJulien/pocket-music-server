/* route(): page changes, covers that fly between pages, history and the swipe back. */
let lastPageKey = '';

const navStack = [],
  LIBRARY_PAGES = new Set([
    'library',
    'albums',
    'artists',
    'songs',
    'favs',
    'playlists',
    'album',
    'artist',
    'playlist',
  ]);
const PARENT_PAGE = {
  albums: 'library',
  artists: 'library',
  songs: 'library',
  favs: 'library',
  playlists: 'library',
  album: 'albums',
  artist: 'artists',
  playlist: 'playlists',
};
const PAGE_TITLES = {
  home: 'Home',
  library: 'Library',
  albums: 'Albums',
  artists: 'Artists',
  songs: 'Songs',
  playlists: 'Playlists',
  favs: 'Favourites',
  search: 'Search',
  add: 'Add',
  recap: 'Recap',
  album: 'Album',
  artist: 'Artist',
  playlist: 'Playlist',
};
const pageName = h => {
  const i = h.indexOf('/');
  return i < 0 ? h : h.slice(0, i);
};
function trackNav(h) {
  const n = navStack.length;
  if (n > 1 && navStack[n - 2] === h) {
    navStack.pop();
    return 'back';
  }
  if (navStack[n - 1] !== h) navStack.push(h);
  if (navStack.length > 60) navStack.shift();
  return 'fwd';
}
const CAN_TRANSITION = !!document.startViewTransition && !matchMedia('(prefers-reduced-motion:reduce)').matches;
const DETAIL_PAGES = new Set(['album', 'artist', 'playlist']),
  scrollMemo = new Map(),
  visited = new Set();
let lastHash = '',
  lastQuery = '';
/* an album can be on several shelves: remember which of its cards was tapped */
const cardIdx = new Map(),
  cardsFor = h => $$('#view a.card').filter(a => a.getAttribute('href') === h),
  cardFor = h => {
    const c = cardsFor(h);
    return c[cardIdx.get(h) || 0] || c[0];
  };
let lastTap = -1e4;
document.addEventListener(
  'click',
  e => {
    lastTap = performance.now();
    const c = e.target.closest('#view a.card');
    if (c) {
      const h = c.getAttribute('href');
      cardIdx.set(h, cardsFor(h).indexOf(c));
    }
  },
  true,
);
const inView = e => {
  const b = e.getBoundingClientRect();
  return b.width > 0 && b.bottom > 0 && b.top < innerHeight && b.right > 0 && b.left < innerWidth;
};
/* The back swipe of iOS slides the previous page in by itself: animating again would play the return twice.
   Elsewhere (Android, desktop) the browser says so with hasUAVisualTransition. */
let browserSlid = false,
  swiped = false,
  zoomStart = 0;
/* A page left for a page with a back button is kept as a copy, shown behind that page while it is swiped away.
   The copy has no ids, so that it is never found in place of the page itself. */
const KEEPS_UNDER = CAN_TRANSITION && matchMedia('(pointer:coarse)').matches,
  keptUnders = new Map();
let underPage = null;
function keepUnder(h) {
  const m = $('#main'),
    c = m.cloneNode(true),
    b = getComputedStyle($('#pgbg')),
    ms = $('.msearch', m),
    cs = $('.msearch', c);
  if (cs) cs.style.display = getComputedStyle(ms).display;
  $$('[id]', c).forEach(e => {
    const k = { vback: 'vb', vhead: 'vh', view: 'vw' }[e.id];
    if (k) e.classList.add(k);
    e.removeAttribute('id');
  });
  c.removeAttribute('id');
  c.removeAttribute('style');
  /* a cover still named for a flight would make the next page change fail */
  $$('[style]', c).forEach(e => (e.style.viewTransitionName = ''));
  keptUnders.delete(h);
  keptUnders.set(h, { el: c, bg: +b.opacity > 0.5 ? b.backgroundColor : '' });
  if (keptUnders.size > 6) keptUnders.delete(keptUnders.keys().next().value);
}
function showUnder(h, from) {
  const u = keptUnders.get(h),
    m = $('#main');
  if (!u || underPage) return;
  const w = (underPage = document.createElement('div'));
  w.className = 'under';
  w.inert = true;
  w.setAttribute('aria-hidden', 'true');
  Object.assign(w.style, {
    left: m.offsetLeft + 'px',
    top: m.offsetTop + 'px',
    width: m.offsetWidth + 'px',
    height: m.offsetHeight + 'px',
    backgroundColor: u.bg,
  });
  w.append(u.el);
  m.before(w);
  m.style.zIndex = '1';
  const memo = scrollMemo.get(h) || {};
  u.el.style.scrollBehavior = 'auto';
  u.el.scrollTop = memo.y || 0;
  $$('.shelf', u.el).forEach((e, i) => {
    if (memo.x && memo.x[i]) e.scrollLeft = memo.x[i];
  });
  $$('.ugone', u.el).forEach(e => e.classList.remove('ugone'));
  const cs = $$('a.card', u.el).filter(a => a.getAttribute('href') === from),
    c = cs[cardIdx.get(from) || 0] || cs[0];
  if (c) c.classList.add('ugone');
}
/* the look a page takes while it is swiped away by zooming, removed once it is gone or back */
function unzoom() {
  if (underPage) {
    underPage.remove();
    underPage = null;
  }
  const m = $('#main');
  m.style.boxShadow =
    m.style.zIndex =
    m.style.borderRadius =
    m.style.backgroundColor =
    m.style.backgroundImage =
    m.style.viewTransitionName =
      '';
  document.body.classList.remove('zooming');
}
/* One cover at a time flies between a card and its page. Naming another one releases the previous,
   and the end of an interrupted flight must not touch the one that replaced it. */
let flight = null,
  flying = null;
function setFlyingCover(el) {
  if (flying) flying.style.viewTransitionName = '';
  flying = el;
  if (el) el.style.viewTransitionName = 'hero';
}
/* the background reaches its final colour at once, before the transition photographs the new page */
const bgSettled = async wait => {
  await Promise.race([Promise.all([tinted, wait]), sleep(160)]);
  void getComputedStyle($('#pgbg')).opacity;
  document.body.classList.remove('bgcut');
};
function endFlight() {
  flight = null;
  setFlyingCover(null);
  $$('#view .vt-hero').forEach(c => {
    c.classList.remove('vt-hero');
    const sh = c.closest('.shelf.cf');
    if (!sh) return;
    c.classList.add('tilting');
    drawTilt(sh);
    setTimeout(() => c.classList.remove('tilting'), 400);
  });
}
/* let the visible covers decode before the transition photographs the page */
const settle = () =>
  Promise.race([
    Promise.all(
      $$('#view .cv img')
        .filter(inView)
        .map(i => i.decode().catch(() => {})),
    ),
    sleep(160),
  ]);
function backButton(name) {
  if (!PARENT_PAGE[name]) return '';
  const prev = navStack.length > 1 ? pageName(navStack[navStack.length - 2]) : PARENT_PAGE[name];
  return `<button type="button" class="mback" data-back="${PARENT_PAGE[name]}" aria-label="${escapeHtml(PAGE_TITLES[prev] || 'Back')}">${icons.back}<span>${escapeHtml(PAGE_TITLES[prev] || 'Back')}</span></button>`;
}
/* the average colour of the cover, darkened enough for white text */
const darkened = (c, max) => {
  const [r, g, b] = rgbOf(c),
    k = Math.min(1, max / (0.299 * r + 0.587 * g + 0.114 * b + 1));
  return `rgb(${[r, g, b].map(v => Math.round(v * k)).join(' ')})`;
};
let tinted = null;
function pageTint(t) {
  return tintFor(t).then(c => {
    $('#pgbg').style.backgroundColor = darkened(c, 56);
  });
}
/* The dock folds when scrolling down and unfolds when scrolling up, at the top, on a new page or from its icon.
   Positions are clamped: the bounce at the end of a page on iOS is not a scroll up. */
let dockScroll = 0,
  dockHold = 0;
function dockMin(on) {
  document.body.classList.toggle('dock-min', on);
  dockHold = performance.now() + 350;
}
$('#main').addEventListener(
  'scroll',
  () => {
    const m = $('#main'),
      y = Math.max(0, Math.min(m.scrollTop, m.scrollHeight - m.clientHeight)),
      min = document.body.classList.contains('dock-min');
    if (performance.now() < dockHold) {
      dockScroll = y;
      return;
    }
    if (y < 24) {
      dockScroll = y;
      if (min) dockMin(false);
      return;
    }
    if (min ? y > dockScroll : y < dockScroll) dockScroll = y; /* furthest point reached in the current direction */
    else if (!min && y - dockScroll > 28) dockMin(true);
    else if (min && dockScroll - y > 14) dockMin(false);
  },
  { passive: true },
);
function route() {
  const h = decodeURIComponent(location.hash.slice(1) || 'home'),
    i = h.indexOf('/');
  const name = i < 0 ? h : h.slice(0, i);
  const raw = location.hash.slice(1),
    ri = raw.indexOf('/'),
    rarg = ri < 0 ? '' : decodeURIComponent(raw.slice(ri + 1));
  clearTimeout(jobTimer);
  if (youtubePreview) {
    youtubePreview.pause();
    youtubePreview = null;
  }
  const hash = location.hash || '#home',
    prev = lastHash,
    main = $('#main');
  const key = name + '\u0001' + (name === 'search' ? '' : rarg),
    changed = key !== lastPageKey;
  if (changed && prev)
    scrollMemo.set(prev, {
      y: main.scrollTop,
      x: $$('#view .shelf').map(e => e.scrollLeft),
      n: lazyLists.map(l => l.n),
    });
  if (
    KEEPS_UNDER &&
    changed &&
    prev &&
    PARENT_PAGE[name] &&
    !browserSlid &&
    navStack[navStack.length - 2] !== hash.slice(1)
  )
    keepUnder(prev);
  const dir = trackNav(hash.slice(1) || 'home');
  lastHash = hash;
  const back = changed && dir === 'back',
    still = changed && !!prev && browserSlid,
    swipe = changed && swiped;
  browserSlid = swiped = false;
  /* the entrance is for a first visit: played again, it reads as a flash */
  const again = visited.has(key);
  visited.add(key);
  /* opening: from the tapped card to the cover of the page; closing: from that cover back to its card */
  const opening = DETAIL_PAGES.has(name) && !back,
    closing = !opening && DETAIL_PAGES.has(pageName(decodeURIComponent(prev.slice(1))));
  let src = null;
  if (CAN_TRANSITION && changed && prev && !still) {
    if (opening) {
      const c = cardFor(hash);
      src = c && $('.cv', c);
    } else if (closing) src = $('#view .dh>.cv');
  }
  /* where the page and its cover are on screen when the finger lets go of a zoom swipe */
  const zoom =
    swipe && closing && src && zoomStart
      ? { s: zoomStart, A: main.getBoundingClientRect(), C: src.getBoundingClientRect() }
      : null;
  zoomStart = 0;
  if (zoom) main.style.viewTransitionName = 'page';
  const render = () => {
    if (changed) {
      dockMin(false);
      main.style.transform = '';
      unzoom();
      document.body.classList.toggle('bgcut', !!src || swipe || still);
    }
    const fn = PAGES[name] || PAGES.home,
      v = $('#view');
    /* a new search starts from the first part again */
    lazyCounts = back
      ? (scrollMemo.get(hash) || {}).n
      : changed || (name === 'search' && lastQuery !== rarg)
        ? null
        : lazyLists.map(l => l.n);
    lastQuery = rarg;
    lazyLists = [];
    let html = (PAGES[name] ? backButton(name) : '') + fn(rarg);
    if (back || still) html = html.replaceAll(' loading="lazy"', ' decoding="sync"');
    v.classList.toggle('still', back || still || !changed);
    v.classList.toggle('stag', changed && !back && !still && !again);
    v.classList.remove('enter');
    v.innerHTML = html;
    lastPageKey = key;
    if (v.classList.contains('stag'))
      $$('.grid,.shelf', v).forEach(g => [...g.children].slice(0, 12).forEach((c, i) => c.style.setProperty('--i', i)));
    /* the search field stays in the page while typing: the back button and the title are moved above it */
    const vb = $('#vback'),
      vh = $('#vhead'),
      b = $('.mback', v),
      t = b ? b.nextElementSibling : v.firstElementChild;
    vb.replaceChildren(...(b ? [b] : []));
    vh.replaceChildren(...(t && t.matches('h1.vt') ? [t] : []));
    document.body.dataset.v = PAGES[name] ? name : 'home';
    if (name !== 'search') $('#q').value = $('#q2').value = '';
    after();
    if (changed) {
      const m = back && scrollMemo.get(hash);
      main.style.scrollBehavior = 'auto';
      main.scrollTop = m ? m.y : 0;
      main.style.scrollBehavior = '';
      if (m)
        $$('#view .shelf').forEach((e, i) => {
          if (m.x[i]) {
            e.scrollLeft = m.x[i];
            drawTilt(e);
          }
        });
      if (!src && !still && !swipe && !again) {
        void v.offsetWidth;
        v.classList.add('enter');
      }
    }
    if (src) {
      const c = opening ? null : cardFor(prev),
        d = opening ? $('#view .dh>.cv') : c && $('.cv', c),
        ok = d && inView(d);
      if (ok && c) {
        c.classList.add('vt-hero');
        c.style.transform = '';
        c.style.opacity = '';
      }
      setFlyingCover(ok ? d : null);
      /* The snapshot of the page keeps the scale it had under the finger: map its cover onto the card's cover,
      or onto a smaller one in its place when the card is not on screen. */
      if (zoom) {
        const { s, A, C } = zoom,
          T = ok
            ? d.getBoundingClientRect()
            : { left: C.left + C.width * 0.2, top: C.top + C.width * 0.2, width: C.width * 0.6 },
          k = T.width / C.width,
          r = document.documentElement.style;
        r.setProperty('--zk', k);
        r.setProperty('--zx', (T.left - A.left - k * (C.left - A.left)) / s + 'px');
        r.setProperty('--zy', (T.top - A.top - k * (C.top - A.top)) / s + 'px');
      }
    }
  };
  const after = () => {
    $$('[data-r]').forEach(a =>
      a.classList.toggle(
        'on',
        a.dataset.r === (PAGES[name] ? name : 'home') ||
          (name === 'album' && a.dataset.r === 'albums') ||
          (name === 'artist' && a.dataset.r === 'artists') ||
          (name === 'playlist' && a.dataset.r === 'playlists') ||
          (a.dataset.r === 'library' && LIBRARY_PAGES.has(name)),
      ),
    );
    tinted = name === 'album' && listedTracks.length ? pageTint(listedTracks[0]) : null;
    if (name === 'add') initAdd();
    if (name === 'playlist') {
      const l = $('#view .list[data-pl]');
      if (l) {
        const pid = l.dataset.pl;
        sortable(l, '.row', $('#main'), (f, t) => movePlaylistTrack(pid, f, t));
      }
    }
    if (name === 'recap') $$('[data-count]').forEach(countUp);
    bindTilt($('#view'));
    lazyWatch();
    if (name === 'home') loadDiscoveries();
    if (name === 'home' && tracks.length)
      tintFor(tracks[tracks.length - 1]).then(c => {
        const e = $('#hero');
        if (e) e.style.setProperty('--c', c);
      });
  };
  /* a page swiped away fades from where the finger left it, even without a cover to send back */
  if (src || (CAN_TRANSITION && swipe)) {
    setFlyingCover(src);
    const H = document.documentElement;
    H.classList.add('vt');
    H.classList.toggle('vt-tap', !swipe);
    /* Safari flies the cover without the tilt of its card: a card of a tilted shelf goes flat while its cover leaves */
    const sc = opening && src && src.closest('.shelf.cf>.card');
    if (sc) {
      sc.style.transform = '';
      sc.style.opacity = '';
    }
    try {
      const t = (flight = document.startViewTransition(() => {
        render();
        return bgSettled(back ? settle() : null);
      }));
      t.finished.finally(() => {
        if (flight === t) {
          endFlight();
          H.classList.remove('vt', 'vt-tap');
        }
      });
    } catch (e) {
      H.classList.remove('vt', 'vt-tap');
      endFlight();
      render();
      bgSettled();
    }
  } else {
    render();
    bgSettled();
  }
}
/* The system's back swipe follows the browser history. Only pages opened from a page add to it: a tab of the menu
   rewinds to the first entry and replaces it, so there is nothing behind a tab to swipe back to.
   Each entry keeps its depth, and the generation of its root to spot entries left ahead by a tab change. */
let historyDepth = 0,
  historyGeneration = Date.now(),
  pendingRoot = null;
if (history.state && history.state.d != null) {
  historyDepth = history.state.d;
  historyGeneration = history.state.g;
} else history.replaceState({ d: 0, g: historyGeneration }, '');
function rootDone() {
  if (pendingRoot === null) return;
  const h = pendingRoot;
  pendingRoot = null;
  historyDepth = 0;
  historyGeneration = Date.now();
  navStack.length = 0;
  history.replaceState({ d: 0, g: historyGeneration }, '', h);
  route();
}
function goRoot(h) {
  if (pendingRoot !== null) {
    pendingRoot = h;
    return;
  }
  pendingRoot = h;
  if (historyDepth > 0) {
    history.go(-historyDepth);
    setTimeout(rootDone, 600);
  } else rootDone();
}
/* typing a search changes the page in place instead of adding one entry per letter */
function goSearch(h) {
  if (pendingRoot !== null) pendingRoot = h;
  else if (!location.hash.startsWith('#search')) location.hash = h;
  else if (location.hash !== h) {
    history.replaceState(history.state, '', h);
    if (navStack.length) navStack[navStack.length - 1] = h.slice(1);
    route();
  }
}
addEventListener('popstate', e => {
  browserSlid = !!e.hasUAVisualTransition || (IS_IOS && performance.now() - lastTap > 500);
  rootDone();
});
addEventListener('hashchange', () => {
  const st = history.state;
  if (!st || st.d == null) {
    historyDepth++;
    history.replaceState({ d: historyDepth, g: historyGeneration }, '');
  } else {
    historyDepth = st.d;
    if (historyDepth > 0 && st.g !== historyGeneration) {
      goRoot(lastHash);
      return;
    }
  }
  if ((location.hash || '#home') !== lastHash) route();
});

function setQueue(tr, startId) {
  autoIds.clear();
  listOrder = tr.slice();
  queue = shuffle ? shuffled(listOrder, startId) : listOrder.slice();
  queueIndex = Math.max(
    0,
    queue.findIndex(t => t.id === startId),
  );
}
function shuffled(a, first) {
  const r = a.slice();
  for (let i = r.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [r[i], r[j]] = [r[j], r[i]];
  }
  const k = r.findIndex(t => t.id === first);
  if (k > 0) {
    const [x] = r.splice(k, 1);
    r.unshift(x);
  }
  return r;
}
