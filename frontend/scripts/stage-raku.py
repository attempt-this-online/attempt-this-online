"""Stage the audited Rakudo 2026.11 build for local experiments only (no downloads)."""
import argparse
import hashlib
import json
import os
import re
import shutil
import tarfile
import tempfile
from pathlib import Path


FRONTEND = Path(__file__).resolve().parents[1]
PORT = FRONTEND / "wasm/raku-modern"
ARCHIVES = {
    "MoarVM-2026.11.tar.gz": "75d3ebf889351294fab7222ad4eb966c74cefbef4cbe0073e397083394a663d4",
    "nqp-2026.11.tar.gz": "a40d60b0062925e6e09d4fed219dafb2b9d23df22052a445a61790aa0bdbaad5",
    "rakudo-2026.11.tar.gz": "02f71c340e943163de524ed4ea3c872143ca03a907a11326d54f2d150789ab43",
}
NOTICE_MEMBERS = {
    "MoarVM-2026.11.tar.gz": (
        "LICENSE", "Artistic2.txt", "3rdparty/cmp/LICENSE", "3rdparty/libuv/LICENSE",
        "3rdparty/libuv/LICENSE-extra", "3rdparty/libtommath/LICENSE", "3rdparty/dyncall/LICENSE",
        "3rdparty/rapidhash/LICENSE", "3rdparty/zmij/LICENSE", "3rdparty/freebsd/memmem.c",
        "3rdparty/sha1/sha1.c",
    ),
    "nqp-2026.11.tar.gz": ("LICENSE", "3rdparty/nqp-configure/LICENSE"),
    "rakudo-2026.11.tar.gz": ("LICENSE", "3rdparty/nqp-configure/LICENSE"),
}
# Debian packages for the tested build. These notices do not attest corresponding toolchain sources.
TOOLCHAIN_NOTICES = {
    "debian-emscripten.txt": Path("/usr/share/doc/emscripten/copyright"),
    "musl.txt": Path("/usr/share/emscripten/system/lib/libc/musl/COPYRIGHT"),
    "debian-clang-19.txt": Path("/usr/share/doc/clang-19/copyright"),
    "debian-lld-19.txt": Path("/usr/share/doc/lld-19/copyright"),
    "debian-binaryen.txt": Path("/usr/share/doc/binaryen/copyright"),
}
EXPERIMENTAL = {"raku": {"worker": "raku", "options": True}}
MAX_MEMBER_BYTES = 26 * 1024 * 1024  # CORE.c setting is the largest pinned input.


def checked_copy(source, destination, expected):
    destination.parent.mkdir(exist_ok=True, parents=True)
    digest = hashlib.sha256()
    count = 0
    with source.open("rb") as inp, destination.open("xb") as out:
        while chunk := inp.read(1024 * 1024):
            count += len(chunk)
            if count > MAX_MEMBER_BYTES:
                raise ValueError(f"Oversize Raku stage member: {source}")
            digest.update(chunk)
            out.write(chunk)
    actual = digest.hexdigest()
    if actual != expected:
        raise ValueError(f"Checksum mismatch: {source} (got {actual})")


def runtime_pins():
    evidence = PORT / "rakudo-evidence"
    names = (evidence / "members.txt").read_text().splitlines()
    locked = {}
    for row in (evidence / "sha256.txt").read_text().splitlines():
        digest, name = row.split("  ", 1)
        if name in locked or not re.fullmatch(r"[a-f0-9]{64}", digest):
            raise ValueError("Invalid audited Rakudo checksum lock")
        locked[name] = digest
    expected = {"moar.js", "moar.wasm", "members.txt"} | {f"runtime/{name}" for name in names}
    if len(names) != 29 or len(expected) != 32 or set(locked) != expected | {"worker.js"}:
        raise ValueError("Audited Rakudo member list differs from the lock")
    for name in names:
        if not re.fullmatch(r"(?:nqp/lib|rakudo/runtime(?:/(?:Perl6(?:/BOOTSTRAP)?|Raku))?)/[A-Za-z0-9.]+\.moarvm", name):
            raise ValueError(f"Invalid audited Rakudo bytecode path: {name}")
    return {name: locked[name] for name in sorted(expected)}


def extract_notices(archive, directory):
    prefix = archive.name.removesuffix(".tar.gz")
    with tarfile.open(archive, "r:gz") as tar:
        for name in NOTICE_MEMBERS[archive.name]:
            item = tar.getmember(f"{prefix}/{name}")
            if not item.isfile():
                raise ValueError(f"Expected a regular notice member: {item.name}")
            with tar.extractfile(item) as inp, (directory / (prefix + "--" + name.replace("/", "--"))).open("xb") as out:
                shutil.copyfileobj(inp, out)


def stage(destination, *, built=None, sources=None):
    if os.environ.get("ATO_WASM_EXPERIMENTAL") != "1":
        raise ValueError("Raku is a local-only experimental profile (ATO_WASM_EXPERIMENTAL=1)")
    built = built or os.environ.get("ATO_RAKU_BUILT")
    sources = sources or os.environ.get("ATO_RAKU_SOURCES")
    if not built or not sources:
        raise ValueError("Offline Raku staging needs ATO_RAKU_BUILT and ATO_RAKU_SOURCES (audited build and source directories)")
    destination = Path(destination).absolute()
    if destination.is_symlink() or (destination.exists() and
                                    (not destination.is_dir() or any(destination.iterdir()))):
        raise FileExistsError(f"Raku stage destination must be new or empty: {destination}")
    built, sources = Path(built), Path(sources)
    pins = runtime_pins()
    with tempfile.TemporaryDirectory(prefix=".raku-stage-", dir=destination.parent) as temp:
        stage_root = Path(temp) / "raku"
        stage_root.mkdir()
        for name, digest in pins.items():
            checked_copy(built / name, stage_root / name, digest)
        source, notices = stage_root / "source", stage_root / "notices"
        source.mkdir()
        notices.mkdir()
        for name, checksum in ARCHIVES.items():
            checked_copy(sources / name, source / name, checksum)
            extract_notices(source / name, notices)
        for name, notice in TOOLCHAIN_NOTICES.items():
            shutil.copyfile(notice, notices / name)
        for directory in ("gate-evidence", "nqp-evidence", "rakudo-evidence", "product-evidence"):
            (source / directory).mkdir()
            for path in (PORT / directory).iterdir():
                if path.suffix in {".patch", ".sh", ".py", ".mjs", ".js", ".json", ".txt", ".md"}:
                    shutil.copyfile(path, source / directory / path.name)
        shutil.copyfile(PORT / "README.md", source / "README.md")
        shutil.copyfile(Path(__file__), source / "stage-raku.py")
        shutil.copyfile(FRONTEND / "public/wasm/raku.js", source / "raku.js")
        (notices / "EXPERIMENTAL.txt").write_text(
            "Local experimental stage; not cleared for distribution. Upstream archives, port patches,\n"
            "build/fixture scripts and known notices are included. Complete linked Emscripten/sysroot\n"
            "source correspondence and notice inventory still require release audit.\n"
        )
        (stage_root / "sha256.txt").write_text("".join(f"{h}  {n}\n" for n, h in pins.items()))
        stage_root.rename(destination)
    return EXPERIMENTAL


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--built", type=Path)
    parser.add_argument("--sources", type=Path)
    args = parser.parse_args()
    print(json.dumps(stage(args.destination, built=args.built, sources=args.sources)))
