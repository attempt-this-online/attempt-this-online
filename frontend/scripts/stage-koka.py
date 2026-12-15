"""Build and stage the Koka 2.4.2 browser compiler pipeline."""
import argparse
import fcntl
import gzip
import importlib.util
import json
import os
import shutil
import struct
import tempfile
from pathlib import Path


SCRIPTS = Path(__file__).resolve().parent
FRONTEND = SCRIPTS.parent
PORT = FRONTEND / "wasm/koka"
SOURCE = "koka-2.4.2.tar.gz"
ALEX = "alex_3.4.0.1-1+b1_amd64.deb"
NATIVE = "koka-v2.4.2-linux-x64.tar.gz"
CORE_MODULES = ("std_core_types", "std_core_hnd", "std_core")
PINS = {
    NATIVE: (
        f"https://github.com/koka-lang/koka/releases/download/v2.4.2/{NATIVE}",
        "sha256", "7d544c7d7fbd22481949d5644cbe19eb3bae9431b7a8537bea02b0bc55a28322",
    ),
    SOURCE: (
        "https://codeload.github.com/koka-lang/koka/tar.gz/refs/tags/v2.4.2",
        "sha256", "b202e325f2efe802d7c4129534259f77998dc112187c74c83908b6e4723ab4a5",
    ),
    ALEX: (
        f"https://deb.debian.org/debian/pool/main/a/alex/{ALEX}",
        "sha256", "ea50fbc5840d561b5f61b195c971a2ed456fbec98d60695e29af9203359510c7",
    ),
}
FLAGS = ("-O1", "-no-rtsopts", "-with-rtsopts=-M384m",
         "-optl-Wl,--max-memory=536870912", "-optl-Wl,--strip-all")


def load_stage(name):
    spec = importlib.util.spec_from_file_location(f"stage_{name}", SCRIPTS / f"stage-{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def gzip_asset(destination, write):
    with destination.open("wb") as raw:
        with gzip.GzipFile(filename="", fileobj=raw, mode="wb", mtime=0) as out:
            write(out)


def pack(destination, files):
    rows = sorted(files.items())
    index = json.dumps([(name, p.stat().st_size) for name, p in rows], separators=(",", ":")).encode()

    def write(out):
        out.write(struct.pack("<I", len(index)))
        out.write(index)
        for _, path in rows:
            with path.open("rb") as inp:
                shutil.copyfileobj(inp, out)

    gzip_asset(destination, write)


def seed_core(haskell, cache, root, src, env):
    """Use the pinned native release, only at build time, to emit stock C32 core."""
    native = haskell.unpack(cache, NATIVE, root / "native")
    seed = root / "seed"
    seed.mkdir()
    generated = seed / "generated"
    generated.mkdir()
    # Native Koka unconditionally invokes a C driver. Its C/H/Kki output is
    # complete before that invocation. Only bake the three named std modules.
    skip_cc = seed / "clang"
    skip_cc.write_text("#!/bin/sh\nexit 0\n")
    skip_cc.chmod(0o755)
    (seed / "seed.kk").write_text('fun main()print("Hello, World!")\n')
    haskell.run(native / "bin/koka", "--color=none", "--console=raw", "--editor=none",
                "--target=c32", f"--cc={skip_cc}", f"--sharedir={src}",
                f"--libdir={seed / 'empty-lib'}", f"--outputdir={generated}",
                "--builddir=/", "seed.kk", cwd=seed,
                env={"HOME": str(seed), "LC_ALL": "C.UTF-8", "PATH": "/usr/bin:/bin"})
    files = {}
    for module in CORE_MODULES:
        for extension in (".kki", ".h"):
            path = generated / (module + extension)
            if path.stat().st_size == 0:
                raise RuntimeError(f"Empty precompiled Koka file {path.name}")
            files[f"/ATO/koka-build/{path.name}"] = path
        obj = generated / (module + ".o")
        haskell.run(env["CC"], "-O1", "-c", "-I", src / "kklib/include",
                    generated / (module + ".c"), "-o", obj, env=env)
        files[f"/ATO/koka-build/{obj.name}"] = obj
    return files


def stage(destination=None):
    if os.uname().sysname != "Linux" or os.uname().machine != "x86_64":
        raise RuntimeError("The pinned Koka cross-build tools require Linux x86_64")
    destination = Path(destination or FRONTEND / "public/wasm/assets/koka").resolve()
    destination.mkdir(parents=True, exist_ok=True)
    cache = Path(os.environ.get("ATO_HASKELL_CACHE", FRONTEND / ".next/cache/ato-haskell")).resolve()
    cache.mkdir(parents=True, exist_ok=True)
    haskell, clang = load_stage("haskell"), load_stage("clang")
    haskell.SOURCES.update(PINS)
    haskell.FLAGS = FLAGS
    with (cache / "stage.lock").open("a") as lock, tempfile.TemporaryDirectory(dir=destination) as tmp:
        fcntl.flock(lock, fcntl.LOCK_EX)
        ghc, compiler, cabal, env = haskell.toolchain(cache)
        haskell.cabal_ready(cabal, ghc.parent / "meta", env)
        root = Path(tmp)
        built = root / "built"
        built.mkdir()
        output = root / "stage"
        clang.stage(output)
        src = haskell.unpack(cache, SOURCE, root / "koka", strip=True)
        # Upstream mixes LF and CRLF; patch file is LF throughout.
        core = src / "src/Core/Core.hs"
        core.write_bytes(core.read_bytes().replace(b"\r\n", b"\n"))
        patch = PORT / "koka-wasi.patch"
        haskell.run("patch", "--batch", "-p1", "-i", patch, cwd=src)
        alex = root / "alex"
        haskell.run("dpkg-deb", "-x", haskell.fetch(cache, ALEX), alex)
        haskell.run(alex / "usr/bin/alex", "-t", alex / "usr/share/alex", "src/Syntax/Lexer.x", cwd=src)
        (src / "src/Syntax/Lexer.x").unlink()
        core_files = seed_core(haskell, cache, root, src, env)
        plan = haskell.build_cabal("koka", "koka", src, built, ghc, compiler, cabal, env)
        executable = built / "koka.wasm"
        with executable.open("rb") as inp:
            if inp.read(8) != b"\0asm\x01\0\0\0":
                raise RuntimeError("Koka compiler did not produce WASI Wasm")
            inp.seek(0)
            gzip_asset(output / "koka.wasm.gz", lambda out: shutil.copyfileobj(inp, out))
        # Original Koka runtime, with only the unavailable shell/debug hooks replaced.
        runtime = built / "kklib.o"
        haskell.run(env["CC"], "-O1", "-c", "-I", src / "kklib/include",
                    src / "kklib/src/all.c", "-o", runtime, env=env)
        atoms = Path(env["CC"]).parent.parent / "lib/clang/21/include/stdatomic.h"
        entries = {**core_files, "/opt/koka/kklib.o": runtime,
                   "/lib/clang/22/include/stdatomic.h": atoms}
        for subdir in ("lib", "kklib/include"):
            entries.update({"/opt/koka/" + p.relative_to(src).as_posix(): p
                            for p in (src / subdir).rglob("*") if p.is_file()})
        pack(output / "koka.pack.gz", entries)
        notices, sources = output / "notices", output / "source"
        notices.mkdir()
        sources.mkdir()
        haskell.package_notices(cache, plan, notices, sources)
        haskell.runtime_notices(cache, ghc, notices, sources)
        shutil.copyfile(src / "LICENSE", notices / "koka-2.4.2.txt")
        for path in (haskell.fetch(cache, SOURCE), patch, Path(__file__), PORT / "README.md"):
            shutil.copyfile(path, sources / path.name)
        for path in output.iterdir():
            target = destination / path.name
            if path.is_dir():
                target.mkdir(exist_ok=True)
                for item in path.iterdir():
                    item.replace(target / item.name)
            else:
                path.replace(target)
    return {"koka": {"worker": "koka-wasi", "options": True}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", nargs="?", type=Path)
    print(json.dumps(stage(parser.parse_args().destination)))
