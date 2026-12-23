"""The nginx site that install.sh writes (nginx-site.sh), checked by real nginx builds in Docker.

nginx 1.22 is Debian 12's, which needs the old http2 syntax; 1.26 is Debian 13's, the board's. A site that nginx
refuses would stop it at the next boot, and only a real nginx catches a wrong directive. Without Docker the test is
skipped, except in CI where it fails."""

import os
import shutil
import ssl
import subprocess
import tempfile
import time
import unittest
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VERSIONS = ("1.22", "1.26")
SITE, TLS = "/srv/www", "/etc/beaglemusic/tls"
TS_NAME = "board.tail0000.ts.net"


def docker_ready():
    if not shutil.which("docker"):
        return False
    return subprocess.run(["docker", "info"], capture_output=True, check=False).returncode == 0


@unittest.skipUnless(docker_ready() or os.environ.get("CI"), "Docker is not available")
class NginxSiteTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir)
        tls = os.path.join(self.dir, "tls")
        os.makedirs(tls)
        for name in ("server", "tailscale"):
            subprocess.run(
                ["openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes"]
                + ["-subj", "/CN=test", "-days", "1", "-keyout", f"{tls}/{name}.key", "-out", f"{tls}/{name}.crt"],
                capture_output=True,
                check=True,
            )
        with open(os.path.join(self.dir, "headers.conf"), "w", encoding="utf-8") as f:
            f.write("add_header X-Content-Type-Options nosniff always;\n")

    def site(self, version, network="lan"):
        env = {**os.environ, "SITE": SITE, "TLS": TLS, "NGINX_VERSION": version + ".0", "NETWORK": network}
        env["TS_NAME"] = TS_NAME
        r = subprocess.run(
            ["sh", os.path.join(ROOT, "scripts", "nginx-site.sh")], env=env, capture_output=True, text=True, check=True
        )
        return r.stdout

    def nginx(self, version, network, *args):
        conf = os.path.join(self.dir, f"site-{version}-{network}.conf")
        with open(conf, "w", encoding="utf-8") as f:
            f.write(self.site(version, network))
        mounts = {
            conf: "/etc/nginx/conf.d/default.conf",
            f"{self.dir}/tls": TLS,
            f"{self.dir}/headers.conf": "/etc/nginx/snippets/beaglemusic-headers.conf",
        }
        volumes = [arg for host, inside in mounts.items() for arg in ("-v", f"{host}:{inside}:ro")]
        return ["docker", "run", *volumes, *args, f"nginx:{version}"]

    def test_nginx_accepts_the_site(self):
        for version in VERSIONS:
            for network in ("lan", "tailscale"):
                with self.subTest(nginx=version, network=network):
                    r = subprocess.run(
                        [*self.nginx(version, network, "--rm"), "nginx", "-t"],
                        capture_output=True,
                        text=True,
                        check=False,
                        timeout=300,
                    )
                    self.assertEqual(r.returncode, 0, r.stderr)
                    self.assertNotIn("[warn]", r.stderr)

    def test_only_the_tailnet_and_the_board_get_in(self):
        """Through a published port, requests come from Docker's gateway, an address outside the tailnet."""
        name = f"bm-nginx-test-{os.getpid()}"
        cmd = self.nginx("1.26", "tailscale", "-d", "--name", name, "-p", "127.0.0.1::443", "-p", "127.0.0.1::8888")
        subprocess.run(cmd, capture_output=True, check=True, timeout=300)
        self.addCleanup(subprocess.run, ["docker", "rm", "-f", name], capture_output=True, check=False)

        def port(inside):
            out = subprocess.run(["docker", "port", name, inside], capture_output=True, text=True, check=True)
            return out.stdout.split(":")[-1].strip()

        outside = ssl.create_default_context()
        outside.check_hostname, outside.verify_mode = False, ssl.CERT_NONE
        opener = urllib.request.build_opener(
            urllib.request.ProxyHandler({}),
            urllib.request.HTTPSHandler(context=outside),
            urllib.request.HTTPRedirectHandler(),
        )

        def status(url):
            for _ in range(50):
                try:
                    with opener.open(url, timeout=5) as r:
                        return r.status
                except urllib.error.HTTPError as e:
                    return e.code
                except OSError:
                    time.sleep(0.1)
            self.fail("nginx did not answer")

        self.assertEqual(status(f"https://127.0.0.1:{port('443')}/"), 403)
        # the plain address refuses too, without naming the secure one
        self.assertEqual(status(f"http://127.0.0.1:{port('8888')}/"), 403)

        def inside(url):
            r = subprocess.run(
                ["docker", "exec", name, "curl", "-sk", "-o", "/dev/null", "-w", "%{http_code} %{redirect_url}", url],
                capture_output=True,
                text=True,
                check=True,
            )
            return r.stdout

        # from the board itself: no file in the test, but past allow and deny
        self.assertEqual(inside("https://127.0.0.1/"), "404 ")
        self.assertEqual(inside("http://127.0.0.1:8888/#albums?x=1"), f"301 https://{TS_NAME}/")

    def test_http2_syntax_follows_the_version(self):
        self.assertIn("listen 8443 ssl http2;", self.site("1.22"))
        new = self.site("1.26")
        self.assertIn("listen 8443 ssl;", new)
        self.assertIn("http2 on;", new)

    def test_api_is_rate_limited(self):
        conf = self.site("1.26")
        api = conf[conf.index("location /api/ {") :]
        self.assertIn("limit_req zone=bm_api", api[: api.index("}")])
