"""Discover openly licensed music published by Internet Archive Netlabels."""

from hashlib import sha256
import re
import time
from urllib.parse import quote

from music_audio import MAX_SOURCE_BYTES
from music_providers import Track, allowed_license, fetch_json, plain


ORIGIN = "https://archive.org"
ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,79}")
AUDIO = {".mp3": 3, ".opus": 4, ".ogg": 2, ".flac": 1}
LICENSES = " OR ".join(
    f'licenseurl:"{scheme}://creativecommons.org/{license}/"'
    for scheme in ("http", "https")
    for license in ("licenses/by/3.0", "licenses/by/4.0", "licenses/by-sa/3.0",
                    "licenses/by-sa/4.0", "publicdomain/zero/1.0", "publicdomain/mark/1.0")
)


def published(value):
    return value in (None, False, 0, "", "0", "false")


def recordings(identifier, timeout=4):
    if not ID.fullmatch(identifier):
        return []
    item = fetch_json(f"{ORIGIN}/metadata/{identifier}", {}, timeout=timeout)
    if not isinstance(item, dict):
        return []
    metadata = item.get("metadata") or {}
    collections = metadata.get("collection", [])
    if isinstance(collections, str):
        collections = [collections]
    license = allowed_license(metadata.get("licenseurl", ""))
    if (metadata.get("mediatype") != "audio" or "netlabels" not in collections or not license
            or not all(published(meta.get(field)) for meta in (item, metadata)
                       for field in ("is_dark", "access-restricted-item", "nodownload"))):
        return []

    album = plain(metadata.get("title", "") or "")
    creator = metadata.get("creator", "")
    if isinstance(creator, list):
        creator = ", ".join(creator)
    artist = plain(creator or "")
    result = {}
    for file in item.get("files", []):
        name = file.get("name", "")
        extension = name[name.rfind("."):].lower()
        if (extension not in AUDIO or "/" in name or "\\" in name
                or not published(file.get("private")) or not published(file.get("is_dark"))):
            continue
        try:
            if not 0 < int(file.get("size", 0)) <= MAX_SOURCE_BYTES:
                continue
        except (ValueError, TypeError):
            continue
        original = file.get("original") or name
        if original in result and result[original][0] >= AUDIO[extension]:
            continue
        digest = sha256(name.encode("utf-8")).hexdigest()
        title = plain(file.get("title") or "") or name[:name.rfind(".")]
        if not title:
            continue
        page = f"{ORIGIN}/details/{identifier}"
        audio = f"{ORIGIN}/download/{identifier}/{quote(name, safe='')}"
        result[original] = (AUDIO[extension], Track(f"{identifier}/{digest}", title, artist, audio, page, license,
                                                  album=album))
    return [recording for _, recording in result.values()]


def search(query, timeout):
    words = re.findall(r"[^\W_]+", query, flags=re.UNICODE)[:12]
    if not words:
        return []
    tokens = " AND ".join(f'"{word}"' for word in words)
    search_expression = f"collection:netlabels AND mediatype:audio AND ({tokens}) AND ({LICENSES})"
    deadline = time.monotonic() + timeout
    data = fetch_json(f"{ORIGIN}/advancedsearch.php", {
        "q": search_expression, "fl[]": "identifier", "rows": 3, "output": "json",
    }, timeout=min(timeout, 1.6))
    if data.get("error"):
        raise ValueError("Internet Archive rejected the query")
    tracks = []
    for entry in data.get("response", {}).get("docs", []):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        try:
            tracks.extend(recordings(entry["identifier"], min(remaining, 1.2)))
        except (KeyError, TypeError, ValueError):
            continue
        if len(tracks) >= 20:
            break
    return tracks[:20]
