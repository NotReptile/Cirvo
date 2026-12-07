#!/usr/bin/env python3
"""Import one audio-only recording into a Cirvo media library."""

import argparse
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
from urllib.parse import parse_qs, urlsplit

from music_audio import MAX_SOURCE_BYTES, convert, file_signature, metadata, recording_duration


AUDIO_ONLY = "bestaudio[vcodec=none][acodec!=none]"
AUDIO_DEMUXERS = "aac,aiff,flac,matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,mp3,ogg,wav"


def video_url(value):
    parts = urlsplit(value)
    if parts.scheme != "https" or parts.username or parts.password or parts.port is not None or parts.fragment:
        raise ValueError("use a public HTTPS video link")
    host = parts.hostname
    if host in ("youtube.com", "www.youtube.com", "m.youtube.com") and parts.path == "/watch":
        ids = parse_qs(parts.query).get("v", [])
        if len(ids) == 1 and re.fullmatch(r"[A-Za-z0-9_-]{11}", ids[0]):
            return "https://www.youtube.com/watch?v=" + ids[0]
    if host == "youtu.be" and re.fullmatch(r"/[A-Za-z0-9_-]{11}", parts.path):
        return "https://www.youtube.com/watch?v=" + parts.path[1:]
    if host in ("rutube.ru", "www.rutube.ru") and re.fullmatch(r"/video/[a-f0-9]{32}/?", parts.path):
        return "https://rutube.ru" + parts.path.rstrip("/") + "/"
    raise ValueError("use a public YouTube or RUTUBE link to one video")


def run_tool(command, timeout):
    try:
        return subprocess.run(command, capture_output=True, text=True, encoding="utf-8", errors="replace",
                              check=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        raise ValueError(f"{Path(command[0]).name} timed out") from None
    except subprocess.CalledProcessError:
        # A downloader diagnostic may contain transient provider URLs.
        raise ValueError(f"{Path(command[0]).name} could not complete the request") from None


def downloader(yt_dlp):
    command = [yt_dlp, "--ignore-config", "--no-cache-dir", "--no-plugin-dirs", "--no-playlist",
               "--socket-timeout", "10", "--retries", "0", "--extractor-retries", "0",
               "--no-warnings", "--no-progress"]
    if shutil.which("node"):
        command.extend(["--js-runtimes", "node"])
    return command


def video_info(yt_dlp, url):
    result = run_tool([*downloader(yt_dlp), "--simulate", "--ignore-no-formats-error",
                       "--dump-single-json", "--", url], 45)
    return json.loads(result.stdout)


def separate_audio(info):
    return [entry for entry in info.get("formats", [])
            if entry.get("vcodec") == "none" and entry.get("acodec") not in (None, "none")
            and not entry.get("has_drm")]


def download_audio(yt_dlp, url, workdir):
    command = [*downloader(yt_dlp), "--format", AUDIO_ONLY, "--max-filesize", str(MAX_SOURCE_BYTES),
               "--concurrent-fragments", "1", "--fragment-retries", "0", "--abort-on-unavailable-fragments",
               "--match-filters", "duration > 0 & !is_live",
               "--output", str(workdir / "web-audio.%(ext)s"), "--", url]
    deadline = time.monotonic() + 300
    with subprocess.Popen(command, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as process:
        try:
            while process.poll() is None:
                try:
                    process.wait(timeout=1)
                except subprocess.TimeoutExpired:
                    # The downloader may not know the total size of fragmented media in advance.
                    pending_bytes = 0
                    for part in workdir.glob("web-audio.*"):
                        try:
                            pending_bytes += part.stat().st_size
                        except FileNotFoundError:
                            continue  # yt-dlp renames finished parts.
                    if pending_bytes > MAX_SOURCE_BYTES:
                        raise ValueError("the source recording exceeds the 1 GiB import limit")
                    if time.monotonic() >= deadline:
                        raise ValueError("yt-dlp timed out")
        finally:
            if process.poll() is None:
                process.kill()
        if process.returncode != 0:
            raise ValueError("yt-dlp could not complete the request")
    tracks = list(workdir.glob("web-audio.*"))
    if len(tracks) != 1 or not tracks[0].is_file():
        raise ValueError("the provider did not return a complete audio-only file within the import limits")
    return tracks[0]


def audio_length(ffprobe, path):
    if not 0 < path.stat().st_size <= MAX_SOURCE_BYTES:
        raise ValueError("audio size must be within 1 GiB")
    result = run_tool([ffprobe, "-v", "error", "-protocol_whitelist", "file",
                       "-format_whitelist", AUDIO_DEMUXERS, "-show_entries",
                       "stream=codec_type:format=duration", "-of", "json", str(path)], 15)
    info = json.loads(result.stdout)
    if [stream.get("codec_type") for stream in info.get("streams", [])] != ["audio"]:
        raise ValueError("the import requires exactly one audio stream")
    return recording_duration(info.get("format", {}).get("duration"))


def output_path(library, title, artist):
    stem = " - ".join(part.strip() for part in (artist, title) if part.strip())
    stem = re.sub(r'[<>:"/\\|?*%#\x00-\x1f]', "_", stem).strip(". ")
    stem = stem.encode("utf-8")[:230].decode("utf-8", errors="ignore").rstrip(". ")
    if not stem or stem.split(".")[0].upper() in {
        "CON", "PRN", "AUX", "NUL", *(f"COM{n}" for n in range(1, 10)), *(f"LPT{n}" for n in range(1, 10)),
    }:
        raise ValueError("choose a valid title for the output file")
    return library / (stem + ".opus")


def copy_audio(source, workdir):
    if not source.is_file() or source.is_symlink() or not 0 < source.stat().st_size <= MAX_SOURCE_BYTES:
        raise ValueError("choose a regular audio file within 1 GiB")
    target = workdir / "recording"
    remaining = MAX_SOURCE_BYTES
    with source.open("rb") as input_file, target.open("wb") as output_file:
        while chunk := input_file.read(min(64 * 1024, remaining + 1)):
            remaining -= len(chunk)
            if remaining < 0:
                raise ValueError("the source recording exceeds the 1 GiB import limit")
            output_file.write(chunk)
    return target


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--url", help="public link to one YouTube or RUTUBE video")
    source.add_argument("--file", type=Path, help="existing audio-only file")
    parser.add_argument("--formats", action="store_true", help="list separate audio formats without downloading")
    parser.add_argument("--into", type=Path, help="existing Cirvo media library")
    parser.add_argument("--title", help="track title")
    parser.add_argument("--artist", help="artist or credit")
    parser.add_argument("--credit", help="source or license to store in the Opus metadata")
    args = parser.parse_args(argv)
    if args.formats:
        if not args.url or args.into:
            parser.error("--formats requires --url and runs without --into")
    elif not args.into or not args.into.is_dir():
        parser.error("import requires --into EXISTING_LIBRARY")

    try:
        url = video_url(args.url) if args.url else ""
        if url:
            yt_dlp = shutil.which("yt-dlp")
            if not yt_dlp:
                raise ValueError("install yt-dlp for public video links")
            info = video_info(yt_dlp, url)
            formats = separate_audio(info)
            if not formats:
                if not info.get("formats"):
                    raise ValueError("the provider did not expose a playable format")
                raise ValueError("no separate audio format is available for this recording")
            if args.formats:
                for entry in formats:
                    print(f"{entry.get('format_id', '?')}  {entry['acodec']}  {entry.get('ext', '?')}")
                return 0
            if info.get("is_live") or info.get("live_status") in ("is_live", "is_upcoming", "post_live"):
                raise ValueError("choose a completed recording")
            recording_duration(info.get("duration"))

        ffmpeg, ffprobe = shutil.which("ffmpeg"), shutil.which("ffprobe")
        if not ffmpeg or not ffprobe:
            raise ValueError("FFmpeg and ffprobe are required for import")
        library = args.into.resolve(strict=True)
        with tempfile.TemporaryDirectory(prefix="cirvo-audio-") as directory:
            workdir = Path(directory)
            track = download_audio(yt_dlp, url, workdir) if url else copy_audio(args.file, workdir)
            audio_length(ffprobe, track)
            title, artist, _ = metadata(ffprobe, track)
            if url:
                title = info.get("track") or info.get("title") or title
                artist = info.get("artist") or artist
            elif title == track.stem:
                title = args.file.stem
            title, artist = args.title or title, args.artist or artist
            output = output_path(library, title, artist)
            if output.exists() or output.is_symlink():
                raise FileExistsError(output)
            tags = {"title": title, "artist": artist, "comment": " · ".join(filter(None, (url, args.credit)))}
            convert(ffmpeg, track, output, tags, source_signature=file_signature(track))
        print(f"Imported: {output.name}")
        return 0
    except FileExistsError:
        parser.error("a recording with this output name already exists")
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    sys.exit(main())
