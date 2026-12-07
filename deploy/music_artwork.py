"""Small optional media-library artwork. A failed lookup never blocks saving audio."""

from dataclasses import replace
from http.client import HTTPException
from io import BytesIO
from pathlib import Path
import re
import unicodedata
from urllib.error import URLError

from PIL import Image, ImageOps

from music_library_cache import safe_name
from music_providers import allowed_host, fetch_json, open_url


APPLE_HOSTS = (".mzstatic.com",)
VIDEO_HOSTS = ("i.ytimg.com", ".rtbcdn.ru", ".rutube.ru", ".rutubelist.ru")
MAX_BYTES = 2 * 1024 * 1024


def key(text):
    words = re.findall(r"[^\W_]+", unicodedata.normalize("NFKC", text).casefold())
    return tuple({"ii": "2", "iii": "3", "iv": "4"}.get(w, w) for w in words)


def edition(label):
    return re.sub(r"\s*[\[(](?:\d{4} )?remaster(?:ed)?(?: \d{4})?[\])]\s*$", "", label, flags=re.I).strip()


def recording_title(label):
    return re.sub(r"(?:\s*[\[(](?:official (?:music video|video|audio)|HD|HQ|4K|1080p|720p)[\])])+\s*$", "", label, flags=re.I).strip()


def song_key(label):
    return key(edition(recording_title(label)))


def album_match(track, rows, hosts=APPLE_HOSTS):
    candidates = []
    for row in rows:
        if row.get("kind") != "song" or key(row.get("artistName", "")) != key(track.artist):
            continue
        if song_key(row.get("trackName", "")) != song_key(track.title):
            continue
        album = edition(row.get("collectionName", ""))
        url = row.get("artworkUrl100", "")
        if not album or not allowed_host(url, hosts):
            continue
        if track.album and key(edition(track.album)) != key(album):
            continue
        candidates.append((album, url.replace("/100x100bb.", "/256x256bb.")))
    regular = [item for item in candidates if not re.search(r"\b(deluxe|expanded|box set|compilation|greatest hits)\b", item[0], re.I)]
    candidates = regular or candidates
    if len({key(album) for album, _ in candidates}) == 1:
        return candidates[0]
    return None


def lookup_album(track):
    term = track.artist + " " + recording_title(track.title)
    try:
        rows = fetch_json("https://itunes.apple.com/search", {"term": term, "entity": "song", "limit": 25}, timeout=3)
        match = album_match(track, rows.get("results", []))
        if match:
            return (*match, APPLE_HOSTS)
    except (ValueError, OSError, HTTPException):
        pass
    hosts = (".dzcdn.net",)
    result = fetch_json("https://api.deezer.com/search", {"q": term, "limit": 25}, timeout=3)
    rows = ({"kind": "song", "artistName": (r.get("artist") or {}).get("name", ""),
             "trackName": r.get("title", ""), "collectionName": (r.get("album") or {}).get("title", ""),
             "artworkUrl100": (r.get("album") or {}).get("cover_medium", "")} for r in result.get("data", []))
    match = album_match(track, rows, hosts)
    return (*match, hosts) if match else None


def miniature(url, hosts):
    with open_url(url, hosts, timeout=3) as response:
        data = response.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        return None
    with Image.open(BytesIO(data), formats=("JPEG", "PNG", "WEBP")) as img:
        if img.width * img.height > 8_000_000:
            return None
        output = BytesIO()
        ImageOps.fit(img.convert("RGB"), (256, 256), method=Image.Resampling.LANCZOS).save(output, "WEBP", quality=82)
        return output.getvalue()


def prepare(library, track):
    def exists(album):
        path = Path(safe_name(track.artist, "Unknown artist", 120), safe_name(album, "", 120), "cover.webp")
        return library.checked(path).is_file()

    if track.artist and track.album and exists(track.album):
        return track, None, False
    if track.artist:
        try:
            match = lookup_album(track)
            if match:
                album, url, hosts = match
                artist_path = library.checked(Path(safe_name(track.artist, "Unknown artist", 120)))
                if artist_path.is_dir():
                    equivalents = [p.name for p in artist_path.iterdir() if p.name.casefold() == album.casefold()
                                   and not p.is_symlink() and p.is_dir()]
                    if len(equivalents) == 1:
                        album = equivalents[0]
                track = replace(track, album=track.album or album)
                if exists(track.album):
                    return track, None, False
                cover = miniature(url, hosts)
                if cover:
                    return track, cover, True
        except (ValueError, OSError, URLError, HTTPException, Image.DecompressionBombError):
            pass
    try:
        if track.thumbnail and allowed_host(track.thumbnail, VIDEO_HOSTS):
            return track, miniature(track.thumbnail, VIDEO_HOSTS), False
    except (ValueError, OSError, URLError, HTTPException, Image.DecompressionBombError):
        pass
    return track, None, False
