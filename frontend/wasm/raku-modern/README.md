# Modern Rakudo on browser Wasm — source gate (2026-12-05)

**Matching MoarVM, NQP and Rakudo 2026.11 Worker gates passed locally; nothing is registered.**
The static, single-threaded Emscripten proof below starts with hand-assembled
MoarVM v7 fixtures and progresses to locally built NQP and Rakudo compilers.
The Rakudo compiler runs the ATO catalog fixture from source in Chromium. This
is an isolated feasibility gate, not a registered or release-cleared runtime. The VM-only test uses no FCO or NQP bytecode. The separate NQP test below
uses only the official stage0 seed and locally generated stage2 compiler
bytecode. The final gate uses a bounded native Rakudo compiler and v6.c/v6.d setting build. No asset registry changes were made. See [the prior correspondence audit](../raku-correspondence/README.md)
for the separate local-only 2026.05 binary.

## Static VM Worker result

The [build recipe](gate-evidence/build.sh) verifies the archive SHA-256, applies
[the Emscripten patch](gate-evidence/moar-emscripten.patch), and builds only static
`moar.js` plus its `moar.wasm`. The configure target uses bundled libuv's Unix
core, synchronous fd facilities and POSIX poll/time sources, plus small
Emscripten-specific fallbacks. Dynamic loading, NativeCall, debugger sockets,
synchronous guest sockets, async I/O and new threads are rejected explicitly;
libuv socket creation, name resolution, process spawning and thread creation
return `UV_ENOSYS`. Fork reports unsupported. There is no host process/socket
bridge. The WASM build omits dyncall libraries (bundled headers are still used),
JIT, mimalloc and zstd. The Worker sets `MVM_SPESH_DISABLE=1` before entering
MoarVM, so startup does not launch a specialization worker.

The first modified build reached a strict link failure on `uv_cpu_info` and
`pthread_setname_np` ([log](gate-evidence/build-initial.log)). After those were
handled, the all-`-O0` build linked but Chromium refused to instantiate it:
`Compiling function #813 failed: local count too large`
([browser log](gate-evidence/browser-initial.log)). Compiling only
`src/core/interp.c` with `-O1` eliminated that failure; the rest of the target
and the link remain unoptimized. Undefined-symbol errors stayed enabled.

[The fixture builder](gate-evidence/fixture.py) uses the pinned `ops.h` and
`interp.h` opcode/register metadata and implements the small v7 format subset
read by `bytecode.c` and `compunit.c`. It emits no NQP or Rakudo code. The
[browser test](gate-evidence/test.mjs) starts a new ordinary Chromium Worker
for each case, verifies one genuine `WebAssembly.Instance`, checks
`SharedArrayBuffer` is unavailable, observes each Worker's own close event, and
rejects and records nonfixture HTTP or WebSocket attempts. It covers:

- version `This is MoarVM version 2026.11` and byte-exact UTF-8 stdout from
  an executed `say` op;
- VM `exit 7`; malformed bytecode exits 1 with a VM diagnostic;
- fd 0 via `getstdin`, a real MEMFS file descriptor via `open_fh`, and
  byte-exact reads and writes through `read_fhb`/`write_fhb` (both stdin and
  a staged MEMFS file);
- nonzero failures with diagnostics for sockets, dynamic libraries, NativeCall,
  thread startup, fork and debugger sockets.

This matrix does not assert that every other platform op is implemented. In
particular, libuv's event loop is not a supported guest service, libc/POSIX
fallbacks have not been comprehensively audited, and this standalone probe is
not a production sandbox policy. No runtime assets are checked in.

### Reproduce the isolated gate

Use the official archive in the table below. From the project root (or set
`E` to the absolute evidence directory):

```sh
E=$PWD/frontend/wasm/raku-modern/gate-evidence
sh "$E/build.sh" /path/to/MoarVM-2026.11.tar.gz /tmp/new-moar-gate
python3 -m http.server 0 --bind 127.0.0.1 --directory /tmp/new-moar-gate/site
```

Launch a sandboxed Chromium as an unprivileged user with a temporary profile
and `--remote-debugging-port=0`; use the loopback ports printed by the server
and Chromium. In a separate shell:

```sh
ATO_TEST_ORIGIN=http://127.0.0.1:SERVER_PORT \
ATO_TEST_CDP=http://127.0.0.1:CDP_PORT \
PLAYWRIGHT_MODULE="$PWD/frontend/node_modules/playwright-core/index.mjs" \
node "$E/test.mjs"
```

Toolchain: Debian Emscripten `3.1.69+dfsg-3`, Clang and LLD
`1:19.1.7-3+b1`, Binaryen `120-4`, make `4.4.1-2`, Perl `5.40.1-6+deb13u1`;
Chromium `156.0.8078.4`, Playwright `1.55.1`. This uses the existing Emscripten
sysroot, no downloaded Emscripten ports. See the [build](gate-evidence/build-clean.log),
[hashes](gate-evidence/sha256.txt), and [browser result](gate-evidence/browser-clean.log).
Those are receipts for the clean build, not path-independent expected hashes.
The incremental build from a different source directory passed the same matrix
and had matching glue and fixtures, but a different Wasm SHA-256. Generated
`src/gen/config.c` embeds the configured absolute `prefix`, `bindir`, `libdir`,
and related paths; the byte-for-byte effects of equalizing them were not tested.

## Exact source inputs

| Component | 2026.11 tag resolved to commit | Why |
| --- | --- | --- |
| Rakudo | [`cf806368ad0bc63ea56f8c44e90c5112c9b3c794`](https://github.com/rakudo/rakudo/tree/cf806368ad0bc63ea56f8c44e90c5112c9b3c794) | [`NQP_REVISION`](https://github.com/rakudo/rakudo/blob/cf806368ad0bc63ea56f8c44e90c5112c9b3c794/tools/templates/NQP_REVISION) = `2026.11` |
| NQP | [`393c158b669f1a66460480d722da30b205b892ab`](https://github.com/Raku/nqp/tree/393c158b669f1a66460480d722da30b205b892ab) | [`MOAR_REVISION`](https://github.com/Raku/nqp/blob/393c158b669f1a66460480d722da30b205b892ab/tools/templates/MOAR_REVISION) = `2026.11` |
| MoarVM | [`1480aa7339c260a38f9acb4de81ab31efee4e4c6`](https://github.com/MoarVM/MoarVM/tree/1480aa7339c260a38f9acb4de81ab31efee4e4c6) | [Official full source archive](https://moarvm.org/releases/MoarVM-2026.11.tar.gz), 8,811,141 bytes, SHA-256 `75d3ebf889351294fab7222ad4eb966c74cefbef4cbe0073e397083394a663d4`; use bundled deps or exact gitlinks, not moving branches |

MoarVM gitlinks for the three observed dependency gaps: [libuv `dcd3a3f417b1d7dc3a5180c63c47d9e0e3819560`](https://github.com/MoarVM/libuv/tree/dcd3a3f417b1d7dc3a5180c63c47d9e0e3819560), [dyncall `463573e7aa6ef3a9c361106463fad07c41861af3`](https://github.com/MoarVM/dyncall/tree/463573e7aa6ef3a9c361106463fad07c41861af3), [libtommath `87c5876fb11071acc17e012e98becb9cf2b5165b`](https://github.com/MoarVM/libtommath/tree/87c5876fb11071acc17e012e98becb9cf2b5165b). See the [full MoarVM dependency tree](https://github.com/MoarVM/MoarVM/tree/1480aa7339c260a38f9acb4de81ab31efee4e4c6/3rdparty) for the other gitlinks. `emcc` 3.1.69 (Debian `3.1.69+dfsg-3`), LLVM/clang 19.1.7 and Binaryen 120 were present and used for the configure/compile probes, **not** pinned as FCO's toolchain. The independent static VM link is described above.

The [2026.11 announcement](https://rakudo.org/post/announce-rakudo-release-2026.11) explicitly removes the JS backend despite stale README text. Old Rakudo.js is historically genuine but does not provide a current Wasm port. Raku++'s Emscripten build is a separate implementation, not interchangeable with Rakudo.

## Earlier unpatched configure gate

Run this from the extracted full source archive (configure only):

```sh
perl Configure.pl --build=x86_64-pc-linux-gnu --host=wasm32-unknown-emscripten \
  --cc=emcc --ld=emcc --ar=emar --no-jit --no-mimalloc --c11-atomics --static \
  --pkgconfig=/bin/false
```

[Raw evidence and individual commands](configure.log). The scratch tree occupied ~32 MiB before cleanup; no existing artifacts were copied.

- **Target/configure:** exit 1. `Configure.pl::setup_cross` takes the penultimate component of `wasm32-unknown-emscripten` as the OS (`unknown`), falls back to POSIX, and `build/setup.pm`/`build/Makefile.in` cannot select a libuv recipe. The generated Makefile is not a successful port. Without `--pkgconfig=/bin/false`, local host `pkg-config` picks up `-lzstd` and makes cross feature probes misleading; the flag demonstrably selects heap snapshot v2 and removes that host library. Use a target-only pkg-config policy in a final recipe.
- **libuv:** `src/unix/core.c` parses under `emcc`, but `src/unix/linux.c` fails on missing `sys/epoll.h`. Mapping the target to Linux is not viable. [Upstream issue #5167](https://github.com/libuv/libuv/issues/5167) does not supply a browser backend; [PR #3562](https://github.com/libuv/libuv/pull/3562) was closed unmerged. An Emscripten-specific backend must provide deterministic synchronous fd/VFS operations, time/loop/allocation and valid single-thread primitives for VM startup; refuse unsupported processes, sockets and actual thread startup rather than reporting fake success. Design it against the actual VM call sites and retain libuv's platform-independent code where appropriate.
- **NativeCall:** bundled dyncall's `dyncall_callvm.c` fails Emscripten syntax-check with `unsupported platform`. There is no `--no-nativecall` switch in this configure. For the first gate, supply a target-local backend or link shims that report NativeCall as unsupported, not success. Do not silently drop Rakudo's *own* VM ops, which are a separate problem.
- **LibTomMath:** the bundled IEEE-754 guard omits wasm; `emcc -Werror=cpp` fails. Adding `|| defined(__wasm__)` only in a scratch copy yielded a real wasm32 relocatable object exporting `mp_set_double` (`llvm-nm-19`); not a numerical conformance test or a port of the rest of the VM.
- **No pthreads/JIT:** `--no-jit` does not stop the specialization worker. Set `MVM_SPESH_DISABLE=1` before VM creation (`src/moar.c`, `src/spesh/worker.c`); use an isolated Worker, no pthread/SAB dependency, and keep actual Raku concurrency unadvertised until proven.

## Matching native-bootstrap NQP Worker gate

Stock native MoarVM 2026.11 built the official NQP 2026.11 stage0 seed through
stage1 and stage2. The release archive matched the pinned NQP commit on all 527
compared `src/`, `tools/`, `docs/`, and `t/` files. No NQP source patch, native
compiler launcher, or prebuilt stage2 was needed. `make m-dirs` must precede
`MVM_SPESH_DISABLE=1 make -j2 m-stage2` when targeting the stage directly.

The 11 newly built stage2 members ran inside the same source-built Wasm VM
with `NQP_HOME=/nqp` and `--libpath=/nqp /nqp/nqp.moarvm`. The [Worker matrix](nqp-evidence/browser.log)
passed four fresh Workers: matching version banner, compile and execute fresh
source to exact `banana 42` stdout, actual NQP `Malformed binding at line 1`
with status 1 from a bad `/program.nqp`, and source-controlled status 19 with
stdout. Each Worker instantiated one Wasm VM, closed itself, and had no
SharedArrayBuffer or non-asset HTTP/WebSockets. [Native controls](nqp-evidence/native-matrix.log)
returned the same statuses and outputs (with native paths in the diagnostic).

Use [the NQP bootstrap recipe](nqp-evidence/build.sh) after preparing the
isolated Wasm site above, and run `nqp-evidence/test.mjs` using the same
loopback environment. [Provenance](nqp-evidence/provenance.txt), [stage0 hashes](nqp-evidence/stage0-sha256.txt),
[bootstrap output](nqp-evidence/nqp-stage2.log), and [tested stage2 hashes](nqp-evidence/sha256.txt)
are retained. These hashes are receipts, not an assertion of path-independent
reproducibility. The gate does not imply Rakudo source support or registry eligibility.

## Matching Rakudo 2026.11 Worker gate

The unmodified native stage2 NQP built `rakudo.moarvm` and
`blib/CORE.d.setting.moarvm` (with its `CORE.c.setting.moarvm` prerequisite),
using the matching unmodified native MoarVM. That targeted build avoided test,
debug, v6.e, and module distribution installers. See [the recipe](rakudo-evidence/build.sh),
[provenance](rakudo-evidence/provenance.txt), and [native build](rakudo-evidence/native-build.log).
The build used at most 88,389,120 incremental allocated bytes in the watchdog
samples; the observed minimum free was 17,099,915,264 bytes while building.

The Wasm VM links the unchanged Rakudo 2026.11 `perl6_ops.c`. Merely calling
`Rakudo_ops_init` at startup did not satisfy the NQP compiler’s embedded
`loadlib/loadext` dependency. The [static resolver](rakudo-evidence/static-ops.patch)
now maps only the exact pinned `dynext/libperl6_ops_moar.so` name/path pair to
its real Wasm handle and `Rakudo_ops_init` address. The ordinary MoarVM
extension registry runs that initializer. No ELF `.so` is staged; arbitrary
dynamic libraries, NativeCall, sockets and threads still [fail](rakudo-evidence/browser-static-negative.log).

[The final Chromium matrix](rakudo-evidence/browser.log) passed all five
cases: unchanged ATO Raku catalog source and exact output, real byte stdin and
stdout/stderr (including NUL and non-UTF-8 bytes), empty/spaced/Unicode argv,
exit 7, fresh VFS, `-c`, and a real undeclared-routine diagnostic with exit 1.
Each case used a fresh self-closing Worker, instantiated one actual Wasm
module, needed no SharedArrayBuffer, and made no non-asset HTTP or WebSocket
requests. For binary stdio the harness masks Emscripten's signed callback
integers to their original unsigned octets. [Exact staged hashes](rakudo-evidence/sha256.txt)
and [the 29 bytecode members](rakudo-evidence/members.txt) are recorded.

To reproduce, install the existing native stage2 NQP to its private prefix
using `make -j2 install` (in the configured NQP source tree), run the
[Rakudo recipe](rakudo-evidence/build.sh), then serve its `site/` over loopback
as above. Use the same CDP/Playwright environment plus
`ATO_LANGUAGE_CATALOG="$PWD/languages.json"` and run `rakudo-evidence/test.mjs`.

## Experimental offline stage and product Worker

The direct stage does nothing unless `ATO_WASM_EXPERIMENTAL=1`; it does not
write the common registry. It accepts a directory carrying the exact audited
build and a directory with the three official archives, verifies each SHA-256,
and publishes only into a new local destination. The staged `source/` and
`notices/` include direct upstream archives, recipes, port patches and the
known notices; Debian copyright files are not proof of corresponding source
for the actual Emscripten/sysroot bits. No network download is performed.

```sh
# SITE/base/wasm/assets must already exist. The final raku directory must not.
ATO_WASM_EXPERIMENTAL=1 python3 frontend/scripts/stage-raku.py \
  "$SITE/base/wasm/assets/raku" --built "$AUDITED_BUILD_SITE" --sources "$ARCHIVES"
cp frontend/public/wasm/raku.js "$SITE/base/wasm/raku.js"
# With the loopback CDP/browser environment above, also set:
ATO_RAKU_SITE="$SITE" ATO_LANGUAGE_CATALOG="$PWD/languages.json" \
  node frontend/wasm/raku-modern/product-evidence/smoke.mjs
```

The classic Worker follows the application's byte-stream and done/truncation
protocol, owns one VM, and closes on settlement. The caller still owns manual
and timeout cancellation via `Worker.terminate()`. Assets are fetched with
same-origin mode and redirects refused. The glue uses a local blob URL only
after the guarded fetch, so a CSP must permit `script-src blob:` (as well as
`'wasm-unsafe-eval'` for Wasm). Before running guest code, the Worker removes
fetch, WebSocket, XMLHttpRequest and importScripts capabilities.

[The focused smoke](product-evidence/browser.log) ran on a non-root `/base/`
path and covered the unchanged catalog fixture, binary stdin/stderr, argv,
exit 7, both 128 KiB caps (including exact-boundary semantics), isolation,
compile-only, diagnostics, denied guest process/socket/concurrency attempts,
parent termination mid-run and a successful fresh run, and both same-origin
and cross-origin redirect denial. The tested high-level `run` and `start`
operations hit Rakudo's native-sized atomic restriction before the VM platform
hooks; they do not work and are not represented as a supported feature.

## Next gate: distribution review

The tested v6.d subset is not a general Rakudo conformance claim. Public
registration, version/support metadata, corresponding-source closure and
notice review remain open; v6.e, core distro modules, precompilation,
NativeCall, processes, sockets and guest concurrency are not claimed here.

Before shipping any modified build, pin source/patches, actual Emscripten/LLVM/ports versions, compiler/link/preload flags, release archive hashes and final assets; publish corresponding modified source and document changes under Artistic 2.0 §§4/6, with the actual linked component notices (in particular libuv `LICENSE` and `LICENSE-extra`, dyncall if any code is reused, LibTomMath and Emscripten/sysroot runtime). Label a passing browser build with its actual versions and restrictions, not as the Linux recipe's 2023.12-01 runtime.
