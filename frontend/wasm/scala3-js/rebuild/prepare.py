#!/usr/bin/env python3
"""Reconstruct the exact private Scala.js bootstrap inputs; never fetch or build."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import tempfile
import zipfile

HERE = Path(__file__).resolve().parent
RECIPE = HERE.parent
LOCK = json.loads((RECIPE / "assets.lock.json").read_text())
INPUTS = LOCK["bridge_build_inputs"]
DEPENDENCIES = INPUTS["maven"]  # Insertion order is part of the archive format.
MEMBERS = 1971
MAX_PACK = 64 * 1024 * 1024
MEMBER_PATH = re.compile(r"(?:[A-Za-z0-9_$+.-]+/)*[A-Za-z0-9_$+.-]+\.sjsir\Z")
MANIFEST_SHA = "c80160d58cd1390a6b06aeee32334c97e85f25050f6e877656b5588f0c5ce07a"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def check(path, expected, size=None):
    if size is not None:
        require(path.stat().st_size == size, f"length mismatch: {path.name}")
    with path.open("rb") as f:
        require(hashlib.file_digest(f, "sha256").hexdigest() == expected,
                f"SHA-256 mismatch: {path.name}")


def compact(value):
    return (json.dumps(value, separators=(",", ":")) + "\n").encode("utf-8")


def reconstruct_pack(site):
    archive_checks, records, seen = {}, [], set()
    bundle = site / "linker-ir.pack"
    with bundle.open("xb") as out:
        for name, pin in DEPENDENCIES.items():
            jar = site / "deps" / name
            begin = out.tell()
            with zipfile.ZipFile(jar) as archive:
                entries = [e for e in archive.infolist() if e.filename.endswith(".sjsir")]
                for entry in entries:
                    path, size = entry.filename, entry.file_size
                    require(MEMBER_PATH.fullmatch(path) and not {".", ".."}.intersection(path.split("/"))
                            and path not in seen, f"invalid or duplicate member: {path}")
                    offset = out.tell()
                    require(1 <= size <= 2 * 1024 * 1024 and offset + size <= MAX_PACK
                            and len(records) < MEMBERS, f"invalid member bounds: {path}")
                    data = archive.read(entry)  # zipfile verifies the archive CRC.
                    require(len(data) == size, f"truncated member: {path}")
                    out.write(data)
                    records.append(dict(archive=name, path=path, offset=offset, bytes=size, sha256=digest(data)))
                    seen.add(path)
            # Independently unpack the same selected members in ZIP order with Info-ZIP.
            # Use a file instead of a pipe; the input is already capped and hash-pinned.
            out.flush()
            with tempfile.TemporaryFile() as extracted:
                subprocess.run(["unzip", "-p", str(jar), "*.sjsir"], stdout=extracted,
                               check=True, timeout=30)
                require(extracted.tell() == out.tell() - begin, f"Info-ZIP length mismatch: {name}")
                extracted.seek(0)
                with bundle.open("rb") as expected:
                    expected.seek(begin)
                    while block := extracted.read(1024 * 1024):
                        require(expected.read(len(block)) == block, f"Info-ZIP byte mismatch: {name}")
            archive_checks[name] = dict(sha256=pin["sha256"], items=len(entries),
                                        independent="InfoZIP unzip compared byte for byte with Python ZIP/CRC read")
    require(len(records) == MEMBERS, "wrong linker IR member count")
    check(bundle, INPUTS["linker_ir_sha256"])
    index = dict(bundle_sha256=INPUTS["linker_ir_sha256"], bundle_bytes=bundle.stat().st_size,
                 max_total=MAX_PACK, members=records, archive_checks=archive_checks)
    manifest = site / "linker-ir.json"
    manifest.write_bytes(compact(index))
    check(manifest, INPUTS["linker_ir_manifest_sha256"])


def stage(cache, site):
    archive = cache / "scala-wasm-0.1.2.tgz"
    check(archive, LOCK["npm_sha256"], 56672709)
    check(HERE / "build-manifest.json", MANIFEST_SHA)
    for name, expected in LOCK["bridge_sources"].items():
        check(RECIPE / name, expected)
        shutil.copyfile(RECIPE / name, site / name)
    deps = site / "deps"
    deps.mkdir()
    for name, pin in DEPENDENCIES.items():
        check(cache / name, pin["sha256"], pin["bytes"])
        shutil.copyfile(cache / name, deps / name)
        check(deps / name, pin["sha256"], pin["bytes"])
    reconstruct_pack(site)
    dist = site / "dist/toolchain"
    with tarfile.open(archive, "r:gz") as tar:
        expected = {"package/dist/toolchain/" + name for name in LOCK["engine_assets"]}
        found = set()
        for entry in tar:
            if entry.name not in expected:
                continue
            require(entry.name not in found and entry.isfile() and 0 < entry.size <= MAX_PACK,
                    f"invalid npm member: {entry.name}")
            found.add(entry.name)
            name = entry.name.removeprefix("package/dist/toolchain/")
            output = dist / name
            output.parent.mkdir(parents=True, exist_ok=True)
            with tar.extractfile(entry) as inp, output.open("xb") as out:
                shutil.copyfileobj(inp, out, length=1024 * 1024)
            check(output, LOCK["engine_assets"][name], entry.size)
        require(found == expected, "missing npm engine assets")
    shutil.copyfile(HERE / "build-manifest.json", site / "build-manifest.json")
    (site / "index.html").write_bytes(b"<!doctype html><meta charset=utf-8><title>ScalaJS byte transport private</title>\n")


def verify(outputs):
    for name, expected in LOCK["bridge_assets"].items():
        check(outputs / name, expected)
    print("Verified bridge.mjs and helper-ir.json against the parent asset lock")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest="mode", required=True)
    prepare = modes.add_parser("prepare")
    prepare.add_argument("cache", type=Path)
    prepare.add_argument("new_site", type=Path)
    verification = modes.add_parser("verify")
    verification.add_argument("outputs", type=Path)
    args = parser.parse_args()
    if args.mode == "verify":
        verify(args.outputs)
        return
    cache, dest = args.cache.resolve(), args.new_site.absolute()
    # Scratch only; even the privately staged input tree is not a distributable profile.
    require(not dest.exists() and not dest.is_symlink() and dest.parent.is_dir(),
            "new_site must not exist and must have an existing parent")
    require(RECIPE.parents[2] not in dest.resolve().parents,
            "new_site must be outside the checkout")
    with tempfile.TemporaryDirectory(prefix=".scala-rebuild-", dir=dest.parent) as temp:
        site = Path(temp) / "site"
        site.mkdir()
        stage(cache, site)
        site.rename(dest)
    print(f"Verified and prepared private Scala.js bootstrap site: {dest}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, tarfile.TarError, zipfile.BadZipFile, subprocess.SubprocessError) as err:
        raise SystemExit(str(err)) from None
