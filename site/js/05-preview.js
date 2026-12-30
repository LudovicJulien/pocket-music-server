/* What plays on the card of a suggestion before it is added: a 30-second clip, or the whole song when the board has it
   for another profile. It has an audio element of its own: the song of the player pauses meanwhile, and neither the queue nor the play counts change. */
const previewAudio = new Audio();
let activePreview = null /* { button, request, url }: url is empty until there is something to play */,
  songAwaitsPreview = false;

function markPreview(button, state) {
  button.classList.toggle('loading', state === 'loading');
  button.classList.toggle('playing', state === 'playing');
  button.style.setProperty('--p', 0);
  button.setAttribute('aria-pressed', state !== 'idle');
  $('.dpl', button).innerHTML = state === 'playing' ? icons.pause : icons.play;
}
function closePreview() {
  if (!activePreview) return;
  const { button, request, url } = activePreview;
  activePreview = null;
  request.abort();
  previewAudio.pause();
  previewAudio.removeAttribute('src');
  if (url) URL.revokeObjectURL(url);
  markPreview(button, 'idle');
}
function stopPreview() {
  closePreview();
  if (songAwaitsPreview) resume();
  songAwaitsPreview = false;
}
/* the person started a song: it takes over from the clip */
function yieldToSong() {
  songAwaitsPreview = false;
  closePreview();
}
/* Search results name the song the board has in "track"; the songs of the other profiles are the board's own. */
const songOnBoard = track => board.byId.get(track.track || track.id);
/* the address of what to play, null when Deezer does not have the song */
async function previewUrl(track, signal) {
  const song = songOnBoard(track);
  if (song) return song.file;
  const query = new URLSearchParams({ title: track.title, channel: track.artist, duration: track.duration });
  const answer = await fetch('api/preview?' + query, { signal });
  if (answer.status === 404) return null;
  if (!answer.ok) throw new Error('Error ' + answer.status);
  return URL.createObjectURL(await answer.blob());
}
function playPreview(url) {
  activePreview.url = previewAudio.src = url;
  bestEffort(() => (previewAudio.volume = volume));
  if (!audio.paused) {
    songAwaitsPreview = true;
    audio.pause();
  }
  markPreview(activePreview.button, 'playing');
  return previewAudio.play();
}
const watchOnYoutube = track => window.open(track.url, '_blank', 'noopener');
/* from now on, the card leads to YouTube */
function offerYoutube(button, track) {
  button.dataset.dyt = button.dataset.dpv;
  delete button.dataset.dpv;
  button.removeAttribute('aria-pressed');
  button.setAttribute('aria-label', `Watch ${track.title} on YouTube`);
  $('.dpl', button).innerHTML = icons.ext;
  toast('No preview for this song. Tap to watch it on YouTube', () => watchOnYoutube(track));
}
async function togglePreview(button, track) {
  if (activePreview && activePreview.button === button) return stopPreview();
  closePreview();
  /* iOS only lets an element play later, once the clip has arrived, if the tap itself has used it */
  previewAudio.load();
  const current = (activePreview = { button, request: new AbortController(), url: '' });
  markPreview(button, 'loading');
  try {
    const url = await previewUrl(track, current.request.signal);
    if (activePreview !== current) return;
    if (url) return await playPreview(url);
    stopPreview();
    offerYoutube(button, track);
  } catch {
    /* closing a preview makes its download or its playback fail: only the current one is worth a message */
    if (activePreview !== current) return;
    stopPreview();
    toast('Can’t play this preview. Try again in a moment.');
  }
}
previewAudio.addEventListener('ended', stopPreview);
previewAudio.addEventListener('timeupdate', () => {
  if (activePreview && previewAudio.duration)
    activePreview.button.style.setProperty('--p', previewAudio.currentTime / previewAudio.duration);
});
