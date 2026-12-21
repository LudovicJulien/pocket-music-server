"""The nginx site that install.sh writes (nginx-site.sh), checked with `nginx -t` by real nginx builds in Docker.

nginx 1.22 is Debian 12's, which needs the old http2 syntax; 1.26 is Debian 13's, the board's. A site that nginx
refuses would stop it at the next boot, and only a real nginx catches a wrong directive. Without Docker the test is
skipped, except in CI where it fails."""

import os
import shutil
import subprocess
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VERSIONS = ("1.22", "1.26")
SITE, TLS = "/srv/www", "/etc/beaglemusic/tls"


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
        subprocess.run(
            ["openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes"]
            + ["-subj", "/CN=test", "-days", "1", "-keyout", f"{tls}/server.key", "-out", f"{tls}/server.crt"],
            capture_output=True,
            check=True,
        )
        with open(os.path.join(self.dir, "headers.conf"), "w", encoding="utf-8") as f:
            f.write("add_header X-Content-Type-Options nosniff always;\n")

    def site(self, version):
        env = {**os.environ, "SITE": SITE, "TLS": TLS, "NGINX_VERSION": version + ".0"}
        r = subprocess.run(
            ["sh", os.path.join(ROOT, "nginx-site.sh")], env=env, capture_output=True, text=True, check=True
        )
        return r.stdout

    def check(self, version):
        conf = os.path.join(self.dir, f"site-{version}.conf")
        with open(conf, "w", encoding="utf-8") as f:
            f.write(self.site(version))
        r = subprocess.run(
            ["docker", "run", "--rm", "-v", f"{conf}:/etc/nginx/conf.d/default.conf:ro"]
            + [
                "-v",
                f"{self.dir}/tls:{TLS}:ro",
                "-v",
                f"{self.dir}/headers.conf:/etc/nginx/snippets/beaglemusic-headers.conf:ro",
            ]
            + [f"nginx:{version}", "nginx", "-t"],
            capture_output=True,
            text=True,
            check=False,
            timeout=300,
        )
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertNotIn("[warn]", r.stderr)

    def test_nginx_accepts_the_site(self):
        for version in VERSIONS:
            with self.subTest(nginx=version):
                self.check(version)

    def test_http2_syntax_follows_the_version(self):
        self.assertIn("listen 8443 ssl http2;", self.site("1.22"))
        new = self.site("1.26")
        self.assertIn("listen 8443 ssl;", new)
        self.assertIn("http2 on;", new)

    def test_api_is_rate_limited(self):
        conf = self.site("1.26")
        api = conf[conf.index("location /api/ {") :]
        self.assertIn("limit_req zone=bm_api", api[: api.index("}")])
