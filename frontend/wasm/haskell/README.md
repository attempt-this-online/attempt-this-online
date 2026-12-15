# Haskell-built interpreters in the browser

The worker runs the original command-line interpreters compiled to WASI; it
is not an implementation of the Haskell catalog language. Build on x86-64
Linux with Python 3.11+, GNU tar (gzip/xz), curl, unzip, Node.js (tested v22),
a C compiler, patch, and standard POSIX tools. Run:

```sh
python3 frontend/scripts/stage-haskell.py /path/to/wasm/assets/haskell
```

`ATO_HASKELL_CACHE` redirects the private build/download cache (default
`frontend/.next/cache/ato-haskell`). The first build uses a few GB of disk,
including the cross toolchain and signed Hackage index. No build tool is
shipped to or invoked by the worker. The toolchain in the script is pinned
to the GHC **Wasm fork**, not stock GHC or the Linux image's GHC 9.4. The
bindist is 9.10.3.20260731 (compiler commit
`0762cfbd21567d7e776a9099f13079192aa7dac0`), with the fork's WASI SDK 29
(LLVM 21.1.8, wasi-libc `951e93b336cb`) and its wasm32 libffi. Cabal 3.14.2.0
uses the signed Hackage index at the timestamp in the stage script; it
builds dependencies as Wasm, not host libraries.

| Catalog ID | Original source | Behavior |
| --- | --- | --- |
| `nekomata` | AlephAlpha/Nekomata v0.8.0.0 (BSD-3-Clause) | Unmodified CLI: options, then `-s -u /ATO/code`, then the program arguments. |
| `hops` | akc/hops `fa5c0c731d586a50b86d2b0c08350d53769295e9` (BSD-3-Clause) | Original CLI with the bundled OEIS stub. Applies the ATO no-manpage patch and build-only GHC 9.10/single-threaded WASI compatibility fixes. |
| `whitespace` | TryItOnline/WSpace `5eb78c6afae9f5dd2d2012a1784f6483ec824135` (GPL-2.0-or-later) | Unchanged Haskell source; invokes `wspace /ATO/code` and ignores both argument lists. Replaces the old `-fvia-C` build with direct Wasm code generation. |

Source and stdin arrive as byte arrays. The runtime locale is UTF-8;
Nekomata uses `-u` just like its ATO runner. Wasm `Int`/`Word` are 32-bit
(unlike the original x86-64 image); `Integer` remains arbitrary precision.
The worker has finite stdin rather than a terminal; do not expect an
interactive REPL, terminal control/status, or arbitrary local files. The
worker only fetches its own same-origin bundle, with byte-exact per-stream
128 KiB caps. The interpreter linear memory is limited to 256 MiB (GHC heap
limit 192 MiB); the caller terminates the worker for Stop/timeout. RTS
command-line options are disabled. The WASI filesystem and environment are
fresh on each run and cannot open host paths, execute child processes, or
access sockets.

HOPS uses the original, small OEIS stub database bundled with its source;
there is no full OEIS download. The database is a separate CC BY-SA 4.0
asset, credited in `notices/oeis.txt`. The `--update` CLI option prints
upstream download instructions but neither downloads the database nor
persists changes across runs. Its `memoize` 1.1.2 dependency has a targeted
Template Haskell 2.22 binder compatibility patch.

Husk (`03b3cf96e93824075cc70cef4bb3fd7242bd2ad0`) generates Haskell source
and runs `runhaskell` on it. Nibbles 1.01 generates `out.hs` and runs
`ghc -O` followed by `./out`, or `runhaskell` with `-r`. An AOT-compiled
front-end alone cannot run either original catalog fixture; there is no
browser-hosted GHC compiler/executor in this lane. Neither is registered.
The inspected upstream archives also lack a top-level redistribution
license for their whole implementation; do not mistake vendored library
notices for permission to ship them.

Notices and interpreter sources are staged beside the Wasm under `notices/`
and `source/`. Keep both directories with distributed binaries. `source/`
includes build instructions, the corresponding GPL interpreter sources,
GMP 6.3.0 source and the actual GHC `wasm32-wasi` build patch. Full GHC
source for relinking/rebuilding the runtime is at
<https://gitlab.haskell.org/haskell-wasm/ghc/-/tree/0762cfbd21567d7e776a9099f13079192aa7dac0>;
use the `gmp-tarballs` submodule at `01149ce3471128e9fe0feca607579981f4b64395`.
The GNU MP pieces may be used under GPLv2 or LGPLv3 as indicated in the
corresponding source. The build script accepts modified/rebuilt source and
link inputs by adjusting the recorded hashes/toolchain in that local
copy. The WASI sysroot's wasi-libc source and notices are staged too;
LLVM compiler-rt notice is sourced from `abacb164cdfb`.

To smoke test against staged assets, serve a static tree containing
`wasm/{haskell-cli,wasi-host}.js` and `wasm/assets/haskell/`, then run:

```sh
ATO_TEST_URL=http://127.0.0.1:8000/ ATO_TEST_CDP=http://127.0.0.1:9222 \
  node frontend/wasm/haskell/smoke.mjs
```

This exercises the original catalog fixtures, UTF-8 stdin, invalid code,
ignored Whitespace options, output caps, Worker termination, HOPS options,
its bundled OEIS fixture, and absence of
non-static requests in sandboxed Chromium.
