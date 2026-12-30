# Features

The steps from picking a song to having it in the library:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/song-dark.png">
  <img src="../images/song.png" alt="Six steps. 1, choose: a search result or a pasted link. 2, wait: 5 songs at most, 60 seconds between two. 3, download: yt-dlp takes the audio and the image. 4, identify: artist and title, with Deezer if YouTube has no album. 5, listen: the song is in the library. 6, polish: in the background, ffmpeg makes the thumbnails, then evens the volume." width="880">
</picture>

- **Add music** from the Add page: one field takes a YouTube search (with suggestions while you type) or a pasted link. Tap a result's picture to hear its 30-second preview. Downloads go through a queue, one at a time, with a 60-second pause between two downloads and at most 5 waiting, so YouTube does not flag the board.
- **Clean metadata.** Artist names are taken from YouTube's artist field, then from the channel when the video title names it too, then from "Artist - Title" in the title, then from the channel alone, with record labels filtered out. When YouTube does not know the album, the board asks Deezer for the album and its cover.
- **Edit a track.** Title, artist and album can be corrected from the track menu, by hand or with a Deezer lookup that also offers the cover.
- **Artist photos** come from the artist's official YouTube channel (800 px), or from Deezer. A photo uploaded by hand is never replaced.
- **Square covers.** When Deezer has no cover, the board crops the YouTube thumbnail to a square and removes its black bars, so the phone's lock screen shows it full size.
- **Equal volume.** With ffmpeg installed, the board measures each track (EBU R128) and re-encodes those more than 1.5 dB away from -14 LUFS. The gain goes into the file rather than through Web Audio, because on iPhone Web Audio playback can stop when the screen locks. It takes about 2 minutes per track on the board, in the background.
- **Playback.** A queue you can reorder by dragging, shuffle, repeat, and lock-screen controls. When the queue runs out, Autoplay (the ∞ button) continues with similar songs from the library. The next track is downloaded while the current one plays. Crossfade (2 to 12 seconds) is available except on iPhone, where iOS does not let a page set the volume. In Safari, an AirPlay button picks the speaker.
- **Playlists** with their own image, either a preset or a photo from the phone. Drag tracks to reorder them.
- **Touch gestures.** Swipe a track right to play it next or left to make it a favourite, hold it to open its menu, and swipe the player to change tracks. To go back, swipe right from the left edge, or from any part of a page that has no track or scrolling shelf under the finger. In the iPhone home-screen app, swiping left from the right edge does not reopen the page you left, as it would in Safari.
- **Profiles.** Up to 12 listeners. Each has their own favourites, play counts, resume position and yearly recap, stored on the board and synced across devices. The app's buttons and icons take the colour chosen for the profile; the background follows the cover that plays.
- **A library for each profile.** Each profile has its own songs, albums and playlists, and sees only those. The board keeps one copy of a song, whoever asked for it: when a search result or a pasted link is already on the board, adding it puts it in your library at once, without a download. Deleting a song takes it out of your library only, and the board keeps it as long as another profile has it. A song's title, artist, album and cover are the same for everyone. When you update from a version with one shared library, every profile keeps all the songs and playlists that were there, and those playlists stay shared. New profiles start with an empty library.
- **From other profiles.** The home page suggests the latest songs that only other profiles have. Tap a cover to listen to the whole song, and "Add" to put it in your library.
- **For you.** Suggestions around the artists a profile plays most, plus a few related artists from Deezer that are not in your library yet. Refreshed every 6 hours, or 30 minutes after the last refresh when a track was added. Tap a cover to hear a 30-second preview from Deezer in the app. The song that was playing pauses, then resumes. When Deezer does not have the song, a message says so and the next tap opens it on YouTube.
- **Offline listening.** Download a song from its ⋯ menu, or an album or a playlist from its page, and it plays without the board, at home with the board off or away from the Wi-Fi. The app itself opens without the board too: the service worker keeps the page, and IndexedDB a copy of the library. Songs added later to a downloaded playlist come along, and Library, Downloaded lists what is on the phone, what is still coming and the space each album takes. Needs the secure address (see [Security](security.md)).
- **Trash.** A track deleted by the last profile that had it stays 7 days in that profile's trash, on the Add page, and can be restored to its place in the library and playlists. When space runs out, the oldest deleted tracks go first.
- **Board status** at the bottom of the Add page: free space, memory, load, uptime, yt-dlp version, update dates, background work, alerts (a missing or outdated Node, for example), and the JavaScript errors phones ran into, with the page and the device. A red dot on the Add tab flags a serious problem.

## iPhone home screen

In Safari, tap Share, then "Add to Home Screen". The app then opens full screen with its own icon and launch screen. The home page shows this tip on iPhone until you dismiss it or install the app.
