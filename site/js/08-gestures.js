/* Taps, long presses, swipes on rows and pages, the tab bar and search. */
document.addEventListener('click', async e => {
  const g = s => e.target.closest(s);
  let x;
  if (location.hash.startsWith('#search/') && g('#view .row,#view .card'))
    addToHistory(decodeURIComponent(location.hash.slice(8)));
  if (g('[data-grip]')) return;
  if ((x = g('[data-back]'))) {
    if (historyDepth > 0) history.back();
    else goRoot('#' + x.dataset.back);
    return;
  }
  if ((x = g('[data-discr]'))) {
    x.disabled = true;
    x.textContent = 'Searching…';
    loadDiscoveries(true);
    return;
  }
  if ((x = g('[data-noinst]'))) {
    store.set('bm_noinst', true);
    x.closest('.inst').remove();
    return;
  }
  if ((x = g('[data-hist]'))) {
    setSearch(x.dataset.hist);
    return;
  }
  if ((x = g('[data-histdel]'))) {
    listening.hist = searchHistory().filter(q => q !== x.dataset.histdel);
    saveListening();
    rerender();
    return;
  }
  if (g('[data-histclear]')) {
    listening.hist = [];
    saveListening();
    rerender();
    return;
  }
  if ((x = g('[data-fav]'))) {
    e.stopPropagation();
    toggleFav(x.dataset.fav);
    return;
  }
  if ((x = g('[data-more]'))) {
    e.stopPropagation();
    const l = x.closest('.list');
    x.classList.add('open');
    openMenu(x.dataset.more, x.getBoundingClientRect(), { pl: l && l.dataset.pl });
    return;
  }
  if (g('[data-acswitch]')) {
    switchProfile();
    return;
  }
  if (g('[data-acedit]')) {
    const p = profiles.find(q => q.id === profile.id) || profile,
      r = await profileModal(p);
    if (!r) return;
    if (r.deleted) {
      location.reload();
      return;
    }
    await loadProfiles();
    profile = Object.assign({}, profile, r);
    store.set('bm_me', { id: profile.id, name: profile.name, color: profile.color });
    renderMe();
    rerender();
    toast('Profile saved');
    return;
  }
  if ((x = g('[data-newpl]'))) {
    editPlaylist(null);
    return;
  }
  if ((x = g('[data-editpl]'))) {
    const p = playlists.find(q => q.id === x.dataset.editpl);
    if (p) editPlaylist(p);
    return;
  }
  if ((x = g('[data-delpl]'))) {
    const p = playlists.find(q => q.id === x.dataset.delpl);
    if (p) confirmDeletePlaylist(p);
    return;
  }
  if ((x = g('[data-artimg]'))) {
    photoArtist = x.dataset.artimg;
    $('#artfile').value = '';
    $('#artfile').click();
    return;
  }
  if ((x = g('[data-artref]'))) {
    const n = x.dataset.artref;
    x.disabled = true;
    toast('Looking for a photo of ' + n + '…');
    try {
      const r = await api('artist-photo-refresh?name=' + encodeURIComponent(n), { method: 'POST' });
      toast('Photo updated (' + r.source + ')');
      await loadLibrary();
      rerender();
    } catch (er) {
      toast(er.message);
      x.disabled = false;
    }
    return;
  }
  if (g('[data-perr]')) {
    try {
      await api('page-error', { method: 'DELETE' });
      loadHealth();
    } catch (er) {
      toast(er.message);
    }
    return;
  }
  if ((x = g('[data-artdel]'))) {
    try {
      await api('artist-image?name=' + encodeURIComponent(x.dataset.artdel), { method: 'DELETE' });
      toast('Photo removed');
      await loadLibrary();
      rerender();
    } catch (er) {
      toast(er.message);
    }
    return;
  }
  if ((x = g('[data-playid]'))) {
    const t = byId.get(x.dataset.playid),
      c = homeLists[x.dataset.ctx];
    playList(c && c.length ? c : tracks.slice().reverse(), t && t.id);
    return;
  }
  if ((x = g('[data-playall]'))) {
    playList(listedTracks);
    return;
  }
  if ((x = g('[data-shufall]'))) {
    const tr = x.hasAttribute('data-all') ? tracks : listedTracks;
    shuffle = true;
    playList(tr, tr[Math.floor(Math.random() * tr.length)].id);
    return;
  }
  if ((x = g('.row'))) {
    const t = byId.get(x.dataset.id);
    if (t) playList(listedTracks, t.id);
    return;
  }
  if ((x = g('[data-dpv]'))) {
    const t = ((discoveries || {}).results || [])[+x.dataset.dpv];
    if (t) window.open(t.url, '_blank', 'noopener');
    return;
  }
  if ((x = g('[data-dadd]'))) {
    const t = ((discoveries || {}).results || [])[+x.dataset.dadd];
    if (!t) return;
    x.disabled = true;
    try {
      await api('add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: 'youtube', url: t.url }),
      });
      x.textContent = 'Queued';
      toast('Download started: ' + t.title);
    } catch (er) {
      x.disabled = false;
      toast(er.message);
    }
    return;
  }
  if ((x = g('[data-addy]'))) {
    const r = $('#yres').results[+x.dataset.addy];
    x.disabled = true;
    try {
      await api('add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: 'youtube', url: r.url }),
      });
      toast('Download started: ' + r.title);
      x.textContent = 'Queued';
      pollJobs();
    } catch (er) {
      toast(er.message);
      x.disabled = false;
    }
    return;
  }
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
    then route() sends it back into its card. Other pages slide sideways, over the page behind that follows a little slower. */
  const zoomable = () => CAN_TRANSITION && !!$('#view .dh>.cv');
  const KICK = 0.3,
    under = p => {
      if (underPage) underPage.style.setProperty('--dim', (0.45 * (1 - p)).toFixed(3));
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
    zoomStart = 0;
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
        g.s = 1 - 0.3 * p;
        root.style.transform = `translate(${g.dx * 0.5}px,${dy * 0.4}px) scale(${g.s})`;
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
    const { mode, dx, own, t, zoom, s } = g;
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
      zoomStart = zoom ? s : 0;
      b.click();
    };
    if (!zoom && underPage && !matchMedia('(prefers-reduced-motion:reduce)').matches) {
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
    if (!el.value.trim() && pendingRoot === null && !location.hash.startsWith('#search')) location.hash = '#search';
  });
  el.addEventListener('change', () => addToHistory(el.value));
  el.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      addToHistory(el.value);
      el.blur();
    }
  });
});
