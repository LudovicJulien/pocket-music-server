/* Taps, long presses, swipes on rows and pages, the tab bar and search. */
/* The finger rests on a card for about 100 ms before the tap: time enough to fetch and decode the cover its page shows
   large, and to work out its colour, so the page change does not wait for them. */
function prepareAlbumPage(card) {
  const key = decodeURIComponent(card.getAttribute('href').slice('#album/'.length)),
    album = albumsOf(tracks).find(a => a.key === key),
    track = album && album.tracks[0];
  if (!track) return;
  tintFor(track);
  const src = track.large || track.cover;
  if (!src || keptCovers.has(src)) return;
  const img = new Image();
  img.src = src;
  img.decode().then(
    () => keepCover(img),
    () => {}, // a cover that cannot load leaves its colour, as on the page
  );
}
document.addEventListener(
  'pointerdown',
  e => {
    const card = e.target.closest && e.target.closest('a.card[href^="#album/"]');
    if (card) prepareAlbumPage(card);
  },
  { passive: true },
);
async function editProfile() {
  const saved = await profileModal(profiles.find(q => q.id === profile.id) || profile);
  if (!saved) return;
  if (saved.deleted) {
    location.reload();
    return;
  }
  await loadProfiles();
  profile = Object.assign({}, profile, saved);
  store.set('bm_me', { id: profile.id, name: profile.name, color: profile.color });
  renderMe();
  rerender();
  toast('Profile saved');
}
async function refreshArtistPhoto(button) {
  const name = button.dataset.artref;
  button.disabled = true;
  toast('Looking for a photo of ' + name + '…');
  try {
    const r = await api('artist-photo-refresh?name=' + encodeURIComponent(name), { method: 'POST' });
    toast('Photo updated (' + r.source + ')');
    await loadLibrary();
    rerender();
  } catch (er) {
    toast(er.message);
    button.disabled = false;
  }
}
async function removeArtistPhoto(button) {
  try {
    await api('artist-image?name=' + encodeURIComponent(button.dataset.artdel), { method: 'DELETE' });
    toast('Photo removed');
    await loadLibrary();
    rerender();
  } catch (er) {
    toast(er.message);
  }
}
async function clearPageErrors() {
  try {
    await api('page-error', { method: 'DELETE' });
    loadHealth();
  } catch (er) {
    toast(er.message);
  }
}
/* a song the board has joins the library at once, any other goes into its download queue */
async function addSong(button, video, queued = 'Queued') {
  if (!video) return false;
  button.disabled = true;
  try {
    const song = songOnBoard(video),
      { track } = await api(ofProfile('add'), {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify(song ? { source: 'library', id: song.id } : { source: 'youtube', url: video.url }),
      });
    if (track) {
      button.innerHTML = button.classList.contains('yadd') ? icons.check : 'Added';
      button.setAttribute('aria-label', 'Added');
      await loadLibrary();
      toast(`“${track.title}” is in your library`);
      return true;
    }
    button.innerHTML = queued;
    button.setAttribute('aria-label', 'Queued');
    toast('Download started: ' + video.title);
    return true;
  } catch (er) {
    button.disabled = false;
    toast(er.message);
    return false;
  }
}
/* the video of a card or a row: a search result on the Add page, a suggestion or another profile's song on the home page */
function shownVideo(button, index) {
  if (button.closest('#yres')) return $('#yres').results[+index];
  return button.closest('#others') ? othersSongs[+index] : discovery(index);
}
const discovery = index => ((discoveries || {}).results || [])[+index];
function shuffleAll(button) {
  const list = button.hasAttribute('data-all') ? tracks : listedTracks;
  shuffle = true;
  playList(list, list[Math.floor(Math.random() * list.length)].id);
}
function openTrackMenu(button, e) {
  e.stopPropagation();
  const list = button.closest('.list');
  button.classList.add('open');
  openMenu(button.dataset.more, button.getBoundingClientRect(), { pl: list && list.dataset.pl });
}
function editHistory(remove) {
  listening.hist = remove ? searchHistory().filter(q => q !== remove) : [];
  saveListening();
  rerender();
}
/* elsewhere than in the home-screen app, the browser follows the link itself */
function openLink(link, e) {
  if (!IS_HOME_SCREEN_APP || e.defaultPrevented) return;
  e.preventDefault();
  openPage(link.getAttribute('href'));
}
const findPlaylist = id => playlists.find(playlist => playlist.id === id);
/* What a tap does, by the attribute of the element tapped or of one of its parents. The first match wins, so the
   buttons inside a row come before the row itself. */
const TAP_ACTIONS = [
  ['[data-back]', b => closePage(b.dataset.back)],
  [
    '[data-discr]',
    b => {
      b.disabled = true;
      b.textContent = 'Searching…';
      loadDiscoveries(true);
    },
  ],
  [
    '[data-noinst]',
    b => {
      store.set('bm_noinst', true);
      b.closest('.inst').remove();
    },
  ],
  ['[data-hist]', b => setSearch(b.dataset.hist)],
  ['[data-histdel]', b => editHistory(b.dataset.histdel)],
  ['[data-histclear]', () => editHistory(null)],
  [
    '[data-fav]',
    (b, e) => {
      e.stopPropagation();
      toggleFav(b.dataset.fav);
    },
  ],
  ['[data-more]', openTrackMenu],
  ['[data-acswitch]', switchProfile],
  ['[data-acedit]', editProfile],
  ['[data-newpl]', () => editPlaylist(null)],
  ['[data-editpl]', b => findPlaylist(b.dataset.editpl) && editPlaylist(findPlaylist(b.dataset.editpl))],
  ['[data-delpl]', b => findPlaylist(b.dataset.delpl) && confirmDeletePlaylist(findPlaylist(b.dataset.delpl))],
  [
    '[data-artimg]',
    b => {
      photoArtist = b.dataset.artimg;
      $('#artfile').value = '';
      $('#artfile').click();
    },
  ],
  ['[data-artref]', refreshArtistPhoto],
  ['[data-perr]', clearPageErrors],
  ['[data-artdel]', removeArtistPhoto],
  [
    '[data-playid]',
    b => {
      const t = byId.get(b.dataset.playid),
        list = homeLists[b.dataset.ctx];
      playList(list && list.length ? list : tracks.slice().reverse(), t && t.id);
    },
  ],
  ['[data-playall]', () => playList(listedTracks)],
  ['[data-shufall]', shuffleAll],
  ['.row', b => byId.get(b.dataset.id) && playList(listedTracks, b.dataset.id)],
  ['[data-dpv]', b => togglePreview(b, shownVideo(b, b.dataset.dpv))],
  ['[data-dyt]', b => watchOnYoutube(shownVideo(b, b.dataset.dyt))],
  ['[data-dadd]', b => addSong(b, shownVideo(b, b.dataset.dadd))],
  ['[data-addy]', async b => (await addSong(b, shownVideo(b, b.dataset.addy), icons.check)) && pollJobs()],
  ['[data-addlink]', () => addLink(youtubeLink($('#ysq').value))],
  ['a[href^="#"]', openLink],
];
document.addEventListener('click', e => {
  const on = selector => e.target.closest(selector);
  if (location.hash.startsWith('#search/') && on('#view .row,#view .card'))
    addToHistory(decodeURIComponent(location.hash.slice(8)));
  if (on('[data-grip]')) return;
  const match = TAP_ACTIONS.find(([selector]) => on(selector));
  if (match) match[1](on(match[0]), e);
});
document.addEventListener('keydown', e => {
  const tg = e.target.tagName;
  if (e.key === 'Escape' && openMenuEl) {
    closeMenu();
    return;
  }
  if (e.key === 'Enter' && e.target.classList && e.target.classList.contains('row')) {
    e.target.click();
    return;
  }
  if ((tg === 'INPUT' && e.target.type !== 'range') || tg === 'TEXTAREA') return;
  if (e.key === ' ' && tg !== 'BUTTON') {
    e.preventDefault();
    togglePlay();
  } else if (e.key === 'ArrowRight' && e.shiftKey) next(false);
  else if (e.key === 'ArrowLeft' && e.shiftKey) prev();
  else if (e.key === 'ArrowRight' && tg !== 'INPUT') {
    audio.currentTime += 5;
  } else if (e.key === 'ArrowLeft' && tg !== 'INPUT') {
    audio.currentTime -= 5;
  } else if (e.key === 'Escape') setNowPlaying(false);
});
/* long press opens the track menu: iOS never fires contextmenu, Android does */
(() => {
  let t = 0,
    x = 0,
    y = 0,
    held = false;
  const stop = () => {
      clearTimeout(t);
      t = 0;
    },
    root = $('#view');
  root.addEventListener(
    'touchstart',
    e => {
      stop();
      held = false;
      const c = e.target.closest('.row,.card.trk');
      if (!c || e.touches.length !== 1 || e.target.closest('[data-grip],.fav,.more')) return;
      x = e.touches[0].clientX;
      y = e.touches[0].clientY;
      t = setTimeout(() => {
        t = 0;
        held = true;
        if (openMenuEl) return;
        haptic('hard');
        const l = c.closest('.list');
        openMenu(c.dataset.id || c.dataset.playid, { left: x, right: x, top: y, bottom: y }, { pl: l && l.dataset.pl });
      }, 450);
    },
    { passive: true },
  );
  root.addEventListener(
    'touchmove',
    e => {
      if (t && Math.hypot(e.touches[0].clientX - x, e.touches[0].clientY - y) > 9) stop();
    },
    { passive: true },
  );
  root.addEventListener('touchend', e => {
    stop();
    if (held) {
      held = false;
      e.preventDefault();
    }
  });
  root.addEventListener('touchcancel', () => {
    stop();
    held = false;
  });
})();
(() => {
  const root = $('#view'),
    EDGE = 28,
    GO = 76;
  let g = null;
  /* the first pixels from the left edge belong to the back swipe */
  root.addEventListener(
    'touchstart',
    e => {
      if (g) {
        finish(false);
      }
      const row = e.target.closest('.row');
      if (!row || e.touches.length !== 1 || e.touches[0].clientX < EDGE || e.target.closest('[data-grip]')) return;
      g = { row, x: e.touches[0].clientX, y: e.touches[0].clientY, on: false, dx: 0, go: false, t: Date.now() };
    },
    { passive: true },
  );
  root.addEventListener(
    'touchmove',
    e => {
      if (!g) return;
      const dx = e.touches[0].clientX - g.x,
        dy = e.touches[0].clientY - g.y;
      if (!g.on) {
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
        if (openMenuEl || e.touches.length !== 1 || Math.abs(dx) < Math.abs(dy) * 1.4) {
          g = null;
          return;
        }
        g.on = true;
        g.x += dx > 0 ? 10 : -10;
        g.bg = document.createElement('div');
        g.row.parentNode.appendChild(g.bg);
        g.row.classList.add('swp');
      }
      e.preventDefault();
      const d = e.touches[0].clientX - g.x,
        a = Math.abs(d),
        dir = d < 0 ? 'l' : 'r';
      g.dx = Math.sign(d) * (a < 110 ? a : 110 + (a - 110) * 0.3);
      if (g.dir !== dir) {
        g.dir = dir;
        g.go = false;
        const fav = favs.has(g.row.dataset.id);
        g.bg.className = 'swb ' + dir;
        g.bg.innerHTML =
          dir === 'r'
            ? icons.next + '<span>Play next</span>'
            : `<span>${fav ? 'Remove' : 'Favourite'}</span>` + icons.heart;
      }
      const go = a >= GO;
      if (go !== g.go) {
        g.go = go;
        g.bg.classList.toggle('go', go);
        if (go) haptic();
      }
      const r = g.row,
        w = Math.abs(g.dx);
      r.style.transform = `translateX(${g.dx}px)`;
      g.bg.style.cssText = `top:${r.offsetTop + 3}px;height:${r.offsetHeight - 6}px;width:${Math.max(0, w - 4)}px;${dir === 'r' ? 'left' : 'right'}:0`;
      g.bg.style.padding = w < 44 ? '0' : '';
    },
    { passive: false },
  );
  function finish(ok) {
    const s = g;
    g = null;
    if (!s || !s.on) return;
    s.row.classList.remove('swp');
    s.row.style.transform = '';
    s.bg.classList.add('end');
    setTimeout(() => s.bg.remove(), 280);
    const t = byId.get(s.row.dataset.id);
    if (!ok || !s.go || !t) return;
    if (s.dir === 'r') playNext(t);
    /* let the row slide back first: on the Favourites page it then disappears */
    else
      setTimeout(() => {
        toggleFav(t.id);
        toast(favs.has(t.id) ? 'Added to favourites' : 'Removed from favourites');
      }, 200);
  }
  root.addEventListener('touchend', e => {
    if (g && g.on) e.preventDefault();
    finish(true);
  });
  root.addEventListener('touchcancel', () => finish(false));
})();
/* Swipe right to go back: from the left edge, or from anywhere that does not already use a sideways swipe.
   The page follows the finger, then the back button does the rest, so both play the same animation. */
(() => {
  const root = $('#main'),
    EDGE = 28,
    GO = 80;
  let g = null;
  const sideways = e => {
    if (e.closest('.row,[data-grip],input,textarea')) return true;
    for (let n = e; n && n !== root; n = n.parentElement)
      if (n.scrollWidth > n.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(n).overflowX)) return true;
    return false;
  };
  /* A page opened from a cover is swiped away by zooming, as it came: it shrinks and follows the finger,
    then shrinks back into its card. Other pages slide sideways, over the page behind that follows a little slower. */
  const zoomable = () => CAN_ANIMATE && !!$('#view .dh>.cv');
  const KICK = 0.3,
    under = p => {
      if (underPage) underPage.style.setProperty('--shade', (0.45 * (1 - p)).toFixed(3));
    },
    kick = p => {
      if (underPage) underPage.style.transform = p < 1 ? `translateX(${(p - 1) * KICK * innerWidth}px)` : '';
    };
  const look = (on, zoom) => {
    if (!on) {
      unzoom();
      return;
    }
    const b = getComputedStyle($('#pgbg')),
      tint = +b.opacity > 0.5;
    root.style.backgroundColor = tint ? b.backgroundColor : 'var(--bg)';
    root.style.backgroundImage = tint ? b.backgroundImage : '';
    document.body.classList.add('zooming');
    if (!zoom) root.style.boxShadow = '-8px 0 32px rgba(0,0,0,.5)';
    const bk = $('#vback .mback');
    if (bk)
      showUnder(
        historyDepth > 0 && navStack.length > 1 ? '#' + navStack[navStack.length - 2] : '#' + bk.dataset.back,
        lastHash,
      );
  };
  const rest = () => {
    const from = root.style.transform,
      r = root.style.borderRadius || '0px';
    root.style.transform = '';
    root.style.opacity = '';
    if (!from || matchMedia('(prefers-reduced-motion:reduce)').matches) {
      look(false);
      return;
    }
    root.style.borderRadius = '0px';
    document.body.classList.remove('zooming');
    if (underPage) {
      underPage.classList.add('go');
      under(0);
      if (underPage.style.transform) kick(0);
    }
    root
      .animate(
        [
          { transform: from, borderRadius: r },
          { transform: 'none', borderRadius: '0px' },
        ],
        { duration: r === '0px' ? 240 : 380, easing: 'cubic-bezier(.32,.72,0,1)' },
      )
      .finished.then(
        () => {
          if (!root.style.transform) look(false);
        },
        () => {},
      );
  };
  /* A page zoomed away shrinks into its card on the page behind and fades, while its cover lands on the card's.
     The page behind is the copy kept when the page was opened: the card waiting there is hidden (ugone). */
  const shrinkIntoCard = () => {
    const cover = $('#view .dh>.cv'),
      card = $('.ugone .cv', underPage),
      from = coverPose(cover),
      to = card && inView(card) ? coverPose(card) : null,
      C = from.box,
      T = to ? to.box : { left: C.left + C.width * 0.2, top: C.top + C.width * 0.2, width: C.width * 0.6 },
      k = T.width / C.width,
      now = root.style.transform;
    /* the shrink is worked out on the screen, then written before the zoom the finger left (about the page's centre) */
    root.style.transform = '';
    const R = root.getBoundingClientRect(),
      cx = R.left + R.width / 2,
      cy = R.top + R.height / 2;
    root.style.transform = `translate(${T.left - k * C.left + (k - 1) * cx}px,${T.top - k * C.top + (k - 1) * cy}px) scale(${k}) ${now}`;
    root.style.opacity = '0';
    root.animate(
      [
        { transform: now, opacity: 1 },
        { opacity: 0.12, offset: 0.55 },
        { transform: root.style.transform, opacity: 0 },
      ],
      FLIGHT,
    );
    if (underPage) {
      underPage.classList.add('go');
      under(1);
    }
    return flyCover(from, to);
  };
  const drop = () => {
    const on = g && g.mode === 'x';
    g = null;
    if (on) rest();
  };
  root.addEventListener(
    'touchstart',
    e => {
      drop();
      const t = e.touches[0],
        edge = t.clientX < EDGE;
      if (e.touches.length !== 1 || openMenuEl || !$('#vback .mback') || (!edge && sideways(e.target))) return;
      /* Only refusing the touch keeps iOS from starting its own back swipe. Taps and scrolling are then handled below. */
      const own = IS_IOS && edge && e.cancelable && !e.target.closest('input,textarea');
      if (own) e.preventDefault();
      g = { x: t.clientX, y: t.clientY, top: root.scrollTop, t: Date.now(), mode: '', dx: 0, own, armed: false };
    },
    { passive: false },
  );
  root.addEventListener(
    'touchmove',
    e => {
      if (!g) return;
      if (e.touches.length !== 1) {
        drop();
        return;
      }
      const dx = e.touches[0].clientX - g.x,
        dy = e.touches[0].clientY - g.y;
      if (!g.mode) {
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
        g.mode = !openMenuEl && dx > 0 && dx > Math.abs(dy) * 1.2 ? 'x' : 'y';
        if (g.mode === 'y' && !g.own) {
          g = null;
          return;
        }
        if (g.mode === 'x') {
          g.x += 10;
          g.zoom = zoomable();
          look(true, g.zoom);
          if (underPage) underPage.classList.remove('go');
        }
      }
      if (g.mode === 'y') {
        root.scrollTo({ top: g.top - dy, behavior: 'instant' });
        return;
      }
      e.preventDefault();
      g.dx = Math.max(0, e.touches[0].clientX - g.x);
      if (g.zoom) {
        const p = Math.min(1, g.dx / innerWidth);
        root.style.transform = `translate(${g.dx * 0.5}px,${dy * 0.4}px) scale(${1 - 0.3 * p})`;
        root.style.borderRadius = Math.min(40, g.dx * 0.5) + 'px';
        under(p);
      } else {
        const p = Math.min(1, g.dx / innerWidth);
        root.style.transform = `translateX(${g.dx}px)`;
        under(p);
        kick(p);
      }
      const a = g.dx > GO;
      if (a !== g.armed) {
        g.armed = a;
        if (a) haptic('soft');
      }
    },
    { passive: false },
  );
  root.addEventListener('touchend', e => {
    if (!g) return;
    const { mode, dx, own, t, zoom } = g;
    g = null;
    if (!mode) {
      if (own && !e.defaultPrevented) e.target.click();
      return;
    }
    if (mode !== 'x') return;
    e.preventDefault();
    const b = $('#vback .mback');
    if (!b || !(dx > GO || (dx > 24 && dx / (Date.now() - t) > 0.4))) {
      rest();
      return;
    }
    /* a sliding page leaves the screen before the page behind takes its place */
    const go = () => {
      swiped = true;
      b.click();
    };
    if (zoom && underPage && CAN_ANIMATE) shrinkIntoCard().then(go, go);
    else if (!zoom && underPage && CAN_ANIMATE) {
      const from = root.style.transform,
        d = Math.round(Math.max(160, Math.min(320, (innerWidth - dx) * 0.9)));
      root.style.transform = `translateX(${innerWidth}px)`;
      underPage.style.transitionDuration = d + 'ms';
      underPage.classList.add('go');
      under(1);
      kick(1);
      root
        .animate([{ transform: from }, { transform: root.style.transform }], {
          duration: d,
          easing: 'cubic-bezier(.32,.72,0,1)',
        })
        .finished.then(go, go);
    } else go();
    /* the history did not move: put the page back */
    setTimeout(() => {
      if (swiped) {
        swiped = false;
        rest();
      }
    }, 900);
  });
  root.addEventListener('touchcancel', drop);
})();
/* tapping the current tab scrolls back to the top */
$('#tabbar').addEventListener('click', e => {
  const a = e.target.closest('a');
  if (a && a.dataset.r !== 'search' && document.body.classList.contains('dock-min')) {
    e.preventDefault();
    dockScroll = $('#main').scrollTop;
    dockMin(false);
    return;
  }
  /* iOS only opens the keyboard from the tap itself, so the field must be visible before the page changes */
  if (a && a.dataset.r === 'search') {
    e.preventDefault();
    document.body.dataset.v = 'search';
    $('#main').scrollTop = 0;
    if (location.hash !== '#search') goRoot('#search');
    $('#q2').focus();
    return;
  }
  if (a && a.getAttribute('href') === (location.hash || '#home')) {
    e.preventDefault();
    $('#main').scrollTo({ top: 0, behavior: 'smooth' });
  } else if (a) {
    e.preventDefault();
    goRoot(a.getAttribute('href'));
  }
});
document.addEventListener('contextmenu', e => {
  const r = e.target.closest('.row');
  if (!r) return;
  e.preventDefault();
  if (openMenuEl) return;
  const l = r.closest('.list');
  openMenu(
    r.dataset.id,
    { left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY },
    { pl: l && l.dataset.pl },
  );
});
const onSearch = e => {
  const v = e.target.value.trim();
  $('#q').value = $('#q2').value = e.target.value;
  goSearch(v ? '#search/' + encodeURIComponent(v) : '#search');
};
$('#q').addEventListener('input', onSearch);
$('#q2').addEventListener('input', onSearch);
['#q', '#q2'].forEach(sel => {
  const el = $(sel);
  el.addEventListener('focus', () => {
    if (!el.value.trim() && pendingRoot === null && !location.hash.startsWith('#search')) openPage('#search');
  });
  el.addEventListener('change', () => addToHistory(el.value));
  el.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      addToHistory(el.value);
      el.blur();
    }
  });
});
