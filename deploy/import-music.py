#!/usr/bin/env python3
"""Prepare and import audio into a RuCord Ogg Opus library."""

import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

import music_providers
from music_audio import convert, file_signature, metadata


MANIFEST = ".rucord-music.json"
FORMATS = {".mp3", ".flac", ".wav", ".m4a", ".aac", ".opus", ".ogg", ".aiff", ".aif"}
LOSSLESS = {".flac", ".wav", ".aiff", ".aif"}


def sources(root):
    for folder, dirs, names in os.walk(root, followlinks=False):
        dirs.sort()
        for name in sorted(names):
            file = Path(folder, name)
            if file.suffix.lower() in FORMATS and not file.is_symlink() and file.is_file():
                yield file


def read_catalog(index):
    if not index.exists():
        return {}
    with index.open(encoding="utf-8") as file:
        return {entry["path"]: entry for entry in json.load(file)["items"]}


def save_catalog(path, entries):
    descriptor, temporary = tempfile.mkstemp(suffix=".json", dir=path.parent)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as file:
            json.dump({"items": sorted(entries.values(), key=lambda entry: entry["path"])},
                      file, indent=2, ensure_ascii=False)
        os.chmod(temporary, 0o644)
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def import_library(source, library, ffmpeg, probe):
    if not source.is_dir():
        raise ValueError("the source directory does not exist")
    if source.is_relative_to(library) or library.is_relative_to(source):
        raise ValueError("choose a separate destination outside the source directory")
    library.mkdir(parents=True, exist_ok=True)
    index = library / MANIFEST
    if index.is_symlink():
        raise ValueError("the library catalog must not be a symbolic link")
    entries = read_catalog(index)
    converted = current = failed = 0
    for track in sources(source):
        name = track.relative_to(source).as_posix()
        # Retain the source extension so e.g. track.mp3 and track.flac stay distinct.
        key = name + ".opus"
        target = library / key
        prior = entries.get(key)
        try:
            if target.is_symlink() or not target.resolve().is_relative_to(library):
                raise ValueError("destination resolves outside the library")
            stat = track.stat()
            signature = [stat.st_size, stat.st_mtime_ns]
            if target.exists():
                if not target.is_file() or prior is None or prior.get("source") != name:
                    raise ValueError("destination exists and was not created by this import")
                if prior.get("signature") == signature:
                    current += 1
                    continue
            title, artist, _ = metadata(probe, track)
            target.parent.mkdir(parents=True, exist_ok=True)
            convert(ffmpeg, track, target)
            entries[key] = {"path": key, "title": title, "artist": artist, "source": name, "signature": signature}
            converted += 1
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            print(f"{name}: {error}", file=sys.stderr)
            failed += 1
    save_catalog(index, entries)
    print(f"Converted {converted}, already current {current}, failed {failed}.")
    return 1 if failed else 0


def import_in_place(library, ffmpeg, probe):
    if not library.is_dir():
        raise ValueError("the media library directory does not exist")
    index = library / MANIFEST
    if index.is_symlink():
        raise ValueError("the library catalog must not be a symbolic link")
    entries = read_catalog(index)
    originals = {}
    existing = {}
    for path in sources(library):
        suffix = path.suffix.lower()
        stem = path.stem
        # Older batch imports generated NAME.mp3.opus. They already cover
        # the same original when it is present in the mounted collection.
        if suffix == ".opus" and Path(stem).suffix.lower() in FORMATS - {".opus", ".ogg"}:
            stem = Path(stem).stem
        # A manually prepared file may have "Artist - Title" even when
        # the source in the same artist/album folders is just "Title".
        artist, separator, title = stem.partition(" - ")
        folders = path.parent.relative_to(library).parts[-2:]
        if separator and title and any(artist.casefold() == folder.casefold() for folder in folders):
            stem = title
        group = (path.parent, stem.casefold())
        if suffix in (".opus", ".ogg"):
            existing[group] = path
        elif group not in originals or (originals[group].suffix.lower() not in LOSSLESS and suffix in LOSSLESS):
            originals[group] = path

    converted = attempted = failed = 0
    catalog_changed = False
    stable_before = time.time_ns() - 10_000_000_000
    for group, track in originals.items():
        if attempted >= 4:
            break
        output = existing.get(group, track.with_suffix(".opus"))
        name, key = track.relative_to(library).as_posix(), output.relative_to(library).as_posix()
        prior = entries.get(key)
        signature = None
        try:
            if output.is_symlink() or not output.resolve().is_relative_to(library):
                continue
            signature = file_signature(track)
            if signature[0] == 0 or signature[1] > stable_before:
                continue
            if prior and prior.get("failedSignature") == signature and prior.get("retryAfter", 0) > time.time():
                continue
            old_output = None
            if group in existing:
                if prior is None or prior.get("source") != name or prior.get("signature") == signature:
                    continue
                old_output = file_signature(output)
                if prior.get("outputSignature") != old_output:
                    continue

            attempted += 1
            title, artist, duration = metadata(probe, track)
            if duration is None or not 0 < float(duration) <= 1500:
                raise ValueError("unsupported duration, use recordings up to 25 minutes")
            convert(ffmpeg, track, output, source_signature=signature, output_signature=old_output)
            entries[key] = {"path": key, "title": title, "artist": artist, "source": name,
                            "signature": signature, "outputSignature": file_signature(output)}
            catalog_changed = True
            converted += 1
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            print(f"{name}: {error}", file=sys.stderr)
            failed += 1
            if signature is not None:
                entries[key] = {**(prior or {}), "path": key, "failedSignature": signature,
                                "retryAfter": time.time() + 900}
                catalog_changed = True

    if catalog_changed:
        save_catalog(index, entries)
    if converted or failed:
        print(f"Converted {converted}, failed {failed}.")
    return 1 if failed else 0


def import_track(track_id, library, ffmpeg, probe):
    results = music_providers.tracks("commons", track_id=track_id)
    if not results or results[0].id != track_id:
        raise ValueError("recording is unavailable, has no supported license, or disallows download")
    track = results[0]
    key = f"commons/{track.id}.opus"
    source = f"commons:{track.id}"
    index = library / MANIFEST
    target = library / key
    if index.is_symlink() or target.is_symlink() or target.parent.is_symlink() or not target.resolve().is_relative_to(library):
        raise ValueError("destination resolves outside the library")
    entries = read_catalog(index)
    if target.exists():
        if target.is_file() and key in entries and entries[key].get("source") == source:
            print(f"Already imported: {track.title}")
            return
        raise ValueError("destination exists and was not created by this import")
    target.parent.mkdir(parents=True, exist_ok=True)
    credits = " · ".join(field for field in (track.credit, track.page, track.license, "Encoded to Ogg Opus") if field)
    with tempfile.TemporaryDirectory(prefix="rucord-music-") as workdir:
        incoming = Path(workdir, "recording")
        music_providers.download_commons(track, incoming)
        length = subprocess.run(
            [probe, "-v", "error", "-protocol_whitelist", "file", "-show_entries", "format=duration",
             "-of", "default=noprint_wrappers=1:nokey=1", str(incoming)], check=True,
            capture_output=True, text=True,
        )
        if not 0 < float(length.stdout.strip()) <= 1500:
            raise ValueError("unsupported duration, use recordings up to 25 minutes")
        convert(ffmpeg, incoming, target, {"artist": track.artist, "title": track.title, "comment": credits})
    entries[key] = {"path": key, "title": track.title, "artist": track.artist, "source": source,
                    "sourcePage": track.page, "license": track.license, "credit": track.credit}
    save_catalog(index, entries)
    print(f"Imported: {track.title} · {track.page} · {track.license}")


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", nargs="?", type=Path, help="directory with the original recordings")
    parser.add_argument("library", nargs="?", type=Path, help="separate output directory for the RuCord library")
    parser.add_argument("--provider", choices=("commons", "jamendo"), help="catalog to search or import from")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--search", metavar="NAME", help="find a track or artist in the selected catalog")
    mode.add_argument("--download", metavar="ID", help="import one result by its printed ID")
    parser.add_argument("--into", type=Path, help="RuCord library directory for an online import")
    parser.add_argument("--in-place", type=Path, metavar="LIBRARY", help="prepare newly dropped audio beside its originals")
    args = parser.parse_args()
    if args.in_place:
        if args.source or args.library or args.provider or args.search is not None or args.download or args.into:
            parser.error("--in-place LIBRARY is an independent import mode")
    elif args.provider:
        if args.source or args.library or (args.search is None and not args.download) or bool(args.into) != bool(args.download):
            parser.error("use --provider with --search NAME or with --download ID --into LIBRARY")
        if args.provider == "jamendo" and args.download:
            parser.error("Jamendo search returns official track pages. Import files you download there as a local library")
        if args.search is not None:
            try:
                results = music_providers.tracks(args.provider, search=args.search)
                for track in results:
                    print(f"{track.id}  {track.artist} — {track.title}  ·  {track.license}  ·  {track.page}")
                if not results:
                    print("No downloadable recordings found under a supported license.")
                return 0
            except (OSError, ValueError, KeyError) as error:
                parser.error(str(error))
    elif not args.source or not args.library or args.search is not None or args.download or args.into:
        parser.error("specify SOURCE LIBRARY or select an online provider")

    ffmpeg, probe = shutil.which("ffmpeg"), shutil.which("ffprobe")
    if not ffmpeg or not probe:
        parser.error("FFmpeg and ffprobe are required")
    try:
        if args.in_place:
            return import_in_place(args.in_place.resolve(), ffmpeg, probe)
        if args.provider:
            import_track(args.download, args.into.resolve(), ffmpeg, probe)
            return 0
        return import_library(args.source.resolve(), args.library.resolve(), ffmpeg, probe)
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    sys.exit(main())
