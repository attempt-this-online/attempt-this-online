"""Stage the checksum-locked Scala.js candidate into a private, offline export."""
import argparse
import hashlib
import json
import os
import shutil
import tarfile
import tempfile
from pathlib import Path


FRONTEND = Path(__file__).resolve().parents[1]
RECIPE = FRONTEND / "wasm/scala3-js"
ARCHIVE = "scala-wasm-0.1.2.tgz"
MAX_MEMBER = 64 * 1024 * 1024


def check(path, expected):
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != expected:
            raise ValueError(f"SHA256 mismatch: {path.name}")


def extract_member(tar, name, target, expected):
    entry = tar.getmember("package/" + name)
    if not entry.isfile() or not 0 < entry.size <= MAX_MEMBER:
        raise ValueError(f"Unexpected archive entry: {name}")
    target.parent.mkdir(parents=True, exist_ok=True)
    with tar.extractfile(entry) as source, target.open("xb") as output:
        shutil.copyfileobj(source, output)
    check(target, expected)


def stage(destination, cache=None):
    if os.environ.get("ATO_PRIVATE_SCALA3_JS") != "1":
        raise ValueError("Scala.js source clearance pending; set ATO_PRIVATE_SCALA3_JS=1 for private testing only")
    destination = Path(destination).absolute()
    if destination.is_symlink() or (destination.exists() and
                                    (not destination.is_dir() or any(destination.iterdir()))):
        raise ValueError("Scala.js asset destination must be absent or a plain empty directory")
    cache = cache or os.environ.get("ATO_SCALA3_JS_CACHE")
    if not cache:
        raise ValueError("An offline cache or ATO_SCALA3_JS_CACHE is required")
    cache = Path(cache)
    lock = json.loads((RECIPE / "assets.lock.json").read_text())
    archive_path = cache / ARCHIVE
    check(archive_path, lock["npm_sha256"])
    for name, digest in lock["bridge_sources"].items():
        check(RECIPE / name, digest)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".scala3-js-", dir=destination.parent) as tmp:
        tree = Path(tmp) / "assets"
        tree.mkdir()
        with tarfile.open(archive_path, "r:gz") as tar:
            for name, digest in lock["engine_assets"].items():
                extract_member(tar, f"dist/toolchain/{name}", tree / "toolchain" / name, digest)
            for name, digest in lock["notices"].items():
                extract_member(tar, name, tree / name, digest)
        manifest = tree / "toolchain/manifest.json"
        config = json.loads(manifest.read_text())
        # ScalaToolchain.supportsMacros checks compilerIRUrl, derived from this key.
        # Do not ship the optional macro compiler IR or fetch it at runtime.
        del config["compilerIR"]
        manifest.write_text(json.dumps(config, indent=2) + "\n")
        check(manifest, lock["staged_manifest_sha256"])
        for name, digest in lock["bridge_assets"].items():
            target = tree / name
            with (cache / name).open("rb") as inp, target.open("xb") as out:
                if not 0 < os.fstat(inp.fileno()).st_size <= MAX_MEMBER:
                    raise ValueError(f"Invalid bridge asset size: {name}")
                shutil.copyfileobj(inp, out, length=1024 * 1024)
            check(target, digest)
        shutil.copyfile(RECIPE / "assets.lock.json", tree / "assets.lock.json")
        # Replacing an empty directory on the same filesystem is atomic. POSIX
        # rename refuses to replace a symlink or a directory with any entries.
        tree.rename(destination)
    return {"scala3": {"worker": "scala3-js", "options": False}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", help="private output: …/wasm/assets/scala3-js")
    parser.add_argument("--cache", default=os.environ.get("ATO_SCALA3_JS_CACHE"), help="offline input directory")
    args = parser.parse_args()
    if not args.cache:
        parser.error("--cache or ATO_SCALA3_JS_CACHE is required")
    try:
        print(json.dumps(stage(args.destination, args.cache)))
    except (OSError, ValueError, tarfile.TarError, KeyError) as exc:
        parser.exit(1, f"Scala.js: {exc}\n")
