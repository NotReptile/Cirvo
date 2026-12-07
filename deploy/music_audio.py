"""Shared FFmpeg helpers for the local importer and the online catalog."""

import json
import math
import os
from pathlib import Path
import subprocess
import tempfile
from threading import Timer


MAX_SOURCE_BYTES = 1024 * 1024 * 1024
MAX_AUDIO_BYTES = 256 * 1024 * 1024
MAX_METADATA_BYTES = 64 * 1024


def recording_duration(value):
    try:
        duration = float(value)
    except (ValueError, TypeError, OverflowError):
        duration = 0
    if not math.isfinite(duration) or duration <= 0:
        raise ValueError("a recording must have a finite positive duration")
    return duration


def metadata(probe, track):
    if not 0 < track.stat().st_size <= MAX_SOURCE_BYTES:
        raise ValueError("the source recording must be within 1 GiB")
    command = [probe, "-v", "error", "-protocol_whitelist", "file", "-max_alloc", "67108864",
               "-show_entries", "format=duration:format_tags=title,artist:stream_tags=title,artist",
               "-select_streams", "a:0", "-of", "json", str(track)]
    with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as process:
        timeout = Timer(30, process.kill)
        timeout.start()
        try:
            data = process.stdout.read(MAX_METADATA_BYTES + 1)
            if len(data) > MAX_METADATA_BYTES:
                raise ValueError("recording metadata is too large")
            if process.wait() != 0:
                raise ValueError("ffprobe could not inspect the recording")
        finally:
            timeout.cancel()
            if process.poll() is None:
                process.kill()
    contents = json.loads(data)
    tags = {}
    for part in [contents.get("format", {}), *contents.get("streams", [])]:
        tags.update({k.lower(): v for k, v in part.get("tags", {}).items()})
    return tags.get("title", "").strip() or track.stem, tags.get("artist", "").strip(), contents.get("format", {}).get("duration")


def file_signature(path):
    stat = path.stat()
    return [stat.st_size, stat.st_mtime_ns]


def convert(ffmpeg, source, output, tags=None, *, source_signature=None, output_signature=None, timeout=900):
    if not 0 < source.stat().st_size <= MAX_SOURCE_BYTES:
        raise ValueError("the source recording must be within 1 GiB")
    descriptor, temporary = tempfile.mkstemp(prefix=".rucord-import-", suffix=".part", dir=output.parent)
    os.close(descriptor)
    try:
        command = [ffmpeg, "-nostdin", "-v", "error", "-y", "-protocol_whitelist", "file", "-max_alloc", "67108864", "-threads", "1",
                   "-i", str(source), "-map", "0:a:0", "-vn", "-map_metadata", "0",
                   "-ac", "2", "-c:a", "libopus", "-b:a", "96k", "-frame_duration", "20",
                   "-fs", str(MAX_AUDIO_BYTES), "-f", "opus"]
        for key, value in (tags or {}).items():
            command.extend(["-metadata", f"{key}={value}"])
        subprocess.run([*command, str(temporary)], check=True, timeout=timeout)
        if not 0 < Path(temporary).stat().st_size < MAX_AUDIO_BYTES:
            raise ValueError("the encoded Opus must be smaller than 256 MiB")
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
