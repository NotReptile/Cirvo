"""Operator-side search and audio download from public, licensed catalogs."""

from dataclasses import dataclass
from html.parser import HTMLParser
import json
import os
import re
import time
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from music_audio import MAX_SOURCE_BYTES


COMMONS_API = "https://commons.wikimedia.org/w/api.php"
JAMENDO_API = "https://api.jamendo.com/v3.0/tracks/"
MAX_JSON_BYTES = 2 * 1024 * 1024
LICENSE_PATH = re.compile(r"/(?:licenses/(?:by|by-sa)|publicdomain/(?:zero|mark))/[0-9.]+/?")
USER_AGENT = "RuCord-MusicImport/1.0 (server operator)"


@dataclass(frozen=True)
class Track:
    id: str
    title: str
    artist: str
    audio: str
    page: str
    license: str
    credit: str = ""
    album: str = ""
    thumbnail: str = ""
    duration_ms: int = 0


class CreditText(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []

    def handle_data(self, data):
        self.parts.append(data)


def plain(text):
    parser = CreditText()
    parser.feed(text)
    return " ".join(" ".join(parser.parts).split())


def allowed_license(url, name=""):
    if not isinstance(url, str):
        return ""
    u = urlsplit(url)
    if u.scheme in ("https", "http") and u.hostname == "creativecommons.org" and LICENSE_PATH.fullmatch(u.path):
        return "https://creativecommons.org" + u.path
    if not url and name.casefold() == "public domain":
        return "Public domain"
    return ""


def allowed_host(url, hosts):
    u = urlsplit(url)
    return u.scheme == "https" and u.hostname and not u.username and not u.password and u.port in (None, 443) and any(
        u.hostname == host or (host.startswith(".") and u.hostname.endswith(host)) for host in hosts
    )


def open_url(url, hosts, timeout=15):
    if not allowed_host(url, hosts):
        raise ValueError("provider returned a URL outside its HTTPS hosts")

    class Redirects(HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, new_url):
            if not allowed_host(new_url, hosts):
                raise ValueError("provider redirect left its HTTPS hosts")
            return super().redirect_request(req, fp, code, msg, headers, new_url)

    req = Request(url, headers={"User-Agent": USER_AGENT})
    return build_opener(Redirects()).open(req, timeout=timeout)


def fetch_json(endpoint, params, timeout=15):
    try:
        with open_url(endpoint + "?" + urlencode(params, doseq=True),
                      (urlsplit(endpoint).hostname,), timeout=timeout) as response:
            data = response.read(MAX_JSON_BYTES + 1)
    except OSError as error:
        # A provider exception may contain a URL with the operator's client ID.
        raise ValueError(f"{urlsplit(endpoint).hostname} request failed ({type(error).__name__})") from None
    if len(data) > MAX_JSON_BYTES:
        raise ValueError("provider returned too much metadata")
    return json.loads(data)


def commons_tracks(search, track_id, timeout=15):
    params = {"action": "query", "format": "json", "formatversion": 2, "prop": "imageinfo",
              "iiprop": "url|mime|size|extmetadata"}
    if track_id:
        params["pageids"] = track_id
    else:
        params.update(generator="search", gsrsearch="filetype:audio " + search, gsrnamespace=6, gsrlimit=20)
    data = fetch_json(COMMONS_API, params, timeout=timeout)
    if data.get("error"):
        raise ValueError("Wikimedia Commons rejected the request")
    pages = sorted(data.get("query", {}).get("pages", []), key=lambda page: page.get("index", 0))
    for page in pages:
        if page.get("ns") != 6 or not page.get("imageinfo"):
            continue
        info = page["imageinfo"][0]
        if (not info["mime"].startswith("audio/") and info["mime"] != "application/ogg") or (
            info["mime"] in ("audio/midi", "audio/x-midi") or info.get("size", 0) > MAX_SOURCE_BYTES
        ):
            continue
        fields = info.get("extmetadata", {})

        def field(name):
            return fields.get(name, {}).get("value", "")

        license = allowed_license(field("LicenseUrl"), field("LicenseShortName"))
        audio = info.get("url", "")
        if not license or not allowed_host(audio, ("upload.wikimedia.org",)):
            continue
        title = plain(field("ObjectName")) or page["title"].removeprefix("File:").rsplit(".", 1)[0]
        yield Track(str(page["pageid"]), title, plain(field("Artist")), audio, info["descriptionurl"],
                    license, plain(field("Attribution")) or plain(field("Credit")))


def jamendo_tracks(search):
    client_id = os.environ.get("JAMENDO_CLIENT_ID", "").strip()
    if not client_id:
        raise ValueError("set JAMENDO_CLIENT_ID to the client ID from your Jamendo developer account")
    params = {"client_id": client_id, "format": "json", "limit": 20, "type": "single albumtrack",
              "audiodlformat": "mp32", "ccnc": "false", "ccnd": "false"}
    params["search"] = search
    data = fetch_json(JAMENDO_API, params)
    if data.get("headers", {}).get("status") != "success":
        raise ValueError("Jamendo rejected the request. Check the client ID and application access")
    for item in data.get("results", []):
        license = allowed_license(item.get("license_ccurl", ""))
        audio = item.get("audiodownload", "")
        if item.get("audiodownload_allowed") is not True or not license or not allowed_host(audio, (".jamendo.com",)):
            continue
        yield Track(str(item["id"]), plain(item["name"]), plain(item["artist_name"]), "",
                    "https://www.jamendo.com/track/" + str(item["id"]), license)


def tracks(provider, search=None, track_id=None, timeout=15):
    if track_id and (not track_id.isascii() or not track_id.isdecimal() or len(track_id) > 16):
        raise ValueError("track ID must be the numeric ID shown in results")
    if search is not None and (not search.strip() or len(search) > 160):
        raise ValueError("enter a track or artist name up to 160 characters")
    if provider == "commons":
        result = commons_tracks(search, track_id, timeout=timeout)
    elif provider == "jamendo" and search is not None:
        result = jamendo_tracks(search)
    else:
        raise ValueError("use Jamendo search results to open the official track page")
    return [track for track in result if track.title and track.id.isascii() and track.id.isdecimal()]


def download_commons(track, target):
    download_audio(track, target, ("upload.wikimedia.org",))


def download_audio(track, target, hosts):
    deadline = time.monotonic() + 180
    try:
        with open_url(track.audio, hosts) as response, target.open("wb") as file:
            media_type = response.headers.get_content_type()
            if not (media_type.startswith("audio/") or media_type in ("application/ogg", "application/octet-stream")):
                raise ValueError("provider did not return an audio file")
            if response.length is not None and response.length > MAX_SOURCE_BYTES:
                raise ValueError("recording exceeds the 1 GiB import limit")
            remaining = MAX_SOURCE_BYTES
            while chunk := response.read1(min(64 * 1024, remaining + 1)):
                if time.monotonic() >= deadline:
                    raise ValueError("audio transfer timed out")
                remaining -= len(chunk)
                if remaining < 0:
                    raise ValueError("recording exceeds the 1 GiB import limit")
                file.write(chunk)
    except OSError as error:
        raise ValueError(f"audio transfer failed ({type(error).__name__})") from None
