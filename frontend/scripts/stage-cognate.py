"""Build the pinned Cognate→C front end and WASI BlocksRuntime. Stage Clang separately."""
import argparse
import hashlib
import importlib.util
import json
import os
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path

FRONTEND = Path(__file__).resolve().parents[1]
PORT = FRONTEND / "wasm/cognate"
REV = "7582199a03830dceb803c294686e09e3746cf814"
SOURCES = {
    "cognate": (f"https://codeload.github.com/cognate-lang/cognate/tar.gz/{REV}",
                "e561d246bd3ca8425bc7e3a16a335dd44223ee4446b7561fd74751899ae00868"),
    "blocks": ("https://deb.debian.org/debian/pool/main/libb/libblocksruntime/libblocksruntime_0.4.1.orig.tar.gz",
               "7807e18d7d6cabd90f77c8b8a8ebd472516fa4ed6a02df82e0c33b1c5e112abc"),
}


def unpack(name, root, cache):
    url, digest = SOURCES[name]
    path = cache / (name + ".tgz")
    def valid(p):
        return p.is_file() and hashlib.sha256(p.read_bytes()).hexdigest() == digest
    if not valid(path):
        with tempfile.TemporaryDirectory(dir=cache) as tmp:
            incoming = Path(tmp) / "archive"
            subprocess.run(["curl", "-fsSL", "--proto", "=https", "--proto-redir", "=https",
                            "--max-time", "180", "-o", incoming, url], check=True)
            if not valid(incoming):
                raise RuntimeError(f"{name} checksum mismatch")
            incoming.replace(path)
    with tarfile.open(path) as archive:
        archive.extractall(root, filter="data")


def stage(destination=None):
    destination = Path(destination or FRONTEND / "public/wasm/assets/cognate").resolve()
    spec = importlib.util.spec_from_file_location("stage_native", FRONTEND / "scripts/stage-native.py")
    native = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(native)
    sdk = native.sdk()
    if (sdk / "VERSION").read_text().splitlines()[0] != "34.0":
        raise RuntimeError("Cognate requires WASI SDK 34.0")
    clang = sdk / "bin/clang"
    cache = Path(os.getenv("ATO_COGNATE_SOURCE_CACHE", FRONTEND / ".next/cache/ato-cognate"))
    cache.mkdir(parents=True, exist_ok=True)
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination) as tmp:
        root = Path(tmp)
        for name in SOURCES:
            unpack(name, root, cache)
        src = root / ("cognate-" + REV) / "src"
        blocks = root / "libblocksruntime-0.4.1"
        def build(args, cwd=src):
            subprocess.run(args, cwd=cwd, check=True)
        build(["patch", "-p1", "-i", PORT / "wasi.patch"])
        build(["flex", "-o", "lexer.c", "lexer.l"])
        build(["bison", "parser.y", "--defines=parser.h", "-o", "parser.c"])
        (src / "runtime.h").write_text("static const char src_runtime_c[] = " +
            json.dumps((src / "runtime.c").read_text()) + ";\n" +
            "static const unsigned src_runtime_c_len = sizeof(src_runtime_c)-1;")
        build([clang, "-Os", "-s", "-D_GNU_SOURCE", "lexer.c", "parser.c", "cognac.c",
               "-Wl,--stack-first,-z,stack-size=2097152,--max-memory=134217728", "-o", root / "cognac.wasm"])
        (blocks / "config.h").touch()
        for unit in ("runtime", "data"):
            build([clang, "-Os", "-c", unit + ".c", "-o", root / (unit + ".o")], cwd=blocks)
        shutil.copyfile(blocks / "Block.h", root / "Block.h")
        (root / "LICENSES.txt").write_text((src.parent / "LICENSE").read_text() + "\n" +
            (blocks / "runtime.c").read_text().split("*/", 1)[0] + "*/\n" +
            "Flex-generated scanner uses Flex BSD license; Bison parser skeleton has the Bison exception.\n" +
            (PORT / "toolchain-notices.txt").read_text())
        for asset in ("cognac.wasm", "Block.h", "runtime.o", "data.o", "LICENSES.txt"):
            (root / asset).replace(destination / asset)
    return {"cognate": {"worker": "cognate-wasi", "options": False}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", nargs="?")
    stage(parser.parse_args().destination)
