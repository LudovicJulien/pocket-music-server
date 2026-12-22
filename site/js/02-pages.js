/* Rows, cards and every page: Home, Library, albums, artists, playlists, search, Add. */
function row(t, i, grip) {
  const on = cur() && cur().id === t.id;
  return `<div class="row${on ? ' playing' : ''}${offMap[t.id] ? ' dl' : ''}" data-id="${esc(t.id)}" data-i="${i}" tabindex="0" role="button" aria-label="Play ${esc(t.title)}">${grip === true ? `<span class="grip" data-grip role="img" aria-label="Drag to move">${ic.grip}</span>` : ''}
 <div class="rn"><b>${i + 1}</b><span class="eq"><i></i><i></i><i></i></span><span class="pl">${ic.play}</span></div>${cv(t, 'sm')}
 <div class="rt"><div class="t">${esc(t.title)}</div><div class="a">${esc(t.artist)}</div></div>
 <div class="ra">${esc(t.album && t.album !== t.title ? t.album : '')}</div>
 <button class="fav${favs.has(t.id) ? ' on' : ''}" data-fav="${esc(t.id)}" aria-label="Favourite">${ic.heart}</button>
 <div class="rd">${fmt(t.duration)}</div>
 <button class="more" data-more="${esc(t.id)}" aria-label="More options for ${esc(t.title)}" aria-haspopup="menu">${ic.more}</button></div>`;
}
/* Long lists are drawn in parts: the first one with the page, the next ones as the end comes near. lz holds the lists of the
   current page; the parts already drawn are drawn again at once when the page comes back, so that it keeps its height. */
const LZ_ROWS = 60,
  LZ_CARDS = 40;
let lz = [],
  lzKeep = null;
function lazy(items, fn, size) {
  const k = lz.length,
    n = Math.min(items.length, Math.max(size, (lzKeep && lzKeep[k]) || 0));
  lz.push({ items, fn, size, n });
  return items.slice(0, n).map(fn).join('') + (n < items.length ? `<i class="lz" data-lz="${k}"></i>` : '');
}
const lzIO = new IntersectionObserver(
  es =>
    es.forEach(e => {
      if (e.isIntersecting) lzMore(e.target);
    }),
  { root: $('#main'), rootMargin: '1500px 0px' },
);
function lzMore(el) {
  const l = lz[el.dataset.lz];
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
  lzIO.unobserve(el);
  if (l.n < l.items.length) lzIO.observe(el);
  else el.remove();
}
const lzBind = () => {
  lzIO.disconnect();
  $$('#view .lz').forEach(e => lzIO.observe(e));
};
function list(tr, pl) {
  shown = tr;
  return `<div class="list"${pl ? ` data-pl="${esc(pl)}"` : ''}>${lazy(tr, (t, i) => row(t, i, !!pl), LZ_ROWS)}</div>`;
}
function actions() {
  return `<div class="btns duo"><button class="btn" data-playall>${ic.play}Play</button><button class="btn" data-shufall>${ic.shuf}Shuffle</button></div>`;
}
const PRESETS = ['presets/p1.svg', 'presets/p2.svg', 'presets/p3.svg', 'presets/p4.svg', 'presets/p5.svg'];
const JH = { 'Content-Type': 'application/json' };
const pTracks = p => (p.tracks || []).map(id => byId.get(id)).filter(Boolean);
function plcv(p, cls) {
  const h = hue(p.name || '?'),
    bg = `linear-gradient(135deg,hsl(${h} 60% 46%),hsl(${(h + 50) % 360} 60% 28%))`;
  let inner;
  if (p.image) inner = `<img src="${esc(p.image)}" alt="" loading="lazy" data-opt>`;
  else {
    const cs = [
      ...new Set(
        pTracks(p)
          .filter(t => t.cover)
          .map(t => t.card || t.cover),
      ),
    ];
    inner =
      cs.length >= 4
        ? `<div class="mos">${cs
            .slice(0, 4)
            .map(c => `<img src="${esc(c)}" alt="">`)
            .join('')}</div>`
        : cs.length
          ? `<img src="${esc(cs[0])}" alt="">`
          : `<span>${ic.list}</span>`;
  }
  return `<div class="cv ${cls || ''}" style="background:${bg}">${inner}</div>`;
}
const plCard = p =>
  `<a class="card" href="#playlist/${encodeURIComponent(p.id)}">${plcv(p)}<div class="n">${esc(p.name)}</div><div class="s">${pTracks(p).length} song${pTracks(p).length === 1 ? '' : 's'}</div></a>`;
const albumCard = a =>
  `<a class="card" href="#album/${encodeURIComponent(a.key)}">${cv(a.tracks[0], '', 'card')}<div class="n">${esc(a.name)}</div><div class="s">${esc(a.artist)}</div></a>`;
const artistCard = (a, sub) =>
  `<a class="card round" href="#artist/${encodeURIComponent(a.name)}">${av(a.name)}<div class="n" style="text-align:center">${esc(a.name)}</div><div class="s" style="text-align:center">${typeof sub === 'string' ? sub : a.tracks.length + ' song' + (a.tracks.length === 1 ? '' : 's')}</div></a>`;
/* the artists this profile plays most, or the latest added ones until it has played something */
const HOME_ARTISTS = 12;
function topArtists(rec) {
  const all = artistsOf(rec),
    n = new Map(all.map(a => [a, a.tracks.reduce((s, t) => s + ((plays[t.id] || {}).n || 0), 0)])),
    top = all
      .filter(a => n.get(a))
      .sort((a, b) => n.get(b) - n.get(a))
      .slice(0, HOME_ARTISTS);
  const cards = top.length
    ? top.map(a => artistCard(a, n.get(a) + ' play' + (n.get(a) === 1 ? '' : 's')))
    : all.slice(0, HOME_ARTISTS).map(a => artistCard(a));
  return `<div class="hhead"><h2 class="sec">${top.length ? 'Most played artists' : 'Artists'}</h2><a class="lk" href="#artists">See all</a></div><div class="shelf">${cards.join('')}</div>`;
}
function empty() {
  return `<div class="empty"><div class="big" style="width:56px;height:56px">${ic.note}</div><h1>Your library is empty</h1><p>Search YouTube for music. The BeagleBone downloads it and keeps it for you.</p><a class="btn pri" href="#add">${ic.plus}Add music</a></div>`;
}

const hist = () => (Array.isArray(PD.hist) ? PD.hist : []);
function addHist(q) {
  q = String(q || '').trim();
  if (q.length < 2 || !me) return;
  PD.hist = [q, ...hist().filter(x => norm(x) !== norm(q))].slice(0, 10);
  pdSave();
}
function setSearch(q) {
  $('#q').value = $('#q2').value = q;
  goSearch('#search/' + encodeURIComponent(q));
  addHist(q);
}
function searchHome() {
  const h = hist(),
    ars = artistsOf(lib).slice(0, 12);
  return (
    `<h1 class="vt">Search</h1><p class="sub">Songs, artists, albums and playlists.</p>` +
    (h.length
      ? `<div class="hhead"><h2 class="sec" style="margin:8px 0 6px">Recent searches</h2><button type="button" class="lk" data-histclear>Clear all</button></div><div class="hist">${h.map(q => `<div class="hrow"><button type="button" class="hq" data-hist="${esc(q)}">${ic.search}<span>${esc(q)}</span></button><button type="button" class="hx" data-histdel="${esc(q)}" aria-label="Remove “${esc(q)}” from history">${ic.x}</button></div>`).join('')}</div>`
      : `<p class="sub" style="margin-top:18px">Your recent searches will show up here.</p>`) +
    (ars.length ? `<h2 class="sec">Artists</h2><div class="shelf">${ars.map(artistCard).join('')}</div>` : '')
  );
}

const recapYears = () =>
  Object.keys(PD.yr || {})
    .filter(y => PD.yr[y] && (PD.yr[y].sec > 0 || PD.yr[y].n > 0))
    .sort()
    .reverse();
const fmtHM = sec => {
  const m = Math.round(sec / 60),
    h = Math.floor(m / 60);
  return h ? `${h} h ${m % 60} min` : `${m} min`;
};
const clock = h => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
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
  if (!ys.length || !me) return '';
  const y = ys[0],
    d = PD.yr[y];
  if (d.sec < 60) return '';
  const H = hueOfHex(me.color);
  return `<a class="rcb" href="#recap/${y}" style="--h1:${H};--h2:${(H + 38) % 360}"><div><div class="rcb-t">Your ${y} recap</div><div class="rcb-s">${Math.round(d.sec / 60).toLocaleString('en-CA')} minutes listened · ${d.n} play${plural(d.n, '', 's')}</div></div>${ic.next}</a>`;
}
function recapView(arg) {
  const ys = recapYears(),
    cy = String(new Date().getFullYear()),
    y = ys.includes(arg) ? arg : ys.includes(cy) ? cy : ys[0];
  if (!y) return `<h1 class="vt">My recap</h1><p class="sub">Play a few songs. Your recap builds up over the year.</p>`;
  const d = PD.yr[y],
    H = hueOfHex(me.color),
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
  homeCtx.recap = tops.slice(0, 20).map(x => x.t);
  const persona =
    peak >= 5 && peak < 11
      ? 'Mostly a morning listener'
      : peak >= 11 && peak < 17
        ? 'Mostly a daytime listener'
        : peak >= 17 && peak < 22
          ? 'Mostly an evening listener'
          : 'Mostly a night listener';
  let out = `<div class="recap">`;
  out += `<section class="rc" ${hue(0)}><div class="rc-top"><span class="wav sm" style="${avStyle(me.color)}">${esc(ini(me.name))}</span>${esc(me.name)}</div><div class="rc-year">${y}</div><h1 class="rc-t">Your recap</h1>${ys.length > 1 ? `<div class="rc-yrs">${ys.map(k => `<a href="#recap/${k}"${k === y ? ' class="on"' : ''}>${k}</a>`).join('')}</div>` : ''}</section>`;
  out += `<section class="rc" ${hue(1)}><p>${y === cy ? 'This year' : 'In ' + y}, you listened to</p><div class="rc-big" data-count="${min}">0</div><p>minutes of music, or ${fmtHM(d.sec)}.</p><p>${d.n} play${plural(d.n, '', 's')} · ${ars.length} different artist${plural(ars.length, '', 's')}</p></section>`;
  if (ars.length)
    out += `<section class="rc" ${hue(2)}><p>Your artist of the year</p><div class="rc-art">${av(ars[0][0])}<div><div class="rc-name">${esc(ars[0][0])}</div><p>${ars[0][1]} play${plural(ars[0][1], '', 's')}</p></div></div></section>`;
  if (ars.length > 1) {
    const m = ars[0][1];
    out += `<section class="rc" ${hue(3)}><h2 class="rc-t">Your top artists</h2>${ars
      .slice(0, 5)
      .map(
        ([n, c], i) =>
          `<div class="rc-row"><b>${i + 1}</b><span class="nm">${esc(n)}</span><span class="ct">${c}</span><span class="bar"><i style="--w:${Math.max(4, Math.round((c / m) * 100))}%"></i></span></div>`,
      )
      .join('')}</section>`;
  }
  if (tops.length)
    out += `<section class="rc" ${hue(4)}><h2 class="rc-t">Your most played songs</h2>${tops
      .slice(0, 5)
      .map(
        (x, i) =>
          `<button type="button" class="rc-trk" data-playid="${esc(x.t.id)}" data-ctx="recap" aria-label="Play ${esc(x.t.title)}"><b>${i + 1}</b>${cv(x.t, 'sm')}<div><div class="t">${esc(x.t.title)}</div><div class="a">${esc(x.t.artist)}</div></div><span class="ct">${x.n}×</span></button>`,
      )
      .join(
        '',
      )}<div class="btns"><button type="button" class="btn pri" data-playid="${esc(tops[0].t.id)}" data-ctx="recap">${ic.play}Play my songs of the year</button></div></section>`;
  if (hrs.some(v => v > 0))
    out += `<section class="rc" ${hue(5)}><p>Your favourite time to listen</p><div class="rc-big sm">${clock(peak)}</div><p>${persona}.</p><div class="rc-hist" aria-hidden="true">${hrs.map((v, i) => `<i class="${i === peak ? 'pk' : ''}" style="--v:${(v / mx).toFixed(3)}"></i>`).join('')}</div><div class="rc-axis" aria-hidden="true">${[0, 6, 12, 18, 23].map(h => `<span>${clock(h)}</span>`).join('')}</div></section>`;
  if (days.length > 1) {
    const [k, sec] = days[0],
      [yy, mm, dd] = k.split('-').map(Number);
    out += `<section class="rc" ${hue(6)}><p>Your biggest listening day</p><div class="rc-name">${esc(new Intl.DateTimeFormat('en-CA', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(yy, mm - 1, dd)))}</div><p>${fmtHM(sec)} of music that day.</p></section>`;
  }
  return out + `</div>`;
}
const hh = s => {
  let h = 0;
  for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
};
let homeCtx = {};
const trkCard = (t, ctx, sub) =>
  `<button type="button" class="card trk" data-playid="${esc(t.id)}" data-ctx="${ctx}" aria-label="Play ${esc(t.title)}">${cv(t, '', 'card')}<div class="n">${esc(t.title)}</div><div class="s">${sub != null ? sub : esc(t.artist)}</div></button>`;

const dcard = (t, i) =>
  `<div class="card dc"><button type="button" class="dcv" data-dpv="${i}" aria-label="Watch ${esc(t.title)} on YouTube">${cv(t)}<span class="dpl">${ic.play}</span></button><div class="n">${esc(t.title)}</div><div class="s">${esc(t.artist)}</div><div class="s why">${esc(t.why || '')}</div><button type="button" class="btn pri dadd" data-dadd="${i}" ${t.inlib ? 'disabled' : ''}>${t.inlib ? 'Already added' : ic.plus + 'Add'}</button></div>`;
let DISCV = null,
  discT = 0;
/* the board answers with what it has and may still be searching: ask again until it is done */
async function loadDisc(force) {
  clearTimeout(discT);
  if (!$('#disc') || !me || me.id === 'local') return;
  if (DISCV && !$('#disc').firstChild) drawDisc(DISCV);
  const id = me.id,
    k = 'disc:' + id,
    v = lib.length ? lib[lib.length - 1].id : '';
  let d = null;
  if (!force)
    bestEffort(() => {
      const c = JSON.parse(sess.get(k) || 'null');
      if (c && c.v === v && Date.now() - c.t < 6e5) d = c.d;
    });
  if (!d) {
    try {
      d = await api('discover?id=' + id + (force ? '&refresh=1' : ''));
    } catch (e) {
      return;
    }
    if (!d.refreshing) sess.set(k, JSON.stringify({ t: Date.now(), v, d }));
  }
  const el = $('#disc');
  if (!el || me.id !== id) return;
  clearTimeout(discT);
  if (d.refreshing) discT = setTimeout(loadDisc, 6000);
  drawDisc(d);
}
function drawDisc(d) {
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
    DISCV = d;
    el.innerHTML = `<div class="hhead"><h2 class="sec">For you</h2><button type="button" class="lk" data-discr></button></div>${J.length ? `<p class="sub" style="margin:-6px 0 12px">Based on ${A.slice(0, 5).map(esc).join(', ')}${(d.taste.new || []).length ? ', with a few similar artists to discover' : ''}. Tap “Add” to download a song to your library.</p><div class="shelf">${J.map(dcard).join('')}</div>` : ''}`;
    cfBind(el);
  }
  const b = $('[data-discr]', el);
  b.disabled = !!d.refreshing;
  b.textContent = d.refreshing ? 'Searching…' : 'Refresh';
}

/* iOS never offers to install: explain it once, in the browser only */
function instHint() {
  if (!/iPhone|iPod/.test(navigator.userAgent) || navigator.standalone || store.get('bm_noinst', false)) return '';
  return `<div class="inst"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3M8 7l4-4 4 4M7 11H5v10h14V11h-2"/></svg><div><b>Install BeagleMusic</b>Tap Share, then “Add to Home Screen”.</div><button type="button" class="hx" data-noinst aria-label="Hide">${ic.x}</button></div>`;
}
function acctCard() {
  if (!me) return '';
  const loc = localOnly();
  return `<section class="acct"><span class="wav" style="${avStyle(me.color)}">${esc(ini(me.name))}</span><div class="acct-t"><div class="acct-h">${loc ? 'Profiles unavailable' : 'Hello'}</div><div class="acct-n">${esc(me.name)}</div></div>${loc ? '' : `<div class="acct-b"><button type="button" class="btn" data-acedit>${ic.edit}Edit</button><button type="button" class="btn" data-acswitch>${ic.user}Switch profile</button></div>`}</section>`;
}
function shelf(title, ctx, arr, sub) {
  return arr.length
    ? `<h2 class="sec">${title}</h2><div class="shelf">${arr.map(t => trkCard(t, ctx, sub ? sub(t) : null)).join('')}</div>`
    : '';
}
function homeData() {
  const now = Date.now(),
    day = Math.floor(now / 864e5);
  const ps = lib.map(t => ({ t, p: plays[t.id] })).filter(x => x.p);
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
    lib.length >= 6
      ? lib
          .filter(t => {
            const p = plays[t.id];
            return !p || now - p.last > 14 * 864e5;
          })
          .map(t => ({ t, k: hh(t.id + day) }))
          .sort((a, b) => a.k - b.k)
          .slice(0, 12)
          .map(x => x.t)
      : [];
  return (homeCtx = { recent, top, red });
}
const LIB_RECENT = 20;
const V = {
  home() {
    if (!lib.length) return instHint() + acctCard() + empty();
    const rec = lib.slice().reverse(),
      h = rec[0],
      hd = homeData();
    const als = albumsOf(rec).slice(0, 12);
    return `${instHint()}${acctCard()}<section class="hero" id="hero"${tintCache.has(h.id) ? ` style="--c:${tintCache.get(h.id)}"` : ''}><div class="hero-in">${cv(h, 'xl')}<div><h1>${esc(h.title)}</h1><p>${esc(h.artist)}</p><div class="btns"><button class="btn pri" data-playid="${esc(h.id)}">${ic.play}Play</button><button class="btn" data-shufall data-all>${ic.shuf}Shuffle all</button></div></div></div></section>
  ${recapBanner()}
  <div id="disc"></div>
  ${shelf('Recently played', 'recent', hd.recent)}
  ${shelf('Most played', 'top', hd.top, t => `${plays[t.id].n} play${plays[t.id].n === 1 ? '' : 's'}`)}
  ${shelf('Rediscover', 'red', hd.red, t => {
    const p = plays[t.id];
    return p ? `Not played for ${Math.max(14, Math.round((Date.now() - p.last) / 864e5))} days` : 'Never played';
  })}
  <h2 class="sec">Recently added</h2><div class="shelf">${als.map(albumCard).join('')}</div>
  ${playlists.length ? `<h2 class="sec">Playlists</h2><div class="grid">${playlists.slice(0, 12).map(plCard).join('')}</div>` : ''}
  ${topArtists(rec)}`;
  },
  songs() {
    if (!lib.length) return empty();
    return `<h1 class="vt">Songs</h1><p class="sub">${lib.length} song${lib.length === 1 ? '' : 's'}</p>${actions()}${list(lib)}`;
  },
  library() {
    if (!lib.length) return empty();
    const cats = [
      ['#playlists', 'Playlists', 'list'],
      ['#artists', 'Artists', 'user'],
      ['#albums', 'Albums', 'disc'],
      ['#songs', 'Songs', 'note'],
      ['#favs', 'Favourites', 'heart'],
      ...(OFF_OK ? [['#downloads', 'Downloaded', 'dl']] : []),
    ];
    return `<h1 class="vt">Library</h1><nav class="libcats">${cats.map(c => `<a href="${c[0]}">${ic[c[2]]}<span>${c[1]}</span><i class="chev">${ic.chev}</i></a>`).join('')}</nav>
  <h2 class="sec">Recently added</h2><div class="grid">${albumsOf(lib.slice().reverse()).slice(0, LIB_RECENT).map(albumCard).join('')}</div>`;
  },
  albums() {
    if (!lib.length) return empty();
    const a = albumsOf(lib);
    shown = a.flatMap(x => x.tracks);
    return `<h1 class="vt">Albums</h1>${actions()}<div class="grid">${lazy(a, albumCard, LZ_CARDS)}</div>`;
  },
  artists() {
    if (!lib.length) return empty();
    const a = artistsOf(lib);
    shown = a.flatMap(x => x.tracks);
    return `<h1 class="vt">Artists</h1>${actions()}<div class="grid">${lazy(a, artistCard, LZ_CARDS)}</div>`;
  },
  favs() {
    const tr = lib.filter(t => favs.has(t.id));
    if (!tr.length) return `<h1 class="vt">Favourites</h1><p class="sub">Tap the heart on a song to find it here.</p>`;
    return `<h1 class="vt">Favourites</h1><p class="sub">${tr.length} song${tr.length === 1 ? '' : 's'}</p>${actions()}${list(tr)}`;
  },
  album(k) {
    const a = albumsOf(lib).find(x => x.key === k);
    if (!a) return `<h1 class="vt">Album not found</h1>`;
    const d = a.tracks.reduce((s, t) => s + (t.duration || 0), 0);
    return `<div class="dh alb">${cv(a.tracks[0])}<div><h1>${esc(a.name)}</h1><p><a href="#artist/${encodeURIComponent(a.artist)}">${esc(a.artist)}</a></p><p class="alb-m">${a.tracks.length} song${a.tracks.length === 1 ? '' : 's'} · ${Math.round(d / 60)} min</p></div></div>
  <div class="btns alb-b"><button class="btn white" data-playall>${ic.play}Play</button><button class="btn" data-shufall>${ic.shuf}Shuffle</button>${offBtn('album:' + a.key)}</div><div class="alb-l">${list(a.tracks)}</div>`;
  },
  artist(n) {
    const a = artistsOf(lib).find(x => x.name === n);
    if (!a) return `<h1 class="vt">Artist not found</h1>`;
    return `<div class="dh round">${av(a.name)}<div><h1>${esc(a.name)}</h1><p>${a.tracks.length} song${a.tracks.length === 1 ? '' : 's'}</p><div class="acts"><button class="btn" data-artimg="${esc(a.name)}">${ic.plus}${(artistImg[a.name] || {}).image ? 'Change photo' : 'Add a photo'}</button><button class="btn" data-artref="${esc(a.name)}">${ic.rep}Refresh photo</button>${(artistImg[a.name] || {}).image ? `<button class="btn" data-artdel="${esc(a.name)}">Remove photo</button>` : ''}</div></div></div><input type="file" id="artfile" accept="image/*" hidden>${actions()}${list(a.tracks)}
  <h2 class="sec">Albums</h2><div class="grid">${lazy(albumsOf(a.tracks), albumCard, LZ_CARDS)}</div>`;
  },
  search(q) {
    const n = norm(q);
    if (!n) return searchHome();
    const tr = lib.filter(t => norm(t.title + ' ' + t.artist + ' ' + t.album).includes(n));
    const ars = artistsOf(lib).filter(a => norm(a.name).includes(n));
    const als = albumsOf(lib).filter(
      a =>
        norm((a.name || '') + ' ' + (a.artist || '')).includes(n) &&
        (a.tracks.length > 1 || a.name !== a.tracks[0].title),
    );
    const pls = playlists.filter(p => norm(p.name).includes(n));
    const tot = tr.length + ars.length + als.length + pls.length;
    const sh = (t, a, f) =>
      a.length ? `<h2 class="sec">${t}</h2><div class="shelf">${a.slice(0, 12).map(f).join('')}</div>` : '';
    return (
      `<h1 class="vt">Search</h1><p class="sub">${tot ? tot + ' result' + (tot === 1 ? '' : 's') : '&nbsp;'}</p>` +
      (tot
        ? sh('Artists', ars, artistCard) +
          sh('Albums', als, albumCard) +
          sh('Playlists', pls, plCard) +
          (tr.length ? `<h2 class="sec">Songs</h2>${list(tr)}` : '')
        : `<p class="sub">No results. Try another word, or <a href="#add" style="color:var(--accent)">add what you’re looking for</a>.</p>`)
    );
  },
  playlists() {
    return `<h1 class="vt">Playlists</h1><p class="sub">${playlists.length ? playlists.length + ' playlist' + (playlists.length === 1 ? '' : 's') : 'Create your first playlist to group your songs.'}</p><div class="btns"><button class="btn pri" data-newpl>${ic.plus}New playlist</button></div>${playlists.length ? `<div class="grid" style="margin-top:18px">${lazy(playlists, plCard, LZ_CARDS)}</div>` : ''}`;
  },
  playlist(id) {
    const p = playlists.find(x => x.id === id);
    if (!p)
      return `<h1 class="vt">Playlist not found</h1><p class="sub"><a href="#playlists" style="color:var(--accent)">See my playlists</a></p>`;
    const tr = pTracks(p),
      d = tr.reduce((s, t) => s + (t.duration || 0), 0);
    return `<div class="dh">${plcv(p)}<div><h1>${esc(p.name)}</h1><p>${tr.length} song${tr.length === 1 ? '' : 's'}${tr.length ? ', ' + Math.max(1, Math.round(d / 60)) + ' min' : ''}</p><div class="acts"><button class="btn" data-editpl="${esc(p.id)}">${ic.edit}Edit</button><button class="btn outred" data-delpl="${esc(p.id)}">${ic.trash}Delete playlist</button>${tr.length ? offBtn('playlist:' + p.id) : ''}</div></div></div>
  ${tr.length ? actions() + list(tr, p.id) : `<p class="sub" style="margin-top:18px">This playlist is empty. Open the <b>···</b> menu on a song and choose “Add to a playlist”.</p>`}`;
  },
  recap(a) {
    return recapView(a);
  },
  add() {
    return addView();
  },
};

let jobTimer = null,
  pv = null;
function addView() {
  return `<h1 class="vt">Add music</h1><p class="sub" id="free">&nbsp;</p>
 <div class="panel"><h3>Search YouTube</h3><div id="srcbox"></div></div>
 <div class="panel"><h3>Downloads</h3><div id="jobs"><p class="note">No downloads yet.</p></div></div>
 <div class="panel" id="trash" hidden><h3>Trash</h3><div id="trashl"></div></div>
 <div class="panel"><h3>Board status</h3><div id="health"><p class="note">Reading the board status…</p></div></div>`;
}
let status = null;

let healthT = 0;
const fmtWhen = ts =>
  ts
    ? new Intl.DateTimeFormat('en-CA', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date(ts * 1000))
    : 'n/a';
const fmtUp = s => {
  const d = Math.floor(s / 86400),
    h = Math.floor((s % 86400) / 3600),
    m = Math.floor((s % 3600) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
};
const num = (n, d) => Number(n).toLocaleString('en-CA', { maximumFractionDigits: d || 0 });
function setHealthDot(h) {
  const bad = (h.alerts || []).some(a => a.level === 'bad');
  $$('[data-r="add"]').forEach(a => a.classList.toggle('has-al', bad));
}
async function loadHealth() {
  clearTimeout(healthT);
  const el = $('#health');
  if (!el) return;
  let h;
  try {
    h = await api('health');
  } catch (e) {
    if ($('#health')) $('#health').innerHTML = `<div class="warn">${esc(e.message)}</div>`;
    return;
  }
  setHealthDot(h);
  if (!$('#health')) return;
  const al = h.alerts || [],
    work = [],
    pe = h.page_errors || [];
  if (h.norm_pending)
    work.push(
      `Volume: ${h.norm_pending} song${h.norm_pending === 1 ? '' : 's'} to level${h.norm_current ? ` (now: ${esc(h.norm_current)})` : ''}`,
    );
  if (h.thumbs_pending) work.push(`Thumbnails: ${h.thumbs_pending} waiting`);
  const rows = [
    [
      'Processor',
      [
        h.temp_c != null ? num(h.temp_c, 1) + '°C' : '',
        h.load != null ? 'load ' + num(h.load, 1) + (h.load >= 1 ? ' · busy' : '') : '',
      ]
        .filter(Boolean)
        .join(' · ') || 'n/a',
    ],
    ['Free space', `${fmtSpace(h.disk_free_mb)} of ${fmtSpace(h.disk_total_mb)}`],
    ['Free memory', h.mem_free_mb != null ? `${h.mem_free_mb} of ${h.mem_total_mb} MB` : 'n/a'],
    ['Running for', h.uptime_s != null ? fmtUp(h.uptime_s) : 'n/a'],
    [
      'yt-dlp',
      h.ytdlp
        ? esc(h.ytdlp) + (h.ytdlp_mode === 'worker' ? ' · loaded in memory' : '')
        : h.ytdlp_mode
          ? 'external program'
          : 'missing',
    ],
    [
      'Last update',
      h.update_last ? fmtWhen(h.update_last) + (h.update_ok ? '' : ' · failed') : 'timer_on' in h ? 'not yet' : 'n/a',
    ],
    ['Next update', h.update_next ? fmtWhen(h.update_next) : 'n/a'],
    [
      'Secure address',
      !h.https_port
        ? 'not set up'
        : location.protocol === 'https:'
          ? 'in use'
          : `<a class="lnk" href="https://${esc(h.https_host || location.hostname)}${h.https_port === 443 ? '' : ':' + h.https_port}${esc(location.hash)}">switch</a>` +
            (h.https_host ? '' : ` · <a class="lnk" href="beaglemusic-ca.crt">certificate</a>`),
    ],
    [
      'Backup drive',
      !h.backup_to
        ? 'not set'
        : h.backup_error
          ? 'not reachable'
          : h.backup_last
            ? fmtWhen(h.backup_last)
            : 'first copy running',
    ],
    ['Background work', work.length ? work.join('<br>') : 'Nothing waiting'],
    ['Page errors', pe.length ? `${pe.length} · <button type="button" class="lnk" data-perr>clear</button>` : 'none'],
  ];
  $('#health').innerHTML =
    (al.length
      ? al.map(a => `<div class="hs-al lv-${a.level}"><i></i><span>${esc(a.msg)}</span></div>`).join('')
      : `<div class="hs-al lv-ok"><i></i><span>All good.</span></div>`) +
    rows.map(r => `<div class="hs-row"><span>${r[0]}</span><span>${r[1]}</span></div>`).join('') +
    pe
      .map(
        e =>
          `<div class="hs-err"><b>${esc(e.message)}</b><span>${esc(e.where)} · ${esc(e.page)} · ${e.count > 1 ? e.count + ' times, ' : ''}${fmtWhen(e.last)}</span><span>${esc(e.agent)}</span></div>`,
      )
      .join('');
  healthT = setTimeout(loadHealth, work.length ? 15000 : 60000);
}

const fmtSpace = mb =>
  mb >= 1024 ? (mb / 1024).toLocaleString('en-CA', { maximumFractionDigits: 1 }) + ' GB' : Math.round(mb) + ' MB';
const freeMsg = s =>
  `${fmtSpace(s.free_mb)} free on the board · ${s.tracks} song${s.tracks === 1 ? '' : 's'} in the library`;
async function initAdd() {
  let msg;
  try {
    status = await api('status');
    msg = freeMsg(status);
  } catch (e) {
    status = null;
    msg = 'The download service is not responding.';
  }
  const f = $('#free');
  if (!f) return; // the user left the Add page during the request
  f.textContent = msg;
  drawSrc();
  pollJobs();
  loadHealth();
  loadTrash();
}
function drawSrc() {
  const b = $('#srcbox');
  if (!b) return;
  if (!status) {
    b.innerHTML = `<div class="warn">The BeagleBone service is not responding. On the board: <code>sudo systemctl status beaglemusic</code>.</div>`;
    return;
  }
  const s = status.sources.youtube || {},
    sr = s.search || s.enabled;
  b.innerHTML = `<form class="fld ac" id="ysf" autocomplete="off"><input id="ysq" placeholder="Artist, song or genre…" role="combobox" aria-expanded="false" aria-controls="ysg" aria-autocomplete="list" autocomplete="off" autocapitalize="off" spellcheck="false" ${sr ? '' : 'disabled'}><button class="btn pri" ${sr ? '' : 'disabled'}>${ic.search}Search</button><ul class="sg" id="ysg" role="listbox" hidden></ul></form>
  ${sr && !s.enabled ? '<p class="note">The board cannot download yet. See the message below.</p>' : ''}<div id="yres"></div>
  <form class="fld" id="yf" style="margin-top:18px"><input id="yu" placeholder="…or paste a YouTube video link" ${s.enabled ? '' : 'disabled'}><button class="btn pri" ${s.enabled ? '' : 'disabled'}>${ic.plus}Add</button></form>
  ${s.enabled ? '<p class="note">To avoid being blocked by YouTube, songs download one at a time, with a 1-minute pause in between and up to 5 waiting.</p>' : `<div class="warn">${esc(s.reason)}</div>`}`;
  $('#ysf').onsubmit = e => {
    e.preventDefault();
    sgHide();
    ytSearch();
  };
  sgInit();
  $('#yf').onsubmit = async e => {
    e.preventDefault();
    const u = $('#yu').value.trim();
    if (!u) return;
    try {
      await api('add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: 'youtube', url: u }),
      });
      $('#yu').value = '';
      toast('Download started');
      pollJobs();
    } catch (er) {
      toast(er.message);
    }
  };
}

let sgT = 0,
  sgN = 0,
  sgI = -1,
  sgL = [];
function sgHide() {
  const u = $('#ysg');
  if (u) {
    u.hidden = true;
    u.innerHTML = '';
  }
  const i = $('#ysq');
  if (i) i.setAttribute('aria-expanded', 'false');
  sgL = [];
  sgI = -1;
  sgN++;
}
function sgShow(list) {
  const u = $('#ysg');
  if (!u) return;
  sgL = list;
  sgI = -1;
  if (!list.length) {
    sgHide();
    return;
  }
  u.innerHTML = list.map((x, i) => `<li role="option" data-sg="${i}">${ic.search}<span>${esc(x)}</span></li>`).join('');
  u.hidden = false;
  $('#ysq').setAttribute('aria-expanded', 'true');
}
function sgPick(i) {
  const q = $('#ysq');
  if (!q || !sgL[i]) return;
  q.value = sgL[i];
  sgHide();
  ytSearch();
}
function sgMark() {
  $$('#ysg li').forEach((li, i) => {
    li.classList.toggle('on', i === sgI);
    li.setAttribute('aria-selected', i === sgI);
  });
}
function sgInit() {
  const q = $('#ysq');
  if (!q) return;
  q.addEventListener('input', () => {
    clearTimeout(sgT);
    const v = q.value.trim();
    if (v.length < 2) {
      sgHide();
      return;
    }
    const n = ++sgN;
    sgT = setTimeout(async () => {
      try {
        const d = await api('suggest?q=' + encodeURIComponent(v));
        if (n === sgN && document.activeElement === q) sgShow(d.suggestions || []);
      } catch {
        // no suggestions while typing: the search itself still works
      }
    }, 220);
  });
  q.addEventListener('keydown', e => {
    if (!sgL.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      sgI = (sgI + 1) % sgL.length;
      sgMark();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      sgI = (sgI - 1 + sgL.length) % sgL.length;
      sgMark();
    } else if (e.key === 'Enter' && sgI >= 0) {
      e.preventDefault();
      sgPick(sgI);
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      sgHide();
    }
  });
  q.addEventListener('blur', () =>
    setTimeout(() => {
      if (document.activeElement !== q) sgHide();
    }, 160),
  );
  $('#ysg').addEventListener('pointerdown', e => {
    const li = e.target.closest('[data-sg]');
    if (li) {
      e.preventDefault();
      sgPick(+li.dataset.sg);
    }
  });
}
async function ytSearch() {
  const q = $('#ysq').value.trim();
  if (!q) return;
  const r = $('#yres');
  r.innerHTML = '<div style="margin-top:14px">' + skel('rows') + '</div>';
  try {
    const d = await api('search?q=' + encodeURIComponent(q));
    r.results = d.results;
    const ok = status && status.sources.youtube.enabled;
    r.innerHTML = d.results.length
      ? d.results
          .map(
            (t, i) =>
              `<div class="sr">${cv(t, 'sm')}<div class="m"><div><b>${esc(t.title)}</b></div><div class="note" style="margin:0">${esc(t.artist)} · ${fmt(t.duration)}</div></div><div style="display:flex;gap:6px"><a class="btn" href="${esc(t.url)}" target="_blank" rel="noopener" aria-label="Open on YouTube">${ic.next}</a><button class="btn pri" data-addy="${i}" ${ok && !t.inlib ? '' : 'disabled'}>${t.inlib ? 'Already added' : ic.plus + 'Add'}</button></div></div>`,
          )
          .join('')
      : '<p class="note" style="margin-top:12px">No videos found. Try another word, or a genre (“chill”, “piano”).</p>';
  } catch (e) {
    r.innerHTML = `<div class="warn">${esc(e.message)}</div>`;
  }
}
function renderJobs(jobs) {
  const j = $('#jobs');
  if (!j) return;
  j.innerHTML = jobs.length
    ? jobs
        .map(
          x =>
            `<div class="job ${x.status}"><div>${esc(x.label)}</div><div class="msg">${esc(x.message || x.status)}</div>${x.status === 'running' ? `<div class="bar"><i style="width:${x.progress || 0}%"></i></div>` : ''}</div>`,
        )
        .join('')
    : '<p class="note">No downloads yet.</p>';
}
let lastDone = 0;
async function pollJobs() {
  clearTimeout(jobTimer);
  if (!$('#jobs')) return;
  try {
    const d = await api('jobs');
    renderJobs(d.jobs);
    const done = d.jobs.filter(j => j.status === 'done').length;
    if (done !== lastDone) {
      lastDone = done;
      await loadLib();
    }
    if (d.jobs.some(j => j.status === 'running' || j.status === 'queued')) jobTimer = setTimeout(pollJobs, 1500);
    try {
      status = await api('status');
      const f = $('#free');
      if (f) f.textContent = freeMsg(status);
    } catch {
      // the free space shows again at the next poll
    }
  } catch {
    // the board is out of reach: the offline banner says so, and the list shows again once it answers
  }
}
