import io
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import music_video


class VideoAudioTests(unittest.TestCase):
    def test_completed_clear_hls_only(self):
        playlist = ["#EXTM3U", "#EXTINF:4.0,", "first.ts", "#EXTINF:2,", "second.ts", "#EXT-X-ENDLIST"]
        allowed = ("stream.example.test",)
        url = "https://stream.example.test/source/index.m3u8"
        with patch.object(music_video, "playlist", return_value=(url, playlist)):
            self.assertEqual(music_video.stream_parts(url, allowed).urls,
                             ("https://stream.example.test/source/first.ts", "https://stream.example.test/source/second.ts"))
            for replacement in ("https://other.example.test/second.ts", "file:///etc/passwd"):
                playlist[4] = replacement
                with self.assertRaisesRegex(ValueError, "unsafe"):
                    music_video.stream_parts(url, allowed)
            playlist[4] = "#EXT-X-ENDLIST"
            with self.assertRaisesRegex(ValueError, "playlist"):
                music_video.stream_parts(url, allowed)
        response = io.BytesIO(b'#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="license"\n')
        response.geturl = lambda: url
        with patch.object(music_video, "open_url", return_value=response):
            with self.assertRaisesRegex(ValueError, "encrypted"):
                music_video.playlist(url, allowed)

    def test_higher_audio_quality_and_lower_video_traffic_win(self):
        master = ["#EXTM3U", "#EXT-X-STREAM-INF:BANDWIDTH=132000", "low.m3u8",
                  "#EXT-X-STREAM-INF:BANDWIDTH=300000", "preferred.m3u8",
                  "#EXT-X-STREAM-INF:BANDWIDTH=900000", "larger.m3u8"]
        url = "https://stream.example.test/source/master.m3u8"
        hosts = ("stream.example.test",)

        def segment(address, _hosts):
            return music_video.Stream("mpegts", (address,), hosts, 30)

        def score(stream):
            return 2, 44100, 5 if "low" in stream.urls[0] else 11

        with patch.object(music_video, "playlist", return_value=(url, master)), \
                patch.object(music_video, "stream_parts", side_effect=segment), \
                patch.object(music_video, "quality", side_effect=score):
            self.assertTrue(music_video.resolve_hls(url, hosts).urls[0].endswith("preferred.m3u8"))

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg is required")
    def test_muxed_stream_writes_only_audible_opus(self):
        result = subprocess.run(
            ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
             "-f", "lavfi", "-i", "color=black:size=64x64:duration=1", "-c:v", "mpeg2video",
             "-c:a", "aac", "-f", "mpegts", "pipe:1"],
            check=True, capture_output=True,
        )
        incoming = result.stdout
        stream = music_video.Stream("mpegts", ("https://stream.example.test/first.ts",), ("stream.example.test",), 1)
        track = music_video.track_for("rutube", "a" * 32, "Example Artist - Example Song", "Test Uploader")
        with tempfile.TemporaryDirectory() as work, patch.object(music_video, "open_url", return_value=io.BytesIO(incoming)):
            target = Path(work) / "recording.opus"
            music_video.encode("ffmpeg", stream, target, track, 1024 * 1024, 1024 * 1024)
            result = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_name",
                                     "-of", "csv=p=0", str(target)], check=True, capture_output=True, text=True)
            self.assertEqual(result.stdout.strip(), "opus")
            result = subprocess.run(["ffmpeg", "-hide_banner", "-nostdin", "-i", str(target), "-af", "volumedetect",
                                     "-f", "null", "-"], check=True, capture_output=True, text=True)
            self.assertRegex(result.stderr, r"mean_volume: -(1[0-9]|2[0-9])\.[0-9] dB")
            self.assertEqual(list(Path(work).iterdir()), [target])


if __name__ == "__main__":
    unittest.main()
