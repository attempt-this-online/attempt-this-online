"""Reconcile the pinned Scala.js distribution and Temurin source/binary offline."""
import argparse
import gzip
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import shutil
import struct
import subprocess
import tarfile
import tempfile
import zipfile

HERE = Path(__file__).resolve().parent
LOCK = json.loads((HERE / "sources.lock.json").read_text())
ASSETS = json.loads((HERE.parent / "assets.lock.json").read_text())
JDK_SOURCE = "OpenJDK21U-jdk-sources_21.0.12.1_1.tar.gz"
JDK_BINARY = "OpenJDK21U-jdk_x64_linux_hotspot_21.0.12.1_1.tar.gz"
DISTRO = "scala-toolchain-wasm-0.3.4.tar.gz"
NPM = "scala-wasm-0.1.2.tgz"
RUNTIME = "runtime/runtime-sjsir.zip"
MAX_MEMBER = 64 * 1024 * 1024


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def member_identity(stream, size):
    return {"bytes": size, "sha256": hashlib.file_digest(stream, "sha256").hexdigest()}


def verify_digest(path, expected):
    require(digest(path) == expected, f"SHA256 mismatch: {path.name}")


def unpack(archive, paths, output):
    """Extract only explicit pinned members, never through tar path resolution."""
    todo = dict(paths)
    with tarfile.open(archive, "r|gz") as tar:
        for member in tar:
            if member.name not in paths:
                continue
            require(member.name in todo and member.isfile(), f"Invalid tar member: {member.name}")
            target, limit = todo.pop(member.name)
            require(0 < member.size <= limit, f"Oversize tar member: {member.name}")
            dest = output / target
            dest.parent.mkdir(parents=True, exist_ok=True)
            with tar.extractfile(member) as src, dest.open("xb") as out:
                shutil.copyfileobj(src, out)
    require(not todo, f"Missing archive members: {sorted(todo)}")


def zip_members(path, stored_without_crc=False):
    """Hash regular members, bypassing only the known npm STORE/zero-CRC rewrap."""
    out = {}
    with zipfile.ZipFile(path) as archive, path.open("rb") as raw:
        for member in archive.infolist():
            if member.is_dir():
                continue
            name = member.filename
            clean = not PurePosixPath(name).is_absolute() and all(
                part not in ("", ".", "..") for part in name.split("/"))
            require(clean and "\\" not in name and name not in out, f"Invalid ZIP name: {name}")
            require(member.file_size <= MAX_MEMBER, f"Oversize ZIP member: {name}")
            if stored_without_crc:
                require(member.compress_type == zipfile.ZIP_STORED and member.CRC == 0 and
                        member.file_size == member.compress_size and member.flag_bits == 0,
                        f"Not the expected STORE ZIP member: {name}")
                raw.seek(member.header_offset)
                head = raw.read(30)
                require(head[:4] == b"PK\x03\x04" and len(head) == 30, f"Bad local ZIP header: {name}")
                flags, compression = struct.unpack_from("<HH", head, 6)
                crc, compressed, length, name_len, extra_len = struct.unpack_from("<IIIHH", head, 14)
                require((flags, compression, crc, compressed, length) == (0, 0, 0, member.file_size, member.file_size)
                        and raw.read(name_len).decode("utf-8") == name, f"Bad local ZIP metadata: {name}")
                raw.seek(extra_len, 1)
                payload = raw.read(length)
                require(len(payload) == length, f"Short ZIP member: {name}")
                out[name] = {"bytes": length, "sha256": hashlib.sha256(payload).hexdigest()}
            else:
                with archive.open(member) as stream:
                    out[name] = member_identity(stream, member.file_size)
    return out


def compare_members(expected, actual, label):
    for key in sorted(expected.keys() | actual.keys()):
        require(expected.get(key) == actual.get(key),
                f"{label}: first difference at {key}: {expected.get(key)} != {actual.get(key)}")
    canonical = json.dumps(expected, sort_keys=True, indent=2) + "\n"
    return {"members": len(expected), "canonical_sha256": hashlib.sha256(canonical.encode()).hexdigest()}


def signed_file(downloads, keyring, home, name, gpgv):
    signature = downloads / (name + ".sig")
    line = (downloads / (name + ".sha256.txt")).read_text().split()
    require(len(line) == 2 and line[1].lstrip("*") == name, f"Unexpected checksum sidecar: {name}")
    verify_digest(downloads / name, line[0])
    check = subprocess.run([gpgv, "--homedir", str(home), "--status-fd", "1", "--keyring", str(keyring),
                            str(signature), str(downloads / name)], capture_output=True, text=True, timeout=60)
    matches = re.findall(r"^\[GNUPG:\] VALIDSIG ([A-F0-9]+)\b", check.stdout, re.M)
    require(check.returncode == 0 and matches == [LOCK["fingerprint"]], f"Invalid signature: {name}\n{check.stderr}")
    return {"sha256": line[0], "fingerprint": matches[0]}


def verify(downloads, keyring, scratch, gpgv, jimage, patch):
    for name, metadata in LOCK["inputs"].items():
        artifact = downloads / name
        require(artifact.stat().st_size == metadata["size"], f"Size mismatch: {name}")
        verify_digest(artifact, metadata["digest"].removeprefix("sha256:"))
    sums = dict((line.split()[1].lstrip("./*"), line.split()[0])
                for line in (downloads / "SHA256SUMS").read_text().splitlines())
    verify_digest(downloads / DISTRO, sums[DISTRO])
    verify_digest(downloads / NPM, ASSETS["npm_sha256"])
    home = scratch / "gnupg"
    home.mkdir(mode=0o700)
    signed = {name: signed_file(downloads, keyring, home, name, gpgv) for name in (JDK_SOURCE, JDK_BINARY)}

    npm_paths = {name: f"dist/toolchain/{name}" for name in ASSETS["engine_assets"]}
    npm_paths.update({name: name for name in ASSETS["notices"]})
    files = {f"package/{source}": (name, MAX_MEMBER) for name, source in npm_paths.items()}
    npm = scratch / "npm"
    unpack(downloads / NPM, files, npm)
    for name, pin in (ASSETS["engine_assets"] | ASSETS["notices"]).items():
        verify_digest(npm / name, pin)

    rename = {f"classpath/{key}.zip": f"classpath/{key}.jar" for key in ("rt", "scala-lib", "scalajs-lib")}
    distro_names = {npmname: rename.get(npmname, npmname) for npmname in ASSETS["engine_assets"]
                    if npmname != RUNTIME + ".gz"}
    distro_files = {f"dist/{original}": (original, MAX_MEMBER) for original in distro_names.values()}
    distro_files[f"dist/{RUNTIME}"] = (RUNTIME, MAX_MEMBER)
    dist = scratch / "distro"
    unpack(downloads / DISTRO, distro_files, dist)
    matched, patched = [], []
    for name, original in sorted(distro_names.items()):
        if name in LOCK["patches"]:
            info = LOCK["patches"][name]
            verify_digest(dist / original, info["official"])
            candidate = scratch / Path(info["path"]).stem
            shutil.copyfile(dist / original, candidate)
            subprocess.run([patch, "--batch", "--forward", "--fuzz=0", str(candidate), str(HERE / info["path"])],
                           check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)
            verify_digest(candidate, info["npm"])
            patched.append(name)
        else:
            verify_digest(dist / original, digest(npm / name))
            matched.append(name)

    manifest = json.loads((npm / "manifest.json").read_text())
    del manifest["compilerIR"]
    stage_manifest = hashlib.sha256((json.dumps(manifest, indent=2) + "\n").encode()).hexdigest()
    require(stage_manifest == ASSETS["staged_manifest_sha256"], "ATO staged manifest SHA256 mismatch")

    payload = scratch / "runtime.zip"
    with gzip.open(npm / (RUNTIME + ".gz"), "rb") as inp, payload.open("xb") as out:
        for i in range(65):
            data = inp.read(1024 * 1024)
            if not data:
                break
            require(i < 64, "Oversize decompressed runtime IR")
            out.write(data)
    runtime = compare_members(zip_members(dist / RUNTIME), zip_members(payload, True), "Scala.js runtime IR")
    require(runtime["members"] == LOCK["distro"]["runtime_ir_members"], "Unexpected runtime IR count")

    unpack(downloads / JDK_BINARY, {"jdk-21.0.12.1+1/lib/modules": ("jdk.modules", 200 * 1024 * 1024)}, scratch)
    jrt = scratch / "jrt"
    subprocess.run([jimage, "extract", "--include", "glob:/java.base/**", "--dir", str(jrt), str(scratch / "jdk.modules")],
                   check=True, timeout=60)
    base = jrt / "java.base"
    expected = {p.relative_to(base).as_posix(): {"bytes": p.stat().st_size, "sha256": digest(p)}
                for p in base.rglob("*") if p.is_file()}
    java = compare_members(expected, zip_members(npm / "classpath/rt.zip"), "Temurin java.base")
    require(java["members"] == LOCK["distro"]["jrt_java_base_members"], "Unexpected java.base count")
    return {"signed_temurin": signed, "java_base": java, "runtime_ir": runtime,
            "identical_distro_payloads": matched, "verified_text_patches": patched,
            "staged_manifest_sha256": stage_manifest, "release_clearance": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("downloads", type=Path, help="directory of pinned archives, checksums and signatures")
    parser.add_argument("--keyring", required=True, type=Path, help="binary keyring with Adoptium's documented signing key")
    parser.add_argument("--scratch", type=Path, help="parent of temporary verification directory")
    parser.add_argument("--gpgv", default="gpgv")
    parser.add_argument("--jimage", default="jimage")
    parser.add_argument("--patch", default="patch")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(dir=args.scratch, prefix="scala-source-verify-") as temp:
        report = verify(args.downloads.resolve(), args.keyring.resolve(), Path(temp), args.gpgv, args.jimage, args.patch)
    print(json.dumps(report, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
