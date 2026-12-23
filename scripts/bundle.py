"""Builds the page from its parts: site/css/*.css into app.css and site/js/*.js into app.js, in name order.

The JavaScript parts are joined inside one function, so they share a single scope as if they were one file: a part
may call a function declared in a later one. index.html names both files with a version taken from their content,
so that a phone fetches them again when they change and keeps them otherwise.
Usage: python3 scripts/bundle.py site OUT_DIR   (writes index.html, app.css and app.js there)
"""

import hashlib
import os
import sys


def _parts(site: str, kind: str) -> list[str]:
    folder = os.path.join(site, kind)
    return [os.path.join(folder, n) for n in sorted(os.listdir(folder)) if n.endswith("." + kind)]


def _read(path: str) -> str:
    with open(path, encoding="utf-8", newline="") as f:
        return f.read()


def app_css(site: str) -> str:
    return "".join(_read(p) for p in _parts(site, "css"))


def app_js(site: str) -> str:
    return "(()=>{\n'use strict';\n" + "".join(_read(p) for p in _parts(site, "js")) + "})();\n"


def version(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()[:12]


def page(site: str, css: str | None = None, js: str | None = None) -> str:
    """index.html with the version of each file, which also changes its date: see checkUpdate()."""
    html = _read(os.path.join(site, "index.html"))
    css = app_css(site) if css is None else css
    js = app_js(site) if js is None else js
    for ref, text in (('href="app.css"', css), ('src="app.js"', js)):
        if html.count(ref) != 1:
            raise ValueError(f"index.html must contain {ref} once")
        html = html.replace(ref, ref[:-1] + f'?v={version(text)}"')
    return html


def build(site: str, out: str) -> None:
    css, js = app_css(site), app_js(site)
    for name, text in (("app.css", css), ("app.js", js), ("index.html", page(site, css, js))):
        tmp = os.path.join(out, name + ".tmp")
        with open(tmp, "w", encoding="utf-8", newline="") as f:
            f.write(text)
        os.replace(tmp, os.path.join(out, name))


if __name__ == "__main__":
    build(sys.argv[1], sys.argv[2])
