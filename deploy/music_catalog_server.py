#!/usr/bin/env python3
"""Private playback catalog for the RuCord core API and SFU."""

from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from http.client import HTTPException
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

from music_audio import MAX_AUDIO_BYTES, MAX_SOURCE_BYTES, convert, metadata, recording_duration
import music_providers
import music_archive
import music_artwork
from dataclasses import replace
import music_video
from music_library_cache import DEFAULT_BYTES, LibraryCache
from music_control import DownloadState, library_control
from music_live import LiveOpus


TRACK = re.compile(r"/commons/([0-9]{1,16})\.opus")
ARCHIVE_TRACK = re.compile(r"/archive/([A-Za-z0-9][A-Za-z0-9_.-]{0,79}/[a-f0-9]{64})\.opus")
VIDEO_TRACKS = {
    "youtube": re.compile(r"/youtube/([A-Za-z0-9_-]{11})\.opus"),
    "rutube": re.compile(r"/rutube/([0-9a-f]{32})\.opus"),
}
VIDEO_SEARCH = {"youtube": music_video.search_youtube, "rutube": music_video.search_rutube}
VIDEO_RESOLVE = {"youtube": music_video.resolve_youtube, "rutube": music_video.resolve_rutube}
CACHE_BYTES = MAX_AUDIO_BYTES
CACHE_TTL_SECONDS = 900
SEARCH_TIMEOUT_SECONDS = 2.75


class Busy(Exception):
    pass


def display_title(track):
    title = f"{track.artist} — {track.title}" if track.artist else track.title
    return title.encode("utf-8")[:240].decode("utf-8", errors="ignore")


class Catalog:
    def __init__(self, directory, library=None, video_sources=()):
        self.directory = directory
        self.library = library
        self.downloads = DownloadState()
        self.video_sources = video_sources
        self.find_slots = threading.BoundedSemaphore(4)
        self.render_slots = threading.BoundedSemaphore(2)
        self.track_locks = [threading.Lock() for _ in range(8)]
        self.cache_lock = threading.Lock()
        self.audio = OrderedDict()
        self.queries = OrderedDict()
        self.search_pool = ThreadPoolExecutor(max_workers=4 * (2 + len(video_sources)))
        self.live = {}
        self.previews = OrderedDict()
        self.preview_slots = threading.BoundedSemaphore(4)

    @staticmethod
    def search_result(future, deadline):
        try:
            return future.result(timeout=max(0, deadline - time.monotonic()))
        except (ValueError, KeyError, OSError, HTTPException, subprocess.SubprocessError, TimeoutError):
            future.cancel()
            return None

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
            deadline = time.monotonic() + 3.25
            audio = self.search_pool.submit(music_providers.tracks, "commons", search=query,
                                            timeout=SEARCH_TIMEOUT_SECONDS)
            archive = self.search_pool.submit(music_archive.search, query, SEARCH_TIMEOUT_SECONDS)
            video = [(provider, self.search_pool.submit(VIDEO_SEARCH[provider], query))
                     for provider in self.video_sources]
            tracks = self.search_result(audio, deadline)
            archive_tracks = self.search_result(archive, deadline)
            videos = [(provider, self.search_result(future, deadline)) for provider, future in video]
        finally:
            self.find_slots.release()
        items = []
        seen_videos = set()
        results = (("commons", tracks), ("archive", archive_tracks), *videos)
        for provider, recordings in results:
            for track in recordings or []:
                title = display_title(track)
                if provider in VIDEO_TRACKS:
                    key = music_video.recording_key(title)
                    if key in seen_videos:
                        continue
                    seen_videos.add(key)
                    if track.thumbnail:
                        with self.cache_lock:
                            ref = (provider, track.id)
                            if ref not in self.previews:
                                self.previews[ref] = (track.thumbnail, None)
                            self.previews.move_to_end(ref)
                            if len(self.previews) > 256:
                                self.previews.popitem(last=False)
                items.append({"title": title, "artist": track.artist, "path": f"{provider}/{track.id}.opus",
                              "sourcePage": track.page, "license": track.license,
                              "artwork": track.thumbnail, "durationMs": track.duration_ms})
        videos_failed = bool(videos) and all(recordings is None for _, recordings in videos)
        unavailable = all(recordings is None for _, recordings in results) or (not items and videos_failed)
        result = {"items": items, "audioUnavailable": unavailable}
        with self.cache_lock:
            partial = tracks is None or archive_tracks is None or videos_failed
            self.queries[query] = (time.monotonic() + (5 if partial else 60), result)
            self.queries.move_to_end(query)
            if len(self.queries) > 64:
                self.queries.popitem(last=False)
        return result

    def preview(self, provider, identifier):
        if provider not in self.video_sources:
            raise FileNotFoundError
        ref = (provider, identifier)
        with self.cache_lock:
            url, image = self.previews.get(ref, ("", None))
        if image:
            return image
        if not self.preview_slots.acquire(timeout=1):
            raise Busy
        try:
            if not url and provider == "youtube":
                url = f"https://i.ytimg.com/vi/{identifier}/mqdefault.jpg"
            elif not url:
                row = music_providers.fetch_json(f"https://rutube.ru/api/video/{identifier}/", {"format": "json"}, timeout=2)
                if row.get("id") != identifier or music_video.blocked_rutube(row):
                    raise FileNotFoundError
                url = row.get("thumbnail_url", "")
            image = music_artwork.miniature(url, music_artwork.VIDEO_HOSTS)
            if not image:
                raise FileNotFoundError
            with self.cache_lock:
                self.previews[ref] = (url, image)
                self.previews.move_to_end(ref)
                if len(self.previews) > 256:
                    self.previews.popitem(last=False)
            return image
        finally:
            self.preview_slots.release()

    def get_audio(self, provider, track_id, *, save=True, contributor=None):
        cache_key = f"{provider}-{track_id.replace('/', '-')}"
        if provider in VIDEO_TRACKS and provider not in self.video_sources:
            raise FileNotFoundError("video provider is disabled")
        with self.track_locks[hash(cache_key) % len(self.track_locks)]:
            if self.library is not None:
                cached = self.library.lookup(cache_key)
                if cached is not None:
                    return cached.open("rb"), cached.stat().st_size
            persist = save and self.library is not None
            if not persist:
                cached = self.open_cached(cache_key)
                if cached:
                    return cached
            rendering = self.live.get(cache_key)
            if rendering is not None:
                return rendering.open(), None
            if not self.render_slots.acquire(blocking=False):
                raise Busy
            download = self.downloads.begin(provider, track_id) if persist else None
            if provider in VIDEO_TRACKS:
                try:
                    return self.start_video(provider, track_id, cache_key, download, contributor)
                except Exception:
                    self.downloads.finish(download, False)
                    raise
            success = False
            try:
                result = self.prepare_audio(provider, track_id, cache_key, persist, contributor)
                success = True
                return result
            finally:
                self.downloads.finish(download, success)
                self.render_slots.release()

    def remove(self, cache_key, path_hash):
        lock = self.track_locks[hash(cache_key) % len(self.track_locks)]
        if not lock.acquire(blocking=False):
            raise BlockingIOError
        try:
            if cache_key in self.live:
                raise BlockingIOError
            if not self.cache_lock.acquire(timeout=.1):
                raise BlockingIOError
            try:
                self.library.remove(cache_key, path_hash)
                self.downloads.invalidate()
                old = self.audio.pop(cache_key, None)
                if old:
                    old[0].unlink(missing_ok=True)
            finally:
                self.cache_lock.release()
        finally:
            lock.release()

    def start_video(self, provider, track_id, cache_key, download, contributor):
        try:
            spool = LiveOpus(self.directory)
            reader = spool.open()
        except (OSError, ValueError):
            self.render_slots.release()
            raise
        self.live[cache_key] = spool
        thread = threading.Thread(target=self.render_video,
                                  args=(provider, track_id, cache_key, spool, download, contributor), daemon=True)
        try:
            thread.start()
        except RuntimeError as err:
            del self.live[cache_key]
            self.render_slots.release()
            spool.finish(err)
            reader.close()
            raise
        return reader, None

    def render_video(self, provider, track_id, cache_key, spool, download, contributor):
        failure = None
        try:
            track, stream = VIDEO_RESOLVE[provider](track_id)
            recording_duration(stream.duration)
            music_video.encode("ffmpeg", stream, spool.path, track, MAX_SOURCE_BYTES, MAX_AUDIO_BYTES)
            _, _, duration = metadata("ffprobe", spool.path)
            tolerance = max(2, min(stream.duration * .01, 8))
            if abs(recording_duration(duration) - stream.duration) > tolerance:
                raise ValueError("provider audio did not finish")
            art = None
            shared = False
            if download is not None:
                track, art, shared = music_artwork.prepare(self.library, replace(track, duration_ms=round(float(duration)*1000)))
            with self.cache_lock:
                size = spool.path.stat().st_size
                if download is not None:
                    self.library.put(cache_key, spool.path, size, provider, track, display_title(track), art, shared, contributor)
                else:
                    dest = self.directory / f"{cache_key}.opus"
                    os.link(spool.path, dest)
                    now = time.monotonic()
                    self.audio[cache_key] = (dest, size, now + CACHE_TTL_SECONDS)
                    self.prune(now)
        except Exception as err:
            failure = err
        finally:
            with self.track_locks[hash(cache_key) % len(self.track_locks)]:
                del self.live[cache_key]
                self.downloads.finish(download, failure is None)
            self.render_slots.release()
            spool.finish(failure)

    def open_cached(self, track_id):
        with self.cache_lock:
            self.prune(time.monotonic())
            cached = self.audio.get(track_id)
            if cached:
                self.audio.move_to_end(track_id)
                return cached[0].open("rb"), cached[1]
        return None

    def prepare_audio(self, provider, track_id, cache_key, persist, contributor):
        if provider == "commons":
            tracks = music_providers.tracks("commons", track_id=track_id)
            hosts = ("upload.wikimedia.org",)
        else:
            tracks = music_archive.recordings(track_id.split("/", 1)[0])
            hosts = ("archive.org", ".us.archive.org")
        track = next((item for item in tracks if item.id == track_id), None)
        if track is None:
            raise FileNotFoundError("recording is unavailable")
        if shutil.disk_usage(self.directory).free < MAX_SOURCE_BYTES + MAX_AUDIO_BYTES:
            raise ValueError("the music catalog work disk is low on space")
        with tempfile.TemporaryDirectory(prefix="render-", dir=self.directory) as work:
            source = Path(work, "source")
            output = Path(work, "audio.opus")
            music_providers.download_audio(track, source, hosts)
            _, _, duration = metadata("ffprobe", source)
            recording_duration(duration)
            credit = " · ".join(field for field in (track.credit, track.page, track.license, "Encoded to Ogg Opus") if field)
            convert("ffmpeg", source, output, {"title": track.title, "artist": track.artist, "comment": credit}, timeout=180)
            size = output.stat().st_size
            if persist:
                track, art, shared = music_artwork.prepare(self.library, replace(track, duration_ms=round(float(duration)*1000)))
                with self.cache_lock:
                    saved = self.library.put(cache_key, output, size, provider, track, display_title(track), art, shared, contributor)
                return saved.open("rb"), size
            dest = self.directory / f"{cache_key}.opus"
            with self.cache_lock:
                os.replace(output, dest)
                now = time.monotonic()
                self.audio[cache_key] = (dest, size, now + CACHE_TTL_SECONDS)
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
        audio_started = False
        try:
            preview = re.fullmatch(r"/preview/(youtube/([A-Za-z0-9_-]{11})|rutube/([0-9a-f]{32}))", target.path)
            if preview and not target.query:
                body = self.server.catalog.preview(*preview[1].split("/"))
                self.send_body("image/webp", len(body))
                self.wfile.write(body)
                return
            if target.path == "/catalog.json":
                query = parse_qs(target.query, max_num_fields=4).get("query", [""])[0].strip()
                if len(query.encode("utf-8")) > 160:
                    self.send_error(400)
                    return
                result = self.server.catalog.search(query) if len(query) >= 2 else {"items": []}
                body = json.dumps(result, ensure_ascii=False).encode("utf-8")
                self.send_body("application/json", len(body))
                self.wfile.write(body)
                return
            provider = "commons"
            match = TRACK.fullmatch(target.path)
            if match is None:
                provider = "archive"
                match = ARCHIVE_TRACK.fullmatch(target.path)
            if match is None:
                for provider, pattern in VIDEO_TRACKS.items():
                    match = pattern.fullmatch(target.path)
                    if match is not None:
                        break
            if match is None or target.query not in ("", "temporary=1"):
                self.send_error(404)
                return
            # A pre-upgrade SFU can still play audio. It cannot opt in to
            # persistent writes without the explicit policy header.
            save = not target.query and self.headers.get("X-Cirvo-Cache") == "save"
            contributor = self.headers.get("X-Cirvo-Contributor") if save else None
            if contributor and not re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", contributor):
                self.send_error(400)
                return
            file, size = self.server.catalog.get_audio(provider, match[1], save=save, contributor=contributor)
            with file:
                # The SFU reads at listening speed. Bound a stalled write without
                # interpreting the slow, active consumer as a dead connection.
                self.connection.settimeout(120)
                if size is None:
                    file.wait_ready()
                audio_started = True
                self.send_body("audio/ogg", size)
                shutil.copyfileobj(file, self.wfile, length=64 * 1024)
        except Busy:
            self.send_error(503, "Music catalog busy")
        except FileNotFoundError:
            self.send_error(404, "Recording unavailable")
        except (BrokenPipeError, ConnectionResetError):
            return
        except (ValueError, KeyError, OSError, subprocess.SubprocessError) as err:
            self.log_error("catalog request failed: %s", type(err).__name__)
            if not audio_started:
                self.send_error(502, "Music provider unavailable")

    def send_body(self, mime_type, length):
        self.send_response(200)
        self.send_header("Content-Type", mime_type)
        if length is not None:
            self.send_header("Content-Length", str(length))
        self.send_header("Cache-Control", "private, no-store")
        self.end_headers()

    def log_request(self, *args):
        # Search text and media links are private to the operation.
        return


@contextmanager
def temporary_workspace():
    root = os.getenv("CIRVO_MUSIC_WORK_DIR", "").strip()
    if not root:
        with tempfile.TemporaryDirectory(prefix="rucord-online-") as directory:
            yield Path(directory)
        return

    import fcntl

    root = Path(root)
    # This dedicated Docker volume stores only the sidecar's temporary files.
    # Hold the lock for the lifetime of the catalog before cleaning a prior run.
    with (root / ".catalog.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        for stale in root.glob("rucord-online-*"):
            if stale.is_dir() and not stale.is_symlink():
                shutil.rmtree(stale)
        with tempfile.TemporaryDirectory(prefix="rucord-online-", dir=root) as directory:
            yield Path(directory)


if __name__ == "__main__":
    enabled_videos = {word.strip().lower() for word in os.getenv("CIRVO_MUSIC_VIDEO_PROVIDERS", "").split(",")}
    video_sources = tuple(provider for provider in VIDEO_TRACKS if provider in enabled_videos)
    cache_dir = os.getenv("CIRVO_MUSIC_CACHE_DIR", "").strip()
    library = None
    if cache_dir:
        cache_bytes = int(os.getenv("CIRVO_MUSIC_CACHE_MAX_BYTES", str(DEFAULT_BYTES)))
        if cache_bytes <= 0:
            raise ValueError("CIRVO_MUSIC_CACHE_MAX_BYTES must be positive")
        library = LibraryCache(Path(cache_dir), cache_bytes)
    with temporary_workspace() as directory:
        with ThreadingHTTPServer(("0.0.0.0", 8123), Handler) as server:
            server.catalog = Catalog(directory, library, video_sources)
            with library_control(server.catalog, os.getenv("CIRVO_MUSIC_CONTROL_SOCKET", "")):
                server.serve_forever()
