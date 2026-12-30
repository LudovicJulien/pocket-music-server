import importlib.util
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from email.message import Message
from http.server import BaseHTTPRequestHandler
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path[:0] = [os.path.join(ROOT, "server"), os.path.join(ROOT, "scripts")]

from beaglemusic import __main__ as main_module  # noqa: E402
from beaglemusic import api  # noqa: E402
from beaglemusic.core import config, net, storage  # noqa: E402
from beaglemusic.core.errors import NotFound  # noqa: E402
from beaglemusic.music import library, profiles, tracks, trash  # noqa: E402
from beaglemusic.system import backups, health, media, offsite  # noqa: E402
from beaglemusic.youtube import discover, downloads, metadata, preview, search, ytdlp, ytworker  # noqa: E402

import bundle  # noqa: E402
import csp  # noqa: E402


class PagePolicyTest(unittest.TestCase):
    """What the Content-Security-Policy would block in the page, and how the page is put together."""

    def setUp(self):
        self.site = os.path.join(ROOT, "site")
        self.html = bundle.page(self.site)

    def test_the_only_script_is_app_js_from_the_board(self):
        self.assertEqual(self.html.count("<script"), 1)
        self.assertRegex(self.html, r'<script src="app\.js\?v=[0-9a-f]{12}"></script>')
        self.assertIn("script-src 'self';", csp.policy(self.html))
        self.assertIn("style-src 'self' ", csp.policy(self.html))
        # an inline script would only run with its hash in the policy
        inline = csp.policy(self.html.replace("</body>", "<script>go()</script></body>"))
        self.assertEqual(inline.count("'sha256-"), 1)

    def test_the_page_has_no_inline_handlers(self):
        self.assertNotRegex(self.html, r"<[a-z][^>]*\son[a-z]+=[\"']")

    def test_the_files_are_named_after_their_content(self):
        css, js = bundle.app_css(self.site), bundle.app_js(self.site)
        self.assertIn(f'href="app.css?v={bundle.version(css)}"', self.html)
        self.assertNotEqual(bundle.page(self.site, js=js + ";"), self.html)
        # the parts share one scope, as the page's single script did
        self.assertTrue(js.startswith("(()=>{\n'use strict';\n") and js.endswith("})();\n"))
        self.assertIn("function route(", js)

    def test_build_writes_the_three_files(self):
        out = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, out)
        bundle.build(self.site, out)
        self.assertEqual(sorted(os.listdir(out)), ["app.css", "app.js", "index.html"])


class ProfileWritesTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir)
        for patch in (
            mock.patch.dict(config.CFG, data_dir=self.dir, library_dir=self.dir),
            mock.patch.dict(profiles._held, clear=True),
        ):
            patch.start()
            self.addCleanup(patch.stop)
        self.pid = profiles.apply({"action": "create", "name": "A", "color": "#112233"})["profile"]["id"]

    def test_many_saves_make_one_write(self):
        with mock.patch.object(storage, "write_json", wraps=storage.write_json) as write:
            for ts in range(1, 50):
                profiles.put_data(self.pid, {"ts": ts})
            self.assertEqual(write.call_count, 0)
            profiles.flush()
            profiles.put_data(self.pid, {"ts": 49})
            profiles.flush()
            self.assertEqual(write.call_count, 1)
        self.assertEqual(profiles.get_data(self.pid)["ts"], 49)

    def test_a_failed_write_is_tried_again(self):
        profiles.put_data(self.pid, {"ts": 7})
        with mock.patch.object(storage, "write_json", side_effect=OSError), self.assertRaises(OSError):
            profiles.flush()
        profiles.flush()
        self.assertFalse(profiles._held)
        self.assertEqual(profiles.get_data(self.pid)["ts"], 7)

    def test_a_deleted_profile_does_not_come_back(self):
        profiles.put_data(self.pid, {"ts": 7})
        profiles.apply({"action": "delete", "id": self.pid})
        profiles.flush()
        self.assertFalse(os.path.exists(os.path.join(profiles.folder(), self.pid + ".json")))
        self.assertEqual(profiles.all_profiles(), [])

    def test_a_deleted_profile_can_be_restored_for_a_week(self):
        profiles.put_data(self.pid, {"ts": 7})
        profiles.apply({"action": "delete", "id": self.pid})
        self.assertEqual([(p["name"], p["days_left"]) for p in profiles.deleted()], [("A", profiles.KEEP_DAYS)])
        # its name was taken meanwhile
        profiles.apply({"action": "create", "name": "a", "color": "#112233"})
        profiles.purge()
        restored = profiles.apply({"action": "restore", "id": self.pid})["profile"]
        self.assertEqual((restored["id"], restored["name"]), (self.pid, "A 2"))
        self.assertEqual(profiles.get_data(self.pid)["ts"], 7)
        self.assertEqual(profiles.deleted(), [])
        with self.assertRaises(NotFound):
            profiles.apply({"action": "restore", "id": self.pid})

    def test_a_deleted_profile_goes_for_good_after_a_week(self):
        os.makedirs(os.path.join(self.dir, "playlists"))
        images = ["playlists/mine.png", "playlists/used.png"]
        for image in images:
            storage.save_bytes(image, b"x")
        mine, used = ({"id": i, "tracks": [], "image": i, "owners": {self.pid: 1}} for i in images)
        library.save({"tracks": [], "playlists": [mine, used]})
        profiles.apply({"action": "delete", "id": self.pid})
        library.save({"tracks": [], "playlists": [{**used, "owners": {"ben": 1}}]})
        with mock.patch.object(profiles.time, "time", return_value=time.time() + 8 * 86400):
            profiles.purge()
        self.assertEqual(profiles.deleted(), [])
        self.assertEqual(os.listdir(os.path.join(self.dir, "playlists")), ["used.png"])


class MetadataTest(unittest.TestCase):
    def test_labels_are_dropped_from_artist_lists(self):
        self.assertEqual(metadata.split_artists("CircoLoco Records et Prospa"), ["Prospa"])
        self.assertEqual(metadata.split_artists("Defected Records", keep_labels=False), [])
        self.assertEqual(metadata.split_artists("Defected Records"), ["Defected Records"])

    def test_pick_artist_prefers_people_then_title_then_channel(self):
        self.assertEqual(metadata.pick_artist({"artist": "Prospa, Rahh"}), "Prospa")
        self.assertEqual(
            metadata.pick_artist({"artist": "Ministry of Sound Records", "title": "Fred again.. - Delilah"}),
            "Fred again..",
        )
        self.assertEqual(metadata.pick_artist({"title": "Delilah", "channel": "Fred again.. - Topic"}), "Fred again..")
        self.assertEqual(metadata.pick_artist({}), metadata.UNKNOWN_ARTIST)

    def test_a_channel_named_in_the_title_is_the_artist(self):
        title = "Sounds Of Morocco - I.U.B- Agadir Sunset (Original Mix) #arabic #arabichousemusic"
        self.assertEqual(metadata.pick_artist({"title": title, "channel": "DJ Iub"}), "DJ Iub")
        self.assertEqual(metadata.clean_title(title, "DJ Iub"), "Agadir Sunset (Original Mix)")
        self.assertEqual(metadata.pick_artist({"title": "Dreams - Prospa", "channel": "Prospa"}), "Prospa")
        self.assertEqual(metadata.clean_title("Dreams - Prospa", "Prospa"), "Dreams")
        self.assertEqual(metadata.pick_artist({"title": "Lynda - Merci", "channel": "LYNDA"}), "Lynda")
        self.assertEqual(metadata.clean_title("Limoncello | Casa Italiana — Deep House", "Casa Italiana"), "Limoncello")
        self.assertEqual(metadata.clean_title("Prospa | Live at X | 2025", "Prospa"), "Live at X | 2025")
        # promotion channels and labels are not artists
        self.assertEqual(metadata.pick_artist({"title": "Prospa - Dreams", "channel": "Selected"}), "Prospa")
        self.assertEqual(
            metadata.pick_artist({"title": "Prospa - Dreams - Circoloco Records", "channel": "Circoloco Records"}),
            "Prospa",
        )

    def test_hyphens_and_numbers_in_titles_are_kept(self):
        self.assertEqual(metadata.clean_title("Jay-Z - 99 Problems", "Jay-Z"), "99 Problems")
        self.assertEqual(metadata.clean_title("Mambo #5", "Lou Bega"), "Mambo #5")
        self.assertEqual(metadata.clean_title("Prospa - Dreams - Extended Mix", "Prospa"), "Dreams - Extended Mix")

    def test_clean_title(self):
        self.assertEqual(
            metadata.clean_title("Prospa - Dreams (Featuring X) [Official Video]", "Prospa"), "Dreams (feat. X)"
        )
        self.assertEqual(metadata.clean_title("Someone Else - Dreams", "Prospa"), "Someone Else - Dreams")

    def test_song_core_matches_reuploads(self):
        self.assertEqual(metadata.song_core("Prospa - Dreams (Official Audio)"), metadata.song_core("Dreams [HD]"))
        self.assertEqual(metadata.title_core("Dreams (Remix) feat. X!"), "dreams")


class PreviewTest(unittest.TestCase):
    CLIP_URL = "https://cdnt-preview.dzcdn.net/clip.mp3"

    def deezer(self, **changes):
        hit = {
            "title": "Dreams",
            "artist": {"id": 1, "name": "Prospa"},
            "album": {"title": "Dreams"},
            "duration": 200,
            "preview": self.CLIP_URL,
        }
        return mock.patch.object(metadata, "http_json", return_value={"data": [hit | changes]})

    def test_the_clip_of_the_song_in_a_video_title(self):
        with self.deezer(), mock.patch.object(net, "http_get", return_value=b"mp3") as get:
            self.assertEqual(preview.fetch("Prospa - Dreams [Official Video]", "Some Label", 200), b"mp3")
        self.assertEqual(get.call_args.args, (self.CLIP_URL,))

    def test_no_clip_for_another_song_or_one_without_a_clip(self):
        for changes in ({"title": "Another"}, {"preview": ""}):
            with self.deezer(**changes), mock.patch.object(net, "http_get") as get:
                self.assertIsNone(preview.fetch("Prospa - Dreams", "Prospa", 200))
            get.assert_not_called()


class SearchTest(unittest.TestCase):
    def test_iso_duration(self):
        self.assertEqual(search.iso_duration("PT1H2M3S"), 3723)
        self.assertEqual(search.iso_duration("PT45S"), 45)
        self.assertEqual(search.iso_duration("garbage"), 0)

    def test_result_falls_back_to_title_artist(self):
        r = search.result("abcdefghijk", "Daft Punk - One More Time", "", 320)
        self.assertEqual(r["artist"], "Daft Punk")
        self.assertEqual(search.result("abcdefghijk", "x", "Daft Punk - Topic", 0)["artist"], "Daft Punk")


class KeptTest(unittest.TestCase):
    """The yt-dlp and Node checks: only the first request waits for them."""

    def setUp(self):
        self.answers = iter(["first", "second", "third"])
        self.started = threading.Event()
        self.release = threading.Event()
        self.kept = ytdlp.Kept(self.work_out, is_good=lambda value: True)

    def work_out(self):
        value = next(self.answers)
        if value != "first":
            self.started.set()
            self.release.wait(5)
        return value

    def test_the_first_request_waits_and_the_next_ones_get_the_value_kept(self):
        self.assertEqual(self.kept.get(), "first")
        self.assertEqual(self.kept.get(), "first")
        self.assertFalse(self.started.is_set())

    def test_an_old_value_is_answered_at_once_while_one_thread_works_it_out_again(self):
        self.kept.get()
        self.kept.at -= ytdlp.GOOD_ANSWER_KEPT_S
        self.assertEqual(self.kept.get(), "first")
        self.assertTrue(self.started.wait(5))
        self.assertEqual(self.kept.get(), "first")  # no second thread while the first one runs
        self.release.set()
        for _ in range(100):
            if self.kept.value == "second":
                break
            time.sleep(0.01)
        self.assertEqual(self.kept.get(), "second")

    def test_a_bad_answer_is_kept_for_a_shorter_time(self):
        kept = ytdlp.Kept(lambda: None, is_good=bool)
        kept.get()
        kept.at -= ytdlp.BAD_ANSWER_KEPT_S
        with mock.patch.object(threading, "Thread") as thread:
            kept.get()
        thread.assert_called_once()


class PacerTest(unittest.TestCase):
    def test_requests_start_an_interval_apart(self):
        pacer = search.Pacer(0.05)
        pacer.wait_turn()
        start = time.monotonic()
        pacer.wait_turn()
        self.assertGreaterEqual(time.monotonic() - start, 0.04)


class SearchPriorityTest(unittest.TestCase):
    def test_a_listener_waits_for_at_most_one_background_search(self):
        order, engine, first = [], threading.Lock(), threading.Event()

        def slow(term, n):
            with engine:
                first.set()
                time.sleep(0.2)
                order.append(term)
            return []

        with (
            mock.patch.object(search, "search_ytdlp", slow),
            mock.patch.object(search, "pace"),
            mock.patch.dict(config.CFG, youtube_api_key=""),
            mock.patch.dict(search._results, clear=True),
        ):
            background = [threading.Thread(target=search.youtube_background, args=(f"b{i}", 1)) for i in range(4)]
            for t in background:
                t.start()
            first.wait(5)
            search.youtube("listener", 1)
            for t in background:
                t.join(5)
        self.assertEqual(order.index("listener"), 1)
        self.assertEqual(len(order), 5)


class RequestCheckTest(unittest.TestCase):
    def test_only_names_of_a_home_network_are_accepted(self):
        for host in (
            "beaglebone.local:8888",
            "BeagleBone:8888",
            "10.0.0.159:8888",
            "[fd7a::1]:8888",
            "board.tail1234.ts.net",
            "localhost:8888",
        ):
            self.assertTrue(api.known_host(host), host)
        for host in ("", "evil.example", "10.0.0.159.evil.example:8888", "local.evil.example", "[bad"):
            self.assertFalse(api.known_host(host), host)


class OriginTest(unittest.TestCase):
    """Requests a browser sends for another site are refused, its own and those of tools go through."""

    def check(self, **headers):
        message = Message()
        message["Host"] = "board.tail1234.ts.net"
        for name, value in headers.items():
            message[name.replace("_", "-")] = value
        api.check_origin(message)

    def test_the_page_and_tools_get_through(self):
        self.check()
        self.check(Origin="https://board.tail1234.ts.net", Sec_Fetch_Site="same-origin")
        self.check(Sec_Fetch_Site="none")

    def test_another_site_is_refused_even_for_a_simple_get(self):
        for headers in (
            {"Origin": "https://evil.example"},
            {"Sec_Fetch_Site": "cross-site"},
            {"Sec_Fetch_Site": "same-site"},
        ):
            with self.assertRaises(api.HttpError, msg=headers):
                self.check(**headers)


@unittest.skipUnless(shutil.which("openssl"), "needs openssl")
class LocalTlsTest(unittest.TestCase):
    """The home network's authority signs the board's certificate, and nothing outside the home network."""

    ADDRESSES = "10.0.0.159 100.78.168.64 fd7a:115c:a1e0::1 2001:db8::5 fe80::1%eth0"

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir)

    def make(self, hosts="music.example"):
        env = dict(os.environ, TLS=self.dir, NAME="beaglebone", ADDRESSES=self.ADDRESSES, HOSTS=hosts)
        script = os.path.join(ROOT, "scripts", "local-tls.sh")
        return subprocess.run(["sh", script], env=env, capture_output=True, text=True, check=True).stdout.strip()

    def trusted(self, cert):
        ca = os.path.join(self.dir, "ca.crt")
        return (
            subprocess.run(["openssl", "verify", "-CAfile", ca, cert], check=False, capture_output=True).returncode == 0
        )

    def forge(self, name):
        """A certificate for this name, signed with the authority's key as a thief would."""
        path = os.path.join(self.dir, "forged")
        with open(path + ".ext", "w") as ext:
            ext.write(f"subjectAltName=DNS:{name}\n")
        for command in (
            ["openssl", "req", "-new", "-nodes", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1"]
            + ["-subj", f"/CN={name}", "-keyout", path + ".key", "-out", path + ".csr"],
            ["openssl", "x509", "-req", "-in", path + ".csr", "-CA", os.path.join(self.dir, "ca.crt")]
            + ["-CAkey", os.path.join(self.dir, "ca.key"), "-set_serial", "1", "-days", "30"]
            + ["-extfile", path + ".ext", "-out", path + ".crt"],
        ):
            subprocess.run(command, capture_output=True, check=True)
        return path + ".crt"

    def test_the_board_certificate_is_trusted_with_its_home_addresses_only(self):
        self.assertEqual(self.make(), "new authority")
        self.assertTrue(self.trusted(os.path.join(self.dir, "server.crt")))
        with open(os.path.join(self.dir, "server.sans")) as sans:
            names = sans.read().split(",")
        self.assertIn("IP:10.0.0.159", names)
        self.assertIn("IP:fe80::1", names)
        self.assertNotIn("IP:2001:db8::5", names)

    def test_its_key_cannot_pass_for_another_site(self):
        self.make()
        self.assertFalse(self.trusted(self.forge("bank.example.com")))
        self.assertTrue(self.trusted(self.forge("other.local")))

    def test_the_authority_is_kept_until_the_names_it_may_sign_change(self):
        self.make()
        with open(os.path.join(self.dir, "ca.crt")) as ca:
            before = ca.read()
        self.assertEqual(self.make(), "")
        with open(os.path.join(self.dir, "ca.crt")) as ca:
            self.assertEqual(ca.read(), before)
        self.assertEqual(self.make(hosts="music.example other.example"), "new authority")
        self.assertTrue(self.trusted(os.path.join(self.dir, "server.crt")))

    def test_an_authority_without_limits_is_replaced(self):
        subprocess.run(
            ["openssl", "req", "-x509", "-new", "-nodes", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1"]
            + [
                "-subj",
                "/CN=old",
                "-keyout",
                os.path.join(self.dir, "ca.key"),
                "-out",
                os.path.join(self.dir, "ca.crt"),
            ],
            capture_output=True,
            check=True,
        )
        self.assertEqual(self.make(), "new authority")
        self.assertFalse(self.trusted(self.forge("bank.example.com")))


class ResponseTest(unittest.TestCase):
    def test_a_phone_that_left_is_not_an_error(self):
        for error in (BrokenPipeError, ConnectionResetError):
            h = api.Handler.__new__(api.Handler)
            h.request_version, h.requestline, h.close_connection = "HTTP/1.1", "GET /api/jobs HTTP/1.1", False
            h.wfile = mock.Mock()
            h.wfile.write.side_effect = error
            h.send_json(200, {"ok": True})
            self.assertTrue(h.close_connection)

    def answer_to_preview(self, **fetch):
        """(status code, content type, body) of /api/preview, preview.fetch being replaced."""
        h = api.Handler.__new__(api.Handler)
        h.path, h.headers = "/api/preview?title=Dreams&duration=200", Message()
        h.headers["Host"] = "localhost"
        with mock.patch.object(preview, "fetch", **fetch), mock.patch.object(h, "send_body") as send:
            h.dispatch("GET")
        return send.call_args.args

    def test_a_preview_is_sent_as_audio(self):
        self.assertEqual(self.answer_to_preview(return_value=b"mp3"), (200, "audio/mpeg", b"mp3"))

    def test_a_missing_preview_differs_from_a_failed_one(self):
        self.assertEqual(self.answer_to_preview(return_value=None)[0], 404)
        self.assertEqual(self.answer_to_preview(side_effect=OSError("down"))[0], 502)


class LoudnessTest(unittest.TestCase):
    def test_gain_goes_toward_target(self):
        self.assertEqual(media.loudness_gain(-8.0, -3.0), -6.0)
        self.assertEqual(media.loudness_gain(-20.0, -12.0), 6.0)

    def test_gain_never_clips_or_exceeds_bounds(self):
        self.assertEqual(media.loudness_gain(-20.0, -2.0), 1.0)
        self.assertEqual(media.loudness_gain(-40.0, -30.0), 10.0)
        self.assertEqual(media.loudness_gain(10.0, 0.0), -20.0)

    def test_time_limits_grow_with_the_track(self):
        self.assertEqual(media.time_limit(media.ENCODE_TIME, 200), 1800)
        # the one-hour mix that timed out after a fixed 30 minutes on the board
        self.assertEqual(media.time_limit(media.ENCODE_TIME, 3702), 11106)
        self.assertEqual(media.time_limit(media.MEASURE_TIME, None), 900)


class LoudnessSweepTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir)
        for patch in (
            mock.patch.dict(config.CFG, library_dir=self.dir),
            mock.patch.object(media, "ffmpeg", return_value="ffmpeg"),
            mock.patch.object(media, "failed_loudness", set()),
            mock.patch.dict(media.status, current=""),
        ):
            patch.start()
            self.addCleanup(patch.stop)
        tracks = [("mix", 3702), ("a", 200), ("b", 186)]
        library.save({"tracks": [{"id": i, "file": f"music/{i}.m4a", "duration": d} for i, d in tracks]})

    def test_a_mix_that_times_out_does_not_hold_back_the_others(self):
        done = []

        def normalize(track):
            done.append(track["id"])
            if track["id"] == "mix":
                raise subprocess.TimeoutExpired("ffmpeg", 11106)
            return {"norm": 1, "lufs": -14.0, "gain": 0.0}

        with mock.patch.object(media, "normalize", side_effect=normalize):
            media.sweep_loudness()
        self.assertEqual(done, ["b", "a", "mix"])
        self.assertEqual([t.get("norm") for t in library.tracks()], [None, 1, 1])
        self.assertEqual(media.status["current"], "")
        # not tried again until the service restarts
        self.assertEqual(sum(map(media.needs_loudness, library.tracks())), 0)


class SquareCoverTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        for folder in ("covers", "thumbs"):
            os.mkdir(os.path.join(self.dir, folder))
        for patch in (
            mock.patch.dict(config.CFG, library_dir=self.dir),
            mock.patch.object(media, "ffmpeg", return_value="ffmpeg"),
            mock.patch.object(media, "failed_covers", set()),
            mock.patch.object(media, "remove_later"),
        ):
            patch.start()
            self.addCleanup(patch.stop)
        self.addCleanup(shutil.rmtree, self.dir)

    def bars(self, size, crop):
        err = f"Stream #0:0: Video: webp, yuv420p(tv), {size}, 25 fps\n[Parsed_cropdetect_0] x1:0 crop={crop}\n"
        with mock.patch.object(media, "run_ffmpeg", return_value=mock.Mock(stderr=err.encode())):
            return media.black_bars("x")

    def test_only_equal_bars_are_removed(self):
        self.assertEqual(self.bars("640x480", "640:428:0:26"), "crop=iw:428:0:26,")
        self.assertEqual(self.bars("1280x720", "1280:720:0:0"), "")
        self.assertEqual(self.bars("1280x720", "1280:560:0:160"), "")
        self.assertEqual(self.bars("1280x720", "1280:100:0:310"), "")

    def test_youtube_covers_become_square_files_and_deezer_ones_are_left_alone(self):
        deezer, youtube, broken = "covers/yt-a-dz12.jpg", "covers/yt-b.webp", "covers/yt-c.webp"
        library.save({"tracks": [{"id": i, "cover": c} for i, c in enumerate((deezer, youtube, youtube, broken, ""))]})
        with mock.patch.object(
            media, "make_square", side_effect=lambda c: "covers/yt-b-sq.jpg" if c == youtube else ""
        ):
            media.sweep_covers()
        covers = [t["cover"] for t in library.tracks()]
        self.assertEqual(covers, [deezer, "covers/yt-b-sq.jpg", "covers/yt-b-sq.jpg", broken, ""])
        media.remove_later.assert_called_once_with("covers", "cover", youtube)
        self.assertFalse(any(map(media.needs_square, library.tracks())))

    def fake_ffmpeg(self, args, timeout, output=False):
        """Writes every output file of a make_thumbs() run, and an orange pixel for the colour."""
        for arg in args:
            if arg.endswith((".tmp.webp", ".tmp.jpg")):
                with open(arg, "wb") as f:
                    f.write(b"img")
        return mock.Mock(returncode=0, stdout=bytes([255, 128, 0]), stderr=b"")

    def test_thumbnails_card_large_copy_and_colour_come_from_one_run(self):
        with open(os.path.join(self.dir, "covers", "a.jpg"), "wb") as f:
            f.write(b"jpg")
        library.save({"tracks": [{"id": "1", "cover": "covers/a.jpg"}, {"id": "2", "cover": "covers/a.jpg"}]})
        for patch in (
            mock.patch.object(media, "webp", return_value=True),
            mock.patch.object(media, "failed_thumbs", set()),
        ):
            patch.start()
            self.addCleanup(patch.stop)
        with mock.patch.object(media, "run_ffmpeg", side_effect=self.fake_ffmpeg) as run:
            media.sweep_thumbs()
        self.assertFalse(any(map(media.needs_thumb, library.tracks())))
        self.assertEqual(run.call_count, 1)
        made = {"thumb": "thumbs/a.webp", "card": "thumbs/a@400.webp", "large": "thumbs/a@800.webp", "color": "#ff8000"}
        self.assertEqual([{k: t[k] for k in made} for t in library.tracks()], [made, made])
        self.assertEqual(sorted(os.listdir(os.path.join(self.dir, "thumbs"))), ["a.webp", "a@400.webp", "a@800.webp"])

    def test_jpeg_thumbnails_and_those_without_a_large_copy_are_made_again(self):
        old = {
            "id": "1",
            "cover": "covers/a.jpg",
            "thumb": "thumbs/a.jpg",
            "card": "thumbs/a@400.jpg",
            "color": "#000000",
        }
        with mock.patch.object(media, "failed_thumbs", set()):
            with mock.patch.object(media, "webp", return_value=False):
                self.assertFalse(media.needs_thumb(old))
            with mock.patch.object(media, "webp", return_value=True):
                self.assertTrue(media.needs_thumb(old))
                webp = {**old, "thumb": "thumbs/a.webp", "card": "thumbs/a@400.webp"}
                self.assertTrue(media.needs_thumb(webp))
                self.assertFalse(media.needs_thumb({**webp, "large": "thumbs/a@800.webp"}))
            self.assertTrue(media.needs_thumb({**old, "color": ""}))

    def test_without_webp_no_large_copy_is_made(self):
        command = media._thumbs_command(
            "in.jpg", {"thumb": "t.jpg", "card": "c.jpg"}, {"thumb": "t", "card": "c"}, "jpg"
        )
        graph = command[command.index("-filter_complex") + 1]
        self.assertIn("split=3[thumb_in][card_in][color_in]", graph)
        self.assertNotIn("large", graph)

    def test_thumbnails_of_another_cover_are_dropped_on_save(self):
        made = {"thumb": "thumbs/a.webp", "card": "thumbs/a@400.webp", "large": "thumbs/a@800.webp", "color": "#ff8000"}
        library.save(
            {"tracks": [{"id": "1", "cover": "covers/a.jpg", **made}, {"id": "2", "cover": "covers/b.jpg", **made}]}
        )
        kept, dropped = library.tracks()
        self.assertEqual(kept["color"], "#ff8000")
        self.assertFalse(any(k in dropped for k in made))


class ErrorAnswerTest(unittest.TestCase):
    def test_known_errors_keep_their_message_and_others_hide_it(self):
        self.assertEqual(api.error_answer(api.HttpError(403, "No."), "x"), (403, {"error": "No."}))
        self.assertEqual(api.error_answer(ValueError("Bad name."), "x"), (400, {"error": "Bad name."}))
        self.assertEqual(api.error_answer(api.NotFound("Gone."), "x")[0], 404)
        with mock.patch("sys.stdout", new_callable=io.StringIO) as out:
            self.assertEqual(api.error_answer(KeyError("secret"), "GET /api/x"), (500, {"error": "Internal error."}))
        self.assertIn("GET /api/x: KeyError('secret')", out.getvalue())


class DownloadQueueTest(unittest.TestCase):
    def setUp(self):
        patches = (
            mock.patch.object(downloads, "jobs", []),
            mock.patch.object(downloads, "_queue", downloads.queue.Queue()),
            mock.patch.dict(config.CFG, yt_max_queue=2),
        )
        for p in patches:
            p.start()
            self.addCleanup(p.stop)

    def test_the_queue_refuses_more_than_its_cap_of_waiting_songs(self):
        first = downloads.enqueue("https://youtu.be/a", "p1")
        downloads.enqueue("https://youtu.be/b", "p1")
        with self.assertRaises(downloads.QueueFull):
            downloads.enqueue("https://youtu.be/c", "p1")
        first.status = downloads.JobStatus.DONE
        downloads.enqueue("https://youtu.be/c", "p1")
        self.assertEqual(downloads._queue.qsize(), 3)

    def test_a_song_added_by_another_profile_meanwhile_is_not_downloaded_again(self):
        job = downloads.enqueue("https://youtu.be/dQw4w9WgXcQ", "p1")
        with (
            mock.patch.object(downloads.shares, "add_track", return_value={"title": "Song"}) as add,
            mock.patch.object(downloads, "download") as download,
        ):
            downloads._process(job, job.label)
        add.assert_called_once_with("yt-dQw4w9WgXcQ", "p1")
        download.assert_not_called()

    def test_the_page_gets_the_jobs_newest_first_as_json(self):
        downloads.enqueue("https://youtu.be/a", "p1")
        downloads.jobs[0].status = downloads.JobStatus.DONE
        downloads.enqueue("https://youtu.be/b", "p1")
        listed = json.loads(json.dumps(downloads.snapshot()))
        self.assertEqual(
            [(j["label"], j["status"]) for j in listed],
            [("https://youtu.be/b", "queued"), ("https://youtu.be/a", "done")],
        )


class QuietServerTest(unittest.TestCase):
    def test_a_connection_the_browser_drops_prints_nothing(self):
        server = main_module.QuietServer(("127.0.0.1", 0), BaseHTTPRequestHandler)
        self.addCleanup(server.server_close)
        for error, printed in ((ConnectionResetError(104, "reset"), ""), (ValueError("bug"), "ValueError")):
            with mock.patch("sys.stderr", new_callable=io.StringIO) as err:
                try:
                    raise error
                except Exception:
                    server.handle_error(None, ("127.0.0.1", 1))
            self.assertIn(printed, err.getvalue()) if printed else self.assertEqual(err.getvalue(), "")


class CertificateTest(unittest.TestCase):
    # a board with nothing to report
    quiet = {
        "temp_c": 40,
        "disk_free_mb": 50000,
        "mem_free_mb": 200,
        "ytdlp_mode": "worker",
        "ytdlp": "2026.12.01",
        "node": True,
        "ffmpeg": True,
        "backup_error": "",
        "backup_to": False,
        "backup_last": 0,
    }

    def test_days_left_on_the_board_certificate(self):
        with mock.patch.object(health, "TLS_CERT", os.path.join(ROOT, "missing.crt")):
            self.assertEqual(health._tls(), {})
        end = time.strftime("%b %d %H:%M:%S %Y GMT", time.gmtime(time.time() + 10 * 86400 + 60))
        answer = mock.Mock(stdout=f"notAfter={end}\n")
        for patch in (
            mock.patch.object(health.os.path, "isfile", return_value=True),
            mock.patch.object(health.os.path, "getmtime", return_value=1.0),
            mock.patch.object(health.subprocess, "run", return_value=answer),
            mock.patch.object(health, "_cert_ends", {}),
        ):
            patch.start()
            self.addCleanup(patch.stop)
        self.assertEqual(health._tls(), {"https_port": 8443, "tls_days": 10})
        with (
            mock.patch.dict(health.CFG, network="tailscale"),
            mock.patch("builtins.open", mock.mock_open(read_data="b.t.ts.net\n")),
        ):
            self.assertEqual(
                health._tls(), {"https_port": 443, "https_host": "b.t.ts.net", "tls_auto": True, "tls_days": 10}
            )
        self.assertEqual(health.subprocess.run.call_count, 2)

    def test_the_certificate_is_read_again_only_when_its_file_changes(self):
        end = time.strftime("%b %d %H:%M:%S %Y GMT", time.gmtime(time.time() + 40 * 86400))
        mtime = [1.0]
        with (
            mock.patch.object(health.os.path, "getmtime", side_effect=lambda path: mtime[0]),
            mock.patch.object(health.subprocess, "run", return_value=mock.Mock(stdout=f"notAfter={end}\n")) as run,
            mock.patch.object(health, "_cert_ends", {}),
        ):
            for _ in range(3):
                health._cert_end("board.crt")
            self.assertEqual(run.call_count, 1)
            mtime[0] = 2.0
            health._cert_end("board.crt")
            self.assertEqual(run.call_count, 2)

    def test_alerts_of_the_tailscale_certificate(self):
        tailscale_soon = {"tls_days": 9, "tls_auto": True}
        alerts = [a["msg"] for a in health._alerts(dict(self.quiet, **tailscale_soon))]
        self.assertEqual(alerts, ["The HTTPS certificate expires in 9 days. Is the board still in the tailnet?"])
        self.assertEqual(health._alerts(dict(self.quiet, tls_days=20, tls_auto=True)), [])


class OffsiteBackupTest(unittest.TestCase):
    def setUp(self):
        self.lib, self.drive, self.data = (tempfile.mkdtemp() for _ in range(3))
        for d in (self.lib, self.drive, self.data):
            self.addCleanup(shutil.rmtree, d)
        self.out = os.path.join(self.drive, "beaglemusic")
        for patch in (
            mock.patch.dict(config.CFG, library_dir=self.lib, data_dir=self.data, backup_to=self.drive),
            mock.patch.object(backups, "root", return_value=os.path.join(self.data, "backups")),
            mock.patch.dict(offsite.status, last=0, error="", copied=0),
        ):
            patch.start()
            self.addCleanup(patch.stop)
        self.put("music/a.m4a", b"a")
        self.put("covers/a.jpg", b"c")
        self.put("thumbs/a.webp", b"t")
        self.put("library.json", b"{}")
        self.put(os.path.join(self.data, "backups", "2026-12-01", "library.json"), b"{}")

    def put(self, rel, data):
        path = os.path.join(self.lib, rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(data)

    def copy(self):
        with mock.patch.object(offsite, "target", return_value=self.out):
            offsite.copy_out()

    def files(self):
        return sorted(os.path.relpath(os.path.join(p, f), self.out) for p, _, names in os.walk(self.out) for f in names)

    def test_media_library_and_daily_backups_are_copied_but_not_thumbnails(self):
        self.copy()
        self.assertEqual(offsite.status["error"], "")
        self.assertEqual(
            self.files(), ["backups/2026-12-01/library.json", "covers/a.jpg", "library.json", "music/a.m4a"]
        )
        self.assertEqual(offsite.status["copied"], 4)
        self.copy()
        self.assertEqual(offsite.status["copied"], 0)

    def test_songs_deleted_on_the_board_go_but_an_empty_folder_deletes_nothing(self):
        self.put("music/b.m4a", b"b")
        self.copy()
        os.remove(os.path.join(self.lib, "music", "a.m4a"))
        self.copy()
        self.assertNotIn("music/a.m4a", self.files())
        os.remove(os.path.join(self.lib, "music", "b.m4a"))
        self.copy()
        self.assertIn("music/b.m4a", self.files())

    def test_a_drive_that_is_not_mounted_is_refused(self):
        offsite.copy_out()  # the temporary folder is on the same disk as the library
        self.assertIn("not on a separate drive", offsite.status["error"])
        with mock.patch.dict(config.CFG, backup_to=os.path.join(self.drive, "missing")):
            offsite.copy_out()
        self.assertIn("not found", offsite.status["error"])
        self.assertFalse(os.path.exists(self.out))
        with mock.patch.dict(config.CFG, backup_to=""):
            self.assertEqual(offsite.target(), "")


@unittest.skipUnless(hasattr(os, "fork"), "needs POSIX signals")
class FfmpegPauseTest(unittest.TestCase):
    def test_process_is_suspended_while_a_download_runs(self):
        states = []
        child = threading.Thread(target=media.run_ffmpeg, args=(["sleep", "7"], 60))
        child.start()

        def state():
            out = subprocess.run(
                ["ps", "-o", "stat=,args=", "--ppid", str(os.getpid())], capture_output=True, text=True, check=False
            ).stdout
            return next((line.split()[0] for line in out.splitlines() if "sleep 7" in line), "")

        try:
            time.sleep(1)
            states.append(state())
            media.foreground_busy.set()
            time.sleep(2.5)
            states.append(state())
        finally:
            media.foreground_busy.clear()
        time.sleep(2)
        states.append(state())
        child.join(60)
        self.assertNotIn("T", states[0])
        self.assertIn("T", states[1])
        self.assertNotIn("T", states[2])

    def test_timeout_kills_the_process(self):
        with self.assertRaises(subprocess.TimeoutExpired):
            media.run_ffmpeg(["sleep", "5"], 1)


class VideoIdTest(unittest.TestCase):
    def test_the_id_is_read_from_every_kind_of_link(self):
        for link in (
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=x",
            "https://music.youtube.com/watch?list=x&v=dQw4w9WgXcQ",
            "https://youtu.be/dQw4w9WgXcQ?si=1",
            "https://www.youtube.com/shorts/dQw4w9WgXcQ",
        ):
            self.assertEqual(search.video_id(link), "dQw4w9WgXcQ", link)
        for link in ("https://www.youtube.com/playlist?list=x", "https://www.youtube.com/@channel", ""):
            self.assertEqual(search.video_id(link), "", link)


class StorageTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        config.CFG["library_dir"] = self.dir
        os.makedirs(os.path.join(self.dir, "covers"))

    def tearDown(self):
        shutil.rmtree(self.dir)

    def test_paths_cannot_escape_their_folder(self):
        self.assertIsNone(storage.library_file("covers", "../library.json"))
        self.assertIsNone(storage.library_file("covers", "music/x.m4a"))
        self.assertIsNone(storage.library_file("covers", ""))
        self.assertTrue(storage.library_file("covers", "covers/x.jpg").endswith("/covers/x.jpg"))

    def test_library_edits_are_compact_and_cached_reads_follow_the_file(self):
        library.save({"tracks": [{"id": "a"}]})
        self.assertEqual(library.tracks(), [{"id": "a"}])
        with library.editing() as d:
            d["tracks"].append({"id": "b"})
        with open(library.path(), encoding="utf-8") as f:
            self.assertEqual(json.loads(f.read()), {"tracks": [{"id": "a"}, {"id": "b"}]})
        self.assertEqual([t["id"] for t in library.tracks()], ["a", "b"])

    def test_a_failed_edit_writes_nothing(self):
        library.save({"tracks": []})
        with self.assertRaises(ValueError), library.editing() as d:
            d["tracks"].append({"id": "x"})
            raise ValueError
        self.assertEqual(library.load(), {"tracks": []})

    def test_stale_thumbnails_are_dropped_on_save(self):
        library.save({"tracks": [{"id": "a", "cover": "covers/new.jpg", "thumb": "thumbs/old.jpg"}]})
        self.assertNotIn("thumb", library.load()["tracks"][0])

    def _deleted(self):
        os.makedirs(os.path.join(self.dir, "music"))
        with open(os.path.join(self.dir, "music", "b.m4a"), "wb") as f:
            f.write(b"audio")
        library.save(
            {
                "tracks": [{"id": "a"}, {"id": "b", "title": "B", "file": "music/b.m4a"}, {"id": "c"}],
                "playlists": [{"id": "p", "tracks": ["c", "b", "a"]}, {"id": "q", "tracks": ["a"]}],
            }
        )
        return tracks.remove("b", "p1")

    def test_a_restored_track_returns_to_its_place(self):
        before_id = self._deleted()
        self.assertFalse(os.path.exists(os.path.join(self.dir, "music", "b.m4a")))
        self.assertEqual([(e["title"], e["days_left"]) for e in trash.entries("p1")], [("B", trash.KEEP_DAYS)])
        trash.restore(before_id, "p1")
        d = library.load()
        self.assertEqual([t["id"] for t in d["tracks"]], ["a", "b", "c"])
        self.assertEqual([p["tracks"] for p in d["playlists"]], [["c", "b", "a"], ["a"]])
        with open(os.path.join(self.dir, "music", "b.m4a"), "rb") as f:
            self.assertEqual(f.read(), b"audio")
        self.assertEqual(trash.entries("p1"), [])

    def test_a_track_added_again_is_not_overwritten_by_a_restore(self):
        entry_id = self._deleted()
        tracks.add({"id": "b", "title": "New", "file": "music/b.m4a"}, "p1")
        with self.assertRaises(ValueError):
            trash.restore(entry_id, "p1")
        self.assertEqual(library.load()["tracks"][-1]["title"], "New")
        self.assertEqual(len(trash.entries("p1")), 1)

    def test_the_trash_empties_after_a_week_or_when_space_runs_out(self):
        self._deleted()
        trash.purge()
        self.assertEqual(len(trash.entries("p1")), 1)
        with mock.patch.object(trash.time, "time", return_value=time.time() + 8 * 86400):
            trash.purge()
        self.assertEqual(trash.entries("p1"), [])
        shutil.rmtree(os.path.join(self.dir, "music"))
        self._deleted()
        with (
            mock.patch.object(storage, "has_space", side_effect=[False, True]),
            mock.patch.object(storage, "need_space"),
        ):
            trash.need_space()
        self.assertEqual(trash.entries("p1"), [])

    def test_folders_of_interrupted_downloads_are_removed(self):
        os.makedirs(os.path.join(self.dir, "bm-abc"))
        downloads.clean_leftovers()
        self.assertEqual(os.listdir(self.dir), ["covers"])

    def test_corrupt_library_raises_instead_of_reading_empty(self):
        with open(library.path(), "w") as f:
            f.write("{")
        with self.assertRaises(library.LibraryCorrupt):
            library.load()


class ProfileDataTest(unittest.TestCase):
    def test_clean_data_keeps_known_fields_within_bounds(self):
        d = profiles.clean_data(
            {
                "ts": "12",
                "favs": list(range(6000)),
                "evil": 1,
                "plays": {"a": {"n": 10**9, "last": -5}, "b": "x"},
                "resume": {"q": ["a"], "i": 5000, "t": 1e9, "rp": 7},
                "yr": {"2026": {"h": [1, 2], "d": {"2026-01-01": 3, "bad": 4}}, "abcd": {}},
            }
        )
        self.assertNotIn("evil", d)
        self.assertEqual(d["ts"], 12)
        self.assertEqual(len(d["favs"]), 5000)
        self.assertEqual(d["plays"], {"a": {"n": 10**6, "last": 0}})
        self.assertEqual((d["resume"]["i"], d["resume"]["t"], d["resume"]["rp"]), (1000, 1e5, 2))
        self.assertEqual(list(d["yr"]), ["2026"])
        self.assertEqual(d["yr"]["2026"]["h"][:3], [1, 2, 0])
        self.assertEqual(d["yr"]["2026"]["d"], {"2026-01-01": 3})

    def test_clean_data_keeps_current_timestamps(self):
        now = 1_781_000_000_000
        d = profiles.clean_data({"ts": now, "plays": {"a": {"n": 1, "last": now}}, "resume": {"q": ["a"], "ts": now}})
        self.assertEqual((d["ts"], d["plays"]["a"]["last"], d["resume"]["ts"]), (now, now, now))

    def test_clean_data_rejects_non_objects(self):
        with self.assertRaises(ValueError):
            profiles.clean_data([])


class DiscoverTest(unittest.TestCase):
    def video(self, vid, title, artist="Prospa", duration=200):
        return {"id": vid, "title": title, "artist": artist, "url": "u-" + vid, "duration": duration}

    def test_candidates_skip_owned_and_off_topic_videos(self):
        owned = discover.Owned([{"id": "yt-own", "title": "Song", "artist": "Prospa", "url": "u-own"}])
        rows = [
            self.video("own", "Song"),
            self.video("re", "Prospa - Song (Official Video)"),
            self.video("off", "Unrelated", artist="Someone"),
            self.video("ok", "Prospa - New"),
        ]
        self.assertEqual(list(discover.candidates(discover.Seed("Prospa", 1.0, "why"), rows, owned)), ["ok"])

    def test_added_artists_are_newest_first_without_favourites(self):
        tracks = [{"artist": a} for a in ("Old", "Fav", "New", metadata.UNKNOWN_ARTIST, "", "Old")]
        self.assertEqual(discover.added_artists(tracks, ["Fav"]), ["Old", "New"])

    def test_a_new_track_refreshes_the_cached_suggestions(self):
        started = []
        age = discover.REFRESH_AFTER_ADD_S + 1
        saved = dict(discover._state)
        discover._state.update(cache={"p": [time.time() - age, {"results": [1], "taste": {}}, "a"]}, busy=set())
        try:
            with (
                mock.patch.object(profiles, "get_data"),
                mock.patch.object(discover, "_newest", side_effect=["a", "b", "b"]),
                mock.patch.object(
                    discover.threading, "Thread", side_effect=lambda **k: started.append(k) or mock.Mock()
                ),
            ):
                self.assertFalse(discover.for_profile("p")["refreshing"])
                for _ in range(2):
                    d = discover.for_profile("p")
                    self.assertEqual((d["refreshing"], d["results"]), (True, [1]))
            self.assertEqual(len(started), 1)
        finally:
            discover._state.update(saved)

    def test_several_tracks_in_a_row_do_not_restart_the_searches(self):
        saved = dict(discover._state)
        discover._state.update(cache={"p": [time.time() - 60, {"results": [1], "taste": {}}, "a"]}, busy=set())
        try:
            with mock.patch.object(profiles, "get_data"), mock.patch.object(discover, "_newest", return_value="b"):
                self.assertFalse(discover.for_profile("p")["refreshing"])
        finally:
            discover._state.update(saved)

    def test_a_discovery_comes_after_every_three_known_videos(self):
        known, new = [{"id": f"k{i}"} for i in range(7)], [{"id": "n0"}, {"id": "n1"}, {"id": "n2"}]
        mixed = [v["id"] for v in discover._interleave(known, new)]
        self.assertEqual(mixed, ["k0", "k1", "k2", "n0", "k3", "k4", "k5", "n1", "k6", "n2"])

    def test_the_artists_played_most_come_first_with_the_highest_weight(self):
        tracks = {"1": {"artist": "Late"}}
        with mock.patch.object(discover.random, "sample", side_effect=lambda pool, n: pool[:n]):
            seeds = discover._seeds({"A": 4.0, "B": 2.0}, tracks)
        self.assertEqual(
            [(s.artist, s.weight) for s in seeds], [("A", 2.0), ("B", 1.5), ("Late", discover.ADDED_WEIGHT)]
        )
        self.assertEqual(seeds[2].why, "Because you added Late")

    def test_pick_limits_per_artist_and_long_videos(self):
        cands = {
            str(i): (10 - i, self.video(str(i), f"Prospa - {i}", duration=900 if i < 5 else 200)) for i in range(10)
        }
        picked = discover.Picker().pick(cands, 10, 4)
        self.assertEqual(len(picked), 4)
        picked = discover.Picker().pick(cands, 10, 10)
        self.assertEqual(sum(v["duration"] > discover.LONG_VIDEO_S for v in picked), discover.MAX_LONG_VIDEOS)


class PlayerCacheTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        for i, version in enumerate(("2", "2", "1", "2", "2")):
            self.write(f"player{i}.json", version, 1000 + i)
        self.write("lib.json", "1", 1)

    def tearDown(self):
        shutil.rmtree(self.dir)

    def write(self, name, version, mtime):
        path = os.path.join(self.dir, name)
        with open(path, "w", encoding="utf-8") as f:
            json.dump({"yt-dlp_version": version, "data": "x" * 500}, f)
        os.utime(path, (mtime, mtime))

    def test_old_players_and_other_versions_are_removed(self):
        ytworker.trim_player_cache(self.dir, "2")
        self.assertEqual(sorted(os.listdir(self.dir)), ["lib.json", "player3.json", "player4.json"])
        ytworker.trim_player_cache(self.dir, "2", keep=0)
        self.assertEqual(os.listdir(self.dir), ["lib.json"])
        ytworker.trim_player_cache(os.path.join(self.dir, "missing"), "2")

    def test_only_errors_a_player_can_cause_clear_the_cache(self):
        for msg in ("Requested format is not available", "HTTP Error 403: Forbidden", "n challenge solving failed"):
            self.assertTrue(ytworker.PLAYER_ERROR_RE.search(msg), msg)
        for msg in ("This video is unavailable", "The read operation timed out"):
            self.assertIsNone(ytworker.PLAYER_ERROR_RE.search(msg), msg)


class SearchSessionTest(unittest.TestCase):
    def test_a_session_is_reused_but_not_after_an_error(self):
        made = []

        class FakeYdl:
            def __init__(self, params):
                self.params = dict(params)
                made.append(self)

            def extract_info(self, url, download):
                if url == "bad":
                    raise ValueError
                return {"entries": [{"id": url, "n": self.params["playlistend"]}, None]}

            def close(self):
                pass

        fake = mock.Mock(YoutubeDL=FakeYdl)

        def flat(url, n):
            return ytworker.flat(fake, {}, {"url": url, "n": n, "opts": {}})

        with mock.patch.dict(ytworker._session, ydl=None, left=0):
            self.assertEqual(flat("a", 12), [{"id": "a", "n": 12}])
            self.assertEqual(flat("b", 30), [{"id": "b", "n": 30}])
            self.assertEqual(len(made), 1)
            with self.assertRaises(ValueError):
                flat("bad", 1)
            flat("c", 1)
            self.assertEqual(len(made), 2)
            ytworker._session["left"] = 0
            flat("d", 1)
            self.assertEqual(len(made), 3)


@unittest.skipUnless(importlib.util.find_spec("yt_dlp"), "needs yt_dlp")
class YtWorkerTest(unittest.TestCase):
    def test_a_silent_worker_is_killed_and_restarted(self):
        worker = ytdlp.Worker("test")
        try:
            self.assertTrue(worker.ensure()["version"])
            first = worker.proc.pid
            with self.assertRaises(RuntimeError):
                worker.call("flat", {"url": "https://www.youtube.com/results?search_query=x", "n": 1, "opts": {}}, 0.01)
            self.assertIsNone(worker.proc)
            with self.assertRaisesRegex(RuntimeError, "unknown operation"):
                worker.call("nope", {}, 60)
            self.assertNotEqual(worker.proc.pid, first)
        finally:
            worker.kill()


if __name__ == "__main__":
    unittest.main()
