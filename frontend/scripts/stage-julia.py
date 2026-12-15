#!/usr/bin/env python3
"""Stage a verified Whisk Julia build for a private standalone Worker test only."""
import argparse
from base64 import b64encode
import gzip
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile


FRONTEND = Path(__file__).resolve().parents[1]
PORT = FRONTEND / "wasm" / "julia"
PROFILE = "julia-1.12.7-4dcbe8fe"
PART_SIZE = 8 * 1024 * 1024


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def stage_probe(build, destination):
    build, destination = build.resolve(), destination.resolve()
    if destination.is_relative_to(FRONTEND.parent) or destination.exists():
        raise ValueError("Destination must be new and outside the ATO checkout (local only)")
    lock = json.loads((PORT / "lean-assets.json").read_text())
    for name in ("kernel.wasm", "kernel.tar", "whisk.mjs"):
        if digest(build / name) != lock[name]:
            raise ValueError(f"Pinned lean Julia asset mismatch: {name}")
    with tempfile.TemporaryDirectory(prefix=".stage-julia-", dir=destination.parent) as temp:
        bundle = Path(temp) / "bundle"
        bundle.mkdir()
        for name in ("kernel.wasm", "kernel.tar", "whisk.mjs"):
            shutil.copyfile(build / name, bundle / name)
        shutil.copyfile(PORT / "lean-assets.json", bundle / "assets.json")
        shutil.copyfile(PORT / "julia-worker.mjs", bundle / "julia-worker.mjs")
        shutil.copyfile(PORT / "LEAN.md", bundle / "LOCAL-ONLY.md")
        subprocess.run([
            "node", "--input-type=module", "-e",
            "import {readFileSync, writeFileSync} from 'node:fs';"
            "const [module,dir] = process.argv.slice(1);"
            "const {probeLoader} = await import(module);"
            "writeFileSync(dir+'/julia-locked-loader.mjs', probeLoader(readFileSync(dir+'/whisk.mjs','utf8')));",
            (PORT / "modern-host.mjs").as_uri(), str(bundle),
        ], check=True)
        if destination.exists():
            raise ValueError("Destination appeared during staging")
        bundle.rename(destination)
    return destination


def encode_parts(bundle, source, kind):
    parts = []
    with source.open("rb") as stream:
        while raw := stream.read(PART_SIZE):
            name = f"{kind}-{len(parts):02}.mjs"
            compressed = gzip.compress(raw, compresslevel=6, mtime=0)
            with (bundle / name).open("wb") as part:
                part.write(b"let payload = '")
                part.write(b64encode(compressed))
                part.write(b"';\nexport function take() { const data = payload; payload = null; return data; }\n")
            parts.append(name)
    return parts


def stage(destination):
    """Product-profile hook; invoked only by opt-in orchestration (not wired here)."""
    if os.getenv("ATO_WASM_EXPERIMENTAL") != "1":
        raise ValueError("Julia is private/local only; opt in with ATO_WASM_EXPERIMENTAL=1")
    offline = os.getenv("ATO_JULIA_BUILD")
    if not offline:
        raise ValueError("Set ATO_JULIA_BUILD to the verified offline lean build directory")
    source = Path(offline).resolve()
    if source.is_relative_to(FRONTEND.parent):
        raise ValueError("Keep the binary input outside the ATO checkout")
    lock = json.loads((PORT / "lean-assets.json").read_text())
    for name in ("kernel.wasm", "kernel.tar", "whisk.mjs"):
        if digest(source / name) != lock[name]:
            raise ValueError(f"Pinned lean Julia asset mismatch: {name}")
    root = Path(destination).resolve()
    root.mkdir(parents=True, exist_ok=True)
    if any(root.iterdir()):
        raise ValueError("Stage Julia into an empty profile directory")
    leaf = root / PROFILE
    with tempfile.TemporaryDirectory(prefix=".stage-julia-", dir=root) as temp:
        bundle = Path(temp) / "bundle"
        bundle.mkdir()
        wasm = encode_parts(bundle, source / "kernel.wasm", "wasm")
        tar = encode_parts(bundle, source / "kernel.tar", "vfs")
        (bundle / "payload.mjs").write_text("".join(
            f"export const {kind}Parts = [\n" + "".join(
                f"  () => import('./{name}'),\n" for name in names) + "];\n"
            for kind, names in (("wasm", wasm), ("vfs", tar))))
        (bundle / "canary.txt").write_text("ATO Julia connect-src canary\n")
        shutil.copyfile(PORT / "product-run.mjs", bundle / "run.mjs")
        subprocess.run([
            "node", "--input-type=module", "-e",
            "import {readFileSync, writeFileSync} from 'node:fs';"
            "const [module,source,target] = process.argv.slice(1);"
            "const {probeLoader} = await import(module);"
            "writeFileSync(target, probeLoader(readFileSync(source,'utf8')));",
            (PORT / "modern-host.mjs").as_uri(), str(source / "whisk.mjs"), str(bundle / "whisk.mjs"),
        ], check=True)
        bundle.rename(leaf)
    return {"julia": {"worker": "julia", "options": False, "requiresIsolation": False}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--local-only", action="store_true", required=True,
                        help="required acknowledgment; no registry/public/export integration")
    parser.add_argument("build", type=Path, help="directory of verified lean Whisk build artifacts")
    parser.add_argument("destination", type=Path, help="new directory outside the ATO checkout")
    args = parser.parse_args()
    print(stage_probe(args.build, args.destination))
