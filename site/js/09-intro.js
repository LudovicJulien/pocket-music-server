/* The end of the opening animation (see 07-intro.css): once the app is drawn, the record flies past the viewer and the
   app shows behind it. */
const INTRO_EXIT_MS = 480,
  INTRO_ENTRANCE_MAX_MS = 1500;
/* the app also reloads itself, to change profile for example: only entering it plays the opening */
if (performance.getEntriesByType('navigation')[0]?.type === 'reload') $('#intro').remove();
async function leaveIntro() {
  const intro = $('#intro');
  if (!intro || intro.classList.contains('out')) return;
  intro.classList.add('out');
  const disc = $('.in-disc', intro),
    timing = { duration: INTRO_EXIT_MS, fill: 'forwards' };
  await Promise.race([Promise.allSettled(disc.getAnimations().map(a => a.finished)), sleep(INTRO_ENTRANCE_MAX_MS)]);
  if (CAN_ANIMATE) {
    disc.animate([{ transform: 'scale(1) rotateX(-304deg)' }, { transform: 'scale(7) rotateX(-360deg)' }], {
      ...timing,
      easing: 'cubic-bezier(0.6, 0, 0.9, 0.6)',
    });
    disc.animate([{ opacity: 1 }, { opacity: 1, offset: 0.45 }, { opacity: 0 }], timing);
  }
  $$('.in-back,.in-glow,.in-tile', intro).forEach(e =>
    e.animate([{ offset: 0.3, opacity: getComputedStyle(e).opacity }, { opacity: 0 }], timing),
  );
  await sleep(INTRO_EXIT_MS);
  intro.remove();
}
