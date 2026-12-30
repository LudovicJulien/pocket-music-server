/* Rows, cards and every page: Home, Library, albums, artists, playlists, search, Add. */
function trackRow(track, i, grip) {
  const on = currentTrack() && currentTrack().id === track.id;
  return `<div class="row${on ? ' playing' : ''}${offlineFiles[track.id] ? ' dl' : ''}" data-id="${escapeHtml(track.id)}" data-i="${i}" tabindex="0" role="button" aria-label="Play ${escapeHtml(track.title)}">${grip === true ? `<span class="grip" data-grip role="img" aria-label="Drag to move">${icons.grip}</span>` : ''}
 <div class="rn"><b>${i + 1}</b><span class="eq"><i></i><i></i><i></i></span><span class="pl">${icons.play}</span></div>${coverHtml(track, 'sm')}
 <div class="rt"><div class="t">${escapeHtml(track.title)}</div><div class="a">${escapeHtml(track.artist)}</div></div>
 <div class="ra">${escapeHtml(track.album && track.album !== track.title ? track.album : '')}</div>
 <button class="fav${favs.has(track.id) ? ' on' : ''}" data-fav="${escapeHtml(track.id)}" aria-label="Favourite">${icons.heart}</button>
 <div class="rd">${formatTime(track.duration)}</div>
 <button class="more" data-more="${escapeHtml(track.id)}" aria-label="More options for ${escapeHtml(track.title)}" aria-haspopup="menu">${icons.more}</button></div>`;
}
/* Long lists are drawn in parts: the first one with the page, the next ones as the end comes near. lazyLists holds the lists of the
   current page; the parts already drawn are drawn again at once when the page comes back, so that it keeps its height. */
const LAZY_ROWS = 60,
  LAZY_CARDS = 40;
let lazyLists = [],
  lazyCounts = null;
function lazyList(items, fn, size) {
  const k = lazyLists.length,
    n = Math.min(items.length, Math.max(size, (lazyCounts && lazyCounts[k]) || 0));
  lazyLists.push({ items, fn, size, n });
  return items.slice(0, n).map(fn).join('') + (n < items.length ? `<i class="lz" data-lz="${k}"></i>` : '');
}
const lazyObserver = new IntersectionObserver(
  es =>
    es.forEach(e => {
      if (e.isIntersecting) lazyMore(e.target);
    }),
  { root: $('#main'), rootMargin: '1500px 0px' },
);
function lazyMore(el) {
  const l = lazyLists[el.dataset.lz];
  if (!l || !el.isConnected || el.closest('.sorting')) return;
  /* new cards take their place without the entrance of the page */
  $('#view').classList.remove('stag');
  const from = l.n;
  l.n = Math.min(l.items.length, from + l.size);
  el.insertAdjacentHTML(
    'beforebegin',
    l.items
      .slice(from, l.n)
      .map((x, i) => l.fn(x, from + i))
      .join(''),
  );
  lazyObserver.unobserve(el);
  if (l.n < l.items.length) lazyObserver.observe(el);
  else el.remove();
}
const lazyWatch = () => {
  lazyObserver.disconnect();
  $$('#view .lz').forEach(e => lazyObserver.observe(e));
};
function trackList(tr, pl) {
  listedTracks = tr;
  return `<div class="list"${pl ? ` data-pl="${escapeHtml(pl)}"` : ''}>${lazyList(tr, (t, i) => trackRow(t, i, !!pl), LAZY_ROWS)}</div>`;
}
/* The page's only list follows a new one: rows come and go, the others stay as they are, even under a finger. */
function updateTrackList(list, tr) {
  const lazy = lazyLists[0],
    shown = tr.slice(0, Math.max(LAZY_ROWS, lazy.n)),
    ids = new Set(shown.map(t => t.id)),
    rows = new Map();
  listedTracks = lazy.items = tr;
  lazy.n = shown.length;
  $$('.row', list).forEach(row => (ids.has(row.dataset.id) ? rows.set(row.dataset.id, row) : row.remove()));
  let next = list.firstElementChild;
  shown.forEach((track, i) => {
    const row = rows.get(track.id);
    if (!row)
      return next
        ? next.insertAdjacentHTML('beforebegin', trackRow(track, i))
        : list.insertAdjacentHTML('beforeend', trackRow(track, i));
    if (row !== next) list.insertBefore(row, next);
    next = row.nextElementSibling;
    if (row.dataset.i === String(i)) return;
    row.dataset.i = i;
    $('.rn b', row).textContent = i + 1;
  });
  const more = $('.lz', list);
  if (shown.length === tr.length) more?.remove();
  else if (!more) list.insertAdjacentHTML('beforeend', '<i class="lz" data-lz="0"></i>');
  lazyWatch();
}
function playButtons() {
  return `<div class="btns duo"><button class="btn" data-playall>${icons.play}Play</button><button class="btn" data-shufall>${icons.shuf}Shuffle</button></div>`;
}
const PRESETS = ['presets/p1.svg', 'presets/p2.svg', 'presets/p3.svg', 'presets/p4.svg', 'presets/p5.svg'];
const JSON_HEADERS = { 'Content-Type': 'application/json' };
const playlistTracks = p => (p.tracks || []).map(id => byId.get(id)).filter(Boolean);
function playlistCover(p, cls) {
  const h = hueOf(p.name || '?'),
    bg = `linear-gradient(135deg,hsl(${h} 60% 46%),hsl(${(h + 50) % 360} 60% 28%))`;
  let inner;
  if (p.image) inner = `<img src="${escapeHtml(p.image)}" alt="" loading="lazy" data-opt>`;
  else {
    const cs = [
      ...new Set(
        playlistTracks(p)
          .filter(track => track.cover)
          .map(track => track.card || track.cover),
      ),
    ];
    inner =
      cs.length >= 4
        ? `<div class="mos">${cs
            .slice(0, 4)
            .map(c => `<img src="${escapeHtml(c)}" alt="">`)
            .join('')}</div>`
        : cs.length
          ? `<img src="${escapeHtml(cs[0])}" alt="">`
          : `<span>${icons.list}</span>`;
  }
  return `<div class="cv ${cls || ''}" style="background:${bg}">${inner}</div>`;
}
const playlistCard = p =>
  `<a class="card" href="#playlist/${encodeURIComponent(p.id)}">${playlistCover(p)}<div class="n">${escapeHtml(p.name)}</div><div class="s">${playlistTracks(p).length} song${playlistTracks(p).length === 1 ? '' : 's'}</div></a>`;
const albumCard = album =>
  `<a class="card" href="#album/${encodeURIComponent(album.key)}">${coverHtml(album.tracks[0], '', 'card')}<div class="n">${escapeHtml(album.name)}</div><div class="s">${escapeHtml(album.artist)}</div></a>`;
const artistCard = (a, sub) =>
  `<a class="card round" href="#artist/${encodeURIComponent(a.name)}">${avatarHtml(a.name)}<div class="n" style="text-align:center">${escapeHtml(a.name)}</div><div class="s" style="text-align:center">${typeof sub === 'string' ? sub : a.tracks.length + ' song' + (a.tracks.length === 1 ? '' : 's')}</div></a>`;
/* the artists this profile plays most, or the latest added ones until it has played something */
const HOME_ARTISTS = 12;
function topArtists(rec) {
  const all = artistsOf(rec),
    n = new Map(all.map(a => [a, a.tracks.reduce((s, t) => s + ((playCounts[t.id] || {}).n || 0), 0)])),
    top = all
      .filter(a => n.get(a))
      .sort((a, b) => n.get(b) - n.get(a))
      .slice(0, HOME_ARTISTS);
  const cards = top.length
    ? top.map(a => artistCard(a, n.get(a) + ' play' + (n.get(a) === 1 ? '' : 's')))
    : all.slice(0, HOME_ARTISTS).map(a => artistCard(a));
  return `<div class="hhead"><h2 class="sec">${top.length ? 'Most played artists' : 'Artists'}</h2><a class="lk" href="#artists">See all</a></div><div class="shelf">${cards.join('')}</div>`;
}
function emptyLibrary() {
  return `<div class="empty"><div class="big" style="width:56px;height:56px">${icons.note}</div><h1>Your library is empty</h1><p>Search YouTube for music. The BeagleBone downloads it and keeps it for you.</p><a class="btn pri" href="#add">${icons.plus}Add music</a></div>`;
}

const searchHistory = () => (Array.isArray(listening.hist) ? listening.hist : []);
function addToHistory(q) {
  q = String(q || '').trim();
  if (q.length < 2 || !profile) return;
  listening.hist = [q, ...searchHistory().filter(x => foldText(x) !== foldText(q))].slice(0, 10);
  saveListening();
}
function setSearch(q) {
  $('#q').value = $('#q2').value = q;
  goSearch('#search/' + encodeURIComponent(q));
  addToHistory(q);
}
function searchHome() {
  const h = searchHistory(),
    ars = artistsOf(tracks).slice(0, 12);
  return (
    `<h1 class="vt">Search</h1><p class="sub">Songs, artists, albums and playlists.</p>` +
    (h.length
      ? `<div class="hhead"><h2 class="sec" style="margin:8px 0 6px">Recent searches</h2><button type="button" class="lk" data-histclear>Clear all</button></div><div class="hist">${h.map(q => `<div class="hrow"><button type="button" class="hq" data-hist="${escapeHtml(q)}">${icons.search}<span>${escapeHtml(q)}</span></button><button type="button" class="hx" data-histdel="${escapeHtml(q)}" aria-label="Remove “${escapeHtml(q)}” from history">${icons.x}</button></div>`).join('')}</div>`
      : `<p class="sub" style="margin-top:18px">Your recent searches will show up here.</p>`) +
    (ars.length ? `<h2 class="sec">Artists</h2><div class="shelf">${ars.map(artistCard).join('')}</div>` : '')
  );
}

const recapYears = () =>
  Object.keys(listening.yr || {})
    .filter(y => listening.yr[y] && (listening.yr[y].sec > 0 || listening.yr[y].n > 0))
    .sort()
    .reverse();
const formatHoursMinutes = sec => {
  const m = Math.round(sec / 60),
    h = Math.floor(m / 60);
  return h ? `${h} h ${m % 60} min` : `${m} min`;
};
const hourLabel = h => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
const plural = (n, a, b) => (n === 1 ? a : b);
function countUp(el) {
  const to = +el.dataset.count || 0;
  if (matchMedia('(prefers-reduced-motion:reduce)').matches || to < 2) {
    el.textContent = to.toLocaleString('en-CA');
    return;
  }
  const t0 = performance.now(),
    dur = 1100;
  const f = n => {
    const p = Math.min(1, (n - t0) / dur),
      e = 1 - Math.pow(1 - p, 3);
    el.textContent = Math.round(to * e).toLocaleString('en-CA');
    if (p < 1) requestAnimationFrame(f);
  };
  requestAnimationFrame(f);
}
function recapBanner() {
  const ys = recapYears();
  if (!ys.length || !profile) return '';
  const y = ys[0],
    d = listening.yr[y];
  if (d.sec < 60) return '';
  const H = hueOfHex(profile.color);
  return `<a class="rcb" href="#recap/${y}" style="--h1:${H};--h2:${(H + 38) % 360}"><div><div class="rcb-t">Your ${y} recap</div><div class="rcb-s">${Math.round(d.sec / 60).toLocaleString('en-CA')} minutes listened · ${d.n} play${plural(d.n, '', 's')}</div></div>${icons.next}</a>`;
}
function recapView(arg) {
  const ys = recapYears(),
    cy = String(new Date().getFullYear()),
    y = ys.includes(arg) ? arg : ys.includes(cy) ? cy : ys[0];
  if (!y) return `<h1 class="vt">My recap</h1><p class="sub">Play a few songs. Your recap builds up over the year.</p>`;
  const d = listening.yr[y],
    H = hueOfHex(profile.color),
    hue = i => `style="--h1:${(H + i * 43) % 360};--h2:${(H + i * 43 + 36) % 360}"`;
  const tops = Object.entries(d.t || {})
      .map(([id, n]) => ({ t: byId.get(id), n }))
      .filter(x => x.t)
      .sort((a, b) => b.n - a.n),
    ars = Object.entries(d.ar || {}).sort((a, b) => b[1] - a[1]),
    min = Math.round(d.sec / 60),
    hrs = (d.h || []).map(v => +v || 0),
    mx = Math.max(1, ...hrs),
    peak = hrs.indexOf(Math.max(...hrs)),
    days = Object.entries(d.d || {}).sort((a, b) => b[1] - a[1]);
  homeLists.recap = tops.slice(0, 20).map(x => x.t);
  const persona =
    peak >= 5 && peak < 11
      ? 'Mostly a morning listener'
      : peak >= 11 && peak < 17
        ? 'Mostly a daytime listener'
        : peak >= 17 && peak < 22
          ? 'Mostly an evening listener'
          : 'Mostly a night listener';
  let out = `<div class="recap">`;
  out += `<section class="rc" ${hue(0)}><div class="rc-top"><span class="wav sm" style="${profileColors(profile.color)}">${escapeHtml(initialOf(profile.name))}</span>${escapeHtml(profile.name)}</div><div class="rc-year">${y}</div><h1 class="rc-t">Your recap</h1>${ys.length > 1 ? `<div class="rc-yrs">${ys.map(k => `<a href="#recap/${k}"${k === y ? ' class="on"' : ''}>${k}</a>`).join('')}</div>` : ''}</section>`;
  out += `<section class="rc" ${hue(1)}><p>${y === cy ? 'This year' : 'In ' + y}, you listened to</p><div class="rc-big" data-count="${min}">0</div><p>minutes of music, or ${formatHoursMinutes(d.sec)}.</p><p>${d.n} play${plural(d.n, '', 's')} · ${ars.length} different artist${plural(ars.length, '', 's')}</p></section>`;
  if (ars.length)
    out += `<section class="rc" ${hue(2)}><p>Your artist of the year</p><div class="rc-art">${avatarHtml(ars[0][0])}<div><div class="rc-name">${escapeHtml(ars[0][0])}</div><p>${ars[0][1]} play${plural(ars[0][1], '', 's')}</p></div></div></section>`;
  if (ars.length > 1) {
    const m = ars[0][1];
    out += `<section class="rc" ${hue(3)}><h2 class="rc-t">Your top artists</h2>${ars
      .slice(0, 5)
      .map(
        ([n, c], i) =>
          `<div class="rc-row"><b>${i + 1}</b><span class="nm">${escapeHtml(n)}</span><span class="ct">${c}</span><span class="bar"><i style="--w:${Math.max(4, Math.round((c / m) * 100))}%"></i></span></div>`,
      )
      .join('')}</section>`;
  }
  if (tops.length)
    out += `<section class="rc" ${hue(4)}><h2 class="rc-t">Your most played songs</h2>${tops
      .slice(0, 5)
      .map(
        (x, i) =>
          `<button type="button" class="rc-trk" data-playid="${escapeHtml(x.t.id)}" data-ctx="recap" aria-label="Play ${escapeHtml(x.t.title)}"><b>${i + 1}</b>${coverHtml(x.t, 'sm')}<div><div class="t">${escapeHtml(x.t.title)}</div><div class="a">${escapeHtml(x.t.artist)}</div></div><span class="ct">${x.n}×</span></button>`,
      )
      .join(
        '',
      )}<div class="btns"><button type="button" class="btn pri" data-playid="${escapeHtml(tops[0].t.id)}" data-ctx="recap">${icons.play}Play my songs of the year</button></div></section>`;
  if (hrs.some(v => v > 0))
    out += `<section class="rc" ${hue(5)}><p>Your favourite time to listen</p><div class="rc-big sm">${hourLabel(peak)}</div><p>${persona}.</p><div class="rc-hist" aria-hidden="true">${hrs.map((v, i) => `<i class="${i === peak ? 'pk' : ''}" style="--v:${(v / mx).toFixed(3)}"></i>`).join('')}</div><div class="rc-axis" aria-hidden="true">${[0, 6, 12, 18, 23].map(h => `<span>${hourLabel(h)}</span>`).join('')}</div></section>`;
  if (days.length > 1) {
    const [k, sec] = days[0],
      [yy, mm, dd] = k.split('-').map(Number);
    out += `<section class="rc" ${hue(6)}><p>Your biggest listening day</p><div class="rc-name">${escapeHtml(new Intl.DateTimeFormat('en-CA', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(yy, mm - 1, dd)))}</div><p>${formatHoursMinutes(sec)} of music that day.</p></section>`;
  }
  return out + `</div>`;
}
let homeLists = {};
const trackCard = (track, ctx, sub) =>
  `<button type="button" class="card trk" data-playid="${escapeHtml(track.id)}" data-ctx="${ctx}" aria-label="Play ${escapeHtml(track.title)}">${coverHtml(track, '', 'card')}<div class="n">${escapeHtml(track.title)}</div><div class="s">${sub != null ? sub : escapeHtml(track.artist)}</div></button>`;

const discoveryCard = (track, i) =>
  `<div class="card dc"><button type="button" class="dcv" data-dpv="${i}" aria-pressed="false" aria-label="Preview ${escapeHtml(track.title)}">${coverHtml(track)}<span class="dpl">${icons.play}</span></button><div class="n">${escapeHtml(track.title)}</div><div class="s">${escapeHtml(track.artist)}</div><div class="s why">${escapeHtml(track.why || '')}</div><button type="button" class="btn pri dadd" data-dadd="${i}" ${track.inlib ? 'disabled' : ''}>${track.inlib ? 'Already added' : icons.plus + 'Add'}</button></div>`;
/* Songs that only other profiles have, the latest added first: suggestions that are already on the board */
const OTHERS_SHOWN = 20;
let othersSongs = [];
function songsOfOthers() {
  const addedAt = t => Math.max(0, ...Object.values(t.owners));
  return board.tracks
    .filter(t => !byId.has(t.id))
    .reverse()
    .sort((a, b) => addedAt(b) - addedAt(a))
    .slice(0, OTHERS_SHOWN);
}
function ownerNames(track) {
  const names = profiles.filter(p => p.id in track.owners).map(p => p.name);
  return names.length ? `In ${names.join(' and ')}’s library` : 'On the board';
}
function othersShelf() {
  othersSongs = songsOfOthers().map(t => ({ ...t, why: ownerNames(t) }));
  if (!othersSongs.length) return '';
  return `<section id="others"><h2 class="sec">From other profiles</h2><p class="sub" style="margin:-6px 0 12px">Tap a cover to listen, or “Add” to put the song in your library. It is already on the board: nothing to download.</p><div class="shelf">${othersSongs.map(discoveryCard).join('')}</div></section>`;
}
let discoveries = null,
  discoveryTimer = 0;
/* the board answers with what it has and may still be searching: ask again until it is done */
async function loadDiscoveries(force) {
  clearTimeout(discoveryTimer);
  if (!$('#disc') || !profile || profile.id === 'local') return;
  if (discoveries && !$('#disc').firstChild) drawDiscoveries(discoveries);
  const id = profile.id,
    k = 'disc:' + id,
    v = tracks.length ? tracks[tracks.length - 1].id : '';
  let d = null;
  if (!force)
    bestEffort(() => {
      const c = JSON.parse(session.get(k) || 'null');
      if (c && c.v === v && Date.now() - c.t < 6e5) d = c.d;
    });
  if (!d) {
    try {
      d = await api('discover?id=' + id + (force ? '&refresh=1' : ''));
    } catch (e) {
      return;
    }
    if (!d.refreshing) session.set(k, JSON.stringify({ t: Date.now(), v, d }));
  }
  const el = $('#disc');
  if (!el || profile.id !== id) return;
  clearTimeout(discoveryTimer);
  if (d.refreshing) discoveryTimer = setTimeout(loadDiscoveries, 6000);
  drawDiscoveries(d);
}
function drawDiscoveries(d) {
  const el = $('#disc');
  const J = d.results || [],
    A = (d.taste || {}).artists || [];
  if (!J.length && !d.refreshing) {
    el.innerHTML = '';
    return;
  }
  const sig = JSON.stringify(J);
  if (el._sig !== sig) {
    el._sig = sig;
    discoveries = d;
    stopPreview();
    el.innerHTML = `<div class="hhead"><h2 class="sec">For you</h2><button type="button" class="lk" data-discr></button></div>${J.length ? `<p class="sub" style="margin:-6px 0 12px">Based on ${A.slice(0, 5).map(escapeHtml).join(', ')}${(d.taste.new || []).length ? ', with a few similar artists to discover' : ''}. Tap a cover to hear 30 seconds, or “Add” to download the song to your library.</p><div class="shelf">${J.map(discoveryCard).join('')}</div>` : ''}`;
    bindTilt(el);
  }
  const b = $('[data-discr]', el);
  b.disabled = !!d.refreshing;
  b.textContent = d.refreshing ? 'Searching…' : 'Refresh';
}

/* iOS never offers to install: explain it once, in the browser only */
function installHint() {
  if (!/iPhone|iPod/.test(navigator.userAgent) || navigator.standalone || store.get('bm_noinst', false)) return '';
  return `<div class="inst"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3M8 7l4-4 4 4M7 11H5v10h14V11h-2"/></svg><div><b>Install BeagleMusic</b>Tap Share, then “Add to Home Screen”.</div><button type="button" class="hx" data-noinst aria-label="Hide">${icons.x}</button></div>`;
}
function profileCard() {
  if (!profile) return '';
  const loc = localOnly();
  return `<section class="acct"><span class="wav" style="${profileColors(profile.color)}">${escapeHtml(initialOf(profile.name))}</span><div class="acct-t"><div class="acct-h">${loc ? 'Profiles unavailable' : 'Hello'}</div><div class="acct-n">${escapeHtml(profile.name)}</div></div>${loc ? '' : `<div class="acct-b"><button type="button" class="btn" data-acedit>${icons.edit}Edit</button><button type="button" class="btn" data-acswitch>${icons.user}Switch profile</button></div>`}</section>`;
}
function shelf(title, ctx, arr, sub) {
  return arr.length
    ? `<h2 class="sec">${title}</h2><div class="shelf">${arr.map(t => trackCard(t, ctx, sub ? sub(t) : null)).join('')}</div>`
    : '';
}
function homeData() {
  const now = Date.now(),
    day = Math.floor(now / 864e5);
  const ps = tracks.map(t => ({ t, p: playCounts[t.id] })).filter(x => x.p);
  const recent = ps
    .slice()
    .sort((a, b) => b.p.last - a.p.last)
    .slice(0, 12)
    .map(x => x.t);
  const top = ps
    .filter(x => x.p.n >= 2)
    .sort((a, b) => b.p.n - a.p.n || b.p.last - a.p.last)
    .slice(0, 12)
    .map(x => x.t);
  const red =
    tracks.length >= 6
      ? tracks
          .filter(t => {
            const p = playCounts[t.id];
            return !p || now - p.last > 14 * 864e5;
          })
          .map(t => ({ t, k: hashOf(t.id + day) }))
          .sort((a, b) => a.k - b.k)
          .slice(0, 12)
          .map(x => x.t)
      : [];
  return (homeLists = { recent, top, red });
}
const LIBRARY_RECENT = 20;
const PAGES = {
  home() {
    if (!tracks.length) return installHint() + profileCard() + emptyLibrary() + othersShelf();
    const rec = tracks.slice().reverse(),
      h = rec[0],
      hd = homeData();
    const als = albumsOf(rec).slice(0, 12);
    return `${installHint()}${profileCard()}<section class="hero" id="hero"${tintCache.has(h.id) ? ` style="--c:${tintCache.get(h.id)}"` : ''}><div class="hero-in">${coverHtml(h, 'xl')}<div><h1>${escapeHtml(h.title)}</h1><p>${escapeHtml(h.artist)}</p><div class="btns"><button class="btn pri" data-playid="${escapeHtml(h.id)}">${icons.play}Play</button><button class="btn" data-shufall data-all>${icons.shuf}Shuffle all</button></div></div></div></section>
  ${recapBanner()}
  <div id="disc"></div>
  ${shelf('Recently played', 'recent', hd.recent)}
  ${shelf('Most played', 'top', hd.top, t => `${playCounts[t.id].n} play${playCounts[t.id].n === 1 ? '' : 's'}`)}
  ${othersShelf()}
  ${shelf('Rediscover', 'red', hd.red, t => {
    const p = playCounts[t.id];
    return p ? `Not played for ${Math.max(14, Math.round((Date.now() - p.last) / 864e5))} days` : 'Never played';
  })}
  <h2 class="sec">Recently added</h2><div class="shelf">${als.map(albumCard).join('')}</div>
  ${playlists.length ? `<h2 class="sec">Playlists</h2><div class="grid">${playlists.slice(0, 12).map(playlistCard).join('')}</div>` : ''}
  ${topArtists(rec)}`;
  },
  songs() {
    if (!tracks.length) return emptyLibrary();
    return `<h1 class="vt">Songs</h1><p class="sub">${tracks.length} song${tracks.length === 1 ? '' : 's'}</p>${playButtons()}${trackList(tracks)}`;
  },
  library() {
    if (!tracks.length) return emptyLibrary();
    const cats = [
      ['#playlists', 'Playlists', 'list'],
      ['#artists', 'Artists', 'user'],
      ['#albums', 'Albums', 'disc'],
      ['#songs', 'Songs', 'note'],
      ['#favs', 'Favourites', 'heart'],
      ...(CAN_KEEP_OFFLINE ? [['#downloads', 'Downloaded', 'dl']] : []),
    ];
    return `<h1 class="vt">Library</h1><nav class="libcats">${cats.map(c => `<a href="${c[0]}">${icons[c[2]]}<span>${c[1]}</span><i class="chev">${icons.chev}</i></a>`).join('')}</nav>
  <h2 class="sec">Recently added</h2><div class="grid">${albumsOf(tracks.slice().reverse()).slice(0, LIBRARY_RECENT).map(albumCard).join('')}</div>`;
  },
  albums() {
    if (!tracks.length) return emptyLibrary();
    const a = albumsOf(tracks);
    listedTracks = a.flatMap(x => x.tracks);
    return `<h1 class="vt">Albums</h1>${playButtons()}<div class="grid">${lazyList(a, albumCard, LAZY_CARDS)}</div>`;
  },
  artists() {
    if (!tracks.length) return emptyLibrary();
    const a = artistsOf(tracks);
    listedTracks = a.flatMap(x => x.tracks);
    return `<h1 class="vt">Artists</h1>${playButtons()}<div class="grid">${lazyList(a, artistCard, LAZY_CARDS)}</div>`;
  },
  favs() {
    const tr = tracks.filter(t => favs.has(t.id));
    if (!tr.length) return `<h1 class="vt">Favourites</h1><p class="sub">Tap the heart on a song to find it here.</p>`;
    return `<h1 class="vt">Favourites</h1><p class="sub">${tr.length} song${tr.length === 1 ? '' : 's'}</p>${playButtons()}${trackList(tr)}`;
  },
  album(k) {
    const album = albumsOf(tracks).find(x => x.key === k);
    if (!album) return `<h1 class="vt">Album not found</h1>`;
    const d = album.tracks.reduce((s, track) => s + (track.duration || 0), 0);
    return `<div class="dh alb">${coverHtml(album.tracks[0])}<div><h1>${escapeHtml(album.name)}</h1><p><a href="#artist/${encodeURIComponent(album.artist)}">${escapeHtml(album.artist)}</a></p><p class="alb-m">${album.tracks.length} song${album.tracks.length === 1 ? '' : 's'} · ${Math.round(d / 60)} min</p></div></div>
  <div class="btns alb-b"><button class="btn white" data-playall>${icons.play}Play</button><button class="btn" data-shufall>${icons.shuf}Shuffle</button>${offlineButton('album:' + album.key)}</div><div class="alb-l">${trackList(album.tracks)}</div>`;
  },
  artist(n) {
    const a = artistsOf(tracks).find(x => x.name === n);
    if (!a) return `<h1 class="vt">Artist not found</h1>`;
    return `<div class="dh round">${avatarHtml(a.name)}<div><h1>${escapeHtml(a.name)}</h1><p>${a.tracks.length} song${a.tracks.length === 1 ? '' : 's'}</p><div class="acts"><button class="btn" data-artimg="${escapeHtml(a.name)}">${icons.plus}${(artistImg[a.name] || {}).image ? 'Change photo' : 'Add a photo'}</button><button class="btn" data-artref="${escapeHtml(a.name)}">${icons.rep}Refresh photo</button>${(artistImg[a.name] || {}).image ? `<button class="btn" data-artdel="${escapeHtml(a.name)}">Remove photo</button>` : ''}</div></div></div><input type="file" id="artfile" accept="image/*" hidden>${playButtons()}${trackList(a.tracks)}
  <h2 class="sec">Albums</h2><div class="grid">${lazyList(albumsOf(a.tracks), albumCard, LAZY_CARDS)}</div>`;
  },
  search(q) {
    const n = foldText(q);
    if (!n) return searchHome();
    const tr = tracks.filter(track => foldText(track.title + ' ' + track.artist + ' ' + track.album).includes(n));
    const ars = artistsOf(tracks).filter(a => foldText(a.name).includes(n));
    const als = albumsOf(tracks).filter(
      a =>
        foldText((a.name || '') + ' ' + (a.artist || '')).includes(n) &&
        (a.tracks.length > 1 || a.name !== a.tracks[0].title),
    );
    const pls = playlists.filter(playlist => foldText(playlist.name).includes(n));
    const tot = tr.length + ars.length + als.length + pls.length;
    const sh = (t, a, f) =>
      a.length ? `<h2 class="sec">${t}</h2><div class="shelf">${a.slice(0, 12).map(f).join('')}</div>` : '';
    return (
      `<h1 class="vt">Search</h1><p class="sub">${tot ? tot + ' result' + (tot === 1 ? '' : 's') : '&nbsp;'}</p>` +
      (tot
        ? sh('Artists', ars, artistCard) +
          sh('Albums', als, albumCard) +
          sh('Playlists', pls, playlistCard) +
          (tr.length ? `<h2 class="sec">Songs</h2>${trackList(tr)}` : '')
        : `<p class="sub">No results. Try another word, or <a href="#add" style="color:var(--accent)">add what you’re looking for</a>.</p>`)
    );
  },
  playlists() {
    return `<h1 class="vt">Playlists</h1><p class="sub">${playlists.length ? playlists.length + ' playlist' + (playlists.length === 1 ? '' : 's') : 'Create your first playlist to group your songs.'}</p><div class="btns"><button class="btn pri" data-newpl>${icons.plus}New playlist</button></div>${playlists.length ? `<div class="grid" style="margin-top:18px">${lazyList(playlists, playlistCard, LAZY_CARDS)}</div>` : ''}`;
  },
  playlist(id) {
    const p = playlists.find(x => x.id === id);
    if (!p)
      return `<h1 class="vt">Playlist not found</h1><p class="sub"><a href="#playlists" style="color:var(--accent)">See my playlists</a></p>`;
    const tr = playlistTracks(p),
      d = tr.reduce((s, track) => s + (track.duration || 0), 0);
    return `<div class="dh">${playlistCover(p)}<div><h1>${escapeHtml(p.name)}</h1><p>${tr.length} song${tr.length === 1 ? '' : 's'}${tr.length ? ', ' + Math.max(1, Math.round(d / 60)) + ' min' : ''}</p><div class="acts"><button class="btn" data-editpl="${escapeHtml(p.id)}">${icons.edit}Edit</button><button class="btn outred" data-delpl="${escapeHtml(p.id)}">${icons.trash}Delete playlist</button>${tr.length ? offlineButton('playlist:' + p.id) : ''}</div></div></div>
  ${tr.length ? playButtons() + trackList(tr, p.id) : `<p class="sub" style="margin-top:18px">This playlist is empty. Open the <b>···</b> menu on a song and choose “Add to a playlist”.</p>`}`;
  },
  recap(a) {
    return recapView(a);
  },
  add() {
    return addView();
  },
};

let jobTimer = null;
function addView() {
  return `<h1 class="vt">Add music</h1><p class="sub" id="free">&nbsp;</p>
 <div id="srcbox"></div>
 <div class="panel"><h3>Downloads</h3><p class="note">One song at a time, a minute apart, so that YouTube does not block the board. Up to 5 can wait.</p><div id="jobs"></div></div>
 <div class="panel" id="trash" hidden><h3>Trash</h3><div id="trashl"></div></div>
 <div class="panel"><h3>Board status</h3><div id="health"><p class="note">Reading the board status…</p></div></div>`;
}
let boardStatus = null;

let healthTimer = 0;
const formatWhen = ts =>
  ts
    ? new Intl.DateTimeFormat('en-CA', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date(ts * 1000))
    : 'n/a';
const formatUptime = s => {
  const d = Math.floor(s / 86400),
    h = Math.floor((s % 86400) / 3600),
    m = Math.floor((s % 3600) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
};
const formatNumber = (n, d) => Number(n).toLocaleString('en-CA', { maximumFractionDigits: d || 0 });
function setHealthDot(h) {
  const bad = (h.alerts || []).some(a => a.level === 'bad');
  $$('[data-r="add"]').forEach(a => a.classList.toggle('has-al', bad));
}
async function loadHealth() {
  clearTimeout(healthTimer);
  const el = $('#health');
  if (!el) return;
  let h;
  try {
    h = await api('health');
  } catch (e) {
    if ($('#health')) $('#health').innerHTML = `<div class="warn">${escapeHtml(e.message)}</div>`;
    return;
  }
  setHealthDot(h);
  if (!$('#health')) return;
  const al = h.alerts || [],
    work = [],
    pe = h.page_errors || [];
  if (h.norm_pending)
    work.push(
      `Volume: ${h.norm_pending} song${h.norm_pending === 1 ? '' : 's'} to level${h.norm_current ? ` (now: ${escapeHtml(h.norm_current)})` : ''}`,
    );
  if (h.thumbs_pending) work.push(`Thumbnails: ${h.thumbs_pending} waiting`);
  const rows = [
    [
      'Processor',
      [
        h.temp_c != null ? formatNumber(h.temp_c, 1) + '°C' : '',
        h.load != null ? 'load ' + formatNumber(h.load, 1) + (h.load >= 1 ? ' · busy' : '') : '',
      ]
        .filter(Boolean)
        .join(' · ') || 'n/a',
    ],
    ['Free space', `${formatSpace(h.disk_free_mb)} of ${formatSpace(h.disk_total_mb)}`],
    ['Free memory', h.mem_free_mb != null ? `${h.mem_free_mb} of ${h.mem_total_mb} MB` : 'n/a'],
    ['Running for', h.uptime_s != null ? formatUptime(h.uptime_s) : 'n/a'],
    [
      'yt-dlp',
      h.ytdlp
        ? escapeHtml(h.ytdlp) + (h.ytdlp_mode === 'worker' ? ' · loaded in memory' : '')
        : h.ytdlp_mode
          ? 'external program'
          : 'missing',
    ],
    [
      'Last update',
      h.update_last
        ? formatWhen(h.update_last) + (h.update_ok ? '' : ' · failed')
        : 'timer_on' in h
          ? 'not yet'
          : 'n/a',
    ],
    ['Next update', h.update_next ? formatWhen(h.update_next) : 'n/a'],
    [
      'Secure address',
      !h.https_port
        ? 'not set up'
        : location.protocol === 'https:'
          ? 'in use'
          : `<a class="lnk" href="https://${escapeHtml(h.https_host || location.hostname)}${h.https_port === 443 ? '' : ':' + h.https_port}${escapeHtml(location.hash)}">switch</a>` +
            (h.https_host ? '' : ` · <a class="lnk" href="beaglemusic-ca.crt">certificate</a>`),
    ],
    [
      'Backup drive',
      !h.backup_to
        ? 'not set'
        : h.backup_error
          ? 'not reachable'
          : h.backup_last
            ? formatWhen(h.backup_last)
            : 'first copy running',
    ],
    ['Background work', work.length ? work.join('<br>') : 'Nothing waiting'],
    ['Page errors', pe.length ? `${pe.length} · <button type="button" class="lnk" data-perr>clear</button>` : 'none'],
  ];
  $('#health').innerHTML =
    (al.length
      ? al.map(a => `<div class="hs-al lv-${a.level}"><i></i><span>${escapeHtml(a.msg)}</span></div>`).join('')
      : `<div class="hs-al lv-ok"><i></i><span>All good.</span></div>`) +
    rows.map(r => `<div class="hs-row"><span>${r[0]}</span><span>${r[1]}</span></div>`).join('') +
    pe
      .map(
        e =>
          `<div class="hs-err"><b>${escapeHtml(e.message)}</b><span>${escapeHtml(e.where)} · ${escapeHtml(e.page)} · ${e.count > 1 ? e.count + ' times, ' : ''}${formatWhen(e.last)}</span><span>${escapeHtml(e.agent)}</span></div>`,
      )
      .join('');
  healthTimer = setTimeout(loadHealth, work.length ? 15000 : 60000);
}

const formatSpace = mb =>
  mb >= 1024 ? (mb / 1024).toLocaleString('en-CA', { maximumFractionDigits: 1 }) + ' GB' : Math.round(mb) + ' MB';
const freeSpaceText = s =>
  `${formatSpace(s.free_mb)} free on the board · ${s.tracks} song${s.tracks === 1 ? '' : 's'} on the board`;
async function initAdd() {
  let msg;
  try {
    boardStatus = await api('status');
    msg = freeSpaceText(boardStatus);
  } catch (e) {
    boardStatus = null;
    msg = 'The download service is not responding.';
  }
  const f = $('#free');
  if (!f) return; // the user left the Add page during the request
  f.textContent = msg;
  drawSearchBox();
  pollJobs();
  loadHealth();
  loadTrash();
}
function drawSearchBox() {
  const b = $('#srcbox');
  if (!b) return;
  if (!boardStatus) {
    b.innerHTML = `<div class="warn">The BeagleBone service is not responding. On the board: <code>sudo systemctl status beaglemusic</code>.</div>`;
    return;
  }
  const youtube = boardStatus.sources.youtube || {},
    canSearch = youtube.search || youtube.enabled;
  b.innerHTML = `<form class="ysf ac" id="ysf" autocomplete="off"><span class="ysi">${icons.search}</span><input id="ysq" placeholder="Search YouTube or paste a link" aria-label="Search YouTube or paste a link" role="combobox" aria-expanded="false" aria-controls="ysg" aria-autocomplete="list" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" ${canSearch ? '' : 'disabled'}><button type="button" class="ysx" id="ysx" aria-label="Clear" hidden>${icons.x}</button><ul class="sg" id="ysg" role="listbox" hidden></ul></form>
  ${youtube.enabled ? '' : `<div class="warn">${escapeHtml(youtube.reason)}</div>`}<div id="yres"></div>`;
  $('#ysf').onsubmit = e => {
    e.preventDefault();
    hideSuggestions();
    const link = youtubeLink($('#ysq').value);
    if (link) addLink(link);
    else searchYoutube();
  };
  $('#ysx').onclick = () => {
    clearSearchBox();
    $('#ysq').focus();
  };
  initSuggestions();
}
const canDownload = () => !!boardStatus && boardStatus.sources.youtube.enabled;
/* the YouTube address in a text, or '': phones share a link with the title before it, or without https:// */
function youtubeLink(text) {
  const found = text.match(/(?:^|\s)(?:https?:\/\/)?((?:(?:www|m|music)\.)?(?:youtube\.com|youtu\.be)\/\S+)/i);
  return found ? 'https://' + found[1] : '';
}
function showResults(html, videos) {
  stopPreview();
  const box = $('#yres');
  box.results = videos || [];
  box.innerHTML = html;
}
function clearSearchBox() {
  $('#ysq').value = '';
  hideSuggestions();
  showLink('');
  showResults('');
}
/* the field turns from a search into a link to add */
function showLink(link) {
  $('#ysf').classList.toggle('link', !!link);
  $('.ysi').innerHTML = link ? icons.link : icons.search;
  $('#ysx').hidden = !$('#ysq').value;
  if (!link) {
    if ($('#yres .yl')) showResults('');
    return;
  }
  const id = (link.match(/(?:[?&]v=|youtu\.be\/|\/shorts\/)([\w-]{11})/) || [])[1],
    video = { title: link, cover: id ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : '' },
    song = board.byId.get('yt-' + id),
    inlib = !!song && byId.has(song.id),
    name = song ? song.title : 'YouTube link',
    note = song ? videoState({ inlib, track: song.id }) : link.replace('https://', '');
  showResults(
    `<div class="yl">${coverHtml(song || video)}<div class="yl-t"><b>${escapeHtml(name)}</b><span>${escapeHtml(note)}</span></div><button type="button" class="btn pri" data-addlink ${canAdd({ inlib, track: song }) ? '' : 'disabled'}>${icons.plus}Add to library</button></div>`,
  );
}
async function addLink(link) {
  const button = $('[data-addlink]');
  if (!button || button.disabled) return;
  if (await addSong(button, { url: link, title: 'YouTube link' })) {
    clearSearchBox();
    pollJobs();
  }
}

let suggestTimer = 0,
  suggestRequest = 0,
  suggestIndex = -1,
  suggestList = [];
function hideSuggestions() {
  const u = $('#ysg');
  if (u) {
    u.hidden = true;
    u.innerHTML = '';
  }
  const i = $('#ysq');
  if (i) i.setAttribute('aria-expanded', 'false');
  suggestList = [];
  suggestIndex = -1;
  suggestRequest++;
}
function showSuggestions(list) {
  const u = $('#ysg');
  if (!u) return;
  suggestList = list;
  suggestIndex = -1;
  if (!list.length) {
    hideSuggestions();
    return;
  }
  u.innerHTML = list
    .map((x, i) => `<li role="option" data-sg="${i}">${icons.search}<span>${escapeHtml(x)}</span></li>`)
    .join('');
  u.hidden = false;
  $('#ysq').setAttribute('aria-expanded', 'true');
}
function pickSuggestion(i) {
  const q = $('#ysq');
  if (!q || !suggestList[i]) return;
  q.value = suggestList[i];
  hideSuggestions();
  $('#ysx').hidden = false;
  searchYoutube();
}
function markSuggestion() {
  $$('#ysg li').forEach((li, i) => {
    li.classList.toggle('on', i === suggestIndex);
    li.setAttribute('aria-selected', i === suggestIndex);
  });
}
function initSuggestions() {
  const q = $('#ysq');
  if (!q) return;
  q.addEventListener('input', () => {
    clearTimeout(suggestTimer);
    const v = q.value.trim(),
      link = youtubeLink(v);
    showLink(link);
    if (link || v.length < 2) {
      hideSuggestions();
      return;
    }
    const n = ++suggestRequest;
    suggestTimer = setTimeout(async () => {
      try {
        const answer = await api('suggest?q=' + encodeURIComponent(v));
        if (n === suggestRequest && document.activeElement === q) showSuggestions(answer.suggestions || []);
      } catch {
        // no suggestions while typing: the search itself still works
      }
    }, 220);
  });
  q.addEventListener('keydown', e => {
    if (!suggestList.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      suggestIndex = (suggestIndex + 1) % suggestList.length;
      markSuggestion();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      suggestIndex = (suggestIndex - 1 + suggestList.length) % suggestList.length;
      markSuggestion();
    } else if (e.key === 'Enter' && suggestIndex >= 0) {
      e.preventDefault();
      pickSuggestion(suggestIndex);
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      hideSuggestions();
    }
  });
  q.addEventListener('blur', () =>
    setTimeout(() => {
      if (document.activeElement !== q) hideSuggestions();
    }, 160),
  );
  $('#ysg').addEventListener('pointerdown', e => {
    const li = e.target.closest('[data-sg]');
    if (li) {
      e.preventDefault();
      pickSuggestion(+li.dataset.sg);
    }
  });
}
const videoState = video =>
  video.inlib
    ? 'In your library'
    : video.track
      ? 'Already on the board, nothing to download'
      : formatTime(video.duration);
const canAdd = video => !video.inlib && (!!video.track || canDownload());
const videoRow = (video, i) =>
  `<div class="yr"><button type="button" class="dcv" data-dpv="${i}" aria-pressed="false" aria-label="Preview ${escapeHtml(video.title)}">${coverHtml(video)}<span class="dpl">${icons.play}</span></button><div class="yr-t"><b>${escapeHtml(video.title)}</b><span>${escapeHtml(video.artist)} · ${videoState(video)}</span></div><button type="button" class="yadd" data-addy="${i}" aria-label="${video.inlib ? 'Already in your library' : `Add ${escapeHtml(video.title)}`}" ${canAdd(video) ? '' : 'disabled'}>${video.inlib ? icons.check : icons.plus}</button></div>`;
async function searchYoutube() {
  const field = $('#ysq'),
    q = field.value.trim();
  if (!q) return;
  /* puts the keyboard away, to make room for the results */
  field.blur();
  showResults(skeleton('rows'));
  const box = $('#yres'),
    waiting = box.firstChild;
  let html,
    videos = [];
  try {
    videos = (await api(ofProfile('search?q=' + encodeURIComponent(q)))).results;
    html = videos.length
      ? videos.map(videoRow).join('')
      : '<p class="note">No videos found. Try another word, or a genre (“chill”, “piano”).</p>';
  } catch (e) {
    html = `<div class="warn">${escapeHtml(e.message)}</div>`;
  }
  /* the field was cleared, another search started or the page closed meanwhile */
  if (waiting.isConnected) showResults(html, videos);
}
function renderJobs(jobs) {
  const j = $('#jobs');
  if (!j) return;
  j.innerHTML = jobs.length
    ? jobs
        .map(
          x =>
            `<div class="job ${x.status}"><div>${escapeHtml(x.label)}</div><div class="msg">${escapeHtml(x.message || x.status)}</div>${x.status === 'running' ? `<div class="bar"><i style="width:${x.progress || 0}%"></i></div>` : ''}</div>`,
        )
        .join('')
    : '';
}
let lastDone = 0;
async function pollJobs() {
  clearTimeout(jobTimer);
  if (!$('#jobs')) return;
  try {
    const answer = await api('jobs');
    renderJobs(answer.jobs);
    const done = answer.jobs.filter(j => j.status === 'done').length;
    if (done !== lastDone) {
      lastDone = done;
      await loadLibrary();
    }
    if (answer.jobs.some(j => j.status === 'running' || j.status === 'queued')) jobTimer = setTimeout(pollJobs, 1500);
    try {
      boardStatus = await api('status');
      const f = $('#free');
      if (f) f.textContent = freeSpaceText(boardStatus);
    } catch {
      // the free space shows again at the next poll
    }
  } catch {
    // the board is out of reach: the offline banner says so, and the list shows again once it answers
  }
}
