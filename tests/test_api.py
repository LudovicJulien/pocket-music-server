"""Black-box tests: start the real server on a temporary library and talk to it over HTTP.

Outbound traffic goes to a dead proxy, so the tests never reach YouTube or Deezer. The YouTube Data API
and the suggestion service are replaced by a local stub.
"""

import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PASSWORD = "secret"
PNG = b"\x89PNG\r\n\x1a\n" + b"\0" * 64


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class YouTubeStub(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path.startswith("/yt/search"):
            body = {
                "items": [
                    {
                        "id": {"videoId": "aaaaaaaaaaa"},
                        "snippet": {"title": "Owned - Song", "channelTitle": "Owned - Topic"},
                    },
                    {"id": {"videoId": "bbbbbbbbbbb"}, "snippet": {"title": "Fresh - Tune", "channelTitle": "Fresh"}},
                ]
            }
        elif self.path.startswith("/yt/videos"):
            body = {
                "items": [
                    {"id": "aaaaaaaaaaa", "contentDetails": {"duration": "PT3M5S"}},
                    {"id": "bbbbbbbbbbb", "contentDetails": {"duration": "PT1H2S"}},
                ]
            }
        elif self.path.startswith("/suggest"):
            body = ["daf", ["daft punk", "daft punk one more time"]]
        else:
            self.send_response(404)
            self.end_headers()
            return
        data = json.dumps(body).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def seed_library(www):
    for sub in ("music", "covers"):
        os.makedirs(os.path.join(www, sub), exist_ok=True)
    tracks = []
    for tid, title, artist in (("yt-aaaaaaaaaaa", "Song", "Owned"), ("yt-ccccccccccc", "Other", "Someone")):
        for rel in (f"music/{tid}.m4a", f"covers/{tid}.jpg"):
            with open(os.path.join(www, rel), "wb") as f:
                f.write(b"x")
        tracks.append(
            {
                "id": tid,
                "title": title,
                "artist": artist,
                "album": "",
                "duration": 185,
                "file": f"music/{tid}.m4a",
                "cover": f"covers/{tid}.jpg",
                "source": "YouTube",
                "url": "https://www.youtube.com/watch?v=" + tid[3:],
                "added": "2026-01-01",
                "norm": 1,
                "lufs": -14.0,
                "gain": 0.0,
            }
        )
    with open(os.path.join(www, "library.json"), "w", encoding="utf-8") as f:
        json.dump({"tracks": tracks}, f)


class Server:
    def __init__(self, base, stub_port, **cfg):
        self.base = base
        self.www = os.path.join(base, "www")
        self.port = free_port()
        self.config = os.path.join(base, "app", "config.json")
        os.makedirs(os.path.dirname(self.config), exist_ok=True)
        conf = {
            "password": PASSWORD,
            "library_dir": self.www,
            "data_dir": os.path.join(base, "data"),
            "port": self.port,
            "min_free_mb": 1,
            "ytdlp": "/nonexistent/yt-dlp",
            "youtube_api_key": "test-key",
            "youtube_api": f"http://127.0.0.1:{stub_port}/yt",
            "suggest_url": f"http://127.0.0.1:{stub_port}/suggest",
            "yt_cooldown_s": 300,
            "yt_max_queue": 2,
        }
        conf.update(cfg)
        with open(self.config, "w", encoding="utf-8") as f:
            json.dump(conf, f)
        self.proc = None

    def start(self):
        env = dict(
            os.environ,
            BM_CONFIG=self.config,
            PYTHONIOENCODING="utf-8",
            PATH="/usr/bin:/bin",
            http_proxy="http://127.0.0.1:9",
            https_proxy="http://127.0.0.1:9",
            HTTP_PROXY="http://127.0.0.1:9",
            HTTPS_PROXY="http://127.0.0.1:9",
            no_proxy="127.0.0.1,localhost",
        )
        with open(os.path.join(self.base, "server.log"), "ab") as log:
            self.proc = subprocess.Popen(
                [sys.executable, "-m", "beaglemusic"],
                cwd=os.path.join(ROOT, "server"),
                env=env,
                stdout=log,
                stderr=subprocess.STDOUT,
            )
        for _ in range(100):
            try:
                with socket.create_connection(("127.0.0.1", self.port), timeout=0.2):
                    return self
            except OSError:
                if self.proc.poll() is not None:
                    raise RuntimeError("server exited:\n" + self.output()) from None
                time.sleep(0.1)
        raise RuntimeError("server did not start:\n" + self.output())

    def stop(self):
        if self.proc:
            self.proc.terminate()
            self.proc.wait(10)
            self.proc = None

    def output(self):
        with open(os.path.join(self.base, "server.log"), encoding="utf-8", errors="replace") as f:
            return f.read()

    def call(self, method, path, body=None, auth=False, raw=None, headers=None):
        h = dict(headers or {})
        data = raw
        if body is not None:
            data = json.dumps(body).encode()
            h["Content-Type"] = "application/json"
        if auth:
            h["X-Password"] = PASSWORD
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", data=data, method=method, headers=h)
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return r.status, json.loads(r.read() or b"{}")
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"{}")

    def library(self):
        with open(os.path.join(self.www, "library.json"), encoding="utf-8") as f:
            return json.load(f)


class ApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.stub = ThreadingHTTPServer(("127.0.0.1", 0), YouTubeStub)
        threading.Thread(target=cls.stub.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.stub.shutdown()
        cls.stub.server_close()

    def setUp(self):
        self.base = tempfile.mkdtemp(prefix="bm-test-")
        self.srv = self.make_server()

    def make_server(self, **cfg):
        srv = Server(self.base, self.stub.server_address[1], **cfg)
        seed_library(srv.www)
        return srv.start()

    def tearDown(self):
        self.srv.stop()
        shutil.rmtree(self.base, ignore_errors=True)

    def test_status_reports_library_and_sources(self):
        code, d = self.srv.call("GET", "/api/status")
        self.assertEqual(code, 200)
        self.assertEqual(d["tracks"], 2)
        self.assertTrue(d["password_set"])
        self.assertTrue(d["sources"]["youtube"]["search"])

    def test_health_has_board_fields_and_alerts(self):
        code, d = self.srv.call("GET", "/api/health")
        self.assertEqual(code, 200)
        for key in ("disk_free_mb", "mem_free_mb", "tracks", "ffmpeg", "node", "alerts"):
            self.assertIn(key, d)
        self.assertEqual(d["tracks"], 2)
        self.assertTrue(all({"level", "msg"} <= set(a) for a in d["alerts"]))

    def test_unknown_route_is_404(self):
        self.assertEqual(self.srv.call("GET", "/api/nope")[0], 404)
        self.assertEqual(self.srv.call("POST", "/api/nope", {})[0], 404)
        self.assertEqual(self.srv.call("DELETE", "/api/nope")[0], 404)

    def test_search_uses_api_and_marks_owned_tracks(self):
        code, d = self.srv.call("GET", "/api/search?q=anything")
        self.assertEqual(code, 200)
        by_id = {r["id"]: r for r in d["results"]}
        self.assertTrue(by_id["aaaaaaaaaaa"]["inlib"])
        self.assertFalse(by_id["bbbbbbbbbbb"]["inlib"])
        self.assertEqual(by_id["aaaaaaaaaaa"]["artist"], "Owned")
        self.assertEqual(by_id["aaaaaaaaaaa"]["duration"], 185)
        self.assertEqual(by_id["bbbbbbbbbbb"]["duration"], 3602)

    def test_empty_search_is_rejected(self):
        self.assertEqual(self.srv.call("GET", "/api/search?q=%20")[0], 400)

    def test_suggestions(self):
        self.assertEqual(
            self.srv.call("GET", "/api/suggest?q=daf")[1], {"suggestions": ["daft punk", "daft punk one more time"]}
        )
        self.assertEqual(self.srv.call("GET", "/api/suggest?q=d")[1], {"suggestions": []})

    def test_add_validates_source_and_url(self):
        self.assertEqual(
            self.srv.call("POST", "/api/add", {"source": "youtube", "url": "https://example.com/x"})[0], 400
        )
        self.assertEqual(self.srv.call("POST", "/api/add", {"source": "ftp", "url": "x"})[0], 400)

    def test_add_queues_a_job_and_caps_the_queue(self):
        code, d = self.srv.call("POST", "/api/add", {"source": "youtube", "url": "https://youtu.be/aaaaaaaaaaa"})
        self.assertEqual(code, 202)
        jobs = self.srv.call("GET", "/api/jobs")[1]["jobs"]
        self.assertEqual(jobs[0]["id"], d["job"])
        codes = [
            self.srv.call("POST", "/api/add", {"source": "youtube", "url": "https://youtu.be/bbbbbbbbbbb"})[0]
            for _ in range(4)
        ]
        self.assertIn(429, codes)

    def test_delete_track_removes_files_and_playlist_entries(self):
        _, pl = self.srv.call("POST", "/api/playlists", {"action": "create", "name": "Mix"}, auth=True)
        self.srv.call(
            "POST",
            "/api/playlists",
            {"action": "add", "id": pl["playlist"]["id"], "track": "yt-aaaaaaaaaaa"},
            auth=True,
        )
        code, _ = self.srv.call("DELETE", "/api/track?id=yt-aaaaaaaaaaa")
        self.assertEqual(code, 200)
        lib = self.srv.library()
        self.assertEqual([t["id"] for t in lib["tracks"]], ["yt-ccccccccccc"])
        self.assertEqual(lib["playlists"][0]["tracks"], [])
        self.assertFalse(os.path.exists(os.path.join(self.srv.www, "music", "yt-aaaaaaaaaaa.m4a")))
        self.assertFalse(os.path.exists(os.path.join(self.srv.www, "covers", "yt-aaaaaaaaaaa.jpg")))
        self.assertEqual(self.srv.call("DELETE", "/api/track?id=yt-aaaaaaaaaaa")[0], 404)

    def test_library_is_written_compact(self):
        self.srv.call("DELETE", "/api/track?id=yt-aaaaaaaaaaa")
        with open(os.path.join(self.srv.www, "library.json"), encoding="utf-8") as f:
            self.assertNotIn("\n", f.read().strip())

    def test_edit_track_needs_password_and_validates(self):
        body = {"id": "yt-ccccccccccc", "title": "Renamed", "album": "LP"}
        self.assertEqual(self.srv.call("POST", "/api/track", body)[0], 403)
        code, d = self.srv.call("POST", "/api/track", body, auth=True)
        self.assertEqual(code, 200)
        self.assertEqual((d["track"]["title"], d["track"]["album"]), ("Renamed", "LP"))
        self.assertEqual(self.srv.call("POST", "/api/track", {"id": "yt-ccccccccccc", "title": " "}, auth=True)[0], 400)
        self.assertEqual(self.srv.call("POST", "/api/track", {"id": "missing", "title": "x"}, auth=True)[0], 404)

    def test_requests_from_other_sites_are_refused(self):
        body = {"action": "create", "name": "Ana", "color": "#000000"}
        host = f"127.0.0.1:{self.srv.port}"
        for headers in (
            {"Origin": "http://evil.example"},
            {"Origin": "null"},
            {"Origin": "http://127.0.0.1:1"},
            {"Host": "evil.example", "Origin": "http://evil.example"},
        ):
            self.assertEqual(self.srv.call("POST", "/api/profiles", body, headers=headers)[0], 403, headers)
        self.assertEqual(self.srv.call("GET", "/api/profiles")[1]["profiles"], [])
        code, _ = self.srv.call("POST", "/api/profiles", body, headers={"Origin": "http://" + host})
        self.assertEqual(code, 200)

    def test_password_guesses_are_limited_per_device(self):
        codes = []

        def guess(i):
            h = {"X-Password": f"bad{i}", "X-Real-IP": "10.0.0.9"}
            codes.append(self.srv.call("GET", "/api/lookup?id=x", headers=h)[0])

        threads = [threading.Thread(target=guess, args=(i,)) for i in range(30)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual((codes.count(403), codes.count(429)), (10, 20))
        right = {"X-Password": PASSWORD, "X-Real-IP": "10.0.0.9"}
        self.assertEqual(self.srv.call("GET", "/api/lookup?id=x", headers=right)[0], 429)
        self.assertEqual(self.srv.call("GET", "/api/lookup?id=x", auth=True)[0], 404)

    def test_deleted_track_can_be_restored(self):
        entry_id = self.srv.call("DELETE", "/api/track?id=yt-aaaaaaaaaaa")[1]["trash"]
        listed = self.srv.call("GET", "/api/trash")[1]["tracks"]
        self.assertEqual([(t["id"], t["title"]) for t in listed], [(entry_id, "Song")])
        body = {"action": "restore", "id": entry_id}
        self.assertEqual(self.srv.call("POST", "/api/trash", {"action": "restore", "id": "../x"})[0], 404)
        self.assertEqual(self.srv.call("POST", "/api/trash", body)[0], 200)
        self.assertEqual(self.srv.call("POST", "/api/trash", body)[0], 404)
        self.assertEqual([t["id"] for t in self.srv.library()["tracks"]], ["yt-aaaaaaaaaaa", "yt-ccccccccccc"])
        self.assertTrue(os.path.exists(os.path.join(self.srv.www, "music", "yt-aaaaaaaaaaa.m4a")))

    def test_wrong_password_is_refused(self):
        req = {"action": "create", "name": "Mix"}
        code, _ = self.srv.call("POST", "/api/playlists", req, headers={"X-Password": "wrong"})
        self.assertEqual(code, 403)

    def test_playlist_lifecycle(self):
        def call(body):
            return self.srv.call("POST", "/api/playlists", body, auth=True)

        self.assertEqual(self.srv.call("POST", "/api/playlists", {"action": "create", "name": "x"})[0], 403)
        self.assertEqual(call({"action": "create", "name": "  "})[0], 400)
        self.assertEqual(call({"action": "create", "name": "x", "image": "../etc/passwd"})[0], 400)
        code, d = call({"action": "create", "name": "  Road   trip ", "image": "presets/p1.svg"})
        self.assertEqual(code, 200)
        pid = d["playlist"]["id"]
        self.assertEqual(d["playlist"]["name"], "Road trip")
        self.assertTrue(call({"action": "add", "id": pid, "track": "yt-aaaaaaaaaaa"})[1]["added"])
        self.assertFalse(call({"action": "add", "id": pid, "track": "yt-aaaaaaaaaaa"})[1]["added"])
        self.assertEqual(call({"action": "add", "id": pid, "track": "missing"})[0], 404)
        call({"action": "add", "id": pid, "track": "yt-ccccccccccc"})
        self.assertEqual(call({"action": "reorder", "id": pid, "tracks": ["yt-ccccccccccc"]})[0], 400)
        order = ["yt-ccccccccccc", "yt-aaaaaaaaaaa"]
        self.assertEqual(call({"action": "reorder", "id": pid, "tracks": order})[1]["playlist"]["tracks"], order)
        self.assertEqual(
            call({"action": "remove", "id": pid, "track": "yt-aaaaaaaaaaa"})[1]["playlist"]["tracks"],
            ["yt-ccccccccccc"],
        )
        self.assertEqual(call({"action": "update", "id": pid, "name": "Renamed"})[1]["playlist"]["name"], "Renamed")
        self.assertEqual(call({"action": "dance", "id": pid})[0], 400)
        self.assertEqual(call({"action": "delete", "id": pid})[0], 200)
        self.assertEqual(call({"action": "delete", "id": pid})[0], 404)
        self.assertEqual(self.srv.library()["playlists"], [])

    def test_playlist_image_upload_replaces_old_file(self):
        _, d = self.srv.call("POST", "/api/playlists", {"action": "create", "name": "Mix"}, auth=True)
        pid = d["playlist"]["id"]
        self.assertEqual(self.srv.call("POST", "/api/playlist-image?id=" + pid, raw=b"not an image", auth=True)[0], 400)
        first = self.srv.call("POST", "/api/playlist-image?id=" + pid, raw=PNG, auth=True)[1]["image"]
        second = self.srv.call("POST", "/api/playlist-image?id=" + pid, raw=PNG, auth=True)[1]["image"]
        self.assertFalse(os.path.exists(os.path.join(self.srv.www, first)))
        self.assertTrue(os.path.exists(os.path.join(self.srv.www, second)))
        self.assertEqual(self.srv.call("POST", "/api/playlist-image?id=missing", raw=PNG, auth=True)[0], 404)

    def test_artist_image_upload_and_removal(self):
        self.assertEqual(self.srv.call("POST", "/api/artist-image?name=Owned", raw=PNG)[0], 403)
        self.assertEqual(self.srv.call("POST", "/api/artist-image?name=Nobody", raw=PNG, auth=True)[0], 404)
        code, d = self.srv.call("POST", "/api/artist-image?name=Owned", raw=PNG, auth=True)
        self.assertEqual(code, 200)
        self.assertTrue(os.path.exists(os.path.join(self.srv.www, d["image"])))
        self.assertEqual(self.srv.library()["artists"]["Owned"], {"image": d["image"]})
        self.assertEqual(self.srv.call("DELETE", "/api/artist-image?name=Owned", auth=True)[0], 200)
        self.assertNotIn("Owned", self.srv.library()["artists"])
        self.assertFalse(os.path.exists(os.path.join(self.srv.www, d["image"])))

    def test_profiles_and_their_data(self):
        def post(body, **kw):
            return self.srv.call("POST", "/api/profiles", body, **kw)

        self.assertEqual(post({"action": "create", "name": "Ana", "color": "red"})[0], 400)
        code, d = post({"action": "create", "name": "Ana", "color": "#AABBCC"})
        self.assertEqual(code, 200)
        pid = d["profile"]["id"]
        self.assertEqual(d["profile"]["color"], "#aabbcc")
        self.assertEqual(post({"action": "create", "name": "ana", "color": "#000000"})[0], 400)
        self.assertEqual(post({"action": "update", "id": pid, "name": "Anna"})[1]["profile"]["name"], "Anna")
        self.assertEqual(self.srv.call("GET", "/api/profiles")[1]["profiles"][0]["name"], "Anna")

        blob = {"ts": 5, "favs": ["yt-aaaaaaaaaaa"], "plays": {"yt-aaaaaaaaaaa": {"n": 3, "last": 1}}, "junk": 1}
        self.assertEqual(self.srv.call("POST", "/api/profile-data?id=" + pid, blob)[0], 200)
        _, got = self.srv.call("GET", "/api/profile-data?id=" + pid)
        self.assertNotIn("junk", got)
        self.assertEqual(got["plays"], {"yt-aaaaaaaaaaa": {"n": 3, "last": 1}})
        self.assertEqual(self.srv.call("GET", "/api/profile-data?id=00000000")[0], 404)
        self.assertEqual(self.srv.call("POST", "/api/profile-data?id=" + pid, ["not", "a", "dict"])[0], 400)

        self.assertEqual(post({"action": "delete", "id": pid})[0], 403)
        self.assertEqual(post({"action": "delete", "id": pid}, auth=True)[0], 200)
        self.assertEqual(self.srv.call("GET", "/api/profiles")[1]["profiles"], [])

    def test_listening_data_is_written_when_the_service_stops(self):
        _, d = self.srv.call("POST", "/api/profiles", {"action": "create", "name": "Wear", "color": "#112233"})
        url = "/api/profile-data?id=" + d["profile"]["id"]
        files = [os.path.join(p, f) for p, _, names in os.walk(self.srv.base) for f in names]
        for n in range(1, 4):
            self.srv.call("POST", url, {"ts": n, "plays": {"a": {"n": n, "last": 1}}})
        name = d["profile"]["id"] + ".json"
        self.assertEqual(files, [os.path.join(p, f) for p, _, names in os.walk(self.srv.base) for f in names])
        self.assertEqual(self.srv.call("GET", url)[1]["ts"], 3)
        self.srv.stop()
        self.assertIn(name, [f for _, _, names in os.walk(self.srv.base) for f in names])
        self.srv.start()
        self.assertEqual(self.srv.call("GET", url)[1]["plays"], {"a": {"n": 3, "last": 1}})
        self.srv.call("POST", "/api/profiles", {"action": "delete", "id": d["profile"]["id"]}, auth=True)

    def test_discover_unknown_profile_is_404(self):
        self.assertEqual(self.srv.call("GET", "/api/discover?id=00000000")[0], 404)

    def test_lookup_needs_password(self):
        self.assertEqual(self.srv.call("GET", "/api/lookup?id=yt-ccccccccccc")[0], 403)

    def test_oversized_body_is_rejected(self):
        code, _ = self.srv.call(
            "POST",
            "/api/playlists",
            raw=b"{" + b" " * 10000 + b"}",
            auth=True,
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(code, 400)

    def test_daily_backup_is_created(self):
        day_dir = None
        for _ in range(50):
            root = os.path.join(self.base, "app", "backups")
            days = os.listdir(root) if os.path.isdir(root) else []
            if days:
                day_dir = os.path.join(root, days[0])
                break
            time.sleep(0.1)
        self.assertIsNotNone(day_dir)
        with open(os.path.join(day_dir, "library.json"), encoding="utf-8") as f:
            self.assertEqual(len(json.load(f)["tracks"]), 2)

    def test_corrupt_library_is_restored_from_backup_on_start(self):
        self.test_daily_backup_is_created()
        self.srv.stop()
        with open(os.path.join(self.srv.www, "library.json"), "w") as f:
            f.write('{"tracks": [')
        self.srv.start()
        self.assertEqual(len(self.srv.library()["tracks"]), 2)
        self.assertTrue(any(n.startswith("library.json.") for n in os.listdir(self.srv.www)))

    def test_corrupt_library_is_never_overwritten(self):
        broken = '{"tracks": ['
        with open(os.path.join(self.srv.www, "library.json"), "w") as f:
            f.write(broken)
        self.srv.call("DELETE", "/api/track?id=yt-aaaaaaaaaaa")
        with open(os.path.join(self.srv.www, "library.json")) as f:
            self.assertEqual(f.read(), broken)


if __name__ == "__main__":
    unittest.main()
