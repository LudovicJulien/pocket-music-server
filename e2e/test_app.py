"""Browser tests: the real page and service (dev.py) on a small library, in Chromium and in WebKit, Safari's engine,
on an iPhone-sized touch screen.

Run with  sh e2e.sh  (in the Playwright Docker image, which has both browsers and what they need).
"""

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
            f.write(b"\0" * 64)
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
            [sys.executable, os.path.join(ROOT, "dev.py")], cwd=ROOT, env=env, stdout=self.log, stderr=subprocess.STDOUT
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


# the keyframes of the flying cover's move, caught on the first frame of the next page change
FLIGHT_WATCH = """() => { window.flightFrames = new Promise(done => { const look = () => {
  const move = document.getAnimations()
    .find(a => a.effect && a.effect.pseudoElement === '::view-transition-group(hero)');
  if (move) done(move.effect.getKeyframes().map(k => k.transform)); else requestAnimationFrame(look);
}; look(); }); }"""
FLIGHT_FRAMES = "Promise.race([window.flightFrames, new Promise(r => setTimeout(() => r(['no flight']), 3000))])"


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
        self.page.wait_for_function("() => !document.documentElement.classList.contains('paging')", timeout=5000)
        self.page.wait_for_timeout(150)

    def open_album(self):
        self.page.locator("a.card[href^='#album']").first.click()
        self.page.wait_for_selector("#view .dh")
        self.wait_idle()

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
        self.open_album()
        look = """() => [...document.querySelectorAll('#view .dh p, #view .row .rt')]
            .map(e => { const s = getComputedStyle(e); return [s.fontWeight, s.letterSpacing, s.fontSize]; })"""
        before = self.page.evaluate(look)
        self.page.evaluate("document.documentElement.classList.add('paging')")
        self.assertEqual(self.page.evaluate(look), before)

    def test_a_cover_flies_back_onto_its_card_tilted(self):
        # the card used to be flattened for the flight, then tilted back into place once the cover had landed
        self.page.evaluate("location.hash = '#home'")
        self.wait_idle()
        card = self.page.locator("#view .shelf a.card[href^='#album']").nth(2)
        self.assertIn("rotateY", card.evaluate("c => c.style.transform"))
        card.click()
        self.page.wait_for_selector("#view .dh")
        self.wait_idle()
        self.page.evaluate(FLIGHT_WATCH)
        self.page.locator(".mback").first.click()
        frames = self.page.evaluate(FLIGHT_FRAMES)
        self.assertIn("matrix3d", frames[-1])
        self.wait_idle()
        self.assertIn("rotateY", card.evaluate("c => c.style.transform"))

    def test_a_page_change_pictures_only_the_flying_cover(self):
        # Safari's pictures of a page change lose the dock's blur and the depth of tilted cards: the page, the dock
        # and the player stay live, and only the cover flies as a picture
        self.page.evaluate("location.hash = '#home'")
        self.wait_idle()
        self.page.evaluate(
            """() => { window.pictured = new Promise(done => { const look = () => {
              const named = document.getAnimations().map(a => a.effect && a.effect.pseudoElement)
                .filter(p => p && p.startsWith('::view-transition'));
              const page = getComputedStyle(document.querySelector('#main')).opacity;
              if (named.length) done([...new Set(named), page]); else requestAnimationFrame(look);
            }; look(); }); }"""
        )
        self.page.locator("#view .shelf a.card[href^='#album']").nth(1).click()
        pictured = self.page.evaluate(
            "Promise.race([window.pictured, new Promise(r => setTimeout(() => r(['none']), 3000))])"
        )
        *named, page_opacity = pictured
        self.assertTrue(named and all("(hero)" in p for p in named), pictured)
        # the new page is live, and fades in
        self.assertLess(float(page_opacity), 1)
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

    def test_playlist_needs_no_password(self):
        self.page.evaluate("location.hash = '#playlists'")
        self.wait_idle()
        self.page.locator("[data-newpl]").first.click()
        self.page.fill("#plname", "Road trip")
        self.page.locator(".mdl-box .btn.pri").click()
        self.page.wait_for_function("() => document.body.innerText.includes('Road trip')", timeout=5000)
        self.assertEqual(self.page.locator("input[type=password]").count(), 0)
        pid = next(p["id"] for p in shared.board.fetch("GET", "library.json")["playlists"] if p["name"] == "Road trip")
        shared.board.api("POST", "playlists", {"action": "delete", "id": pid})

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
