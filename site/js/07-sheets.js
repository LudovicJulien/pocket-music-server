/* Bottom sheets, menus, dialogs, editors and photo uploads. */
/* bottom sheets slide out, and can be pulled down to close */
function closeSheet(w) {
  if (!PHONE.matches && !w.matches('.ctx')) {
    w.remove();
    return;
  }
  w.classList.add('out');
  w.querySelectorAll('[id]').forEach(e => e.removeAttribute('id'));
  setTimeout(() => w.remove(), 240);
}
function pullable(w) {
  const b = $('.menu,.mdl-box', w),
    bg = $('.menu-bg,.mdl-bg', w);
  let g = null;
  b.addEventListener(
    'touchstart',
    e => {
      g = null;
      if (
        !PHONE.matches ||
        e.touches.length !== 1 ||
        b.scrollTop > 0 ||
        e.target.closest('input:not([type=radio]),textarea')
      )
        return;
      for (let n = e.target; n !== b; n = n.parentElement) if (n.scrollTop > 0) return;
      g = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now(), on: false, d: 0 };
    },
    { passive: true },
  );
  b.addEventListener(
    'touchmove',
    e => {
      if (!g) return;
      const dx = e.touches[0].clientX - g.x,
        dy = e.touches[0].clientY - g.y;
      if (!g.on) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        if (dy <= Math.abs(dx)) {
          g = null;
          return;
        }
        g.on = true;
        b.classList.add('pull');
      }
      e.preventDefault();
      g.d = Math.max(0, dy);
      b.style.transform = `translateY(${g.d}px)`;
    },
    { passive: false },
  );
  const end = () => {
    if (!g) return;
    const { on, d, t } = g;
    g = null;
    if (!on) return;
    b.classList.remove('pull');
    void b.offsetHeight;
    if (d > 90 || (d > 30 && d / (Date.now() - t) > 0.5)) bg.click();
    else b.style.transform = '';
  };
  b.addEventListener('touchend', end);
  b.addEventListener('touchcancel', end);
}
function closeMenu() {
  if (openMenuEl) {
    closeSheet(openMenuEl);
    openMenuEl = null;
  }
  $$('.more.open').forEach(b => b.classList.remove('open'));
}
function openMenu(tid, rect, ctx) {
  const track = byId.get(tid);
  if (!track) return;
  closeMenu();
  ctx = ctx || {};
  /* the most used actions sit in a row at the top; the menu of the playing title only has the two links */
  const nav = [
      ['artist', 'Artist', icons.user],
      ['album', 'Album', icons.disc],
    ],
    from = currentTrack() ? queueFrom() : '';
  const top = ctx.nav ? [] : [['fav', 'Favourite', icons.heart, favs.has(track.id) ? 'on' : ''], ...nav];
  const it = ctx.nav
    ? [
        ['album', 'Go to album', icons.disc],
        ['artist', 'Go to artist', icons.user],
      ]
    : [
        ['pl', 'Add to a playlist…', icons.list],
        ['next', 'Play next', icons.pnext],
        ['last', 'Play last', icons.plast, '', from && 'After ' + from],
        songOfflineItem(track),
      ];
  if (ctx.pl) it.push(['unpl', 'Remove from this playlist', icons.minus]);
  if (!ctx.nav && track.url) it.push(['src', 'Open on YouTube', icons.ext]);
  if (!ctx.nav) it.push(['edit', 'Edit info…', icons.edit], ['sep'], ['del', 'Delete song…', icons.trash, 'danger']);
  const btn = x =>
    x[0] === 'sep'
      ? '<div class="sep" role="separator"></div>'
      : `<button type="button" ${x[0] === 'fav' ? `role="menuitemcheckbox" aria-checked="${favs.has(track.id)}"` : 'role="menuitem"'} class="${x[3] || ''}" data-mi="${x[0]}">${x[2]}<span>${x[1]}${x[4] ? `<small>${escapeHtml(x[4])}</small>` : ''}</span></button>`;
  const w = document.createElement('div');
  w.className = 'menuw ctx';
  w.innerHTML = `<div class="menu-bg"></div><div class="menu" role="menu" aria-label="Options for ${escapeHtml(track.title)}">${top.length ? `<div class="mtop" role="none">${top.map(btn).join('')}</div>` : ''}${it.map(btn).join('')}</div>`;
  document.body.appendChild(w);
  openMenuEl = w;
  const m = $('.menu', w);
  /* under the button when there is room, else above it, else as low as it fits; it grows from the button */
  const vw = innerWidth,
    vh = innerHeight,
    mw = m.offsetWidth,
    mh = m.offsetHeight,
    cx = (rect.left + rect.right) / 2,
    x = Math.max(12, Math.min(ctx.nav ? rect.left : rect.right - mw, vw - mw - 12));
  let y = rect.bottom + 6;
  if (y + mh > vh - 20) y = rect.top - mh - 6 >= 60 ? rect.top - mh - 6 : vh - mh - 20;
  m.style.left = x + 'px';
  m.style.top = `max(calc(var(--sat) + 8px),${y}px)`;
  m.style.transformOrigin = `${Math.max(0, Math.min(mw, cx - x))}px ${Math.max(0, Math.min(mh, (rect.top + rect.bottom) / 2 - m.offsetTop))}px`;
  $('.menu-bg', w).onclick = closeMenu;
  m.addEventListener('click', e => {
    const b = e.target.closest('[data-mi]');
    if (!b) return;
    const a = b.dataset.mi;
    closeMenu();
    menuAction(a, track, ctx);
  });
  m.addEventListener('keydown', e => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const bs = $$('button', m),
      k = bs.indexOf(document.activeElement);
    bs[(k + (e.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length].focus();
  });
  const f = IS_TOUCH ? m : $('button', m);
  m.tabIndex = -1;
  f && f.focus({ preventScroll: true });
}
function openChoice(title, items, rect, pick) {
  closeMenu();
  const w = document.createElement('div');
  w.className = 'menuw';
  w.innerHTML = `<div class="menu-bg"></div><div class="menu" role="menu" aria-label="${escapeHtml(title)}"><div class="mh"><div><div class="t">${escapeHtml(title)}</div></div></div>${items.map(x => `<button type="button" role="menuitemradio" aria-checked="${!!x.on}" data-ci="${escapeHtml(x.id)}">${x.on ? icons.check : '<span class="ph"></span>'}<span>${escapeHtml(x.label)}</span></button>`).join('')}</div>`;
  document.body.appendChild(w);
  openMenuEl = w;
  pullable(w);
  const m = $('.menu', w);
  if (!PHONE.matches) {
    const vw = innerWidth,
      vh = innerHeight,
      mw = m.offsetWidth,
      mh = m.offsetHeight;
    let x = rect.right - mw,
      y = rect.bottom + 6;
    if (x < 8) x = 8;
    if (x + mw > vw - 8) x = vw - mw - 8;
    if (y + mh > vh - 8) y = Math.max(8, rect.top - mh - 6);
    m.style.left = x + 'px';
    m.style.top = y + 'px';
  }
  $('.menu-bg', w).onclick = closeMenu;
  m.addEventListener('click', e => {
    const b = e.target.closest('[data-ci]');
    if (!b) return;
    closeMenu();
    pick(b.dataset.ci);
  });
  m.addEventListener('keydown', e => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const bs = $$('button', m),
      k = bs.indexOf(document.activeElement);
    bs[(k + (e.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length].focus();
  });
  const f = IS_TOUCH ? m : $('[aria-checked=true]', m) || $('button', m);
  m.tabIndex = -1;
  f && f.focus({ preventScroll: true });
}
function crossfadeMenu(btn) {
  openChoice(
    'Crossfade',
    [0, 2, 4, 6, 8, 12].map(n => ({ id: String(n), label: n ? n + ' seconds' : 'Off', on: crossfadeSeconds === n })),
    btn.getBoundingClientRect(),
    id => {
      crossfadeSeconds = +id;
      store.set('xf', crossfadeSeconds);
      cancelCrossfade();
      showCrossfade();
      toast(crossfadeSeconds ? 'Crossfade: ' + crossfadeSeconds + ' s' : 'Crossfade off');
    },
  );
}
function showCrossfade() {
  ['#xfbtn', '#np-xf'].forEach(s => {
    const b = $(s);
    b.classList.toggle('on', crossfadeSeconds > 0);
    b.title = crossfadeSeconds ? 'Crossfade: ' + crossfadeSeconds + ' s' : 'Crossfade: off';
  });
}
async function menuAction(a, track, ctx) {
  if (a === 'pl') return pickPlaylist(track);
  if (a === 'next') return playNext(track);
  if (a === 'last') return playLast(track);
  if (a === 'dl') return toggleSongOffline(track);
  if (a === 'fav') return toggleFav(track.id);
  if (a === 'src') {
    window.open(track.url, '_blank', 'noopener');
    return;
  }
  if (a === 'artist') {
    setNowPlaying(false);
    openPage('#artist/' + encodeURIComponent(track.artist || 'Unknown artist'));
    return;
  }
  if (a === 'album') {
    setNowPlaying(false);
    openPage('#album/' + encodeURIComponent(albumKey(track)));
    return;
  }
  if (a === 'unpl')
    return adminDo(async () => {
      await api(ofProfile('playlists'), {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ action: 'remove', id: ctx.pl, track: track.id }),
      });
      await loadLibrary();
      rerender();
      toast('Removed from the playlist');
    });
  if (a === 'edit') return editTrack(track);
  if (a === 'del') return confirmDelete(track);
}

async function movePlaylistTrack(pid, from, to) {
  const p = playlists.find(x => x.id === pid);
  if (!p) return;
  const ids = playlistTracks(p).map(t => t.id),
    [m] = ids.splice(from, 1);
  ids.splice(to, 0, m);
  /* a playlist shared with other profiles may hold songs that are not in this library: they keep their place */
  const shown = new Set(ids);
  p.tracks = p.tracks.map(id => (shown.has(id) ? ids.shift() : id));
  rerender();
  await adminDo(async () => {
    await api(ofProfile('playlists'), {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ action: 'reorder', id: pid, tracks: p.tracks }),
    });
  });
  await loadLibrary();
  rerender();
}

function editTrack(track) {
  const form = { cover: '', aid: 0, aname: '' };
  const opts = (id, vals) =>
    `<datalist id="${id}">${[...new Set(vals.filter(Boolean))]
      .sort((a, b) => a.localeCompare(b))
      .map(v => `<option value="${escapeHtml(v)}">`)
      .join('')}</datalist>`;
  openModal({
    title: 'Edit info',
    html: `<p class="mdl-sub">Songs with the same artist and the same album name are grouped into one album.</p>
  <label for="et-title">Title</label><input id="et-title" type="text" maxlength="200" value="${escapeHtml(track.title)}" autocomplete="off">
  <label for="et-artist" style="margin-top:12px">Artist</label><input id="et-artist" type="text" maxlength="120" value="${escapeHtml(track.artist)}" list="et-arts" autocomplete="off">${opts(
    'et-arts',
    tracks.map(x => x.artist),
  )}
  <label for="et-album" style="margin-top:12px">Album</label><input id="et-album" type="text" maxlength="200" value="${escapeHtml(track.album || '')}" list="et-albs" placeholder="Leave empty to list it as its own album" autocomplete="off">${opts(
    'et-albs',
    tracks.map(x => x.album),
  )}
  <div style="display:flex;align-items:center;gap:12px;margin-top:14px"><button type="button" class="btn" id="et-dz">${icons.search}Search Deezer</button><span class="note" id="et-dzs" style="margin:0"></span></div>
  <label id="et-cvw" style="display:none;align-items:center;gap:10px;margin-top:12px"><input type="checkbox" id="et-cv" checked><img id="et-cvi" alt="" width="48" height="48" style="border-radius:6px"><span>Use the Deezer cover</span></label>`,
    actions: [
      { label: 'Cancel', cancel: true },
      { label: 'Save', cls: 'pri', primary: true },
    ],
    setup: box => {
      const b = $('#et-dz', box),
        msg = $('#et-dzs', box);
      b.onclick = () =>
        adminDo(async () => {
          b.disabled = true;
          msg.textContent = 'Searching…';
          try {
            const q = new URLSearchParams({
              id: track.id,
              artist: $('#et-artist', box).value.trim(),
              title: $('#et-title', box).value.trim(),
            });
            const r = await api('lookup?' + q);
            $('#et-artist', box).value = r.artist;
            $('#et-album', box).value = r.album;
            $('#et-title', box).value = r.title;
            msg.textContent = 'Found: ' + r.album;
            form.cover = r.cover_url || '';
            form.aid = r.artist_id || 0;
            form.aname = r.artist;
            $('#et-cvw', box).style.display = form.cover ? 'flex' : 'none';
            if (form.cover) $('#et-cvi', box).src = form.cover;
          } catch (e) {
            msg.textContent = e.message;
          } finally {
            b.disabled = false;
          }
        });
    },
    submit: async box => {
      const body = {
        id: track.id,
        title: $('#et-title', box).value.trim(),
        artist: $('#et-artist', box).value.trim(),
        album: $('#et-album', box).value.trim(),
      };
      if (!body.title || !body.artist) throw new Error('Title and artist can’t be empty.');
      if (form.cover && $('#et-cv', box).checked) body.cover_url = form.cover;
      if (form.aid && body.artist === form.aname) body.artist_id = form.aid;
      return (await api('track', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) })).track;
    },
  }).then(async r => {
    if (!r || !r.id) return;
    await loadLibrary();
    refreshOrClose();
    toast('Info saved');
  });
}

async function confirmDelete(track) {
  const shared = Object.keys(track.owners || {}).some(pid => pid !== profile.id),
    after = shared
      ? 'Other profiles have it too: it stays on the board for them.'
      : 'No other profile has it: it goes to the trash for 7 days, at the bottom of the Add page. It may go sooner if the board runs out of space.';
  const ok = await openModal({
    danger: true,
    icon: icons.warn,
    title: 'Delete this song?',
    html: `<p>“<b>${escapeHtml(track.title)}</b>” by ${escapeHtml(track.artist)} will be removed from your library and your playlists.</p><p class="note">${after}</p>`,
    actions: [
      { label: 'Cancel', cancel: true, focus: true },
      { label: 'Delete', cls: 'red', primary: true },
    ],
    submit: () => api(ofProfile('track?id=' + encodeURIComponent(track.id)), { method: 'DELETE' }),
  });
  if (ok) {
    const fav = favs.has(track.id);
    removeFromQueue(track.id);
    toast('Song deleted. Tap to undo', () => undoDelete(track, ok.trash, fav));
    await loadLibrary();
    refreshOrClose();
  }
}
const restoreFromTrash = id => bringBack('trash', { action: 'restore', id });
/* the song is in the trash, or still on the board for the other profiles */
const undoDelete = (track, trashId, fav) =>
  trashId
    ? bringBack('trash', { action: 'restore', id: trashId }, fav)
    : bringBack('add', { source: 'library', id: track.id }, fav);
async function bringBack(path, request, fav) {
  try {
    const answer = await api(ofProfile(path), {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(request),
    });
    if (fav) {
      favs.add(answer.track.id);
      saveListening();
    }
    toast('“' + answer.track.title + '” is back');
    await loadLibrary();
    rerender();
  } catch (e) {
    toast(e.message);
  }
}
async function restoreProfile(id) {
  try {
    const { profile: restored } = await api('profiles', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ action: 'restore', id }),
    });
    toast(`${restored.name}’s profile is back. Tap to switch`, switchProfile);
    await Promise.all([loadProfiles(), loadLibrary()]);
  } catch (e) {
    toast(e.message);
  }
}
const trashRow = (title, about, daysLeft, restore) =>
  `<div class="sr tr"><div class="m"><div><b>${escapeHtml(title)}</b></div><div class="note" style="margin:0">${escapeHtml(about)} · ${daysLeft} day${daysLeft === 1 ? '' : 's'} left</div></div><button type="button" class="btn" ${restore}>Restore</button></div>`;
async function loadTrash() {
  const el = $('#trash');
  if (!el) return;
  let deleted;
  try {
    deleted = await api(ofProfile('trash'));
  } catch (e) {
    return;
  }
  const rows = [
    ...deleted.profiles.map(p => trashRow(p.name, 'Profile', p.days_left, `data-unprofile="${escapeHtml(p.id)}"`)),
    ...deleted.tracks.map(t => trashRow(t.title, t.artist, t.days_left, `data-untrash="${escapeHtml(t.id)}"`)),
  ];
  el.hidden = !rows.length;
  $('#trashl').innerHTML = rows.join('');
  $$('button', el).forEach(
    b =>
      (b.onclick = () => {
        b.disabled = true;
        const { unprofile, untrash } = b.dataset;
        (unprofile ? restoreProfile(unprofile) : restoreFromTrash(untrash)).then(loadTrash);
      }),
  );
}
async function confirmDeletePlaylist(p) {
  const ok = await openModal({
    danger: true,
    icon: icons.warn,
    title: 'Delete this playlist?',
    html: `<p>The playlist “<b>${escapeHtml(p.name)}</b>” will be deleted from your library. Its songs stay there.</p><p class="mdl-warn">This can’t be undone.</p>`,
    actions: [
      { label: 'Cancel', cancel: true, focus: true },
      { label: 'Delete playlist', cls: 'red', primary: true },
    ],
    submit: async box => {
      await api(ofProfile('playlists'), {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ action: 'delete', id: p.id }),
      });
      return true;
    },
  });
  if (ok) {
    toast('Playlist deleted');
    await loadLibrary();
    if (location.hash === '#playlists') rerender();
    else openPage('#playlists');
  }
}

function pickPlaylist(track) {
  openModal({
    title: 'Add to a playlist',
    html: `<p class="mdl-sub">${escapeHtml(track.title)} · ${escapeHtml(track.artist)}</p><div class="pick"><button type="button" class="pickrow" data-new><div class="cv sm plus"><span>${icons.plus}</span></div><span class="pn">New playlist…</span></button>${playlists.map(playlist => `<button type="button" class="pickrow" data-pid="${escapeHtml(playlist.id)}">${playlistCover(playlist, 'sm')}<span class="pn">${escapeHtml(playlist.name)}<small>${playlistTracks(playlist).length} song${playlistTracks(playlist).length === 1 ? '' : 's'}</small></span>${playlist.tracks.includes(track.id) ? `<span class="ck">${icons.check}</span>` : ''}</button>`).join('')}</div>`,
    actions: [{ label: 'Close', cancel: true }],
    setup: (box, close) =>
      box.addEventListener('click', e => {
        const b = e.target.closest('[data-pid],[data-new]');
        if (!b) return;
        close(null);
        if (b.hasAttribute('data-new')) {
          editPlaylist(null, track);
          return;
        }
        adminDo(async () => {
          const r = await api(ofProfile('playlists'), {
            method: 'POST',
            headers: JSON_HEADERS,
            body: JSON.stringify({ action: 'add', id: b.dataset.pid, track: track.id }),
          });
          await loadLibrary();
          toast(r.added ? `Added to “${r.playlist.name}”` : `Already in “${r.playlist.name}”`);
          if (/^#playlist\//.test(location.hash)) rerender();
        });
      }),
  });
}
function editPlaylist(playlist, thenAdd) {
  const form = { image: playlist ? playlist.image : PRESETS[0], file: null, url: '' };
  openModal({
    title: playlist ? 'Edit playlist' : 'New playlist',
    html: `<label for="plname">Name</label><input id="plname" type="text" maxlength="60" placeholder="My playlist" value="${escapeHtml(playlist ? playlist.name : '')}" autocomplete="off"${playlist ? '' : ' autofocus'}>
  <div class="lbl" style="margin-top:14px">Image</div>
  <div class="plimg"><div class="pprev" id="pprev"></div><div class="pside"><div class="presets" id="presets">${PRESETS.map((x, i) => `<button type="button" data-ps="${x}" aria-label="Image ${i + 1}"><img src="${x}" alt=""></button>`).join('')}</div><div class="upl"><button type="button" class="btn" id="plup">${icons.plus}From my device</button><input type="file" id="plfile" accept="image/*" hidden></div></div></div>`,
    actions: [
      { label: 'Cancel', cancel: true },
      { label: playlist ? 'Save' : 'Create', cls: 'pri', primary: true },
    ],
    setup: box => {
      const draw = () => {
        $('#pprev', box).innerHTML = playlistCover({
          name: $('#plname', box).value || '?',
          image: form.url || form.image,
          tracks: playlist ? playlist.tracks : [],
        });
        $$('[data-ps]', box).forEach(b => b.classList.toggle('on', !form.file && b.dataset.ps === form.image));
      };
      draw();
      $('#plname', box).addEventListener('input', () => {
        if (!form.url && !form.image) draw();
      });
      $('#presets', box).addEventListener('click', e => {
        const b = e.target.closest('[data-ps]');
        if (!b) return;
        form.image = b.dataset.ps;
        form.file = null;
        form.url = '';
        draw();
      });
      $('#plup', box).onclick = () => $('#plfile', box).click();
      $('#plfile', box).onchange = async e => {
        const f = e.target.files[0];
        if (!f) return;
        try {
          const b = await shrinkImage(f, 600, true);
          form.file = b;
          form.url = URL.createObjectURL(b);
          draw();
        } catch (er) {
          $('.mdl-err', box).textContent = er.message;
        }
      };
    },
    submit: async box => {
      const name = $('#plname', box).value.trim();
      if (!name) throw new Error('Give the playlist a name.');
      let pl;
      if (!playlist) {
        pl = (
          await api(ofProfile('playlists'), {
            method: 'POST',
            headers: JSON_HEADERS,
            body: JSON.stringify({ action: 'create', name, image: form.file ? '' : form.image }),
          })
        ).playlist;
      } else {
        const body = { action: 'update', id: playlist.id, name };
        if (!form.file && form.image !== playlist.image) body.image = form.image;
        pl = (await api(ofProfile('playlists'), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) }))
          .playlist;
      }
      if (form.file)
        await api('playlist-image?id=' + encodeURIComponent(pl.id), {
          method: 'POST',
          headers: { 'Content-Type': 'image/jpeg' },
          body: form.file,
        });
      if (thenAdd)
        await api(ofProfile('playlists'), {
          method: 'POST',
          headers: JSON_HEADERS,
          body: JSON.stringify({ action: 'add', id: pl.id, track: thenAdd.id }),
        });
      return { playlist: pl };
    },
  }).then(async r => {
    if (!r || !r.playlist) return;
    await loadLibrary();
    if (thenAdd) {
      toast(`Added to “${r.playlist.name}”`);
      if (/^#playlist/.test(location.hash)) rerender();
    } else if (!playlist) openPage('#playlist/' + encodeURIComponent(r.playlist.id));
    else {
      toast('Playlist saved');
      rerender();
    }
  });
}

/* shrunk in the browser (800 px JPEG) before upload */
let photoArtist = '';
function shrinkImage(file, max, square) {
  max = max || 800;
  return new Promise((ok, ko) => {
    const u = URL.createObjectURL(file),
      im = new Image();
    im.onload = () => {
      let sx = 0,
        sy = 0,
        sw = im.width,
        sh = im.height;
      if (square) {
        const m = Math.min(sw, sh);
        sx = (sw - m) / 2;
        sy = (sh - m) / 2;
        sw = sh = m;
      }
      const k = Math.min(1, max / Math.max(sw, sh)),
        c = document.createElement('canvas');
      c.width = Math.round(sw * k);
      c.height = Math.round(sh * k);
      c.getContext('2d').drawImage(im, sx, sy, sw, sh, 0, 0, c.width, c.height);
      URL.revokeObjectURL(u);
      c.toBlob(b => (b ? ok(b) : ko(new Error('Can’t read this image'))), 'image/jpeg', 0.88);
    };
    im.onerror = () => {
      URL.revokeObjectURL(u);
      ko(new Error('Can’t read this image. Try a JPG or PNG file'));
    };
    im.src = u;
  });
}
document.addEventListener('change', async e => {
  if (e.target.id !== 'artfile' || !e.target.files[0] || !photoArtist) return;
  try {
    const b = await shrinkImage(e.target.files[0]);
    toast('Uploading photo…');
    await api('artist-image?name=' + encodeURIComponent(photoArtist), {
      method: 'POST',
      headers: { 'Content-Type': 'image/jpeg' },
      body: b,
    });
    toast('Photo added');
    await loadLibrary();
    rerender();
  } catch (er) {
    toast(er.message);
  }
});
