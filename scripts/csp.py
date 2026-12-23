"""The Content-Security-Policy of the page, shared by install.sh, dev.py and the tests.

Only the page's own scripts may run: files from the board, and inline scripts by their hash, so compute the policy
again whenever an inline script changes. The page has none today: its script is app.js, see bundle.py.
Usage: python3 scripts/csp.py site/index.html
"""

import base64
import hashlib
import re
import sys

SCRIPT_RE = re.compile(r"<script>(.*?)</script>", re.DOTALL)


def policy(html: str) -> str:
    hashes = " ".join(
        f"'sha256-{base64.b64encode(hashlib.sha256(s.encode()).digest()).decode()}'" for s in SCRIPT_RE.findall(html)
    )
    return "; ".join(
        (
            "default-src 'none'",
            f"script-src 'self' {hashes}".rstrip(),
            "style-src 'self' 'unsafe-inline'",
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
