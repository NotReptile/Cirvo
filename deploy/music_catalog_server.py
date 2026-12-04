#!/usr/bin/env python3
"""Private Wikimedia Commons catalog for the RuCord core API and SFU."""

from collections import OrderedDict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import threading
import time
from urllib.parse import parse_qs, urlsplit

from music_audio import convert, metadata
import music_providers


TRACK = re.compile(r"/commons/([0-9]{1,16})\.opus")
CACHE_BYTES = 64 * 1024 * 1024
CACHE_TTL_SECONDS = 900


class Busy(Exception):
    pass


class Catalog:
    def __init__(self, directory):
        self.directory = directory
        self.find_slots = threading.BoundedSemaphore(4)
        self.render_slots = threading.BoundedSemaphore(2)
        self.track_locks = [threading.Lock() for _ in range(8)]
        self.cache_lock = threading.Lock()
        self.audio = OrderedDict()
        self.queries = OrderedDict()

    def search(self, query):
        now = time.monotonic()
        with self.cache_lock:
            found = self.queries.get(query)
            if found and found[0] > now:
                self.queries.move_to_end(query)
                return found[1]
        if not self.find_slots.acquire(blocking=False):
            raise Busy
        try:
            tracks = music_providers.tracks("commons", search=query)
        finally:
            self.find_slots.release()
        items = []
        for track in tracks:
            title = f"{track.artist} — {track.title}" if track.artist else track.title
            title = title.encode("utf-8")[:240].decode("utf-8", errors="ignore")
            items.append({"title": title, "path": f"commons/{track.id}.opus",
                          "sourcePage": track.page, "license": track.license})
        with self.cache_lock:
            self.queries[query] = (time.monotonic() + 60, items)
            self.queries.move_to_end(query)
            if len(self.queries) > 64:
                self.queries.popitem(last=False)
        return items

    def get_audio(self, track_id):
        with self.track_locks[int(track_id) % len(self.track_locks)]:
            cached = self.open_cached(track_id)
            if cached:
                return cached
            if not self.render_slots.acquire(blocking=False):
                raise Busy
            try:
                return self.prepare_audio(track_id)
            finally:
                self.render_slots.release()

    def open_cached(self, track_id):
        with self.cache_lock:
            self.prune(time.monotonic())
            cached = self.audio.get(track_id)
            if cached:
                self.audio.move_to_end(track_id)
                return cached[0].open("rb"), cached[1]
        return None

    def prepare_audio(self, track_id):
        tracks = music_providers.tracks("commons", track_id=track_id)
        if not tracks or tracks[0].id != track_id:
            raise FileNotFoundError("recording is unavailable")
        track = tracks[0]
        with tempfile.TemporaryDirectory(prefix="render-", dir=self.directory) as work:
            source = Path(work, "source")
            output = Path(work, "audio.opus")
            music_providers.download_commons(track, source)
            _, _, duration = metadata("ffprobe", source)
            if duration is None or not 0 < float(duration) <= 1500:
                raise ValueError("recording duration is unsupported")
            credit = " · ".join(field for field in (track.credit, track.page, track.license, "Encoded to Ogg Opus") if field)
            convert("ffmpeg", source, output, {"title": track.title, "artist": track.artist, "comment": credit})
            size = output.stat().st_size
            if size > music_providers.MAX_AUDIO_BYTES:
                raise ValueError("Opus stream is too large")
            dest = self.directory / f"{track_id}.opus"
            with self.cache_lock:
                os.replace(output, dest)
                now = time.monotonic()
                self.audio[track_id] = (dest, size, now + CACHE_TTL_SECONDS)
                self.prune(now)
                return dest.open("rb"), size

    def prune(self, now):
        for track_id, (file, _, expires) in list(self.audio.items()):
            if expires <= now:
                file.unlink(missing_ok=True)
                del self.audio[track_id]
        size = sum(item[1] for item in self.audio.values())
        while size > CACHE_BYTES or len(self.audio) > 6:
            _, (file, removed, _) = self.audio.popitem(last=False)
            file.unlink(missing_ok=True)
            size -= removed


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.connection.settimeout(10)
        target = urlsplit(self.path)
        if target.path == "/healthz":
            self.send_response(204)
            self.end_headers()
            return
        try:
            if target.path == "/catalog.json":
                query = parse_qs(target.query, max_num_fields=4).get("query", [""])[0].strip()
                if len(query.encode("utf-8")) > 160:
                    self.send_error(400)
                    return
                items = self.server.catalog.search(query) if len(query) >= 2 else []
                body = json.dumps({"items": items}, ensure_ascii=False).encode("utf-8")
                self.send_body("application/json", len(body))
                self.wfile.write(body)
                return
            match = TRACK.fullmatch(target.path)
            if match is None or target.query:
                self.send_error(404)
                return
            file, size = self.server.catalog.get_audio(match[1])
            with file:
                self.send_body("audio/ogg", size)
                shutil.copyfileobj(file, self.wfile, length=64 * 1024)
        except Busy:
            self.send_error(503, "Music catalog busy")
        except FileNotFoundError:
            self.send_error(404, "Recording unavailable")
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            return
        except (ValueError, KeyError, OSError, subprocess.SubprocessError) as err:
            self.log_error("catalog request failed: %s", type(err).__name__)
            self.send_error(502, "Music provider unavailable")

    def send_body(self, mime_type, length):
        self.send_response(200)
        self.send_header("Content-Type", mime_type)
        self.send_header("Content-Length", str(length))
        self.send_header("Cache-Control", "private, no-store")
        self.end_headers()

    def log_request(self, *args):
        # Search text and media links are private to the operation.
        return


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="rucord-commons-") as directory:
        with ThreadingHTTPServer(("0.0.0.0", 8123), Handler) as server:
            server.catalog = Catalog(Path(directory))
            server.serve_forever()
