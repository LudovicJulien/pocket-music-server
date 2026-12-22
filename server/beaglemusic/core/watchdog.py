"""Tells systemd that the service started, then that it still answers (Type=notify, WatchdogSec in the unit).

The watchdog is fed only after the API answered a request of its own, through the same threads as the phones'
requests: a service that is running but stuck stops feeding it, and systemd restarts it. Outside systemd, where
NOTIFY_SOCKET is not set, nothing happens."""

import os
import socket
import threading
import time
import urllib.request
from http import HTTPStatus

# no proxy: the request goes to the service itself
_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def notify(state: str) -> None:
    address = os.environ.get("NOTIFY_SOCKET", "")
    if not address:
        return
    if address.startswith("@"):
        address = "\0" + address[1:]
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as s:
            s.connect(address)
            s.sendall(state.encode())
    except OSError:
        # systemd went away (the board is shutting down): nobody is left to tell
        pass


def answers(url: str, timeout: float) -> bool:
    try:
        with _opener.open(url, timeout=timeout) as r:
            return r.status == HTTPStatus.OK
    except OSError:
        return False


def start(host: str, port: int) -> None:

    notify("READY=1")
    if host in ("", "0.0.0.0"):
        host = "127.0.0.1"
    elif ":" in host:
        host = "[::1]" if host == "::" else f"[{host}]"
    usec = int(os.environ.get("WATCHDOG_USEC") or 0)
    if not usec:
        return
    # three chances to answer before systemd gives up
    every = usec / 1e6 / 3
    url = f"http://{host}:{port}/api/ping"

    def feed() -> None:
        while True:
            if answers(url, every):
                notify("WATCHDOG=1")
            time.sleep(every)

    threading.Thread(target=feed, daemon=True, name="watchdog").start()
