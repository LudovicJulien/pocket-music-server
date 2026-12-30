/* Profiles and the iPhone screen fit. */
function profileForm(p) {
  const pick = Math.floor(Math.random() * PROFILE_COLORS.length);
  return `<div class="fld"><input id="pname" type="text" maxlength="24" placeholder="First name" aria-label="First name" value="${escapeHtml(p ? p.name : '')}" autocomplete="off"${p ? '' : ' autofocus'}></div><div class="swatches" role="radiogroup" aria-label="Colour">${PROFILE_COLORS.map((c, i) => `<label class="sw"><input type="radio" name="pcol" value="${c}"${(p ? p.color === c : i === pick) ? ' checked' : ''} aria-label="Colour ${i + 1}"><span style="background:${c}"></span></label>`).join('')}</div>`;
}
async function profileModal(p) {
  const body = box => ({
    name: $('#pname', box).value.trim(),
    color: ($('input[name=pcol]:checked', box) || {}).value,
  });
  const answer = await openModal(
    p
      ? {
          title: 'Edit profile',
          html: profileForm(p),
          actions: [
            { label: 'Cancel', cancel: true },
            { label: 'Delete', cls: 'red', kind: 'del' },
            { label: 'Save', cls: 'pri', primary: true, kind: 'save' },
          ],
          submit: async (box, a) => {
            if (a.kind === 'del') return { toDelete: true };
            const r = await api('profiles', {
              method: 'POST',
              headers: JSON_HEADERS,
              body: JSON.stringify({ action: 'update', id: p.id, ...body(box) }),
            });
            return r.profile;
          },
        }
      : {
          title: 'New profile',
          html: profileForm(null),
          actions: [
            { label: 'Cancel', cancel: true },
            { label: 'Create', cls: 'pri', primary: true },
          ],
          submit: async box => {
            const b = body(box);
            if (!b.name) throw new Error('Give the profile a name.');
            return (
              await api('profiles', {
                method: 'POST',
                headers: JSON_HEADERS,
                body: JSON.stringify({ action: 'create', ...b }),
              })
            ).profile;
          },
        },
  );
  return answer && answer.toDelete ? confirmDeleteProfile(p) : answer;
}
/* { deleted: true }, or null when the person changes their mind */
function confirmDeleteProfile(p) {
  return openModal({
    danger: true,
    icon: icons.warn,
    title: 'Delete this profile?',
    html: `<p>“<b>${escapeHtml(p.name)}</b>” will lose its favourites, history, stats and the playlists only it has. Its songs stay on the board for the other profiles.</p><p class="note">You can restore it for 7 days, at the bottom of the Add page.</p>`,
    actions: [
      { label: 'Cancel', cancel: true, focus: true },
      { label: 'Delete profile', cls: 'red', primary: true },
    ],
    submit: async () => {
      await api('profiles', {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ action: 'delete', id: p.id }),
      });
      if (profile && profile.id === p.id) {
        profile.deleted = true;
        store.set('bm_me', null);
      }
      return { deleted: true };
    },
  });
}
function profilesHtml(editing) {
  const tiles =
    profiles
      .map(
        p =>
          `<button type="button" class="wtile" data-wp="${escapeHtml(p.id)}"><span class="wav" style="${profileColors(p.color)}">${escapeHtml(initialOf(p.name))}</span><span class="wn">${escapeHtml(p.name)}</span><span class="wed">${icons.edit}</span></button>`,
      )
      .join('') +
    (profiles.length < 12
      ? `<button type="button" class="wtile wnew" data-wnew><span class="wav">${icons.plus}</span><span class="wn">New profile</span></button>`
      : '');
  return `<div class="who-in"><h1>Who’s listening?</h1><div class="who-grid${editing ? ' editing' : ''}">${tiles}</div><div class="who-act">${profiles.length ? `<button type="button" class="btn" data-wedit>${editing ? 'Done' : 'Edit profiles'}</button>` : ''}${profile ? '<button type="button" class="btn" data-wcancel>Cancel</button>' : ''}</div></div>`;
}
function chooseProfile() {
  return new Promise(res => {
    const w = $('#who');
    let editing = false;
    w.hidden = false;
    document.body.classList.add('who-open');
    const draw = () => {
      w.innerHTML = profilesHtml(editing);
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
          if (r.deleted && profile && profile.id === p.id) {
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
  if (profile && profile.id === p.id) {
    profile = p;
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
  if (store.get('bm_migrate', null) !== profile.id) return;
  const d = {
    favs: store.get('favs', []),
    plays: store.get('plays', {}),
    hist: store.get('hist', []),
    resume: store.get('resume', null),
  };
  listening = Object.assign(
    { favs: [], plays: {}, hist: [], resume: null, yr: {}, ts: 0 },
    {
      favs: Array.isArray(d.favs) ? d.favs : [],
      plays: d.plays && typeof d.plays === 'object' ? d.plays : {},
      hist: Array.isArray(d.hist) ? d.hist : [],
      resume: d.resume && d.resume.q ? Object.assign({ ts: Date.now() }, d.resume) : null,
      ts: Date.now(),
    },
  );
  store.set('pd:' + profile.id, listening);
  ['favs', 'plays', 'hist', 'resume'].forEach(k => {
    bestEffort(() => localStorage.removeItem(k));
  });
  favs = new Set(listening.favs);
  playCounts = listening.plays;
  store.set('bm_mig', true);
  store.set('bm_migrate', null);
  pushNow(false);
}
function openMeMenu(btn) {
  openChoice(
    profile ? profile.name : 'Profile',
    [
      { id: 'recap', label: 'My recap' },
      { id: 'theme', label: 'Background from cover art', on: themeOn },
      { id: 'hap', label: 'Haptic feedback', on: hapticsOn },
      { id: 'switch', label: 'Switch profile' },
    ],
    btn.getBoundingClientRect(),
    id => {
      if (id === 'switch') switchProfile();
      else if (id === 'recap') openPage('#recap');
      else if (id === 'hap') {
        hapticsOn = !hapticsOn;
        store.set('hap', hapticsOn);
        haptic();
        toast(hapticsOn ? 'Haptic feedback on' : 'Haptic feedback off');
      } else if (id === 'theme') {
        themeOn = !themeOn;
        store.set('theme', themeOn);
        applyTheme(null);
        toast(themeOn ? 'Background from cover art on' : 'Background from cover art off');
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
function keepPicked(t) {
  const i = queue.findIndex((x, k) => k > queueIndex && x.id === t.id);
  if (i > 0 && autoIds.has(t.id)) queue.splice(i, 1);
  if (currentTrack().id !== t.id) autoIds.delete(t.id);
}
function playNext(track) {
  if (!currentTrack()) {
    playList([track], track.id);
    return toast('Playing: ' + track.title);
  }
  keepPicked(track);
  const c = currentTrack(),
    bi = listOrder.indexOf(c);
  queue.splice(queueIndex + 1, 0, track);
  listOrder.splice(bi >= 0 ? bi + 1 : listOrder.length, 0, track);
  renderQueue();
  toast('Playing next: ' + track.title);
}
function playLast(track) {
  if (!currentTrack()) {
    playList([track], track.id);
    return toast('Playing: ' + track.title);
  }
  keepPicked(track);
  queue.splice(autoAt(), 0, track);
  listOrder.push(track);
  renderQueue();
  toast('Added to the end of the queue: ' + track.title);
}
function removeFromQueue(id) {
  cancelCrossfade();
  const c = currentTrack(),
    was = !!c && c.id === id,
    idx = queue.slice(0, Math.max(queueIndex, 0)).filter(t => t.id !== id).length;
  queue = queue.filter(t => t.id !== id);
  listOrder = listOrder.filter(t => t.id !== id);
  favs.delete(id);
  saveListening();
  if (!queue.length) {
    queueIndex = -1;
    audio.pause();
    audio.removeAttribute('src');
    showTrack();
    return;
  }
  if (was) {
    if (idx < queue.length) {
      queueIndex = idx;
      playTrack(currentTrack());
    } else {
      audio.pause();
      audio.removeAttribute('src');
      queueIndex = -1;
      showTrack();
    }
  } else {
    queueIndex = idx;
    showTrack();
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
const PHONE = matchMedia('(max-width:760px)');
const IS_TOUCH = matchMedia('(pointer:coarse)').matches;
let openMenuEl = null;
