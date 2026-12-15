"""Persist rendered online tracks in the operator's writable music directory."""

from contextlib import ExitStack
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import tempfile
import uuid


INDEX_DIRECTORY = ".cirvo-online-cache"
DEFAULT_BYTES = 1024 * 1024 * 1024
MANAGED_MEDIA = re.compile(
    r"(?:commons/[0-9]{1,16}|archive/[A-Za-z0-9][A-Za-z0-9_.-]{0,79}/[a-f0-9]{64}"
    r"|youtube/[A-Za-z0-9_-]{11}|rutube/[0-9a-f]{32})\.opus"
)


def signature(info):
    return [info.st_size, info.st_mtime_ns]


def owned_file(directory, name):
    info = os.stat(name, dir_fd=directory, follow_symlinks=False)
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_nlink != 1:
        raise ValueError("not a managed file")
    return info


def owned_json(directory, name):
    info = owned_file(directory, name)
    if info.st_size > 4096:
        raise ValueError("oversized cache metadata")
    with os.fdopen(os.open(name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=directory), "rb") as file:
        fields = json.loads(file.read(4097))
    if not isinstance(fields, dict):
        raise ValueError("invalid cache metadata")
    return fields, info


def safe_name(label, default, limit=230):
    cleaned = re.sub(r'[<>:"/\\|?*%#\x00-\x1f]', "_", label).strip(" .")
    return cleaned.encode("utf-8")[:limit].decode("utf-8", errors="ignore").rstrip(" .") or default


def save_json(path, payload, mode=0o644):
    fd, temporary = tempfile.mkstemp(prefix=".cirvo-", suffix=".part", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as file:
            json.dump(payload, file, ensure_ascii=False)
            file.flush()
            os.fsync(file.fileno())
        os.chmod(temporary, mode)
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


class LibraryCache:
    def __init__(self, path, max_bytes=DEFAULT_BYTES):
        if not path.is_dir() or path.is_symlink():
            raise ValueError("the configured music cache directory is unavailable")
        self.root = path.resolve(strict=True)
        self.index = self.root / INDEX_DIRECTORY
        self.index.mkdir(exist_ok=True, mode=0o700)
        if not self.index.is_dir() or self.index.is_symlink():
            raise ValueError("the music cache index is not a regular directory")
        self.max_bytes = max_bytes

    def checked(self, relative):
        parts = Path(relative).parts
        if not parts or Path(relative).is_absolute() or any(part in ("..", ".") for part in parts):
            raise ValueError("invalid music cache path")
        result = self.root
        for component in parts:
            result /= component
            if result.is_symlink():
                raise ValueError("invalid music cache path")
        return result

    def lookup(self, key):
        try:
            entry = self.checked(Path(INDEX_DIRECTORY, key + ".json"))
            with entry.open(encoding="utf-8") as file:
                details = json.loads(file.read(4096))
            track = self.checked(details["path"])
        except (FileNotFoundError, KeyError, ValueError, TypeError):
            return None
        return track if track.suffix == ".opus" and track.is_file() else None

    def used_bytes(self):
        used = 0
        for entry in self.index.glob("*.json"):
            track = self.lookup(entry.stem)
            if track is not None:
                used += track.stat().st_size
        return used

    def remove(self, key, path_hash):
        """Only remove indexed downloads, never an arbitrary path from an API request."""
        if not re.fullmatch(r"[a-zA-Z0-9_.-]{1,160}", key):
            raise ValueError("invalid cache key")
        # Pin every parent for the whole operation, rejecting directory symlinks.
        with ExitStack() as stack:
            def open_dir(name, parent=None):
                fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
                stack.callback(os.close, fd)
                return fd

            root = open_dir(self.root)
            index = open_dir(INDEX_DIRECTORY, root)
            index_name = key + ".json"
            entry, index_info = owned_json(index, index_name)
            path = entry.get("path")
            if not isinstance(path, str) or hashlib.sha256(path.encode()).hexdigest() != path_hash:
                raise ValueError("recording changed")
            parts = path.split("/")
            if len(parts) not in (2, 3) or any(p in ("", ".", "..", INDEX_DIRECTORY) or "\\" in p for p in parts):
                raise ValueError("invalid managed path")
            folder = root
            for name in parts[:-1]:
                folder = open_dir(name, folder)
            audio = parts[-1]
            if not audio.endswith(".opus"):
                raise ValueError("unsupported managed file")
            info = owned_file(folder, audio)
            metadata = audio + ".cirvo.json"
            credit, credit_info = owned_json(folder, metadata)
            media = credit.get("mediaPath")
            if (not isinstance(media, str) or not MANAGED_MEDIA.fullmatch(media)
                    or media[:-5].replace("/", "-") != key):
                raise ValueError("attribution does not match the cache index")
            # Older indexes predate signatures. The original exporter always
            # wrote the track before its metadata and published the index last.
            if ("audio" in entry and entry["audio"] != signature(info)
                    or "metadata" in entry and entry["metadata"] != signature(credit_info)
                    or info.st_mtime_ns > credit_info.st_mtime_ns
                    or credit_info.st_mtime_ns > index_info.st_mtime_ns):
                raise ValueError("recording was modified outside Cirvo")
            # Album art may serve other tracks. Only a separate thumbnail
            # created by this import and still unchanged belongs to this file.
            cover = audio + ".webp"
            remove_cover = False
            if "thumbnail" in entry:
                try:
                    remove_cover = signature(owned_file(folder, cover)) == entry["thumbnail"]
                except (FileNotFoundError, ValueError):
                    pass
            os.unlink(audio, dir_fd=folder)
            os.unlink(metadata, dir_fd=folder)
            if remove_cover:
                os.unlink(cover, dir_fd=folder)
            os.unlink(index_name, dir_fd=index)

    def put(self, key, source, size, provider, track, title, art=None, shared=False, contributor=None):
        existing = self.lookup(key)
        if existing is not None:
            return existing
        if self.used_bytes() + size > self.max_bytes:
            raise ValueError("the music library storage limit has been reached")
        if shutil.disk_usage(self.root).free < size + 128 * 1024 * 1024:
            raise ValueError("the music library disk is low on space")
        artist = safe_name(track.artist, "Unknown artist", 120)
        album = safe_name(track.album, "", 120)
        relative = Path(artist, album)
        directory = self.checked(relative)
        directory.mkdir(parents=True, exist_ok=True)
        stem = safe_name(title, "Track")
        target = self.checked(relative / (stem + ".opus"))
        if target.exists() or target.with_name(target.name + ".cirvo.json").exists():
            stem = safe_name(stem, "Track", 205)
            target = self.checked(relative / (stem + " (" + key[-8:] + ").opus"))
            if target.exists() or target.with_name(target.name + ".cirvo.json").exists():
                raise ValueError("a different recording uses the cache destination")
        index_file = self.checked(Path(INDEX_DIRECTORY, key + ".json"))
        attribution = self.checked(target.relative_to(self.root).as_posix() + ".cirvo.json")
        descriptor, temporary = tempfile.mkstemp(prefix=".cirvo-", suffix=".part", dir=directory)
        try:
            with os.fdopen(descriptor, "wb") as file, source.open("rb") as audio:
                shutil.copyfileobj(audio, file, length=64 * 1024)
                file.flush()
                os.fsync(file.fileno())
            os.chmod(temporary, 0o644)
            entry = {"path": target.relative_to(self.root).as_posix(), "audio": signature(os.stat(temporary)),
                     "addedAt": datetime.now(timezone.utc).isoformat(timespec="seconds")}
            if contributor:
                # Only a music alias from the SFU, never an account ID or name.
                entry["contributor"] = str(uuid.UUID(contributor))
            if art:
                cover = directory / "cover.webp" if shared and album else target.with_name(target.name + ".webp")
                with tempfile.NamedTemporaryFile(dir=directory, suffix=".part") as image:
                    image.write(art)
                    image.flush()
                    os.chmod(image.name, 0o644)
                    try:
                        os.link(image.name, cover)
                        if cover.name != "cover.webp":
                            entry["thumbnail"] = signature(cover.stat())
                    except FileExistsError:
                        pass
            artist_label = track.artist.encode("utf-8")[:240].decode("utf-8", errors="ignore")
            save_json(attribution, {"title": title, "artist": artist_label, "durationMs": track.duration_ms, "mediaPath": f"{provider}/{track.id}.opus",
                                    "sourcePage": track.page, "license": track.license})
            entry["metadata"] = signature(attribution.stat())
            save_json(index_file, entry, mode=0o600)
            os.link(temporary, target)
            return target
        finally:
            Path(temporary).unlink(missing_ok=True)
