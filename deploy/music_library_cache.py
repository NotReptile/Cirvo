"""Persist rendered online tracks in the operator's writable music directory."""

import json
import os
from pathlib import Path
import re
import shutil
import tempfile


INDEX_DIRECTORY = ".cirvo-online-cache"
DEFAULT_BYTES = 1024 * 1024 * 1024


def safe_name(label, default, limit=230):
    cleaned = re.sub(r'[<>:"/\\|?*%#\x00-\x1f]', "_", label).strip(" .")
    return cleaned.encode("utf-8")[:limit].decode("utf-8", errors="ignore").rstrip(" .") or default


def save_json(path, payload):
    fd, temporary = tempfile.mkstemp(prefix=".cirvo-", suffix=".part", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as file:
            json.dump(payload, file, ensure_ascii=False)
            file.flush()
            os.fsync(file.fileno())
        os.chmod(temporary, 0o644)
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


class LibraryCache:
    def __init__(self, path, max_bytes=DEFAULT_BYTES):
        if not path.is_dir() or path.is_symlink():
            raise ValueError("the configured music cache directory is unavailable")
        self.root = path.resolve(strict=True)
        self.index = self.root / INDEX_DIRECTORY
        self.index.mkdir(exist_ok=True)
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

    def put(self, key, source, size, provider, track, title, art=None, shared=False):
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
        if target.exists():
            stem = safe_name(stem, "Track", 205)
            target = self.checked(relative / (stem + " (" + key[-8:] + ").opus"))
            if target.exists():
                raise ValueError("a different recording uses the cache destination")
        index_file = self.checked(Path(INDEX_DIRECTORY, key + ".json"))
        attribution = target.with_name(target.name + ".cirvo.json")
        descriptor, temporary = tempfile.mkstemp(prefix=".cirvo-", suffix=".part", dir=directory)
        try:
            with os.fdopen(descriptor, "wb") as file, source.open("rb") as audio:
                shutil.copyfileobj(audio, file, length=64 * 1024)
                file.flush()
                os.fsync(file.fileno())
            os.chmod(temporary, 0o644)
            if art:
                cover = directory / "cover.webp" if shared and album else target.with_name(target.name + ".webp")
                with tempfile.NamedTemporaryFile(dir=directory, suffix=".part") as image:
                    image.write(art)
                    image.flush()
                    os.chmod(image.name, 0o644)
                    try:
                        os.link(image.name, cover)
                    except FileExistsError:
                        pass
            save_json(attribution, {"title": title, "durationMs": track.duration_ms, "mediaPath": f"{provider}/{track.id}.opus",
                                    "sourcePage": track.page, "license": track.license})
            save_json(index_file, {"path": target.relative_to(self.root).as_posix()})
            os.link(temporary, target)
            return target
        finally:
            Path(temporary).unlink(missing_ok=True)
