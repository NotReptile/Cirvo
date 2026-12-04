"""Shared FFmpeg helpers for the local importer and the online catalog."""

import json
import os
from pathlib import Path
import subprocess
import tempfile


def metadata(probe, track):
    result = subprocess.run(
        [probe, "-v", "error", "-protocol_whitelist", "file",
         "-show_entries", "format=duration:format_tags:stream_tags", "-select_streams", "a:0",
         "-of", "json", str(track)],
        check=True, capture_output=True, text=True, encoding="utf-8", timeout=30,
    )
    contents = json.loads(result.stdout)
    tags = {}
    for part in [contents.get("format", {}), *contents.get("streams", [])]:
        tags.update({k.lower(): v for k, v in part.get("tags", {}).items()})
    return tags.get("title", "").strip() or track.stem, tags.get("artist", "").strip(), contents.get("format", {}).get("duration")


def file_signature(path):
    stat = path.stat()
    return [stat.st_size, stat.st_mtime_ns]


def convert(ffmpeg, source, output, tags=None, *, source_signature=None, output_signature=None):
    descriptor, temporary = tempfile.mkstemp(prefix=".rucord-import-", suffix=".part", dir=output.parent)
    os.close(descriptor)
    try:
        command = [ffmpeg, "-nostdin", "-v", "error", "-y", "-protocol_whitelist", "file", "-threads", "1",
                   "-i", str(source), "-map", "0:a:0", "-vn", "-map_metadata", "0",
                   "-ac", "2", "-c:a", "libopus", "-b:a", "96k", "-frame_duration", "20", "-f", "opus"]
        for key, value in (tags or {}).items():
            command.extend(["-metadata", f"{key}={value}"])
        subprocess.run([*command, str(temporary)], check=True, timeout=180)
        if source_signature is not None and file_signature(source) != source_signature:
            raise ValueError("the original changed during conversion; retry after copying finishes")
        os.chmod(temporary, 0o644)
        if source_signature is not None and output_signature is None:
            # The linked name appears atomically and an existing track wins.
            os.link(temporary, output)
        else:
            if output_signature is not None and (output.is_symlink() or file_signature(output) != output_signature):
                raise ValueError("the existing Opus copy changed during conversion")
            os.replace(temporary, output)
    finally:
        Path(temporary).unlink(missing_ok=True)
