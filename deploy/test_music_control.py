from dataclasses import replace
from datetime import datetime
import hashlib
import http.client
from http.server import ThreadingHTTPServer
import io
import json
import os
from pathlib import Path
import socket
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import uuid

from music_catalog_server import Catalog, Handler
from music_control import DownloadState, library_control
from music_library_cache import LibraryCache
from music_providers import Track


TRACK = Track("45", "Song", "Artist", "", "https://commons.wikimedia.org/wiki/File:Song.ogg", "")
KEY = "commons-45"
DATA = b"OggS synthetic audio"


class Fixture(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.work = Path(root.name)
        library = self.work / "saved"
        library.mkdir()
        self.library = LibraryCache(library)
        self.catalog = Catalog(self.work, self.library, ("youtube",))
        self.source = self.work / "source"
        self.source.write_bytes(DATA)
        self.index = self.library.index / (KEY + ".json")
        self.credit = str(uuid.uuid4())

    def put(self, shared=False, contributor=None):
        track = replace(TRACK, album="Album" if shared else "")
        audio = self.library.put(KEY, self.source, len(DATA), "commons", track, TRACK.title,
                                 b"picture", shared, contributor)
        relative = audio.relative_to(self.library.root).as_posix()
        fingerprint = hashlib.sha256(relative.encode()).hexdigest()
        return audio, fingerprint


class CachePolicyTests(Fixture):
    def test_only_first_contributor_is_saved_in_private_index(self):
        audio, _ = self.put(contributor=self.credit)
        before = self.index.read_bytes()
        self.put(contributor=str(uuid.uuid4()))
        self.assertEqual(self.index.read_bytes(), before)
        info = json.loads(before)
        self.assertEqual(info["contributor"], self.credit)
        self.assertIsNotNone(datetime.fromisoformat(info["addedAt"]).tzinfo)
        public = Path(str(audio) + ".cirvo.json").read_text(encoding="utf-8")
        self.assertNotIn(self.credit, public)
        self.assertEqual(json.loads(public)["artist"], TRACK.artist)
        if os.name == "posix":
            self.assertEqual(self.index.stat().st_mode & 0o777, 0o600)

    def test_toggle_temporary_then_save_then_temporary_does_not_replace_original(self):
        def encode(_, source, output, tags, timeout):
            output.write_bytes(DATA)

        with patch("music_catalog_server.music_providers.tracks", return_value=[TRACK]), \
                patch("music_catalog_server.music_providers.download_audio") as transfer, \
                patch("music_catalog_server.music_artwork.prepare", side_effect=lambda _, t: (t, None, False)), \
                patch("music_catalog_server.metadata", return_value=("", "", "36")), \
                patch("music_catalog_server.convert", side_effect=encode):
            revision = self.catalog.downloads.snapshot()["revision"]
            for save in (False, False, True, False):
                stream, size = self.catalog.get_audio("commons", TRACK.id, save=save)
                with stream:
                    self.assertEqual((stream.read(), size), (DATA, len(DATA)))
                if transfer.call_count == 1:
                    self.assertFalse(self.index.exists())
                    self.assertEqual(self.catalog.downloads.snapshot(), {"revision": revision, "downloads": {}})
            self.assertEqual(transfer.call_count, 2)
            self.assertNotIn("contributor", json.loads(self.index.read_bytes()))
            self.assertNotEqual(revision, self.catalog.downloads.snapshot()["revision"])

    def test_live_capture_pending_until_finalized(self):
        video = replace(TRACK, id="a" * 11, page="https://www.youtube.com/watch?v=" + "a" * 11)
        release = threading.Event()

        def encode(_, stream, dest, *args):
            if not release.wait(5):
                raise TimeoutError
            dest.write_bytes(DATA)

        with patch.dict("music_catalog_server.VIDEO_RESOLVE", {"youtube": lambda _: (video, SimpleNamespace(duration=36))}), \
                patch("music_catalog_server.music_video.encode", side_effect=encode), \
                patch("music_catalog_server.music_artwork.prepare", side_effect=lambda _, t: (t, None, False)), \
                patch("music_catalog_server.metadata", return_value=("", "", "36")):
            stream, _ = self.catalog.get_audio("youtube", video.id, save=True, contributor=self.credit)
            with stream:
                try:
                    remote = hashlib.sha256(f"remote\0youtube/{video.id}.opus".encode()).hexdigest()
                    self.assertEqual(self.catalog.downloads.snapshot()["downloads"], {remote: "pending"})
                finally:
                    release.set()
                self.assertEqual(stream.read(256), DATA)
                self.assertEqual(stream.read(256), b"")
            self.assertFalse(self.catalog.downloads.snapshot()["downloads"])
            meta = self.library.index / ("youtube-" + video.id + ".json")
            self.assertEqual(json.loads(meta.read_bytes())["contributor"], self.credit)

    def test_failure_is_temporary_and_never_reveals_title(self):
        state = DownloadState()
        with patch("music_control.time.monotonic", return_value=100):
            remote = state.begin("commons", TRACK.id)
            state.finish(remote, False)
            self.assertEqual(state.snapshot()["downloads"], {remote: "error"})
        with patch("music_control.time.monotonic", return_value=192):
            self.assertFalse(state.snapshot()["downloads"])

    def test_network_catalog_has_no_delete_and_old_sfu_cannot_force_storage(self):
        with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server, \
                patch.object(self.catalog, "get_audio", side_effect=lambda *a, **k: (io.BytesIO(DATA), len(DATA))) as audio:
            server.catalog = self.catalog
            thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": .03}, daemon=True)
            thread.start()

            def request(method="GET", tail="", headers=None):
                client = http.client.HTTPConnection(*server.server_address, timeout=3)
                try:
                    client.request(method, "/commons/45.opus" + tail, headers=headers or {})
                    response = client.getresponse()
                    response.read()
                    return response.status
                finally:
                    client.close()

            try:
                self.assertEqual(request(method="DELETE"), 501)
                self.assertEqual(request(), 200)
                audio.assert_called_with("commons", TRACK.id, save=False, contributor=None)
                headers = {"X-Cirvo-Cache": "save", "X-Cirvo-Contributor": self.credit}
                self.assertEqual(request(tail="?temporary=1", headers=headers), 200)
                audio.assert_called_with("commons", TRACK.id, save=False, contributor=None)
                self.assertEqual(request(headers=headers), 200)
                audio.assert_called_with("commons", TRACK.id, save=True, contributor=self.credit)
                headers["X-Cirvo-Contributor"] = "filename"
                self.assertEqual(request(headers=headers), 400)
            finally:
                server.shutdown()
                thread.join()


@unittest.skipUnless(os.name == "posix", "Linux-only service")
class LibraryControlTests(Fixture):
    def setUp(self):
        super().setUp()
        self.sock = self.library.index / "control.sock"

    def request(self, method="GET", path="/library"):
        with socket.socket(socket.AF_UNIX) as conn:
            conn.settimeout(3)
            conn.connect(str(self.sock))
            client = http.client.HTTPConnection("music-cache")
            client.sock = conn
            client.request(method, path)
            response = client.getresponse()
            return response.status, response.read()

    def test_control_busy_delete_and_invalidation(self):
        audio, fingerprint = self.put()
        with library_control(self.catalog, self.sock):
            self.assertEqual(self.sock.stat().st_mode & 0o777, 0o600)
            status, state = self.request()
            self.assertEqual(status, 200)
            original = json.loads(state)["revision"]
            request = "DELETE", f"/library/{KEY}/{fingerprint}"
            with self.catalog.track_locks[hash(KEY) % len(self.catalog.track_locks)]:
                self.assertEqual(self.request(*request)[0], 409)
            self.assertTrue(audio.exists())
            self.assertEqual(self.request("DELETE", "/library/../" + fingerprint)[0], 404)
            self.assertEqual(self.request(*request)[0], 204)
            self.assertFalse(self.index.exists())
            self.assertFalse(audio.exists())
            self.assertFalse(Path(str(audio) + ".cirvo.json").exists())
            self.assertFalse(Path(str(audio) + ".webp").exists())
            self.assertEqual(self.request(*request)[0], 404)
            self.assertNotEqual(original, json.loads(self.request()[1])["revision"])
        self.assertFalse(self.sock.exists())

    def test_legacy_index_preserves_shared_cover(self):
        audio, fingerprint = self.put(shared=True)
        self.index.write_text(json.dumps({"path": audio.relative_to(self.library.root).as_posix()}))
        self.catalog.remove(KEY, fingerprint)
        self.assertEqual((audio.parent / "cover.webp").read_bytes(), b"picture")

    def test_never_unlink_changed_unmanaged_or_redirected_audio(self):
        audio, fingerprint = self.put()
        outside = self.source
        audio.unlink()
        audio.symlink_to(outside)
        with self.assertRaises(ValueError):
            self.catalog.remove(KEY, fingerprint)
        audio.unlink()
        os.link(outside, audio)
        with self.assertRaises(ValueError):
            self.catalog.remove(KEY, fingerprint)
        audio.unlink()
        audio.write_bytes(b"replacement")
        with self.assertRaises(ValueError):
            self.catalog.remove(KEY, fingerprint)
        with self.assertRaises(ValueError):
            self.catalog.remove(KEY, "0" * 64)
        self.assertEqual(audio.read_bytes(), b"replacement")
        self.assertEqual(outside.read_bytes(), DATA)

    def test_reject_modified_attribution_index_or_parent(self):
        audio, fingerprint = self.put()
        Path(str(audio) + ".cirvo.json").write_text('{"mediaPath":"commons/50.opus"}')
        with self.assertRaises(ValueError):
            self.catalog.remove(KEY, fingerprint)
        for path in ("../source.opus", "/tmp/bad.opus", "Artist/../source.opus"):
            self.index.write_text(json.dumps({"path": path}))
            with self.assertRaises(ValueError):
                self.catalog.remove(KEY, hashlib.sha256(path.encode()).hexdigest())
        self.index.write_text(json.dumps({"path": "Artist/Song.opus"}))
        moved = self.work / "moved"
        audio.parent.rename(moved)
        audio.parent.symlink_to(moved)
        with self.assertRaises(OSError):
            self.catalog.remove(KEY, fingerprint)
        self.assertEqual(audio.read_bytes(), DATA)

    def test_unexpected_socket_entries_are_never_removed(self):
        self.sock.write_bytes(DATA)
        with self.assertRaises(ValueError), library_control(self.catalog, self.sock):
            self.fail()
        self.assertEqual(self.sock.read_bytes(), DATA)
        self.sock.unlink()
        self.sock.symlink_to(self.source)
        with self.assertRaises(ValueError), library_control(self.catalog, self.sock):
            self.fail()
        self.assertTrue(self.sock.is_symlink())
        self.sock.unlink()
        with socket.socket(socket.AF_UNIX) as active:
            active.bind(str(self.sock))
            active.listen()
            with self.assertRaises(ValueError), library_control(self.catalog, self.sock):
                self.fail()
            self.assertTrue(self.sock.is_socket())
        with library_control(self.catalog, self.sock):
            self.sock.unlink()
            self.sock.write_bytes(DATA)
        self.assertEqual(self.sock.read_bytes(), DATA)

    def test_reject_foreign_owner(self):
        audio, fingerprint = self.put()
        with patch("os.geteuid", return_value=os.geteuid() + 1):
            with self.assertRaises(ValueError), library_control(self.catalog, self.sock):
                self.fail()
            with self.assertRaises(ValueError):
                self.catalog.remove(KEY, fingerprint)
        self.assertTrue(audio.exists())
