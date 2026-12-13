# Dyalog APL 21.0 — private local preview

The existing `dyalog_apl` catalog ID can run in a fresh Unkernel Linux guest in an isolated browser. This profile is **off by default and is not approved for redistribution**. Dyalog's interpreter and launcher remain proprietary. Obtain the right to use the exact package locally, and keep the cache, generated site, and binary receipts private. Do not serve its export publicly, add proprietary inputs to Git, or infer permission from the RIDE demo. Public redistribution decisions belong to the maintainer and rights holder.

## Offline input cache

[`assets.lock.json`](assets.lock.json) defines every original archive and extracted file by byte count and SHA-256. Place these four regular files in a directory outside the source checkout. The stager does not download, install, or execute package contents.

| File | Exact input |
| --- | --- |
| `dyalog-21.0.55109-arm64.deb` | [Dyalog's official ARM64 Unicode download](https://dyalog.com/uploads/php/download.dyalog.com/download.php?file=21.0/linux_64_21.0.55109_unicode.aarch64.deb), package `dyalog-unicode-210`, version `21.0.55109`. 86,249,974 bytes. The SHA-256 agrees with [abrudz/ride-dyalog `0794f088`](https://github.com/abrudz/ride-dyalog/blob/0794f088a660cf2416c39321f21f6c376bc987b8/prepare-guest.sh). Keep and review the exact vendor `LICENSE` and its referenced Developer Software Licence/private third-party notices separately. |
| `unkernel-0.3.0-261211-8c60aa6.tgz` | [Official Unkernel `unkernel.tgz`](https://github.com/pithings/unkernel/releases/download/v0.3.0-261211-8c60aa6/unkernel.tgz), renamed to the locked filename. This is ATO's already verified version, not RIDE's older SDK. |
| `debian.erofs` | [Matching official ABI 7 AArch64 Debian image](https://github.com/pithings/unkernel/releases/download/v0.3.0-261211-8c60aa6/debian.erofs). The package's existing AArch64 loader and ELF version requirements were verified against this image. |
| `yargs-arm64` | Original unchanged ATO `yargs.c`, built **inside AArch64 Linux** with signed Debian Bookworm GCC 11.3.0-12 (`gcc -Wall -Werror -static yargs.c -o yargs-arm64`), using the matching Bookworm glibc 2.36 build inputs. Obtain the reviewed 705,232-byte helper or reproduce its exact bytes. Its ET_EXEC has no PT_INTERP or DT_NEEDED; never run it on the build host. A differing digest is not accepted. The checked release profile does not silently compile a substitute. |

Print the required names and SHA-256s without running the stager:

```bash
python3 - <<'PY'
import json
from pathlib import Path
lock = json.loads(Path('frontend/wasm/dyalog-private/assets.lock.json').read_text())
for key in ('vendor', 'sdk', 'distro', 'yargs'):
    r = lock[key]
    print(r['sha256'], r['file'], sep='  ')
PY
```

Use a dedicated **clean private checkout**, Python 3, `dpkg-deb`, and a lockfile Node install. Substitute an absolute verified cache path. The marker is not a permission grant; it prevents accidental activation in an ordinary build.

```bash
export ATO_PRIVATE_BUILD_ROOT="$PWD"
export ATO_DYALOG_LOCAL_USE=1 ATO_WASM_EXPERIMENTAL=1 ATO_WASM_PORTS=dyalog-private
export ATO_DYALOG_INPUTS=/path/to/private/dyalog-cache
(umask 077; printf 'ATO private build; do not deploy\n' > .ato-private-build)
cd frontend
npm ci
NEXT_PUBLIC_BASE_PATH=/ato npm run build
```

Mount that private export at `/ato/`, not at the origin root. The host needs COOP `same-origin`, COEP `require-corp`, local JSPI-capable Chromium, correct JS/Wasm MIME, and real single-range 206/416 for EROFS without byte-altering compression. Keep requests same-origin/loopback-only and no execution service. Do not reuse a rendered export for this build or later public output. An empty standalone scratch leaf can be staged via `python3 frontend/scripts/stage-dyalog-private.py /path/to/empty/leaf` using the same guards; for the focused browser test place that leaf at `site/ato/wasm/assets/dyalog-private/`, the source [`dyalog-private.js`](../../public/wasm/dyalog-private.js) at `site/ato/wasm/dyalog-private.js`, and a minimal `site/ato/index.html`. Do not copy the cache or extracted assets into Git.

## Runtime contract and verification

The stage extracts unmodified vendor Dyalog, `scriptbin/dyalogscript` (the genuine Bash launcher), and a fixed set of its key/translation/default files, with exact bytes at every package alias. The guest mounts them read-only at `/opt/mdyalog/21.0/64/unicode` and recreates the package-proven `/usr/bin/dyalogscript` alias. It does not install the package, run `postinst`, ship RIDE or .NET, use a session startup snapshot, or change the vendor executable.

The original ATO `/ATO/bash /ATO/runner` route uses the pinned **guest Debian Bash 5.2.37** at `/ATO/bash` (not the original production AMD64 static Bash). The original runner itself appends the LF, sets `/ATO/context`, uses the original native `yargs`, and opens regular-file stdin. The request keeps raw code and stdin, passes only well-formed UTF-8 argument strings without NUL, and rejects custom runners, recipes and interpreter options. Arbitrary binary argv and all possible vendor libraries/workspaces are not supported. Output is never decoded or trimmed; retained stdout/stderr are independently bounded at 128 KiB and one terminal result follows. The parent owns Stop and the deadline (up to 60 seconds). Each Worker gets a fresh UP 384 MiB guest, UID1000 execution, volatile 32 MiB `/ATO` tmpfs, no guest net/data devices/host filesystem/persistence or host fallback. The untouched hello emits `Hello, World!\r`, not a normalized LF.

```bash
python3 frontend/wasm/dyalog-private/test_stage.py
node --test frontend/wasm/dyalog-private/request.test.mjs
# With a private /ato static tree and a dedicated sandboxed albedo-test Chromium/CDP on loopback:
node /path/to/checkout/frontend/wasm/dyalog-private/browser-test.mjs SITE_PORT CDP_PORT
```

Use independent browser/netns watchdogs in addition to the Worker timer. The browser test checks raw catalog/protocol outputs, rejection before runtime assets, actual renderer seccomp, termination of an active request, and the next fresh run. The Worker test is not a combined editor/export, release, or general Dyalog compatibility test. Unkernel's MIT JS SDK, GPL Linux/BusyBox, and Debian components have separate source/notice obligations; see the [shared input audit](../unkernel/RELEASE-SOURCE.md). Neither it nor the MIT RIDE code licenses Dyalog itself.
