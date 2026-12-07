"""Share a growing, disk-backed Ogg Opus recording between playback requests."""

from pathlib import Path
import tempfile
import threading
import time


class LiveOpus:
    def __init__(self, work_root: Path):
        self.directory = tempfile.TemporaryDirectory(prefix="live-", dir=work_root)
        self.path = Path(self.directory.name, "audio.opus")
        self.path.touch()
        self.condition = threading.Condition()
        self.done = False
        self.error = None
        self.readers = 0

    def open(self):
        with self.condition:
            file = self.path.open("rb", buffering=0)
            self.readers += 1
            return _Reader(self, file)

    def finish(self, error=None):
        with self.condition:
            if self.done:
                return
            self.done = True
            self.error = error
            self.condition.notify_all()
            if not self.readers:
                self.directory.cleanup()


class _Reader:
    def __init__(self, recording, file):
        self.recording = recording
        self.file = file

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()

    def close(self):
        recording = self.recording
        with recording.condition:
            if self.file.closed:
                return
            self.file.close()
            recording.readers -= 1
            recording.condition.notify_all()
            if recording.done and not recording.readers:
                recording.directory.cleanup()

    def read(self, size, timeout=30):
        if size < 0:
            raise ValueError("specify a bounded read size")
        if size == 0:
            return b""
        recording = self.recording
        deadline = time.monotonic() + timeout
        with recording.condition:
            while True:
                if recording.error is not None:
                    raise OSError("the audio recording could not be completed")
                chunk = self.file.read(size)
                if chunk or recording.done:
                    return chunk
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError("timed out waiting for audio")
                # FFmpeg writes directly to the file. finish() wakes all readers
                # immediately; while it is running, check for the next Ogg page.
                recording.condition.wait(min(remaining, 0.1))

    def wait_ready(self, timeout=30):
        deadline = time.monotonic() + timeout

        def prefix(size):
            data = bytearray()
            while len(data) < size:
                chunk = self.read(size - len(data), max(0, deadline - time.monotonic()))
                if not chunk:
                    raise OSError("incomplete Ogg Opus identification header")
                data.extend(chunk)
            return data

        try:
            page = prefix(27)
            if page[:6] != b"OggS\x00\x02" or not page[26]:
                raise OSError("invalid initial Ogg page")
            lacing = prefix(page[26])
            if lacing[0] != 19:
                raise OSError("missing Opus identification header")
            head = prefix(19)
            if head[:9] != b"OpusHead\x01" or head[9] not in (1, 2) or head[18] != 0:
                raise OSError("unsupported Ogg Opus channel mapping")
        finally:
            self.file.seek(0)
