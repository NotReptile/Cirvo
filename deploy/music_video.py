"""Resolve the ordinary public audio offered by explicitly enabled video sources."""

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
import json
import math
import re
import subprocess
import threading
import time
from urllib.parse import urljoin, urlsplit

from music_providers import Track, allowed_host, fetch_json, open_url, plain


YOUTUBE_ID = re.compile(r"[A-Za-z0-9_-]{11}")
RUTUBE_ID = re.compile(r"[0-9a-f]{32}")
RUTUBE_HOSTS = ("rutube.ru", ".rutube.ru", ".rtbcdn.ru")
YOUTUBE_HOSTS = (".googlevideo.com",)
ATTRS = re.compile(r'([A-Z0-9-]+)=("[^"]*"|[^,]+)')
RUTUBE_SEARCH = "https://rutube.ru/api/search/video/"
PLAYLIST_LIMIT = 1024 * 1024
SEGMENT_LIMIT = 8 * 1024 * 1024
SHORT_TIMEOUT = 1.65


@dataclass(frozen=True)
class Stream:
    format: str
    urls: tuple
    hosts: tuple
    duration: float


def track_for(provider, id, label, author=None, album="", artist=None, thumbnail="", duration=None):
    title = plain(label) if isinstance(label, str) else ""
    if not title:
        return None
    artist = plain(artist) if isinstance(artist, str) else ""
    if not artist:
        name, separator, song = re.sub(r"\s+[–—]\s+", " - ", title).partition(" - ")
        if separator and name.strip() and song.strip():
            artist, title = name.strip(), song.strip()
    if provider == "youtube":
        page = "https://www.youtube.com/watch?v=" + id
    else:
        page = f"https://rutube.ru/video/{id}/"
    credit = plain(author) if isinstance(author, str) else ""
    album = plain(album) if isinstance(album, str) else ""
    if provider == "youtube":
        thumbnail = f"https://i.ytimg.com/vi/{id}/mqdefault.jpg"
    elif not isinstance(thumbnail, str) or not allowed_host(thumbnail, (".rtbcdn.ru", ".rutube.ru", ".rutubelist.ru")):
        thumbnail = ""
    ms = round(duration * 1000) if isinstance(duration, (int, float)) and 0 < duration <= 2**31 else 0
    return Track(id, title, artist, "", page, "", credit, album, thumbnail, ms)


def recording_key(title):
    roman = {"ii": "2", "iii": "3", "iv": "4"}
    return tuple(roman.get(token, token) for token in re.findall(r"[^\W_]+", title.casefold()))


def blocked_rutube(row):
    return any(row.get(flag) for flag in (
        "is_hidden", "is_private", "is_paid", "is_club", "is_adult", "is_deleted",
        "is_livestream", "is_on_air", "drm_token",
    ))


def search_rutube(query):
    response = fetch_json(RUTUBE_SEARCH, {"query": query, "format": "json", "page": 1}, timeout=2.1)
    if not isinstance(response, dict) or not isinstance(response.get("results"), list):
        raise ValueError("RUTUBE search unavailable")
    tracks = []
    for row in response["results"]:
        if not isinstance(row, dict):
            continue
        identifier = row.get("id", "")
        if not isinstance(identifier, str) or not RUTUBE_ID.fullmatch(identifier) or blocked_rutube(row):
            continue
        track = track_for("rutube", identifier, row.get("title"), rutube_author(row), thumbnail=row.get("thumbnail_url"), duration=row.get("duration"))
        if track is not None:
            tracks.append(track)
        if len(tracks) >= 16:
            break
    return tracks


def youtube_info(locator, timeout, *, search=False):
    # Use the normal public extractor with no cookies, credentials, proxy options or
    # special player arguments. Locator is a fixed watch URL or a ytsearch query.
    command = ["yt-dlp", "--ignore-config", "--no-cache-dir", "--no-plugin-dirs", "--no-playlist",
               "--simulate", "--dump-single-json", "--socket-timeout", str(timeout),
               "--retries", "0", "--extractor-retries", "0", "--quiet", "--no-warnings"]
    if search:
        command.append("--flat-playlist")
    result = subprocess.run([*command, "--", locator], timeout=timeout + .2,
                            capture_output=True, check=True, encoding="utf-8")
    return json.loads(result.stdout)


def public_youtube(info):
    return info.get("availability") in (None, "public") and info.get("live_status") not in (
        "is_live", "is_upcoming", "post_live",
    ) and not info.get("is_live") and (info.get("age_limit") or 0) < 18


def search_youtube(query):
    tracks = []
    for row in youtube_info("ytsearch10:" + query, SHORT_TIMEOUT, search=True).get("entries", []):
        if not isinstance(row, dict):
            continue
        identifier = row.get("id", "")
        if not isinstance(identifier, str) or not YOUTUBE_ID.fullmatch(identifier) or not public_youtube(row):
            continue
        track = track_for("youtube", identifier, row.get("title"), row.get("uploader"), duration=row.get("duration"))
        if track is not None:
            tracks.append(track)
    return tracks


def attrs(line):
    return {key: value.strip('"') for key, value in ATTRS.findall(line.partition(":")[2])}


def playlist(url, hosts):
    with open_url(url, hosts, timeout=4) as response:
        data = response.read(PLAYLIST_LIMIT + 1)
        location = response.geturl()
    if len(data) > PLAYLIST_LIMIT:
        raise ValueError("provider playlist is too large")
    lines = [line.strip() for line in data.decode("utf-8-sig").splitlines() if line.strip()]
    if not lines or lines[0] != "#EXTM3U":
        raise ValueError("provider response is not HLS")
    if any(line.startswith("#EXT-X-SESSION-KEY:") or
           (line.startswith("#EXT-X-KEY:") and attrs(line).get("METHOD") != "NONE") for line in lines):
        raise ValueError("encrypted audio is unavailable")
    return location, lines


def stream_parts(url, hosts):
    location, lines = playlist(url, hosts)
    if "#EXT-X-ENDLIST" not in lines or any(line.startswith("#EXT-X-BYTERANGE:") for line in lines):
        raise ValueError("unsupported non-VOD or byte-range playlist")
    urls = []
    duration = 0.0
    pending = None
    segment_count = 0
    initialization = False
    for line in lines:
        if line.startswith("#EXT-X-MAP:"):
            mapping = attrs(line)
            if initialization or segment_count or "BYTERANGE" in mapping or not mapping.get("URI"):
                raise ValueError("unsupported fragmented media initialization")
            initialization = True
            urls.append(urljoin(location, mapping["URI"]))
        elif line.startswith("#EXTINF:"):
            if pending is not None:
                raise ValueError("invalid media playlist segment order")
            pending = float(line.partition(":")[2].split(",", 1)[0])
            if not math.isfinite(pending) or pending <= 0:
                raise ValueError("invalid media segment duration")
        elif not line.startswith("#"):
            if pending is None:
                raise ValueError("media segment lacks a duration")
            segment_count += 1
            duration += pending
            pending = None
            urls.append(urljoin(location, line))
    if not 0 < segment_count <= 4000 or pending is not None:
        raise ValueError("invalid media playlist")
    if not 0 < duration or not math.isfinite(duration) or not all(allowed_host(u, hosts) for u in urls):
        raise ValueError("unsafe media playlist")
    return Stream("mov" if initialization else "mpegts", tuple(urls), hosts, duration)


def quality(stream):
    sample = bytearray()
    for address in stream.urls[:2 if stream.format == "mov" else 1]:
        with open_url(address, stream.hosts, timeout=4) as response:
            segment = response.read(SEGMENT_LIMIT + 1)
        if len(segment) > SEGMENT_LIMIT:
            raise ValueError("provider segment is too large")
        sample.extend(segment)
    result = subprocess.run(["ffprobe", "-v", "error", "-f", stream.format, "-select_streams", "a:0",
                             "-show_entries", "stream=channels,sample_rate:packet=size,duration_time",
                             "-of", "json", "pipe:0"], input=bytes(sample), timeout=4, check=True, capture_output=True)
    response = json.loads(result.stdout)
    info = response["streams"][0]
    duration = 0.0
    bytes_count = 0
    for packet in response.get("packets", []):
        if packet.get("duration_time"):
            duration += float(packet["duration_time"])
            bytes_count += int(packet["size"])
    if duration <= 0 or bytes_count <= 0:
        raise ValueError("provider did not expose a decodable audio stream")
    return int(info.get("channels") or 0), int(info.get("sample_rate") or 0), round(bytes_count * 8 / duration / 12000)


def resolve_hls(url, hosts):
    location, lines = playlist(url, hosts)
    if "#EXT-X-ENDLIST" in lines:
        return stream_parts(url, hosts)
    audio = [(line, attrs(line)) for line in lines if line.startswith("#EXT-X-MEDIA:")]
    renditions = [urljoin(location, data["URI"]) for _, data in audio
                  if data.get("TYPE") == "AUDIO" and data.get("URI")]
    variants = []
    seen = set()
    for index, line in enumerate(lines[:-1]):
        if not line.startswith("#EXT-X-STREAM-INF:") or lines[index + 1].startswith("#"):
            continue
        data = attrs(line)
        bandwidth = int(data.get("BANDWIDTH") or 0)
        if bandwidth <= 0 or bandwidth in seen:
            continue
        seen.add(bandwidth)
        variants.append((bandwidth, urljoin(location, lines[index + 1])))
    if renditions:
        candidates = sorted(set(renditions))[:6]
    else:
        candidates = [address for _, address in sorted(variants)[:8]]
    def select(address):
        try:
            stream = stream_parts(address, hosts)
            return quality(stream), stream
        except (ValueError, KeyError, IndexError, OSError, subprocess.SubprocessError):
            return None

    with ThreadPoolExecutor(max_workers=4) as probes:
        best = max((candidate for candidate in probes.map(select, candidates) if candidate is not None),
                   key=lambda item: item[0], default=None)
    if best is not None:
        return best[1]
    raise ValueError("provider did not expose a supported public audio stream")


def resolve_rutube(id):
    if not RUTUBE_ID.fullmatch(id):
        raise ValueError("invalid RUTUBE identifier")
    meta = fetch_json(f"https://rutube.ru/api/video/{id}/", {"format": "json"}, timeout=4)
    if meta.get("id") != id or blocked_rutube(meta):
        raise ValueError("recording is restricted")
    row = fetch_json(f"https://rutube.ru/api/play/options/{id}/", {"format": "json"}, timeout=4)
    if blocked_rutube(row) or row.get("limits"):
        raise ValueError("playback requires permission from the provider")
    master = (row.get("video_balancer") or {}).get("m3u8", "")
    if not allowed_host(master, RUTUBE_HOSTS):
        raise ValueError("provider stream is unavailable")
    track = track_for("rutube", id, meta.get("title"), rutube_author(meta), thumbnail=meta.get("thumbnail_url"), duration=meta.get("duration"))
    if track is None:
        raise ValueError("provider did not return track attribution")
    return track, resolve_hls(master, RUTUBE_HOSTS)


def rutube_author(row):
    author = row.get("author")
    return author.get("name") if isinstance(author, dict) else None


def resolve_youtube(id):
    if not YOUTUBE_ID.fullmatch(id):
        raise ValueError("invalid YouTube identifier")
    info = youtube_info("https://www.youtube.com/watch?v=" + id, 6)
    if info.get("id") != id or not public_youtube(info):
        raise ValueError("recording is restricted")
    track = track_for("youtube", id, info.get("track") or info.get("title"), info.get("uploader"),
                      info.get("album"), info.get("artist"))
    duration = float(info.get("duration") or 0)
    formats = [entry for entry in info.get("formats", [])
               if not entry.get("has_drm") and entry.get("acodec") not in (None, "none")
               and entry.get("protocol") in ("https", "m3u8_native")
               and allowed_host(entry.get("url", ""), YOUTUBE_HOSTS)]
    if track is None or not formats:
        raise ValueError("provider stream is unavailable")
    selected = max(formats, key=lambda row: (row.get("vcodec") == "none", row.get("abr") or 0,
                                             -(row.get("tbr") or 0)))
    if selected["protocol"] == "m3u8_native":
        return track, resolve_hls(selected["url"], YOUTUBE_HOSTS)
    formats = {"m4a": "mov", "mp4": "mov", "webm": "matroska"}
    input_format = formats.get(selected.get("ext"))
    if input_format is None:
        raise ValueError("provider stream format is unsupported")
    return track, Stream(input_format, (selected["url"],), YOUTUBE_HOSTS, duration)


def encode(ffmpeg, stream, destination, track, max_source_bytes, max_output_bytes):
    comment = " · ".join(field for field in (track.credit, track.page, "Encoded to Ogg Opus") if field)
    command = [
        ffmpeg, "-nostdin", "-v", "error", "-xerror", "-y", "-protocol_whitelist", "pipe,file",
        "-threads", "1", "-f", stream.format, "-i", "pipe:0", "-map", "0:a:0", "-vn",
        "-ac", "2", "-c:a", "libopus", "-b:a", "96k", "-frame_duration", "20",
        "-flush_packets", "1", "-page_duration", "250000", "-fs", str(max_output_bytes + 1),
        "-metadata", f"title={track.title}", "-metadata", f"artist={track.artist}",
        "-metadata", f"comment={comment}", "-f", "opus", str(destination),
    ]
    with subprocess.Popen(command, stdin=subprocess.PIPE, stderr=subprocess.DEVNULL) as process:
        last_progress = time.monotonic()
        finished = threading.Event()

        def watch_idle():
            while not finished.wait(2):
                if time.monotonic() - last_progress >= 30:
                    process.kill()
                    return

        watchdog = threading.Thread(target=watch_idle, daemon=True)
        watchdog.start()
        try:
            remaining = max_source_bytes
            for url in stream.urls:
                read = 0
                with open_url(url, stream.hosts, timeout=6) as response:
                    while chunk := response.read1(64 * 1024):
                        read += len(chunk)
                        remaining -= len(chunk)
                        if remaining < 0 or (len(stream.urls) > 1 and read > SEGMENT_LIMIT):
                            raise ValueError("provider audio exceeds the transfer limit")
                        process.stdin.write(chunk)
                        last_progress = time.monotonic()
            process.stdin.close()
            if process.wait(timeout=10) != 0:
                raise ValueError("provider audio could not be decoded")
        finally:
            finished.set()
            watchdog.join()
            if process.poll() is None:
                process.kill()
    if not 0 < destination.stat().st_size <= max_output_bytes:
        raise ValueError("finished Opus is outside the configured size limit")
