"""Local-only control channel for a persistent Cirvo catalog."""

from collections import OrderedDict
from contextlib import contextmanager
import errno
import hashlib
from http.server import BaseHTTPRequestHandler
import json
import os
from pathlib import Path
import re
import socket
import socketserver
import stat
import threading
import time
import uuid


class DownloadState:
    """Only store opaque remote IDs. Playback titles stay scoped to the room in core-api."""

    def __init__(self):
        self.lock = threading.Lock()
        self.revision = uuid.uuid4().hex
        self.active = set()
        self.failures = OrderedDict()

    def begin(self, provider, identifier):
        # Must match the remote ID from musicbot.newTrack.
        key = hashlib.sha256(f"remote\0{provider}/{identifier}.opus".encode()).hexdigest()
        with self.lock:
            self.failures.pop(key, None)
            self.active.add(key)
        return key

    def finish(self, key, success):
        if key is None:
            return
        with self.lock:
            self.active.discard(key)
            if success:
                self.revision = uuid.uuid4().hex
            else:
                self.failures[key] = time.monotonic() + 90
                if len(self.failures) > 16:
                    self.failures.popitem(last=False)

    def invalidate(self):
        with self.lock:
            self.revision = uuid.uuid4().hex

    def snapshot(self):
        with self.lock:
            now = time.monotonic()
            downloads = {key: "pending" for key in self.active}
            downloads.update({key: "error" for key, until in self.failures.items() if until > now})
            return {"revision": self.revision, "downloads": downloads}


class Control(BaseHTTPRequestHandler):
    """Separate from the TCP catalog. There is deliberately no network delete route."""

    def setup(self):
        self.request.settimeout(2)
        super().setup()

    def do_GET(self):
        if self.path != "/library":
            self.send_error(404)
            return
        payload = json.dumps(self.server.catalog.downloads.snapshot()).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_DELETE(self):
        ref = re.fullmatch(r"/library/([a-zA-Z0-9._-]{1,160})/([a-f0-9]{64})", self.path)
        if not ref:
            self.send_error(404)
            return
        try:
            self.server.catalog.remove(*ref.groups())
        except BlockingIOError:
            self.send_error(409)
        except (FileNotFoundError, ValueError):
            self.send_error(404)
        except OSError:
            self.send_error(503)
        else:
            self.send_response(204)
            self.end_headers()

    def log_message(self, *_):
        pass


@contextmanager
def library_control(catalog, location):
    if not location:
        yield
        return
    import fcntl

    path = Path(location)
    if catalog.library is None or path != catalog.library.index / "control.sock":
        raise ValueError("the control socket must be in the private cache index")
    # Lock the directory, not the socket inode. After a container restart
    # only a socket owned by this service can be stale.
    directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(directory, fcntl.LOCK_EX | fcntl.LOCK_NB)
        info = os.fstat(directory)
        if info.st_uid != os.geteuid() or info.st_mode & (stat.S_IWGRP | stat.S_IWOTH):
            raise ValueError("the control directory is not private")
        try:
            stale = path.lstat()
        except FileNotFoundError:
            pass
        else:
            if not stat.S_ISSOCK(stale.st_mode) or stale.st_uid != os.geteuid():
                raise ValueError("unexpected file at the control socket")
            with socket.socket(socket.AF_UNIX) as probe:
                probe.settimeout(1)
                if probe.connect_ex(str(path)) != errno.ECONNREFUSED:
                    raise ValueError("the control socket is already in use")
            if not os.path.samestat(stale, path.lstat()):
                raise ValueError("the control socket changed")
            path.unlink()
        with socketserver.UnixStreamServer(str(path), Control) as server:
            path.chmod(0o600)
            identity = path.lstat()
            server.catalog = catalog
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                yield
            finally:
                server.shutdown()
                thread.join()
                try:
                    current = path.lstat()
                    if stat.S_ISSOCK(current.st_mode) and os.path.samestat(identity, current):
                        path.unlink()
                except FileNotFoundError:
                    pass
    finally:
        os.close(directory)
