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
const CAN_ANIMATE = !matchMedia('(prefers-reduced-motion:reduce)').matches;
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
  swiped = false;
/* A page left for a page with a back button is kept as a copy, shown behind that page while it is swiped away.
   The copy has no ids, so that it is never found in place of the page itself. */
const KEEPS_UNDER = CAN_ANIMATE && matchMedia('(pointer:coarse)').matches,
  keptUnders = new Map();
let underPage = null;
function keepUnder(h) {
  const m = $('#main'),
    view = $('#view'),
    b = getComputedStyle($('#pgbg')),
    search = $('.msearch', m),
    searchDisplay = search && getComputedStyle(search).display;
  /* The page's own nodes move into the copy rather than being copied: render() is about to replace them, and their
     covers stay decoded. Only the frame around them is cloned. */
  const content = [...view.childNodes];
  view.replaceChildren();
  const c = m.cloneNode(true);
  $('#view', c).append(...content);
  if (search) $('.msearch', c).style.display = searchDisplay;
  $$('[id]', c).forEach(e => {
    const k = { vback: 'vb', vhead: 'vh', view: 'vw' }[e.id];
    if (k) e.classList.add(k);
    e.removeAttribute('id');
  });
  c.removeAttribute('id');
  c.removeAttribute('style');
  /* the copy never draws more of its lists */
  $$('.lz', c).forEach(e => e.replaceWith());
  keptUnders.delete(h);
  const tinted = +b.opacity > 0.5;
  keptUnders.set(h, { el: c, bg: tinted ? b.backgroundColor : '', shade: tinted ? b.backgroundImage : '' });
  if (keptUnders.size > 6) keptUnders.delete(keptUnders.keys().next().value);
}
function showUnder(h, from) {
  const u = keptUnders.get(h),
    m = $('#main');
  if (!u || underPage) return;
  const w = (underPage = document.createElement('div'));
  w.className = u.bg ? 'under tinted' : 'under';
  w.inert = true;
  w.setAttribute('aria-hidden', 'true');
  Object.assign(w.style, {
    left: m.offsetLeft + 'px',
    top: m.offsetTop + 'px',
    width: m.offsetWidth + 'px',
    height: m.offsetHeight + 'px',
    backgroundColor: u.bg,
    backgroundImage: u.shade,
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
    m.style.opacity =
      '';
  document.body.classList.remove('zooming');
}
/* One cover at a time flies between a card and its page, as a copy above them both. It used to fly in a View
   Transition, but Safari draws everything flat while one runs: the tilted cards of the shelves showed straight
   until it ended, and the glass of the dock lost its blur. */
const FLIGHT = { duration: 460, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' };
let flight = null;
/* Where a cover is drawn: its box before any tilt, the tilt of its card turned around that card's own origin,
   and the picture it shows */
function coverPose(cv) {
  const card = cv.closest('.shelf.cf > .card'),
    tilt = card ? card.style.transform : '',
    img = [...cv.querySelectorAll('img')].pop(),
    src = img ? img.currentSrc || img.src : '';
  if (!tilt) return { cv, src, box: cv.getBoundingClientRect(), tilt: '' };
  card.style.transform = '';
  const box = cv.getBoundingClientRect(),
    c = card.getBoundingClientRect(),
    [ox, oy] = getComputedStyle(card).transformOrigin.split(' ').map(parseFloat);
  card.style.transform = tilt;
  const x = c.left + ox - box.left,
    y = c.top + oy - box.top;
  return { cv, src, box, tilt: `translate(${x}px,${y}px) ${tilt} translate(${-x}px,${-y}px)` };
}
/* the transform that draws an element laid out on `base` the way `pose` is drawn */
const poseOn = (base, { box, tilt }) =>
  `translate(${box.left - base.left}px,${box.top - base.top}px) ${tilt} scale(${box.width / base.width},${box.height / base.height})`;
/* what a flight shows: the pictures of the covers it links, or copies of the covers when neither has one (an artist's
   initials) */
function flightFaces(poses) {
  const pictures = poses.filter(p => p.src).map(({ src }) => Object.assign(new Image(), { src, alt: '' }));
  return pictures.length ? pictures : poses.map(({ cv }) => cv.cloneNode(true));
}
/* From one pose to the other; without a place to land (a card off screen), the cover fades where it was. */
function flyCover(from, to) {
  endFlight();
  const base = (to || from).box,
    look = getComputedStyle((to || from).cv),
    el = document.createElement('div');
  el.className = 'flight';
  Object.assign(el.style, {
    left: base.left + 'px',
    top: base.top + 'px',
    width: base.width + 'px',
    height: base.height + 'px',
    borderRadius: look.borderRadius,
    boxShadow: look.boxShadow,
  });
  const faces = flightFaces([from, to].filter(Boolean));
  el.append(...faces);
  document.body.append(el);
  const start = poseOn(base, from),
    end = to ? poseOn(base, to) : start + ' scale(0.85)',
    move = el.animate(
      [
        { transform: start, opacity: 1 },
        { transform: end, opacity: to ? 1 : 0 },
      ],
      FLIGHT,
    );
  /* the picture of the place it lands on comes over the one it left with */
  if (faces.length > 1) faces[1].animate([{ opacity: 0 }, { opacity: 1 }], FLIGHT);
  const covers = [from.cv, to && to.cv].filter(Boolean);
  covers.forEach(cv => cv.classList.add('flying'));
  const mine = (flight = { el, covers });
  return move.finished.then(
    () => flight === mine && endFlight(),
    () => {},
  );
}
function endFlight() {
  if (!flight) return;
  flight.el.remove();
  flight.covers.forEach(cv => cv.classList.remove('flying'));
  flight = null;
}
/* the background takes its colour once the covers have decoded, at once after a swipe */
const bgSettled = async wait => {
  await Promise.race([Promise.all([tinted, wait]), sleep(160)]);
  void getComputedStyle($('#pgbg')).opacity;
  document.body.classList.remove('bgcut');
};
/* let the visible covers decode before the page is shown */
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
/* What the address names: the page, its argument (an album key, a search...), and the key of what it shows */
function parseHash() {
  const raw = location.hash.slice(1),
    cut = raw.indexOf('/'),
    name = pageName(decodeURIComponent(raw || 'home')),
    arg = cut < 0 ? '' : decodeURIComponent(raw.slice(cut + 1));
  return { name, arg, hash: location.hash || '#home', key: name + '\u0001' + (name === 'search' ? '' : arg) };
}
function rememberScroll(hash) {
  scrollMemo.set(hash, {
    y: $('#main').scrollTop,
    x: $$('#view .shelf').map(e => e.scrollLeft),
    n: lazyLists.map(l => l.n),
  });
}
/* the cover that flies: opening, from the tapped card to the cover of the page; closing, from that cover back to its card */
function flyingSource(nav) {
  if (!CAN_ANIMATE || !nav.changed || !nav.prev || nav.still) return null;
  if (nav.opening) {
    const card = cardFor(nav.hash);
    return card && $('.cv', card);
  }
  return nav.closing ? $('#view .dh>.cv') : null;
}
/* How the page changes: forward or back, swiped, slid by the browser, opened for the first time... */
function describeVisit(target) {
  const prev = lastHash,
    changed = target.key !== lastPageKey;
  if (changed && prev) rememberScroll(prev);
  const fromParent = !browserSlid && navStack[navStack.length - 2] !== target.hash.slice(1);
  const direction = trackNav(target.hash.slice(1) || 'home'),
    back = changed && direction === 'back';
  lastHash = target.hash;
  const nav = { ...target, prev, changed, back, still: changed && !!prev && browserSlid, swipe: changed && swiped };
  /* kept once the cover to fly has been found on it, see render() */
  nav.keepAs = KEEPS_UNDER && changed && prev && PARENT_PAGE[target.name] && fromParent ? prev : null;
  browserSlid = swiped = false;
  /* the entrance is for a first visit: played again, it reads as a flash */
  nav.again = visited.has(target.key);
  visited.add(target.key);
  nav.opening = DETAIL_PAGES.has(target.name) && !back;
  nav.closing = !nav.opening && DETAIL_PAGES.has(pageName(decodeURIComponent(prev.slice(1))));
  nav.src = flyingSource(nav);
  return nav;
}
function stopPageWork() {
  clearTimeout(jobTimer);
  stopPreview();
}
function route() {
  stopPageWork();
  const nav = describeVisit(parseHash());
  /* a swipe has already sent its page away, see 08-gestures.js */
  if (nav.src && !nav.swipe) transition(nav);
  else {
    render(nav);
    bgSettled();
  }
}
/* opened or closed with a tap: the new page is there at once, under the cover that flies */
function transition(nav) {
  const from = inView(nav.src) ? coverPose(nav.src) : null;
  render(nav);
  bgSettled(nav.back ? settle() : null);
  /* measured before arrive() moves the page: the cover would land beside its place, then jump to it */
  const to = from && landing(nav);
  if (nav.opening) arrive();
  if (from) flyCover(from, to);
}
/* A page opened with a tap rises into place. It does not fade in: white titles would show grey first. */
function arrive() {
  $('#main').animate([{ transform: 'translateY(8px)' }, { transform: 'none' }], {
    duration: 300,
    easing: 'cubic-bezier(0, 0, 0.2, 1)',
    fill: 'backwards',
  });
}
function render(nav) {
  if (nav.keepAs) keepUnder(nav.keepAs);
  if (nav.changed) {
    dockMin(false);
    $('#main').style.transform = '';
    unzoom();
    /* the background of a page opened with a tap fades with it; a swiped one is already the page behind's */
    document.body.classList.toggle('bgcut', nav.swipe || nav.still);
  }
  drawPage(nav);
  placeHeading($('#view'));
  document.body.dataset.v = PAGES[nav.name] ? nav.name : 'home';
  if (nav.name !== 'search') $('#q').value = $('#q2').value = '';
  afterRender(nav.name);
  if (nav.changed) restoreScroll(nav);
}
function drawPage(nav) {
  const { name, arg, back, still, changed } = nav,
    view = $('#view');
  /* a new search starts from the first part again */
  lazyCounts = back
    ? (scrollMemo.get(nav.hash) || {}).n
    : changed || (name === 'search' && lastQuery !== arg)
      ? null
      : lazyLists.map(l => l.n);
  lastQuery = arg;
  lazyLists = [];
  let html = (PAGES[name] ? backButton(name) : '') + (PAGES[name] || PAGES.home)(arg);
  if (back || still) html = html.replaceAll(' loading="lazy"', ' decoding="sync"');
  view.classList.toggle('still', back || still || !changed);
  view.classList.toggle('stag', changed && !back && !still && !nav.again);
  view.classList.remove('enter');
  view.innerHTML = html;
  lastPageKey = nav.key;
  if (view.classList.contains('stag'))
    $$('.grid,.shelf', view).forEach(g =>
      [...g.children].slice(0, 12).forEach((c, i) => c.style.setProperty('--i', i)),
    );
}
/* the search field stays in the page while typing: the back button and the title are moved above it */
function placeHeading(view) {
  const back = $('.mback', view),
    title = back ? back.nextElementSibling : view.firstElementChild;
  $('#vback').replaceChildren(...(back ? [back] : []));
  $('#vhead').replaceChildren(...(title && title.matches('h1.vt') ? [title] : []));
}
function restoreScroll(nav) {
  const main = $('#main'),
    view = $('#view'),
    memo = nav.back && scrollMemo.get(nav.hash);
  main.style.scrollBehavior = 'auto';
  main.scrollTop = memo ? memo.y : 0;
  main.style.scrollBehavior = '';
  if (memo) {
    const shelves = $$('#view .shelf');
    shelves.forEach((e, i) => (e.scrollLeft = memo.x[i] || 0));
    drawTilts(shelves.filter((e, i) => memo.x[i]));
  }
  if (!nav.src && !nav.still && !nav.swipe && !nav.again) {
    void view.offsetWidth;
    view.classList.add('enter');
  }
}
/* the cover lands on the page's cover when opening, on its card when closing, if that one is on screen */
function landing(nav) {
  const card = nav.opening ? null : cardFor(nav.prev),
    target = nav.opening ? $('#view .dh>.cv') : card && $('.cv', card);
  return target && inView(target) ? coverPose(target) : null;
}
/* the menu entry that stays lit on a page of its own */
const NAV_PARENT = { album: 'albums', artist: 'artists', playlist: 'playlists' };
function highlightNav(name) {
  const page = PAGES[name] ? name : 'home';
  $$('[data-r]').forEach(a => {
    const r = a.dataset.r;
    a.classList.toggle('on', r === page || NAV_PARENT[name] === r || (r === 'library' && LIBRARY_PAGES.has(name)));
  });
}
function afterRender(name) {
  highlightNav(name);
  tinted = name === 'album' && listedTracks.length ? pageTint(listedTracks[0]) : null;
  if (name === 'add') initAdd();
  if (name === 'playlist') makePlaylistSortable();
  if (name === 'recap') $$('[data-count]').forEach(countUp);
  bindTilt($('#view'));
  lazyWatch();
  if (name === 'home') tintHome();
}
function makePlaylistSortable() {
  const list = $('#view .list[data-pl]');
  if (!list) return;
  const pid = list.dataset.pl;
  sortable(list, '.row', $('#main'), (from, to) => movePlaylistTrack(pid, from, to));
}
function tintHome() {
  loadDiscoveries();
  if (!tracks.length) return;
  tintFor(tracks[tracks.length - 1]).then(c => {
    const hero = $('#hero');
    if (hero) hero.style.setProperty('--c', c);
  });
}
/* The system's back swipe follows the browser history. Only pages opened from a page add to it: a tab of the menu
   rewinds to the first entry and replaces it, so there is nothing behind a tab to swipe back to.
   Each entry keeps its depth, and the generation of its root to spot entries left ahead by a tab change.
   The iPhone's home-screen app adds nothing to the history: iOS would swipe forward, from the right edge, to a page
   already closed, and no page can turn that gesture off. There, navStack alone knows the way back. */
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
/* in the home-screen app: the address changes in place, and the depth follows navStack */
function replacePage(h) {
  history.replaceState({ d: 0, g: historyGeneration }, '', h);
  route();
  historyDepth = navStack.length - 1;
}
function openPage(h) {
  if (!IS_HOME_SCREEN_APP) location.hash = h;
  else if (h !== lastHash) replacePage(h);
}
function goBack() {
  if (IS_HOME_SCREEN_APP) replacePage('#' + navStack[navStack.length - 2]);
  else history.back();
}
/* what the back button does: to the page before, or to the parent of a page opened directly */
function closePage(parent) {
  if (historyDepth > 0) goBack();
  else goRoot('#' + parent);
}
/* After a song was deleted or renamed: the page is drawn again, or closed when it showed an album or an artist that
   no longer has any song. */
function refreshOrClose() {
  const { name, arg } = parseHash(),
    isEmpty =
      (name === 'album' && !albumsOf(tracks).some(a => a.key === arg)) ||
      (name === 'artist' && !artistsOf(tracks).some(a => a.name === arg));
  if (isEmpty) closePage(PARENT_PAGE[name]);
  else rerender();
}
function goRoot(h) {
  if (pendingRoot !== null) {
    pendingRoot = h;
    return;
  }
  pendingRoot = h;
  if (historyDepth > 0 && !IS_HOME_SCREEN_APP) {
    history.go(-historyDepth);
    setTimeout(rootDone, 600);
  } else rootDone();
}
/* typing a search changes the page in place instead of adding one entry per letter */
function goSearch(h) {
  if (pendingRoot !== null) pendingRoot = h;
  else if (!location.hash.startsWith('#search')) openPage(h);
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
