/* The 30-second clips of "For you", played on their card. The clip has an audio element of its own: the song of the
   player pauses meanwhile, and neither the queue nor the play counts change. */
const previewAudio = new Audio();
let activePreview = null /* { button, request, url }: url is empty until the clip has arrived */,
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
/* null when Deezer does not have the song */
async function fetchClip(track, signal) {
  const query = new URLSearchParams({ title: track.title, channel: track.artist, duration: track.duration });
  const answer = await fetch('api/preview?' + query, { signal });
  if (answer.status === 404) return null;
  if (!answer.ok) throw new Error('Error ' + answer.status);
  return answer.blob();
}
function playClip(clip) {
  activePreview.url = previewAudio.src = URL.createObjectURL(clip);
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
    const clip = await fetchClip(track, current.request.signal);
    if (activePreview !== current) return;
    if (clip) return await playClip(clip);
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
