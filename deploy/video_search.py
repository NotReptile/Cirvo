"""Search public video catalogs for watch pages. Run with --help for CLI usage."""

import argparse
from http.client import HTTPException
import json
import os
import re
import sys
from html import unescape
from urllib.parse import urlencode

from music_providers import fetch_json


def youtube(query, key, timeout=15):
    if not key:
        raise ValueError("YouTube Data API key is not configured")
    response = fetch_json("https://www.googleapis.com/youtube/v3/search", {
        "key": key, "part": "snippet", "type": "video", "q": query,
        "maxResults": 10, "videoEmbeddable": "true", "videoSyndicated": "true",
    }, timeout=timeout)
    if not isinstance(response, dict) or not isinstance(response.get("items"), list):
        raise ValueError("invalid YouTube response")
    hits = []
    for row in response["items"]:
        if not isinstance(row, dict):
            continue
        identity, snippet = row.get("id"), row.get("snippet")
        if not isinstance(identity, dict) or not isinstance(snippet, dict):
            continue
        vid, title = identity.get("videoId"), snippet.get("title")
        if isinstance(vid, str) and re.fullmatch(r"[A-Za-z0-9_-]{11}", vid) and isinstance(title, str) and title.strip():
            hits.append({"provider": "YouTube", "title": unescape(title), "url": "https://www.youtube.com/watch?" + urlencode({"v": vid})})
    return hits


def rutube(query, timeout=15):
    response = fetch_json("https://rutube.ru/api/search/video/", {"query": query, "format": "json", "page": 1},
                          timeout=timeout)
    if not isinstance(response, dict) or not isinstance(response.get("results"), list):
        raise ValueError("invalid RUTUBE response")
    hits = []
    for row in response["results"]:
        if not isinstance(row, dict):
            continue
        vid, title = row.get("id"), row.get("title")
        if isinstance(vid, str) and re.fullmatch(r"[0-9a-f]{32}", vid) and isinstance(title, str) and title.strip():
            hits.append({"provider": "RUTUBE", "title": title, "url": f"https://rutube.ru/video/{vid}/"})
    # Keep provider ranking among equally good matches. Whole tokens distinguish
    # numbered releases such as II and III without assuming a specific artist.
    numerals = {"i": "1", "ii": "2", "iii": "3", "iv": "4", "v": "5"}

    def tokens(value):
        return {numerals.get(word, word) for word in re.findall(r"\w+", value.casefold())}

    words = tokens(query)
    hits.sort(key=lambda hit: (len(words - tokens(hit["title"])), len(tokens(hit["title"]) - words)))
    return hits[:10]


def search(query, provider="auto", key=None):
    query = query.strip()
    if not 2 <= len(query) <= 160 or provider not in ("auto", "youtube", "rutube"):
        raise ValueError("invalid search query or provider")
    if provider == "rutube":
        return rutube(query)
    if provider == "youtube":
        return youtube(query, key)
    if key:
        try:
            hits = youtube(query, key)
        except (ValueError, HTTPException, OSError):
            hits = []
        if hits:
            return hits
    return rutube(query)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(
        description="Поиск страниц видео. В режиме auto сначала используется YouTube "
                    "при наличии YOUTUBE_API_KEY, затем RUTUBE."
    )
    parser.add_argument("query")
    parser.add_argument("--provider", choices=("auto", "youtube", "rutube"), default="auto")
    args = parser.parse_args()
    try:
        print(json.dumps(search(args.query, args.provider, os.environ.get("YOUTUBE_API_KEY")), ensure_ascii=False))
    except ValueError as exc:
        sys.exit(str(exc))
    except (OSError, HTTPException):
        sys.exit("Не удалось получить ответ видеокаталога")
