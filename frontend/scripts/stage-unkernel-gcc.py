"""Stage the offline, private-only GNU Bookworm browser profile (no provisioning)."""

import argparse
import hashlib
import json
import os
import re
import stat
import tarfile
import tempfile
from pathlib import Path


FRONTEND = Path(__file__).resolve().parents[1]
RECIPE = FRONTEND / "wasm/unkernel-gcc"
IDS = ("gdc", "gnat", "go_gcc")
CHUNK = 1024 * 1024
SDK_MEMBERS = ("dist/web.mjs", "dist/_chunks/core.mjs", "dist/unkernel.wasm",
               "LICENSE", "LICENSE-MIT", "THIRD-PARTY.md")
IMAGE_LAYOUT = {"distro": ("debian.erofs", ".erofs", 77791232),
                "root": ("bookworm-gnu-union-1280m.ext4", ".ext4", 1342177280)}


def open_regular(path):
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    stream = os.fdopen(fd, "rb")
    if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
        stream.close()
        raise ValueError(f"Not a plain input file: {path.name}")
    return stream


def checked_copy(source, pin, label, output=None, sparse=False):
    remaining = pin["size"]
    if type(remaining) is not int or remaining <= 0 or not re.fullmatch(r"[a-f0-9]{64}", pin["sha256"]):
        raise ValueError(f"Invalid lock record: {label}")
    hashed = hashlib.sha256()
    while remaining:
        chunk = source.read(min(remaining, CHUNK))
        if not chunk:
            raise ValueError(f"Truncated input: {label}")
        remaining -= len(chunk)
        hashed.update(chunk)
        if output is not None:
            if sparse and chunk.count(0) == len(chunk):
                output.seek(len(chunk), os.SEEK_CUR)
            else:
                output.write(chunk)
    if source.read(1) or hashed.hexdigest() != pin["sha256"]:
        raise ValueError(f"Size or SHA-256 mismatch: {label}")
    if sparse:
        output.truncate(pin["size"])


def copy_asset(source_path, target, pin, *, sparse=False):
    with open_regular(source_path) as source, target.open("xb") as output:
        if os.fstat(source.fileno()).st_size != pin["size"]:
            raise ValueError(f"Wrong input length: {source_path.name}")
        checked_copy(source, pin, source_path.name, output, sparse=sparse)


def unpack_sdk(cache, tree, sdk):
    archive = sdk["archive"]
    if (archive["file"] != "unkernel-0.3.0-261211-8c60aa6.tgz"
            or not 1 <= archive["size"] <= 32 * CHUNK or set(sdk["members"]) != set(SDK_MEMBERS)):
        raise ValueError("Invalid SDK lock")
    # Verify a private fixed-length copy before parsing; no time-of-check/source-file swap.
    checked = tree.parent / "verified-sdk.tgz"
    copy_asset(cache / archive["file"], checked, archive)
    wanted = {"package/" + name: name for name in SDK_MEMBERS}
    seen = set()
    with tarfile.open(checked, "r:gz") as tar:
        for entry in tar:
            if entry.name not in wanted:
                continue
            name = wanted[entry.name]
            pin = sdk["members"][name]
            if name in seen or not entry.isfile() or not 1 <= entry.size == pin["size"] <= 16 * CHUNK:
                raise ValueError(f"Unexpected SDK archive member: {name}")
            seen.add(name)
            target = tree / "sdk" / name
            target.parent.mkdir(parents=True, exist_ok=True)
            with tar.extractfile(entry) as source, target.open("xb") as output:
                checked_copy(source, pin, name, output)
    if seen != set(SDK_MEMBERS):
        raise ValueError("SDK member set incomplete")


def stage(destination, cache=None):
    if os.getenv("ATO_PRIVATE_UNKERNEL_GCC") != "1":
        raise ValueError("GNU Unkernel is private-only; explicitly set ATO_PRIVATE_UNKERNEL_GCC=1")
    if cache is None:
        cache = os.getenv("ATO_UNKERNEL_GCC_INPUTS")
    if not cache:
        raise ValueError("Set ATO_UNKERNEL_GCC_INPUTS to a manually supplied offline input directory")
    cache = Path(cache).resolve(strict=True)
    destination = Path(destination).absolute()
    if destination.is_symlink() or (destination.exists() and
                                    (not destination.is_dir() or any(destination.iterdir()))):
        raise ValueError("Destination must be absent or a plain empty directory")
    lock = json.loads((RECIPE / "assets.lock.json").read_text())
    if lock["public_release_ready"] is not False or set(lock["runners"]) != set(IDS) or lock["engine"]["abi"] != 7:
        raise ValueError("Unexpected private GNU lock policy")
    if (set(lock["images"]) != set(IMAGE_LAYOUT) or any(
            tuple(lock["images"][role][key] for key in ("file", "extension", "size")) != geometry
            for role, geometry in IMAGE_LAYOUT.items())):
        raise ValueError("Unexpected private GNU image geometry")
    if hashlib.sha256((FRONTEND.parent / "yargs.c").read_bytes()).hexdigest() != lock["helper_source_sha256"]:
        raise ValueError("The checkout launcher no longer matches the sealed helper provenance")
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".unkernel-gcc-", dir=destination.parent) as tmp:
        tree = Path(tmp) / "assets"
        tree.mkdir()
        (tree / "runners").mkdir()
        for lang in IDS:
            source = FRONTEND.parent / "runners" / lang
            size = source.stat().st_size
            if not 1 <= size <= 4096:
                raise ValueError(f"Invalid runner length: {lang}")
            copy_asset(source, tree / "runners" / lang, {"size": size, "sha256": lock["runners"][lang]})
        unpack_sdk(cache, tree, lock["engine"])
        for role, pin in lock["images"].items():
            name = role + "-" + pin["sha256"] + pin["extension"]
            copy_asset(cache / pin["file"], tree / name, pin, sparse=(role == "root"))
        for name in ("assets.lock.json", "SOURCE-NOTICES.md"):
            (tree / name).write_bytes((RECIPE / name).read_bytes())
        # Only publish the private leaf after all inputs and exact runner bytes verify.
        tree.rename(destination)
    return {lang: {"worker": "unkernel-gcc", "options": True, "requiresIsolation": True}
            for lang in IDS}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination")
    parser.add_argument("--cache", help="overrides ATO_UNKERNEL_GCC_INPUTS")
    args = parser.parse_args()
    try:
        print(json.dumps(stage(args.destination, args.cache)))
    except (OSError, ValueError, tarfile.TarError) as exc:
        parser.exit(1, f"stage-unkernel-gcc: {exc}\n")
