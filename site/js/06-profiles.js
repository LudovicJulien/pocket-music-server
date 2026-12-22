/* Profiles and the iPhone screen fit. */
function profForm(p) {
  const pick = Math.floor(Math.random() * PCOLORS.length);
  return `<div class="fld"><input id="pname" type="text" maxlength="24" placeholder="First name" aria-label="First name" value="${esc(p ? p.name : '')}" autocomplete="off" autofocus></div><div class="swatches" role="radiogroup" aria-label="Colour">${PCOLORS.map((c, i) => `<label class="sw"><input type="radio" name="pcol" value="${c}"${(p ? p.color === c : i === pick) ? ' checked' : ''} aria-label="Colour ${i + 1}"><span style="background:${c}"></span></label>`).join('')}</div>`;
}
async function profileModal(p) {
  const body = box => ({
    name: $('#pname', box).value.trim(),
    color: ($('input[name=pcol]:checked', box) || {}).value,
  });
  return await modal(
    p
      ? {
          title: 'Edit profile',
          html:
            profForm(p) +
            `<p class="note" style="margin-top:14px">Deleting a profile also erases its favourites, history and stats.</p>`,
          actions: [
            { label: 'Cancel', cancel: true },
            { label: 'Delete', cls: 'red', kind: 'del' },
            { label: 'Save', cls: 'pri', primary: true, kind: 'save' },
          ],
          submit: async (box, a) => {
            if (a.kind === 'del') {
              await api('profiles', {
                method: 'POST',
                headers: JH,
                body: JSON.stringify({ action: 'delete', id: p.id }),
              });
              if (me && me.id === p.id) store.set('bm_me', null);
              return { deleted: true };
            }
            const r = await api('profiles', {
              method: 'POST',
              headers: JH,
              body: JSON.stringify({ action: 'update', id: p.id, ...body(box) }),
            });
            return r.profile;
          },
        }
      : {
          title: 'New profile',
          html: profForm(null),
          actions: [
            { label: 'Cancel', cancel: true },
            { label: 'Create', cls: 'pri', primary: true },
          ],
          submit: async box => {
            const b = body(box);
            if (!b.name) throw new Error('Give the profile a name.');
            return (
              await api('profiles', { method: 'POST', headers: JH, body: JSON.stringify({ action: 'create', ...b }) })
            ).profile;
          },
        },
  );
}
function whoHtml(editing) {
  const tiles =
    profiles
      .map(
        p =>
          `<button type="button" class="wtile" data-wp="${esc(p.id)}"><span class="wav" style="${avStyle(p.color)}">${esc(ini(p.name))}</span><span class="wn">${esc(p.name)}</span><span class="wed">${ic.edit}</span></button>`,
      )
      .join('') +
    (profiles.length < 12
      ? `<button type="button" class="wtile wnew" data-wnew><span class="wav">${ic.plus}</span><span class="wn">New profile</span></button>`
      : '');
  return `<div class="who-in"><h1>Who’s listening?</h1><div class="who-grid${editing ? ' editing' : ''}">${tiles}</div><div class="who-act">${profiles.length ? `<button type="button" class="btn" data-wedit>${editing ? 'Done' : 'Edit profiles'}</button>` : ''}${me ? '<button type="button" class="btn" data-wcancel>Cancel</button>' : ''}</div></div>`;
}
function chooseProfile() {
  return new Promise(res => {
    const w = $('#who');
    let editing = false;
    w.hidden = false;
    document.body.classList.add('who-open');
    const draw = () => {
      w.innerHTML = whoHtml(editing);
      const f = $('.wtile', w);
      f && f.focus({ preventScroll: true });
    };
    const done = p => {
      w.hidden = true;
      w.onclick = null;
      document.body.classList.remove('who-open');
      res(p);
    };
    w.onclick = async e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.hasAttribute('data-wedit')) {
        editing = !editing;
        draw();
        return;
      }
      if (b.hasAttribute('data-wcancel')) {
        done(null);
        return;
      }
      if (b.hasAttribute('data-wnew')) {
        const p = await profileModal(null);
        if (p) {
          await loadProfiles();
          done(Object.assign({}, p, { created: true }));
        }
        return;
      }
      const p = profiles.find(x => x.id === b.dataset.wp);
      if (!p) return;
      if (editing) {
        const r = await profileModal(p);
        if (r) {
          await loadProfiles();
          if (r.deleted && me && me.id === p.id) {
            store.set('bm_me', null);
            location.reload();
            return;
          }
          draw();
        }
        return;
      }
      done(p);
    };
    draw();
    if (!profiles.length) $('[data-wnew]', w).click();
  });
}
async function switchProfile() {
  const p = await chooseProfile();
  if (!p) return;
  if (me && me.id === p.id) {
    me = p;
    store.set('bm_me', { id: p.id, name: p.name, color: p.color });
    renderMe();
    return;
  }
  flushAll();
  if (p.created) markMigrate(p.id);
  store.set('bm_me', { id: p.id, name: p.name, color: p.color });
  location.reload();
}
/* local data from before profiles goes to the first profile created on this device */
const hasLegacy = () => ['favs', 'plays', 'hist', 'resume'].some(k => store.get(k, null) != null);
function markMigrate(id) {
  if (!store.get('bm_mig', false) && hasLegacy()) store.set('bm_migrate', id);
}
function migrateLegacy() {
  if (store.get('bm_migrate', null) !== me.id) return;
  const d = {
    favs: store.get('favs', []),
    plays: store.get('plays', {}),
    hist: store.get('hist', []),
    resume: store.get('resume', null),
  };
  PD = Object.assign(
    { favs: [], plays: {}, hist: [], resume: null, yr: {}, ts: 0 },
    {
      favs: Array.isArray(d.favs) ? d.favs : [],
      plays: d.plays && typeof d.plays === 'object' ? d.plays : {},
      hist: Array.isArray(d.hist) ? d.hist : [],
      resume: d.resume && d.resume.q ? Object.assign({ ts: Date.now() }, d.resume) : null,
      ts: Date.now(),
    },
  );
  store.set('pd:' + me.id, PD);
  ['favs', 'plays', 'hist', 'resume'].forEach(k => {
    bestEffort(() => localStorage.removeItem(k));
  });
  favs = new Set(PD.favs);
  plays = PD.plays;
  store.set('bm_mig', true);
  store.set('bm_migrate', null);
  pushNow(false);
}
function openMeMenu(btn) {
  openChoice(
    me ? me.name : 'Profile',
    [
      { id: 'recap', label: 'My recap' },
      { id: 'theme', label: 'Colours from cover art', on: themeOn },
      { id: 'hap', label: 'Haptic feedback', on: hapOn },
      { id: 'switch', label: 'Switch profile' },
    ],
    btn.getBoundingClientRect(),
    id => {
      if (id === 'switch') switchProfile();
      else if (id === 'recap') location.hash = '#recap';
      else if (id === 'hap') {
        hapOn = !hapOn;
        store.set('hap', hapOn);
        hap();
        toast(hapOn ? 'Haptic feedback on' : 'Haptic feedback off');
      } else if (id === 'theme') {
        themeOn = !themeOn;
        store.set('theme', themeOn);
        applyTheme(null);
        toast(themeOn ? 'Colours from cover art on' : 'Colours from cover art off');
      }
    },
  );
}

async function adminDo(fn) {
  try {
    return await fn();
  } catch (e) {
    toast(e.message);
  }
}
function rerender() {
  const m = $('#main'),
    y = m.scrollTop;
  route();
  m.style.scrollBehavior = 'auto';
  m.scrollTop = y;
  m.style.scrollBehavior = '';
}

/* a song picked by hand replaces the copy Autoplay had added */
function unAuto(t) {
  const i = queue.findIndex((x, k) => k > qi && x.id === t.id);
  if (i > 0 && autoIds.has(t.id)) queue.splice(i, 1);
  if (cur().id !== t.id) autoIds.delete(t.id);
}
function playNext(t) {
  if (!cur()) {
    playList([t], t.id);
    return toast('Playing: ' + t.title);
  }
  unAuto(t);
  const c = cur(),
    bi = base.indexOf(c);
  queue.splice(qi + 1, 0, t);
  base.splice(bi >= 0 ? bi + 1 : base.length, 0, t);
  renderQueue();
  toast('Playing next: ' + t.title);
}
function playLast(t) {
  if (!cur()) {
    playList([t], t.id);
    return toast('Playing: ' + t.title);
  }
  unAuto(t);
  queue.splice(autoAt(), 0, t);
  base.push(t);
  renderQueue();
  toast('Added to the end of the queue: ' + t.title);
}
function purge(id) {
  xfCancel();
  const c = cur(),
    was = !!c && c.id === id,
    idx = queue.slice(0, Math.max(qi, 0)).filter(t => t.id !== id).length;
  queue = queue.filter(t => t.id !== id);
  base = base.filter(t => t.id !== id);
  favs.delete(id);
  pdSave();
  if (!queue.length) {
    qi = -1;
    audio.pause();
    audio.removeAttribute('src');
    ui();
    return;
  }
  if (was) {
    if (idx < queue.length) {
      qi = idx;
      playTrack(cur());
    } else {
      audio.pause();
      audio.removeAttribute('src');
      qi = -1;
      ui();
    }
  } else {
    qi = idx;
    ui();
  }
}

/* Home-screen app on iPhone: the web view covers the screen, but fixed elements stop short of the bottom by the
   height of the status bar. Measure the difference and let the CSS make up for it; 0 once iOS gets it right. */
function fitScreen() {
  if (!navigator.standalone) return;
  const st = document.documentElement.style;
  if (innerWidth > innerHeight) {
    st.removeProperty('--full');
    st.removeProperty('--gap');
    return;
  }
  st.setProperty('--full', screen.height + 'px');
  const p = document.createElement('div');
  p.style.cssText = 'position:fixed;inset:0;visibility:hidden;pointer-events:none';
  document.body.appendChild(p);
  const gap = Math.round(screen.height - p.getBoundingClientRect().height);
  p.remove();
  st.setProperty('--gap', (gap > 0 && gap < 100 ? gap : 0) + 'px');
}
fitScreen();
addEventListener('resize', fitScreen);
addEventListener('pageshow', fitScreen);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) setTimeout(fitScreen, 300);
});
setTimeout(fitScreen, 600);
const MQ = matchMedia('(max-width:760px)');
const TOUCH = matchMedia('(pointer:coarse)').matches;
let menuEl = null;
