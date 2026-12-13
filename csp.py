"""The Content-Security-Policy of the page, shared by install.sh, dev.py and the tests.

Only the script of index.html may run. The policy holds its hash: compute it again whenever the page changes.
Usage: python3 csp.py site/index.html
"""

import base64
import hashlib
import re
import sys

SCRIPT_RE = re.compile(r"<script>(.*?)</script>", re.DOTALL)


def policy(html):
    hashes = " ".join(
        f"'sha256-{base64.b64encode(hashlib.sha256(s.encode()).digest()).decode()}'" for s in SCRIPT_RE.findall(html)
    )
    return "; ".join(
        (
            "default-src 'none'",
            f"script-src {hashes}",
            "style-src 'unsafe-inline'",
            # search results and suggestions show YouTube thumbnails, the Deezer lookup shows its cover
            "img-src 'self' data: blob: https://i.ytimg.com https://*.dzcdn.net https://*.deezer.com",
            "media-src 'self' blob:",
            "connect-src 'self'",
            "manifest-src 'self'",
            "form-action 'self'",
            "base-uri 'none'",
            "frame-ancestors 'none'",
        )
    )


if __name__ == "__main__":
    with open(sys.argv[1], encoding="utf-8", newline="") as f:
        print(policy(f.read()))
