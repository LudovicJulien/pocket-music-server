"""Browser tests: the real page and service (dev.py) on a small library, in Chromium and in WebKit, Safari's engine,
on an iPhone-sized touch screen.

Run with  sh scripts/e2e.sh  (in the Playwright Docker image, which has both browsers and what they need).
"""

import base64
import io
import json
import os
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import time
import types
import unittest
import urllib.request
import wave
import zlib

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROFILE = "Tester"
ALBUMS = (("Night Drive", "Neon Coast", "#7b2ff7"), ("Low Tide", "Harbour", "#0a84ff"))
# no outbound traffic: suggestions and photos from Deezer fail fast instead of reaching the Internet
DEAD_PROXY = "http://127.0.0.1:9"


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def png(rgb, size=64):
    row = b"\0" + bytes(rgb) * size
    raw = zlib.compress(row * size)

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    header = struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", raw) + chunk(b"IEND", b"")


def silence(seconds):
    """A silent WAV file."""
    rate = 8000
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(bytes(2 * rate * seconds))
    return out.getvalue()


def seed(www):
    """Two albums of three songs and two singles, with covers."""
    for sub in ("music", "covers", "thumbs"):
        os.makedirs(os.path.join(www, sub), exist_ok=True)
    songs = [(album, artist, color, f"{album} {n}") for album, artist, color in ALBUMS for n in (1, 2, 3)]
    songs += [("", "Solo", "#30d158", "Single A"), ("", "Duo", "#ff9f0a", "Single B")]
    tracks = []
    for i, (album, artist, color, title) in enumerate(songs):
        tid = f"yt-e2e{i:07d}"
        with open(os.path.join(www, "music", tid + ".m4a"), "wb") as f:
            f.write(silence(30))
        for path in (f"covers/{tid}.png", f"thumbs/{tid}.png", f"thumbs/{tid}@400.png", f"thumbs/{tid}@800.png"):
            with open(os.path.join(www, path), "wb") as f:
                f.write(png(bytes.fromhex(color[1:])))
        tracks.append(
            {
                "id": tid,
                "title": title,
                "artist": artist,
                "album": album,
                "duration": 180 + i,
                "file": f"music/{tid}.m4a",
                "cover": f"covers/{tid}.png",
                # the copies the board makes of the cover: the server keeps them only all together
                "thumb": f"thumbs/{tid}.png",
                "card": f"thumbs/{tid}@400.png",
                "large": f"thumbs/{tid}@800.png",
                "color": color,
                "source": "YouTube",
                "url": "https://www.youtube.com/watch?v=" + tid[3:],
                "added": f"2026-01-{i + 1:02d}",
                "norm": 1,
                "lufs": -14.0,
                "gain": 0.0,
            }
        )
    with open(os.path.join(www, "library.json"), "w", encoding="utf-8") as f:
        json.dump({"tracks": tracks, "playlists": []}, f)


class Board:
    """dev.py on a temporary folder: the page as nginx serves it, and the service behind /api/."""

    def __init__(self):
        self.dir = tempfile.mkdtemp(prefix="bm-e2e-")
        self.port, api_port = free_port(), free_port()
        www = os.path.join(self.dir, "www")
        shutil.copytree(os.path.join(ROOT, "site"), www)
        seed(www)
        config = {
            "library_dir": www,
            "data_dir": os.path.join(self.dir, "data"),
            "min_free_mb": 1,
            "ytdlp": "/nonexistent/yt-dlp",
            "youtube_api_key": "",
        }
        with open(os.path.join(self.dir, "config.json"), "w", encoding="utf-8") as f:
            json.dump(config, f)
        env = dict(
            os.environ,
            BM_DEV_DIR=self.dir,
            PORT=str(self.port),
            API_PORT=str(api_port),
            http_proxy=DEAD_PROXY,
            https_proxy=DEAD_PROXY,
            HTTP_PROXY=DEAD_PROXY,
            HTTPS_PROXY=DEAD_PROXY,
            no_proxy="127.0.0.1,localhost",
            NO_PROXY="127.0.0.1,localhost",
        )
        self.log = open(os.path.join(self.dir, "dev.log"), "wb")  # noqa: SIM115 (open while the board runs)
        self.proc = subprocess.Popen(
            [sys.executable, os.path.join(ROOT, "scripts", "dev.py")],
            cwd=ROOT,
            env=env,
            stdout=self.log,
            stderr=subprocess.STDOUT,
        )
        self.url = f"http://localhost:{self.port}/"
        for _ in range(100):
            try:
                self.api("GET", "status")
                break
            except OSError:
                if self.proc.poll() is not None:
                    raise RuntimeError("dev.py exited:\n" + self.output()) from None
                time.sleep(0.1)
        else:
            raise RuntimeError("dev.py did not start:\n" + self.output())

    def api(self, method, path, body=None):
        return self.fetch(method, "api/" + path, body)

    def fetch(self, method, path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.url + path, data=data, method=method)
        req.add_header("Content-Type", "application/json")
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(req, timeout=10) as r:
            return json.loads(r.read() or b"{}")

    def output(self):
        with open(os.path.join(self.dir, "dev.log"), encoding="utf-8", errors="replace") as f:
            return f.read()

    def stop(self):
        self.proc.terminate()
        try:
            self.proc.wait(10)
        except subprocess.TimeoutExpired:
            self.proc.kill()
        self.log.close()
        shutil.rmtree(self.dir, ignore_errors=True)


# the board and Playwright, shared by every test of the module
shared = types.SimpleNamespace()


def setUpModule():
    shared.board = Board()
    shared.board.api("POST", "profiles", {"action": "create", "name": PROFILE, "color": "#ff2d55"})
    shared.playwright = sync_playwright().start()


def tearDownModule():
    shared.playwright.stop()
    shared.board.stop()


# what a page change looks like on the first frame the flying cover shows: the keyframes of its move, the opacity
# of the new page, and how many View Transition animations run alongside (Safari draws them without 3D)
FLIGHT_WATCH = """() => { window.flightFrames = new Promise(done => { const look = () => {
  const el = document.querySelector('.flight'), move = el && el.getAnimations()[0];
  if (move) done({
    frames: move.effect.getKeyframes().map(k => k.transform),
    page: getComputedStyle(document.querySelector('#main')).opacity,
    transitions: document.getAnimations()
      .filter(a => a.effect && (a.effect.pseudoElement || '').startsWith('::view-transition')).length,
  }); else requestAnimationFrame(look);
}; look(); }); }"""
FLIGHT = "Promise.race([window.flightFrames, new Promise(r => setTimeout(() => r(null), 3000))])"


class AppTest:
    """The tests, run once per browser by the classes at the end."""

    ENGINE = ""

    @classmethod
    def setUpClass(cls):
        cls.browser = getattr(shared.playwright, cls.ENGINE).launch()

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()

    def setUp(self):
        self.context = self.browser.new_context(
            viewport={"width": 390, "height": 844}, device_scale_factor=3, is_mobile=True, has_touch=True
        )
        self.page = self.context.new_page()
        self.errors, self.expected = [], ""
        self.page.on("pageerror", lambda e: self.errors.append(f"{e}"))
        self.page.on("console", lambda m: m.type == "error" and self.errors.append(m.text))
        self.page.goto(shared.board.url + "#albums")
        self.page.get_by_text(PROFILE, exact=True).click()
        self.page.wait_for_selector("a.card[href^='#album']")

    def tearDown(self):
        self.context.close()
        self.assertEqual([e for e in self.errors if not (self.expected and self.expected in e)], [])

    def wait_idle(self):
        """Until no page change is running."""
        self.page.wait_for_function(
            "() => !document.querySelector('.flight') && !document.querySelector('#main').getAnimations().length",
            timeout=5000,
        )
        self.page.wait_for_timeout(150)

    def open_album(self):
        self.page.locator("a.card[href^='#album']").first.click()
        self.page.wait_for_selector("#view .dh")
        self.wait_idle()

    def test_the_opening_starts_as_the_launch_image_and_leaves(self):
        # reopened with a known profile, as from the home screen
        self.page.goto("about:blank")
        self.page.goto(shared.board.url + "#home", wait_until="commit")
        self.page.wait_for_selector(".in-disc", state="attached")
        boxes = self.page.evaluate(
            """() => {
            for (const a of document.querySelector('#intro').getAnimations({ subtree: true })) {
                a.pause();
                a.currentTime = 0;
            }
            return ['.in-tile', '.in-disc'].map(s => {
                const b = document.querySelector(s).getBoundingClientRect();
                return [b.width, b.x + b.width / 2, b.y + b.height / 2].map(Math.round);
            });
        }"""
        )
        # site/splash: a 104px tile and an 80px record, in the middle of the screen
        self.assertEqual(boxes, [[104, 195, 422], [80, 195, 422]])
        self.page.evaluate("document.querySelector('#intro').getAnimations({ subtree: true }).forEach(a => a.play())")
        self.page.wait_for_selector("#intro", state="detached", timeout=8000)
        self.page.locator("#view a.card").first.wait_for()
        # the app reloads itself to change profile: that is not entering it
        self.page.reload()
        self.page.wait_for_selector("#view a.card")
        self.assertEqual(self.page.locator("#intro").count(), 0)

    def test_every_page_opens(self):
        for h in ("#home", "#library", "#albums", "#artists", "#songs", "#playlists", "#favs", "#add", "#search"):
            self.page.evaluate("h => { location.hash = h }", h)
            self.page.wait_for_function("h => location.hash === h", arg=h)
            self.wait_idle()
            self.assertTrue(self.page.locator("#view").inner_text().strip(), h)
        self.page.evaluate("location.hash = '#albums'")
        self.wait_idle()
        self.open_album()
        self.assertIn("Night Drive 1", self.page.locator("#view").inner_text())

    def test_back_button_returns_with_the_dock_in_place(self):
        self.open_album()
        dock = self.page.locator("#tabbar").bounding_box()
        self.page.locator(".mback").first.click()
        # during the page change, then after it
        for _ in range(2):
            self.assertTrue(self.page.locator("#tabbar").is_visible())
            self.assertEqual(self.page.locator("#tabbar").bounding_box(), dock)
            self.page.wait_for_timeout(200)
        self.wait_idle()
        self.assertEqual(self.page.evaluate("location.hash"), "#albums")

    def test_the_texts_keep_their_size_during_a_page_change(self):
        # the class set on the page during a change was once also the class of page titles: every text took the
        # titles' tighter letter spacing, then sprang back wider when the change ended
        look = """() => [...document.querySelectorAll('#view .dh p, #view .row .rt')]
            .map(e => { const s = getComputedStyle(e); return [s.fontWeight, s.letterSpacing, s.fontSize]; })"""
        self.page.locator("a.card[href^='#album']").first.click()
        self.page.wait_for_selector(".flight", state="attached")
        during = self.page.evaluate(look)
        self.wait_idle()
        self.assertEqual(during, self.page.evaluate(look))

    def test_a_cover_flies_back_onto_its_card_tilted(self):
        # Safari draws a View Transition without 3D: the cards showed straight until the cover had landed
        self.page.evaluate("location.hash = '#home'")
        self.wait_idle()
        card = self.page.locator("#view .shelf a.card[href^='#album']").nth(2)
        self.assertIn("rotateY", card.evaluate("c => c.style.transform"))
        card.click()
        self.page.wait_for_selector("#view .dh")
        self.wait_idle()
        self.page.evaluate(FLIGHT_WATCH)
        self.page.locator(".mback").first.click()
        flight = self.page.evaluate(FLIGHT)
        self.assertIsNotNone(flight, "no cover flew")
        self.assertIn("rotateY", flight["frames"][-1])
        self.assertIn("rotateY", card.evaluate("c => c.style.transform"))
        self.wait_idle()
        self.assertIn("rotateY", card.evaluate("c => c.style.transform"))
        self.assertEqual(self.page.locator(".cv.flying").count(), 0)

    def test_a_cover_lands_where_the_page_shows_it(self):
        # it once landed 8 px low, then jumped; and an artist without a photo flew as an empty circle
        for page, cover in (("#artists", ".cv"), ("#albums", "img")):
            self.page.evaluate("h => { location.hash = h }", page)
            self.wait_idle()
            self.page.evaluate(
                """cover => { window.landed = new Promise(done => { const look = () => {
                  const el = document.querySelector('.flight');
                  if (el) done({ top: el.offsetTop, left: el.offsetLeft, faces: el.querySelectorAll(cover).length });
                  else requestAnimationFrame(look);
                }; look(); }); }""",
                cover,
            )
            self.page.locator("#view a.card").first.click()
            landed = self.page.evaluate(
                "Promise.race([window.landed, new Promise(r => setTimeout(() => r(null), 3000))])"
            )
            self.assertIsNotNone(landed, "no cover flew")
            self.wait_idle()
            box = self.page.locator("#view .dh > .cv").bounding_box()
            self.assertAlmostEqual(landed["top"], box["y"], delta=1)
            self.assertAlmostEqual(landed["left"], box["x"], delta=1)
            self.assertEqual(landed["faces"], 2)

    def test_a_page_change_runs_no_view_transition(self):
        # the page, its tilted cards and the dock's glass stay as they are drawn
        self.page.evaluate("location.hash = '#home'")
        self.wait_idle()
        self.page.evaluate(FLIGHT_WATCH)
        self.page.locator("#view .shelf a.card[href^='#album']").nth(1).click()
        flight = self.page.evaluate(FLIGHT)
        self.assertIsNotNone(flight, "no cover flew")
        self.assertEqual(flight["transitions"], 0)
        # no fade either: white titles would show grey first
        self.assertEqual(flight["page"], "1")
        self.wait_idle()
        self.assertEqual(self.page.evaluate("getComputedStyle(document.querySelector('#main')).opacity"), "1")

    def test_the_album_page_shows_the_large_copy_of_the_cover(self):
        self.open_album()
        self.assertRegex(self.page.locator("#view .dh .cv img").last.get_attribute("src"), r"^thumbs/.*@800\.png$")

    def test_swipe_right_closes_the_album(self):
        # WebKit on Linux has touch events but cannot make them: new Touch() is refused
        if not self.page.evaluate(
            "() => { try { return !!new Touch({identifier: 0, target: document.body}) } catch (e) {} }"
        ):
            self.skipTest("this browser cannot simulate a touch")
        self.open_album()
        self.page.evaluate(
            """async () => {
            const main = document.querySelector('#main');
            const send = (type, x) => {
                const t = new Touch({identifier: 1, target: main, clientX: x, clientY: 420});
                const down = type === 'touchend' ? [] : [t];
                main.dispatchEvent(new TouchEvent(type,
                    {bubbles: true, cancelable: true, touches: down, targetTouches: down, changedTouches: [t]}));
            };
            const frame = () => new Promise(r => requestAnimationFrame(r));
            send('touchstart', 8);
            for (let x = 28; x <= 300; x += 24) { send('touchmove', x); await frame() }
            send('touchend', 300);
        }"""
        )
        self.page.wait_for_function("() => location.hash === '#albums'", timeout=5000)
        self.wait_idle()

    def give_artist_a_photo(self, name):
        """Until the end of the test."""
        path = os.path.join(shared.board.dir, "www", "library.json")
        with open(path, encoding="utf-8") as f:
            before = f.read()

        def write(text):
            with open(path, "w", encoding="utf-8") as f:
                f.write(text)

        self.addCleanup(write, before)
        write(json.dumps({**json.loads(before), "artists": {name: {"image": "thumbs/yt-e2e0000000@800.png"}}}))
        self.page.reload()

    def test_the_page_behind_is_ready_when_swiped_back(self):
        # the page of an artist took the picture of the card behind it, which came back with initials
        self.give_artist_a_photo("Neon Coast")
        for page in ("#home", "#artists"):
            self.page.evaluate("h => { location.hash = h }", page)
            card = self.page.locator("#view a.card.round", has_text="Neon Coast")
            card.locator("img.ok").wait_for()
            self.wait_idle()
            card.click()
            self.at("#artist/")
            seen = self.page.evaluate(
                """async () => {
                const main = document.querySelector('#main'), seen = { flight: 0, initials: 0, bare: 0 };
                const frame = () => new Promise(r => requestAnimationFrame(r));
                // plain events: WebKit on Linux cannot make touches
                const send = (type, x) => {
                    const t = { identifier: 1, target: main, clientX: x, clientY: 420 };
                    const down = type === 'touchend' ? [] : [t];
                    main.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }),
                        { touches: down, targetTouches: down, changedTouches: [t] }));
                };
                const look = () => {
                    const under = document.querySelector('.under');
                    if (under) {
                        seen.shade = +under.style.getPropertyValue('--shade');
                        seen.dim = getComputedStyle(under).getPropertyValue('--dim').trim();
                    }
                    const flight = document.querySelector('.flight');
                    if (flight) { seen.flight++; if (flight.querySelector('b')) seen.initials++ }
                    for (const card of document.querySelectorAll('.under a.card.round, #view a.card.round'))
                        if (card.textContent.includes('Neon Coast') && !card.querySelector('img')) seen.bare++;
                };
                send('touchstart', 8);
                for (let x = 28; x <= 300; x += 24) { send('touchmove', x); await frame(); look() }
                send('touchend', 300);
                for (const end = performance.now() + 1500; performance.now() < end; look()) await frame();
                return seen;
            }"""
            )
            self.assertEqual(self.page.evaluate("location.hash"), page)
            self.assertGreater(seen["flight"], 0)
            self.assertEqual((seen["initials"], seen["bare"]), (0, 0), page)
            # the page behind ends the swipe as bright as it is afterwards, its grey texts still grey
            self.assertEqual((seen["shade"], seen["dim"]), (0, "#a1a1a6"), page)

    def open_home_screen_app(self):
        """The app as opened from the iPhone's home screen, instead of the page of setUp()."""
        self.context.close()
        iphone = {k: v for k, v in shared.playwright.devices["iPhone 13"].items() if k != "default_browser_type"}
        self.context = self.browser.new_context(**iphone)
        self.page = self.context.new_page()
        self.page.on("pageerror", lambda e: self.errors.append(f"{e}"))
        self.page.add_init_script("Object.defineProperty(navigator, 'standalone', { value: true })")
        self.page.goto(shared.board.url + "#home")
        self.page.get_by_text(PROFILE, exact=True).click()
        self.page.wait_for_selector("a.card[href^='#album']")
        self.wait_idle()

    def at(self, page):
        self.page.wait_for_function("hash => location.hash.startsWith(hash)", arg=page, timeout=5000)
        self.wait_idle()

    def test_the_home_screen_app_has_no_page_to_swipe_forward_to(self):
        self.open_home_screen_app()
        entries = self.page.evaluate("history.length")
        self.page.locator("#tabbar [data-r=library]").click()
        self.at("#library")
        self.page.locator(".libcats a[href='#albums']").click()
        self.at("#albums")
        self.open_album()
        self.at("#album/")
        # each back button returns one page, down to the tab
        for page in ("#albums", "#library"):
            self.page.locator(".mback").first.click()
            self.at(page)
        self.assertEqual(self.page.locator(".mback").count(), 0)
        self.assertEqual(self.page.evaluate("history.length"), entries)
        # what the swipe from the right edge does
        self.page.evaluate("history.forward()")
        self.page.wait_for_timeout(300)
        self.assertEqual(self.page.evaluate("location.hash"), "#library")

    def test_the_home_screen_app_goes_back_after_a_reload(self):
        self.open_home_screen_app()
        self.open_album()
        self.at("#album/")
        self.page.reload()
        self.page.wait_for_selector("#view .dh")
        self.wait_idle()
        self.page.locator(".mback").first.click()
        self.at("#albums")

    def test_playlist_needs_no_password(self):
        self.page.evaluate("location.hash = '#playlists'")
        self.wait_idle()
        self.page.locator("[data-newpl]").first.click()
        self.page.fill("#plname", "Road trip")
        self.page.locator(".mdl-box .btn.pri").click()
        self.page.wait_for_function("() => document.body.innerText.includes('Road trip')", timeout=5000)
        self.assertEqual(self.page.locator("input[type=password]").count(), 0)
        made = next(p for p in shared.board.fetch("GET", "library.json")["playlists"] if p["name"] == "Road trip")
        owner = next(iter(made["owners"]))
        shared.board.api("POST", "playlists?profile=" + owner, {"action": "delete", "id": made["id"]})

    def choose_in_song_menu(self, label):
        self.page.locator("#view .row .more").first.click()
        self.page.locator(".ctx:not(.out) [data-mi=dl]", has_text=label).click()
        self.page.wait_for_selector(".menuw", state="detached")

    def kept_songs(self):
        return self.page.evaluate(
            "async () => (await (await caches.open('bm-music')).keys()).filter(r => r.url.includes('/music/')).length"
        )

    def test_a_song_is_downloaded_and_removed_from_its_menu(self):
        self.open_album()
        self.choose_in_song_menu("Download")
        self.page.wait_for_selector("#view .row.dl")
        self.assertEqual(self.page.locator("#view .row.dl").count(), 1)
        self.assertEqual(self.kept_songs(), 1)
        self.page.goto(shared.board.url + "#downloads")
        self.page.wait_for_selector("#offuse")
        self.wait_idle()
        self.choose_in_song_menu("Remove download")
        self.page.wait_for_selector("#view .row", state="detached")
        self.page.wait_for_timeout(200)
        self.assertEqual(self.kept_songs(), 0)

    def toast_says(self, text):
        self.page.wait_for_function(
            "t => (document.querySelector('#toast.show') || { textContent: '' }).textContent.includes(t)",
            arg=text,
            timeout=8000,
        )

    def test_a_finished_album_is_announced_and_its_space_shown(self):
        self.open_album()
        self.page.locator("[data-dl]").click()
        self.toast_says("is downloaded")
        self.assertEqual(self.page.locator("#view .row.dl").count(), 3)
        self.page.goto(shared.board.url + "#downloads")
        self.page.wait_for_selector("#offspace .sr")
        self.assertIn("3 songs · ", self.page.locator("#offspace .sr").inner_text())
        self.assertEqual(self.page.locator("#offjobs, #offfailed").count(), 0)

    def test_a_failed_download_can_be_tried_again(self):
        self.expected = "404"
        self.open_album()
        song = self.page.locator("#view .row").first.get_attribute("data-id")
        file = os.path.join(shared.board.dir, "www", "music", song + ".m4a")
        os.rename(file, file + ".away")
        try:
            self.choose_in_song_menu("Download")
            self.toast_says("Tap to try again")
            self.page.goto(shared.board.url + "#downloads")
            self.page.wait_for_selector("#offfailed .sr")
        finally:
            os.rename(file + ".away", file)
        self.page.locator("[data-offretry]").click()
        self.toast_says("is downloaded")
        self.page.wait_for_selector("#offfailed", state="detached")
        self.assertEqual(self.kept_songs(), 1)

    def test_a_download_in_progress_is_listed_and_survives_a_busy_board(self):
        # the board answers 503 once, then keeps the song waiting until the test lets it go
        self.page.evaluate("""() => {
          const real = window.fetch, held = new Promise(done => { window.letSongsGo = done; });
          window.songTries = 0;
          window.fetch = async (url, options) => {
            if (!String(url).startsWith('music/')) return real(url, options);
            if (++window.songTries === 1) return new Response('', { status: 503 });
            await held;
            return real(url, options);
          };
        }""")
        self.open_album()
        self.choose_in_song_menu("Download")
        self.page.evaluate("location.hash = '#downloads'")
        self.page.wait_for_selector("#offjobs .sr")
        self.assertIn("Downloading…", self.page.locator("#offjobs .sr").inner_text())
        self.page.wait_for_function("() => window.songTries === 2", timeout=8000)
        self.page.evaluate("window.letSongsGo()")
        self.toast_says("is downloaded")
        self.page.wait_for_selector("#offjobs", state="detached")
        self.assertEqual(self.page.locator("#view .row.dl").count(), 1)

    def test_the_downloaded_list_follows_without_being_drawn_again(self):
        self.open_album()
        self.page.locator("#view .row .more").nth(1).click()
        self.page.locator(".ctx:not(.out) [data-mi=dl]").click()
        self.toast_says("is downloaded")
        self.page.evaluate("location.hash = '#downloads'")
        self.page.wait_for_selector("#off-space .sr")
        self.page.evaluate("document.querySelector('#view .row').dataset.same = 'yes'")
        # the rest of the album goes around the song already there: its row stays, with a new number
        self.page.evaluate("""() => {
          const button = document.createElement('button');
          button.dataset.dl = 'album:Neon Coast\u0001Night Drive';
          document.body.append(button);
          button.click();
          button.remove();
        }""")
        self.page.wait_for_function("() => document.querySelectorAll('#view .row').length === 3")
        rows = self.page.locator("#view .row").evaluate_all(
            "rows => rows.map(r => [r.querySelector('.t').textContent, r.querySelector('.rn b').textContent,"
            " r.dataset.i, r.dataset.same || ''])"
        )
        self.assertEqual(
            rows,
            [["Night Drive 1", "1", "0", ""], ["Night Drive 2", "2", "1", "yes"], ["Night Drive 3", "3", "2", ""]],
        )

    def test_the_library_copy_moves_out_of_local_storage_and_opens_the_app(self):
        # as an earlier version left it: the copy in localStorage, nothing in IndexedDB
        self.page.evaluate("""async () => {
          localStorage.setItem('bm_lib', JSON.stringify(await (await fetch('library.json')).json()));
          await new Promise(done => { indexedDB.deleteDatabase('beaglemusic').onsuccess = done; });
        }""")
        # the board never answers for the library: what shows comes from the phone
        self.page.add_init_script("""
          const real = window.fetch;
          window.fetch = (url, options) => url === 'library.json' ? new Promise(() => {}) : real(url, options);
        """)
        self.page.reload()
        self.page.wait_for_selector("a.card[href^='#album']")
        self.page.wait_for_function("() => localStorage.getItem('bm_lib') === null")
        self.page.reload()
        self.page.wait_for_selector("a.card[href^='#album']")

    def open_suggestions(self, clip_seconds):
        """The home page with two suggestions: Deezer has a clip of the first one only."""
        songs = [
            {
                "id": f"s{n}",
                "title": f"Suggestion {n}",
                "artist": "Someone",
                "duration": 200,
                "cover": "",
                "url": f"https://www.youtube.com/watch?v=s{n}",
            }
            for n in (1, 2)
        ]
        clip = base64.b64encode(silence(clip_seconds)).decode()
        self.page.evaluate(
            """([songs, clip]) => {
          const real = window.fetch, bytes = Uint8Array.from(atob(clip), c => c.charCodeAt(0));
          window.opened = [];
          window.open = url => { window.opened.push(url); };
          window.fetch = async (url, options) => {
            if (String(url).startsWith('api/discover'))
              return Response.json({ results: songs, taste: { artists: ['Someone'] } });
            if (!String(url).startsWith('api/preview')) return real(url, options);
            return String(url).includes('Suggestion+1')
              ? new Response(bytes, { headers: { 'Content-Type': 'audio/wav' } })
              : new Response('{}', { status: 404 });
          };
        }""",
            [songs, clip],
        )
        self.page.evaluate("location.hash = '#home'")
        self.page.wait_for_selector(".dcv")
        self.wait_idle()

    def song_is_playing(self, playing):
        self.page.wait_for_function(
            "playing => document.querySelector('#audio').paused !== playing", arg=playing, timeout=8000
        )

    def play_a_song(self):
        self.open_album()
        self.page.locator("#view .row").first.click()
        self.song_is_playing(True)

    def test_a_preview_pauses_the_song_then_gives_it_back(self):
        self.play_a_song()
        self.open_suggestions(clip_seconds=2)
        self.page.locator(".dcv").first.click()
        self.page.wait_for_selector(".dcv.playing")
        self.song_is_playing(False)
        self.page.wait_for_function("() => +document.querySelector('.dcv').style.getPropertyValue('--p') > 0")
        # the clip ends by itself
        self.page.wait_for_selector(".dcv.playing", state="detached")
        self.song_is_playing(True)
        self.assertEqual(self.page.evaluate("window.opened"), [])

    def test_a_preview_stops_on_a_second_tap_or_a_page_change(self):
        self.open_suggestions(clip_seconds=30)
        card = self.page.locator(".dcv").first
        card.click()
        self.page.wait_for_selector(".dcv.playing")
        card.click()
        self.page.wait_for_selector(".dcv.playing", state="detached")
        # no song was playing before: none starts
        self.song_is_playing(False)
        self.play_a_song()
        self.page.evaluate("location.hash = '#home'")
        self.page.wait_for_selector(".dcv")
        self.wait_idle()
        card.click()
        self.page.wait_for_selector(".dcv.playing")
        self.song_is_playing(False)
        self.page.evaluate("location.hash = '#albums'")
        self.song_is_playing(True)

    def test_a_song_started_during_a_preview_replaces_it(self):
        self.play_a_song()
        self.open_suggestions(clip_seconds=30)
        self.page.locator(".dcv").first.click()
        self.page.wait_for_selector(".dcv.playing")
        self.song_is_playing(False)
        self.page.evaluate("document.querySelector('#play').click()")
        self.page.wait_for_selector(".dcv.playing", state="detached")
        self.song_is_playing(True)

    def test_a_suggestion_without_a_preview_leads_to_youtube(self):
        self.play_a_song()
        self.open_suggestions(clip_seconds=2)
        card = self.page.locator(".dcv").nth(1)
        card.click()
        self.toast_says("No preview for this song")
        self.assertEqual(self.page.evaluate("window.opened"), [])
        self.song_is_playing(True)
        card.click()
        self.assertEqual(self.page.evaluate("window.opened"), ["https://www.youtube.com/watch?v=s2"])

    def open_add_page(self):
        """The Add page of a board that can download, with one song found by any search."""
        self.page.evaluate("""() => {
          const real = window.fetch;
          const video = { id: 'v1', title: 'Found song', artist: 'Someone', duration: 200, cover: '',
            url: 'https://www.youtube.com/watch?v=v1' };
          const answers = {
            status: { free_mb: 9000, tracks: 8, sources: { youtube: { enabled: true, reason: '', search: true } } },
            suggest: { suggestions: [] }, search: { results: [video] }, jobs: { jobs: [] }, add: {},
          };
          window.added = [];
          window.fetch = async (url, options) => {
            const name = (String(url).match(/^api\\/(\\w+)/) || [])[1];
            if (name === 'add') window.added.push(JSON.parse(options.body).url);
            return answers[name] ? Response.json(answers[name]) : real(url, options);
          };
        }""")
        self.page.evaluate("location.hash = '#add'")
        self.page.wait_for_selector("#ysq")
        self.wait_idle()

    def delete_profile(self, pid):
        if any(p["id"] == pid for p in shared.board.api("GET", "profiles")["profiles"]):
            shared.board.api("POST", "profiles", {"action": "delete", "id": pid})

    def open_as_new_profile(self, name):
        """A second listener, on the same phone, whose library is empty. The profile goes at the end of the test."""
        made = shared.board.api("POST", "profiles", {"action": "create", "name": name, "color": "#0a84ff"})["profile"]
        self.addCleanup(self.delete_profile, made["id"])
        self.page.evaluate("p => localStorage.setItem('bm_me', JSON.stringify(p))", made)
        self.page.goto(shared.board.url + "#home")
        self.page.reload()
        self.page.wait_for_selector("#others .dc")
        self.wait_idle()
        return made

    def test_editing_a_profile_opens_the_keyboard_only_from_the_name(self):
        self.page.evaluate("location.hash = '#home'")
        self.page.locator("[data-acedit]").click()
        self.page.wait_for_selector(".mdl-box #pname")
        self.page.wait_for_timeout(300)
        focused = "document.activeElement.id"
        self.assertNotEqual(self.page.evaluate(focused), "pname")
        self.page.locator("#pname").click()
        self.assertEqual(self.page.evaluate(focused), "pname")

    def test_deleting_a_profile_asks_first_and_can_be_undone(self):
        made = self.open_as_new_profile("Leaving")

        def names():
            return [p["name"] for p in shared.board.api("GET", "profiles")["profiles"]]

        def ask():
            self.page.locator("[data-acedit]").click()
            self.page.locator(".mdl:not(.out) .btn", has_text="Delete").click()
            self.page.wait_for_selector(".mdl:not(.out) .btn:text-is('Delete profile')")

        ask()
        self.page.locator(".mdl:not(.out) .btn", has_text="Cancel").click()
        self.page.wait_for_selector(".mdl", state="detached")
        self.assertIn("Leaving", names())
        ask()
        self.page.locator(".mdl:not(.out) .btn", has_text="Delete profile").click()
        self.page.wait_for_selector("#who .wtile")
        self.assertNotIn("Leaving", names())
        self.assertNotIn(made["id"], self.page.evaluate("localStorage.getItem('bm_me') || ''"))
        self.page.get_by_text(PROFILE, exact=True).click()
        self.page.evaluate("location.hash = '#add'")
        restore = self.page.locator(f"[data-unprofile='{made['id']}']")
        restore.click()
        self.page.wait_for_selector("#toast.show:has-text('is back')")
        restore.wait_for(state="detached")
        self.assertIn("Leaving", names())

    def test_the_buttons_keep_the_colour_of_the_profile(self):
        self.play_a_song()
        # the cover that plays colours the background
        self.page.wait_for_function("() => document.documentElement.style.getPropertyValue('--amb')")
        self.page.evaluate("location.hash = '#library'")
        self.page.wait_for_selector(".libcats svg")
        icon = "getComputedStyle(document.querySelector('.libcats svg')).color"
        self.assertEqual(self.page.evaluate(icon), "rgb(255, 45, 85)")
        self.open_as_new_profile("Blue")
        button = "getComputedStyle(document.querySelector('#others .dadd')).backgroundColor"
        self.assertEqual(self.page.evaluate(button), "rgb(10, 132, 255)")

    def test_a_new_profile_picks_from_the_songs_of_the_others(self):
        self.open_as_new_profile("Second")
        self.assertIn("Your library is empty", self.page.locator("#view").inner_text())
        card = self.page.locator("#others .dc").first
        title = card.locator(".n").inner_text()
        self.assertIn(f"In {PROFILE}’s library", card.inner_text())
        # the song of the board plays, not a clip from Deezer
        card.locator(".dcv").click()
        self.page.wait_for_selector("#others .dcv.playing")
        self.page.wait_for_function("() => +document.querySelector('.dcv.playing').style.getPropertyValue('--p') > 0")
        card.locator(".dadd").click()
        self.toast_says("is in your library")
        self.page.evaluate("location.hash = '#songs'")
        self.page.wait_for_selector("#view .row")
        self.assertEqual(self.page.locator("#view .row").count(), 1)
        self.assertIn(title, self.page.locator("#view .row").text_content())
        self.page.evaluate("location.hash = '#home'")
        self.page.wait_for_selector("#others .dc")
        self.assertNotIn(title, self.page.locator("#others .n").all_inner_texts())

    def test_a_song_others_have_leaves_only_this_library(self):
        self.open_as_new_profile("Third")
        self.page.locator("#others .dadd").first.click()
        self.toast_says("is in your library")
        self.page.evaluate("location.hash = '#songs'")
        self.page.wait_for_selector("#view .row")
        self.page.locator("#view .row .more").first.click()
        self.page.locator(".ctx [data-mi=del]").click()
        self.assertIn("it stays on the board", self.page.locator(".mdl-box").inner_text())
        self.page.locator(".mdl-box .btn.red").click()
        self.toast_says("Tap to undo")
        self.page.wait_for_selector("#view .row", state="detached")
        self.assertEqual(len(shared.board.fetch("GET", "library.json")["tracks"]), 8)
        self.page.locator("#toast").click()
        self.page.wait_for_selector("#view .row")

    def test_deleting_the_last_song_of_an_album_goes_back(self):
        self.page.locator("a.card", has_text="Single A").click()
        self.page.wait_for_selector("#view .dh")
        self.wait_idle()
        self.page.locator("#view .row .more").first.click()
        self.page.locator(".ctx [data-mi=del]").click()
        self.page.locator(".mdl-box .btn.red").click()
        self.at("#albums")
        self.assertEqual(self.page.locator("a.card", has_text="Single A").count(), 0)
        self.page.locator("#toast").click()
        self.page.wait_for_selector("a.card:has-text('Single A')")

    def test_changing_profile_keeps_the_downloads_of_the_other(self):
        self.open_album()
        self.choose_in_song_menu("Download")
        self.page.wait_for_selector("#view .row.dl")
        self.open_as_new_profile("Fourth")
        self.page.wait_for_timeout(500)
        self.assertEqual(self.kept_songs(), 1)

    def test_a_song_found_on_youtube_is_added(self):
        self.open_add_page()
        self.page.fill("#ysq", "found")
        self.page.press("#ysq", "Enter")
        self.page.locator(".yr .yadd").click()
        self.toast_says("Download started: Found song")
        self.assertTrue(self.page.locator(".yr .yadd").is_disabled())
        self.assertEqual(self.page.evaluate("window.added"), ["https://www.youtube.com/watch?v=v1"])
        self.page.locator("#ysx").click()
        self.assertEqual(self.page.locator(".yr").count(), 0)

    def test_a_link_pasted_in_the_search_field_is_added(self):
        self.open_add_page()
        # as a phone shares it: the title first, and no https://
        self.page.fill("#ysq", "My song youtu.be/abc?si=1")
        self.page.locator("[data-addlink]").click()
        self.toast_says("Download started")
        self.assertEqual(self.page.evaluate("window.added"), ["https://youtu.be/abc?si=1"])
        self.assertEqual(self.page.input_value("#ysq"), "")
        # a search that only mentions YouTube stays a search
        self.page.fill("#ysq", "youtube hits")
        self.assertEqual(self.page.locator("[data-addlink]").count(), 0)

    def test_errors_on_the_page_reach_the_board(self):
        message = self.expected = f"e2e check in {self.ENGINE}"
        self.page.evaluate("m => setTimeout(() => { throw new Error(m) })", message)
        for _ in range(50):
            if any(e["message"].endswith(message) for e in shared.board.api("GET", "health")["page_errors"]):
                break
            time.sleep(0.1)
        else:
            self.fail("the board did not get the error")
        shared.board.api("DELETE", "page-error")


class ChromiumTest(AppTest, unittest.TestCase):
    ENGINE = "chromium"


class WebKitTest(AppTest, unittest.TestCase):
    ENGINE = "webkit"


if __name__ == "__main__":
    unittest.main()
