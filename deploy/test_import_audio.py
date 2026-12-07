import contextlib
import importlib.util
import io
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch


MODULE_PATH = Path(__file__).with_name("import-audio.py")
SPEC = importlib.util.spec_from_file_location("import_audio", MODULE_PATH)
music = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(music)


class AudioImportTests(unittest.TestCase):
    def test_strips_extraneous_query_and_rejects_non_public_links(self):
        self.assertEqual(music.video_url("https://youtu.be/ABCDEFGH123?si=metadata"),
                         "https://www.youtube.com/watch?v=ABCDEFGH123")
        for bad in ("http://youtu.be/ABCDEFGH123", "https://youtube.com.evil/watch?v=ABCDEFGH123",
                    "https://www.youtube.com/playlist?list=ABC", "https://account@youtu.be/ABCDEFGH123",
                    "https://rutube.ru/video/private/11112222333344445555666677778888"):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                music.video_url(bad)

    def test_only_separate_unencrypted_audio_is_listed(self):
        info = {"formats": [
            {"format_id": "audio", "vcodec": "none", "acodec": "opus"},
            {"format_id": "muxed", "vcodec": "avc1", "acodec": "aac"},
            {"format_id": "video", "vcodec": "avc1", "acodec": "none"},
            {"format_id": "uncertain", "acodec": "aac"},
            {"format_id": "protected", "vcodec": "none", "acodec": "aac", "has_drm": True},
        ]}
        self.assertEqual([entry["format_id"] for entry in music.separate_audio(info)], ["audio"])

    def test_muxed_video_is_rejected_before_download(self):
        with tempfile.TemporaryDirectory() as library, patch.object(music.shutil, "which", return_value="yt-dlp"), \
                patch.object(music, "video_info", return_value={
                    "formats": [{"vcodec": "avc1", "acodec": "aac"}],
                }), patch.object(music, "download_audio") as transfer, \
                contextlib.redirect_stderr(io.StringIO()) as errors, self.assertRaises(SystemExit) as exit:
            music.main(["--url", "https://youtu.be/ABCDEFGH123", "--into", library])
        self.assertEqual(exit.exception.code, 2)
        self.assertIn("no separate audio format", errors.getvalue())
        transfer.assert_not_called()

    def test_transfer_selector_has_no_muxed_fallback(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "web-audio.m4a").touch()
            with patch.object(music.subprocess, "Popen") as tool:
                process = tool.return_value.__enter__.return_value
                process.poll.return_value = process.returncode = 0
                track = music.download_audio("yt-dlp", "https://youtu.be/ABCDEFGH123", root)
            self.assertEqual(track.name, "web-audio.m4a")
            command = tool.call_args.args[0]
            self.assertEqual(command[command.index("--format") + 1], "bestaudio[vcodec=none][acodec!=none]")
            self.assertIn("--ignore-config", command)
            self.assertNotIn("1500", command[command.index("--match-filters") + 1])

    def test_output_is_addressable_in_the_library(self):
        folder = Path("library")
        track = music.output_path(folder, "A/#%B", "Artist")
        self.assertEqual(track, folder / "Artist - A___B.opus")
        self.assertLessEqual(len(music.output_path(folder, "🦖" * 100, "").stem.encode("utf-8")), 230)

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg is required")
    def test_import_audio_and_keep_the_existing_opus(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            original = root / "example.wav"
            library = root / "music"
            library.mkdir()
            subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=d=1", str(original)], check=True)
            arguments = ["--file", str(original), "--into", str(library)]
            original_data = original.read_bytes()
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(music.main(arguments), 0)
            output = library / "example.opus"
            output_data = output.read_bytes()
            self.assertIn(b"OpusHead", output_data[:100])
            self.assertGreater(music.audio_length("ffprobe", output), 0.9)
            with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                music.main(arguments)
            self.assertEqual(original.read_bytes(), original_data)
            self.assertEqual(output.read_bytes(), output_data)

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg is required")
    def test_import_one_hour_wav_larger_than_the_former_byte_limit(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            original = root / "Hour.wav"
            library = root / "music"
            library.mkdir()
            subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=r=8000:d=3600",
                            str(original)], check=True, timeout=30)
            self.assertGreater(original.stat().st_size, 32 * 1024 * 1024)
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(music.main(["--file", str(original), "--into", str(library)]), 0)
            self.assertAlmostEqual(music.audio_length("ffprobe", library / "Hour.opus"), 3600, delta=0.1)


if __name__ == "__main__":
    unittest.main()
