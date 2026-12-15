# Modern Julia proof: Whisk on sandboxed Chromium

**Private research fixture, not an enabled ATO profile or a redistribution approval.**
The official BonitoBook snapshot runs genuine Julia 1.12.7 (wasm64) and accepts
source that was not present at build time. The probe tests the runtime, not the
notebook web app. It does not import the notebook UI or send the source to a server.

## Provenance and size

- Source: upstream [Whisk.jl `4ec01a1f723bc32a3b7a59d45ba9171a8426417f`](https://github.com/SimonDanisch/Whisk.jl/tree/4ec01a1f723bc32a3b7a59d45ba9171a8426417f), not a fork. The
  [full upstream Pages run 47298173991](https://github.com/SimonDanisch/Whisk.jl/actions/runs/47298173991)
  built BonitoBook with `trim = :no`, `compiler = true`, Julia 1.12.7 and upstream
  [`build_book_page`](https://github.com/SimonDanisch/Whisk.jl/blob/4ec01a1f723bc32a3b7a59d45ba9171a8426417f/examples/bonitobook/build.jl).
  Its loader is byte-identical to the deployed one. Later successful Pages runs
  [47439461647](https://github.com/SimonDanisch/Whisk.jl/actions/runs/47439461647)
  and [47445141669](https://github.com/SimonDanisch/Whisk.jl/actions/runs/47445141669)
  restored earlier Pages artifacts and skipped the notebook build. The latter is
  at `3bfdc6074f770852d736e02bb799199bf3c59b72`; **do not** label the notebook binary as a build of that newer commit.
  The full build plus matching loader and retention steps identify the likely
  source revision; the exact published bytes are pinned independently. GitHub's
  archive endpoint returned 401 unauthenticated, so this is not a byte-for-byte
  comparison against the full build's Actions archive or a signed attestation.
- Asset source: [upstream BonitoBook publication](https://simondanisch.github.io/Whisk.jl/bonitobook/), fetched 2026-12-05.
  `modern-probe.mjs` pins the SHA-256 of the three part manifests and made/replay
  metadata; each manifest pins the exact compressed part bytes. `modern-host.mjs`
  verifies the original JavaScript loader checksum before applying narrow
  changes (raw byte output, disable guest URL and guest-to-host messages, and
  measure guest JIT module loads). No binary was patched or built here.
- The 28 compressed parts total **287,649,373 bytes**. Raw sizes: Wasm
  216,493,317 B, snapshot linear memory 954,662,912 B, VFS tar 151,082,496 B
  (**1,322,238,725 B together**). Expanding everything to disk beside the
  compressed files would already reach ~1.50 GiB before browser or helpers; the
  test streams into Chromium memory only. The temporary portable browser plus
  input and test receipts used ~575 MB apparent bytes; no filesystem extraction
  of the snapshot. The root filesystem stayed well above 16 GiB free.
- Do not use the full BonitoBook source build for this trial. Even the minimal
  upstream notebook build's Julia 1.12.7 distribution alone is 289,971,949 B
  downloaded and ~1,064,273,920 B expanded (gzip ISIZE, 206 trailer probe).
  Adding generated Wasm, link intermediates, LLVM/Julia and Pkg caches, runtime
  artifacts, and an output copy exceeds the 1.5 GiB allowance. Rough planning
  reserve: 2–3.5 GiB for a minimal build with existing runtime release inputs,
  or separate build volume; **not measured**. Full BonitoBook/LLVM substrate
  rebuilds are much larger and were not attempted.

## Gate

Run from the checkout with Playwright present and sandboxed Chromium/Chrome
137+ (requires memory64 and JSPI). `ATO_TEST_CDP` connects to a separate sandboxed
loopback Chromium or `ATO_CHROMIUM` selects an executable for direct launch.
Do not use `--no-sandbox`. The private test used Chrome for Testing Headless
Shell 156.0.8078.4 as uid 65534 on moonpad. `sandbox.txt` preserves renderer
PID namespace, `NoNewPrivs: 1` and `Seccomp: 2` evidence.

```sh
node frontend/wasm/julia/modern-probe.mjs /path/to/locked-notebook
```

Local verification inputs and receipts: `/root/attempt-this-online-evidence/julia-whisk-20261205` (private; do
not copy into `public`, into the source checkout or into a release). Contains
original loader, 28 parts, manifests and replay JSON, SHA-256 receipt, captured
run logs, and the embedded Julia `Notebook-Manifest.toml`. If initially fetching
from the upstream publication, take `whisk.mjs`, the three
`kernel.snapshot.{wasm,memory,tar}.parts.json` manifests,
`kernel.snapshot.made.json` and every part named by those manifests. The URL
moves; every digest must still match. Never silently update digests to bypass a
changed publication.

The local server only serves an allowlist of static GETs. An isolated page reads
bytes from it; a fresh dedicated Worker restores each snapshot and posts `ready`
before the page sends any code. The Worker has no URL bridge and its own CSP
`connect-src 'none'` (validated by a blocked same-origin fetch). It exposes only
in-memory WASI files, host timing/randomness, buffered capped byte output, and
necessary Wasm execution functions. Unsupported WASI calls, including the
snapshot's imported socket calls, receive upstream ENOSYS. No Linux emulator,
backend execution, host filesystem or guest loopback requests are used. The
fixture is read unchanged from ATO's root `languages.json`. Tests cover:

- exact fixture stdout, no newline, status 0;
- fresh Collatz function with a typed loop, output 196, with the compiler
  threshold set to zero and successful Wasm module loads measured during
  source evaluation rather than during snapshot restoration or setup;
- empty, dash-leading, Unicode and literal dollar/newline argv, script path,
  VFS working directory/HOME, binary stdin and distinct stdout/stderr with
  invalid UTF-8/NUL, and `exit(7)`;
- syntax and runtime errors naming the script, independent 128 KiB stream
  output caps, and a Worker terminated after it emitted a pre-loop marker,
  followed by a successful fresh run. The server verifies no network requests
  outside its static URL allowlist.

Real CLI flags, native child processes, network, arbitrary JLL libraries,
production memory quotas (including VFS and JIT allocation), CSP deployment
and general sandbox review are **not** covered. Julia-level stdin here is a
VFS file assigned to `Base.stdin`, not a TTY or stdin for arbitrary C APIs.
The notebook snapshot is large and carries many packages unrelated to ATO.
Prefer a lean `Whisk.build(Whisk.kernel(), ...; trim = :no, compiler = true)`
with exact native Julia and locked Julia dependencies, then run this same gate
against its assets before enabling any registry entry. Keep upstream source as
an actual submodule and the runtime/compiler artifacts versioned as upstream
inputs; keep the ATO adapter separate.

## Before redistribution

Whisk MIT is not all the linked work. Consult the pinned
[third-party inventory](https://github.com/SimonDanisch/Whisk.jl/blob/4ec01a1f723bc32a3b7a59d45ba9171a8426417f/substrate/THIRD_PARTY.md),
[1.12 versions](https://github.com/SimonDanisch/Whisk.jl/blob/4ec01a1f723bc32a3b7a59d45ba9171a8426417f/substrate/releases/1.12.env)
and [runtime/compiler artifact hashes](https://github.com/SimonDanisch/Whisk.jl/blob/4ec01a1f723bc32a3b7a59d45ba9171a8426417f/Artifacts.toml).
Include exact Julia 1.12.7 C/Base/stdlib sources, Whisk substrate/port patches,
wasm64 WASI libc, LLVM/compiler-rt/libc++ and LLVMExtra, and all linked libraries
and their notices. The snapshot also carries Julia package images and files;
its embedded manifest lists 236 package/stdlib entries with tree hashes where
applicable. Audit actual file and package coverage, bundled data/fonts and
licenses rather than assuming every JLL's native binary is present.

The untrimmed build statically links GMP 6.3.0 and MPFR 4.2.2 (LGPL route;
MPFR LGPL-3.0-or-later). Preserve the matching source, patches, scripts and
notices and validate the user's right and ability to replace/relink these
libraries. Upstream `Whisk.link` supports relinking, but a Pages snapshot plus
its compressed parts does **not** contain the complete relinkable objects or
corresponding sources. Preserve those inputs for an ATO build, run the relink
and Worker gate, and link exact versions in the release's Licenses & Source
index. No public staging, release or source-compliance clearance here.
