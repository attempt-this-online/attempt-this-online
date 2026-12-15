# Experimental JavaBox JVM (local only)

Staging this lane does **not** make it suitable for public redistribution or
running untrusted workloads on a sensitive/shared origin. Run it on a separate
local origin. `stage-jvm.py DEST` requires a JDK 21, Python 3.12+, curl and the
assets below. The parent frontend enables this profile only by explicit opt-in.

Each run starts a dedicated Worker and JavaBox/OpenJDK Zero **21.0.10** JVM in
Wasm. The host must serve `Cross-Origin-Opener-Policy: same-origin` and
`Cross-Origin-Embedder-Policy: require-corp`, and the browser must support the
Wasm shared memory, exceptions and tail calls used by this build. No server
executes user programs. Assets are static and locally staged; the build does
not fetch the demo at runtime. Expected peak allocation: 256 MiB initial / 512
MiB max Wasm memory, 128 MiB Java heap, and a 16-worker Emscripten pthread pool.

- **Java** uses the actual `jdk.compiler` Javac API with in-memory class files
  and the first top-level type, argv, packages and non-public entry classes. It
  is not the native image's Temurin 18.0.1+10 executable or its exact JEP 330
  launcher. One UTF-8 source file and a declared `public static void main(String[])`
  are supported. Java's documented `--source N` gets mapped to javac `--release
  N`, but does not restore Java 18 VM semantics. Java VM flags and options such
  as agents, module/classpath, and native profiles are not implemented. Limited
  application `-Dname=value` properties are accepted.
- **Quipu** uses the original v0.1.0 assembly JAR; **dzaima/APL** uses the
  original revision `5eb0a4205e27afa6122096a25008474eec562dc0` compiled by the
  staging JDK with release 18, with the original `-c OPTIONS -f /ATO/code ARGS`.
- ATO provisions `/ATO/code`, `/ATO/input`, `/ATO/context` and `/ATO/tmp` in
  isolated MEMFS and uses a separate length-prefixed request file for argv;
  stdin/stdout are never command or exit framing. Native exit and a Worker
  lifecycle are used for process completion. Output is bounded to 128 KiB per
  stream. No native subprocesses or WebSocket-backed sockets are provided.
- Known stability limits: this prebuilt upstream VM sometimes prints
  `NullPointerException` from internal startup threads (Cleaner, Finalizer,
  Reference Handler); the adapter does not hide these stderr bytes. It can
  deadlock during shutdown, so normal returns use native halt and do not run
  shutdown hooks or await user-spawned threads. Explicit `System.exit` can
  still encounter the upstream shutdown issue. The focused run also observed
  a timeout before reporting an invalid Java source diagnostic. Java threading, networking,
  desktop, arbitrary native library
  support, filesystem edge cases, and non-Chromium support are not validated.
- **Kamilalisp** 0.3.0.1 exact JAR was tried but requires the `management` native
  library from `ManagementFactory` and is not registered. Scala 2/3 are not
  staged; they require validated JVM compiler/script paths and dependencies.
  Kotlin additionally needs a trustworthy original version pin (rolling Arch
  package in the image recipe).

## Focused acceptance

Stage to `STATIC_ROOT/wasm/assets/jvm`, copy `frontend/public/wasm/jvm.js`
to `STATIC_ROOT/wasm/`, then serve `STATIC_ROOT` over loopback with the headers
above (except for `/unisolated.html`, which is a deliberately headerless HTML
page). Using a sandboxed Chromium with CDP enabled, run:

```sh
ATO_JVM_URL=http://127.0.0.1:3893 ATO_JVM_CDP=http://127.0.0.1:9222 \
  node frontend/wasm/jvm/acceptance.mjs
```

## Source-built alternative (explicit local opt-in)

```sh
python3 frontend/scripts/stage-jvm.py --source-build /absolute/path/to/dist-target-base ROOT/wasm/assets/jvm
cp frontend/public/wasm/jvm.js ROOT/wasm/
# Serve ROOT as above, then:
ATO_JVM_URL=http://127.0.0.1:3911 ATO_JVM_CDP=http://127.0.0.1:3912 \
  node frontend/wasm/jvm/acceptance.mjs --source-build
```

`--source-build DIR` accepts just the reviewed `.data`, `.mjs` and `.wasm`
trio from the [JavaBox source build](../../../docs/browser-jvm-source-build.md),
pin-checked before staging. Missing or different bytes are an error, never a
reason to fall back to the demo. This is a fixed reviewed candidate, not an
arbitrary rebuild input. Keep separate destinations by mode. The unflagged
command continues to stage the original demo comparison; not a public release
path. `jvm-provenance.json` records the mode and both input and repacked runtime
hashes. The shared product Worker and registry require no changes.

The source build uses target-generated `java.base` with the shared Unix file
dispatcher, plus the attributed Temurin 21.0.10+7 JMODs for other modules.
Staging forces `-Xverify:all`, disables Emscripten socket emulation, and binds
fd 0 to the Worker’s existing `/ATO/input` file before Java starts. This last
step avoids `FileInputStream.available0: Invalid seek` on the source port’s
nonseekable stdin callback, including on sibling JVM Workers. The source-built
stage includes the build report, small source/build patches and selected SDK
notices in addition to the notices shared with the demo comparison. These are
not a complete corresponding-source bundle or a linked-component license audit.

### Source-built Worker results (2026-12-05)

Sandboxed Chromium passed original Java, Quipu and dzaima/APL catalog outputs,
Java’s binary stdio/argv/explicit exit, NIO/transfer/JAR/ZIP filesystem,
compiler error, and output-cap checks. The cancellation call returned the
expected timeout after the loop printed `started`, but CDP still listed ten
new JVM/pthread targets two seconds after `Worker.terminate()` in the
isolated test context. The fixture keeps cleanup as a failing gate.

A follow-up sampled CDP targets and Linux renderer thread IDs/counters, not
just Playwright state, at 0.2, 2, 6 and 15 seconds after killing a live Java
infinite loop. Same-tab `Worker.terminate()` was **delayed but not an
unbounded leak in these trials**: both runs still had OS worker threads at
2 s, and both reached zero OS workers and zero CDP targets by 6 s, stayed
clear at 15 s, and compiled fresh Java in the same still-open page. In the
second run the busy Linux TID consumed another ~1.8 s CPU between the 0.2 s
and 2 s samples. A separate Chromium launch **without CDP** likewise had ten
real worker threads and one continuously runnable TID at 1.96 s; the next
sample at 2.16 s was clear, and fresh Java ran in the same tab. This rules
out stale debugger rows as the sole explanation.

Calling the upstream Emscripten `PThread.terminateAllThreads()` inside the
live supervisor before terminating it did not remove the delay. Removing a
same-origin iframe that owned the JVM also cleared only by 6 s in two runs;
it is an ownership boundary, not a 2 s hard stop. Closing a separately owned
Playwright BrowserContext **while** its infinite-loop JVM was live did end
that renderer PID and remove all targets by the 200 ms sample; a fresh runner
context then compiled Java successfully. Playwright BrowserContexts are a
host-control option, not an ordinary in-tab JavaScript primitive. Keep the
2 s product gate failing; do not infer an instant shutdown or add an
unnecessary `terminateAllThreads()` message. For reliable in-tab cancellation,
coordinate a lifecycle design (e.g. cooperative VM interruption with bounded
fallback and no immediately overlapping replacements) and test the original
2 s bound under repeated cancels and browser load before promotion.

Private evidence: `/tmp/ato-javabox-src/product/cancel-study` (probe commands,
per-snapshot JSONL and no-CDP thread measurements).

The existing Scala 2.13.8 and patched Kotlin 1.9.21 script fixtures passed
against these assets (catalog repeats, argv and binary stdio, diagnostics,
option rejection). The existing KamilaLisp Worker aborts on the source build’s
missing `os_initNative` (OpenJDK ProcessHandle native), even with the existing
management/Apfloat compatibility patch. No additional language registration
or worker source changed. These narrow checks are not a combined release test.

## Demo comparison and general release gates

The unflagged comparison stages only the pin-checked demo Wasm/ES module/data files and the
original Quipu and APL payloads. Save those pinned downloads via `ATO_JVM_CACHE`
for offline use; the upstream demo URLs are mutable and a checksum mismatch
fails closed. The build re-packs the data without Doom/demos and builds ATO's
own one-shot `CompileServer` class (overriding the demo protocol). It preserves
all `/opt/jdk/legal` entries, and copies upstream license notices beside the
assets, including Quipu's bundled Scala library notice. The JavaBox MIT license
alone does **not** cover the OpenJDK runtime. The latter is GPLv2 with the
Classpath Exception applying to designated files. libffi has its own MIT
notice; dzaima/APL is MIT, Quipu is Apache-2.0. License files are not proof of
a complete compliance audit.

Source inspection references: [JavaBox `506756b`][jb],
[OpenJDK `e339656`][jdk], [libffi `0b72a27`][ffi]. These exact upstream sources
are **not attested as corresponding source for the demo files**. Before any
public distribution, build this lane from reviewed sources, pin a coherent
host JDK and Emscripten (the JavaBox recipe uses 5.0.2), inventory all libraries
and notices, and deliver exact corresponding sources and build scripts.
`docs/browser-jvm.md` records the underlying upstream source-build workflow.

### Historical configure failure (demo comparison context)

On Debian trixie x86-64, JavaBox at the [JavaBox revision][jb] with its pinned recursive
submodules, Emscripten **5.0.2** (`dc80f645ee70178c11666de0c3860d9e064d50e4`),
and Debian OpenJDK **21.0.13.1+2-1~deb13u1** as both boot JDK and jlink host
built the Emscripten libffi archive. OpenJDK's `bash configure` then rejected
`BUILD_CC=cc` (`/usr/bin/cc`, GCC 14.2.0): `A clang compiler is required. Try
setting --with-tools-dir.` HotSpot was not compiled. Retry on a spacious
isolated build host with pinned native `clang`/`clang++` selected for
`BUILD_CC`/`BUILD_CXX` in `build/build-jvm-wasm.sh`, separately from emcc/em++
for the Wasm target; no subsequent compiler or link stages were validated.
The command used was (after activating emsdk and checking out `jb` recursively):

```sh
export JAVABOX_BOOT_JDK=/usr/lib/jvm/java-21-openjdk-amd64
export JAVABOX_JDK21_HOME="$JAVABOX_BOOT_JDK"
./build/build-direct.sh /absolute/path/to/output --release
```

Provision Autotools/make, zip/unzip, the selected JDK and native clang on the
build host. Omit `--with-doom`. A source build still needs a one-shot launcher
and disabled socket bridge as in this adapter; the script above alone produces
upstream JavaBox, not an accepted ATO runtime. Do not treat this experimental
binary dataset as a substitute for passing that source-build gate.

[jb]: https://github.com/bmarti44/javabox/tree/506756b78cacedc23026fb4445e4cb57e11048b1
[jdk]: https://github.com/bmarti44/openjdk/tree/e339656cdd1c9e09aaf1c4ca9a87c399e3df56a7
[ffi]: https://github.com/bmarti44/libffi-emscripten/tree/0b72a27b7cd647eb31f15144dcfeacde864de9f1
