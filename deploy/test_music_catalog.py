from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import music_archive
from music_artwork import album_match, prepare
from music_catalog_server import Catalog
from music_library_cache import LibraryCache
from music_providers import Track


class OnlineCatalogTests(unittest.TestCase):
    def test_video_import_creates_album_and_reuses_its_cover_for_another_track(self):
        with tempfile.TemporaryDirectory() as work, tempfile.TemporaryDirectory() as library:
            cache = LibraryCache(Path(library))
            audio = Path(work) / "encoded.opus"
            audio.write_bytes(b"fixture")
            for i, title in enumerate(("First", "Second")):
                recording = Track(str(i), title, "Band", "", "", "", thumbnail="https://i.ytimg.com/vi/example/image.jpg")
                row = dict(kind="song", trackName=title, artistName="Band", collectionName="Album",
                           artworkUrl100="https://is1-ssl.mzstatic.com/example/100x100bb.jpg")
                with patch("music_artwork.fetch_json", return_value={"results": [row]}), \
                        patch("music_artwork.miniature", return_value=b"album image") as download:
                    track, art, shared = prepare(cache, recording)
                    result = cache.put("recording-" + str(i), audio, audio.stat().st_size, "youtube", track, title, art, shared)
                    self.assertEqual(download.call_count, int(i == 0))
                self.assertEqual(result.parent, cache.root / "Band" / "Album")
                self.assertEqual((result.parent / "cover.webp").read_bytes(), b"album image")
            self.assertEqual(len(list(Path(library).rglob("*.webp"))), 1)

    def test_video_quality_suffix_and_alternate_catalog_reuse_album(self):
        track = Track("id", "Signal (HD)", "Test Artist", "", "", "")
        row = {"title": "Signal", "artist": {"name": "Test Artist"},
               "album": {"title": "Moonrise", "cover_medium": "https://cdn-images.dzcdn.net/cover.jpg"}}
        with tempfile.TemporaryDirectory() as folder:
            cache = LibraryCache(Path(folder))
            album = cache.root / "Test Artist" / "MoonRise"
            album.mkdir(parents=True)
            (album / "cover.webp").write_bytes(b"existing")
            with patch("music_artwork.fetch_json", side_effect=[{"results": []}, {"data": [row]}]) as lookup:
                result, artwork, shared = prepare(cache, track)
            self.assertEqual((result.album, artwork, shared), ("MoonRise", None, False))
            self.assertEqual(lookup.call_args.args[1]["q"], "Test Artist Signal")

    def test_album_match_preserves_versions_and_rejects_ambiguous_albums(self):
        track = Track("id", "Song 2 (Official Music Video)", "Band", "", "", "")
        row = dict(kind="song", artistName="Band", trackName="Song II (Remastered)",
                   collectionName="Second Album", artworkUrl100="https://is1-ssl.mzstatic.com/image/100x100bb.jpg")
        self.assertEqual(album_match(track, [dict(row, trackName="Song"), row])[0], "Second Album")
        self.assertIsNone(album_match(track, [row, dict(row, collectionName="Another Album")]))
        self.assertIsNone(album_match(track, [dict(row, trackName="Song II (Live)")]))
    def test_persistent_archive_track_is_rendered_once_and_reopened_after_restart(self):
        track = Track("artist-album/" + "a" * 64, "First Song", "Test Artist",
                      "https://archive.org/download/artist-album/song.mp3",
                      "https://archive.org/details/artist-album", "https://creativecommons.org/licenses/by/4.0/",
                      album="Album One")
        payload = b"OggS planned synthetic fixture"
        with tempfile.TemporaryDirectory() as work, tempfile.TemporaryDirectory() as library:
            path = Path(library)
            catalog = Catalog(Path(work), LibraryCache(path))

            def read(catalog_object):
                stream, size = catalog_object.get_audio("archive", track.id)
                with stream:
                    return stream.read(), size

            def conversion(_ffmpeg, _source, destination, _tags, *, timeout):
                self.assertGreater(timeout, 0)
                destination.write_bytes(payload)

            with patch("music_artwork.fetch_json", return_value={"results": []}), \
                    patch.object(music_archive, "recordings", return_value=[track]), \
                    patch("music_catalog_server.music_providers.download_audio") as transfer, \
                    patch("music_catalog_server.metadata", return_value=("", "", "3600")), \
                    patch("music_catalog_server.convert", side_effect=conversion), \
                    ThreadPoolExecutor(max_workers=4) as clients:
                reads = list(clients.map(read, [catalog] * 4))
                self.assertEqual(reads, [(payload, len(payload))] * 4)
                self.assertEqual(transfer.call_count, 1)

            target = path / "Test Artist" / "Album One" / "Test Artist — First Song.opus"
            self.assertEqual(target.read_bytes(), payload)
            self.assertTrue(target.with_name(target.name + ".cirvo.json").is_file())
            restarted = Catalog(Path(work), LibraryCache(path))
            with patch.object(music_archive, "recordings", side_effect=AssertionError("network after restart")):
                self.assertEqual(read(restarted), (payload, len(payload)))

    def test_archive_rechecks_license_collection_and_restrictions(self):
        item = {
            "metadata": {"mediatype": "audio", "collection": ["netlabels"],
                         "creator": "Artist", "title": "Album",
                         "licenseurl": "https://creativecommons.org/licenses/by/4.0/"},
            "files": [
                {"name": "Song.mp3", "size": "43200000", "length": "3600", "title": "Song"},
                {"name": "Video.mp4", "size": "500"},
                {"name": "Restricted.mp3", "size": "500", "private": "true"},
                {"name": "../Parent.flac", "size": "500"},
            ],
        }
        with patch.object(music_archive, "fetch_json", return_value=item):
            self.assertEqual([track.title for track in music_archive.recordings("safe-id")], ["Song"])
            item["is_dark"] = True
            self.assertEqual(music_archive.recordings("safe-id"), [])
            item["is_dark"] = False
            item["metadata"]["licenseurl"] = "https://creativecommons.org/licenses/by-nd/4.0/"
            self.assertEqual(music_archive.recordings("safe-id"), [])

    def test_cache_rejects_traversal_and_disk_budget_cannot_overwrite_file(self):
        with tempfile.TemporaryDirectory() as work, tempfile.TemporaryDirectory() as library:
            root = Path(library)
            source = Path(work) / "ready"
            source.write_bytes(b"ready")
            cache = LibraryCache(root, max_bytes=4)
            with self.assertRaises(ValueError):
                cache.checked("../escape")
            track = Track("100", "Song", "Artist", "", "", "")
            with self.assertRaisesRegex(ValueError, "storage limit"):
                cache.put("commons-100", source, 5, "commons", track, "Artist — Song")
            self.assertEqual(list(root.rglob("*.opus")), [])


if __name__ == "__main__":
    unittest.main()
