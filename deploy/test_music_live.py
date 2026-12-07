from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import tempfile
import unittest

from music_live import LiveOpus


class LiveOpusTests(unittest.TestCase):
    def test_two_readers_start_during_encoding_and_finish_independently(self):
        header = b"OggS\x00\x02" + bytes(20) + b"\x01\x13OpusHead\x01\x02" + bytes(9)
        with tempfile.TemporaryDirectory() as work, ThreadPoolExecutor(max_workers=1) as pool:
            recording = LiveOpus(Path(work))
            with recording.open() as first, recording.open() as second:
                ready = pool.submit(first.wait_ready)
                with recording.path.open("ab", buffering=0) as writer:
                    writer.write(header[:12])
                    self.assertFalse(ready.done())
                    writer.write(header[12:])
                    ready.result(timeout=3)
                    self.assertEqual(first.read(100), header)
                    pending = pool.submit(first.read, 16)
                    writer.write(b"more audio")
                    self.assertEqual(pending.result(timeout=3), b"more audio")
                recording.finish()
                first.close()
                second.wait_ready()
                self.assertEqual(second.read(128), header + b"more audio")
                self.assertEqual(second.read(8), b"")
                self.assertTrue(recording.path.exists())
            self.assertFalse(recording.path.exists())

    def test_failure_unblocks_reader_and_removes_partial_file(self):
        with tempfile.TemporaryDirectory() as work:
            recording = LiveOpus(Path(work))
            with recording.open() as reader:
                recording.finish(ValueError("failed conversion"))
                with self.assertRaises(OSError):
                    reader.wait_ready()
            self.assertFalse(recording.path.exists())


if __name__ == "__main__":
    unittest.main()
