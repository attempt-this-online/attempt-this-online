# Cognate in the browser

Original 7582199a compiler (Flex scanner, Bison parser, AST, C emitter, builtins) compiled to WASI; no runtime source interpretation or host compilation. Each run has fresh WASI instances for cognac, shared Clang 22, wasm-ld and the resulting program. Stage `scripts/stage-clang.py` as well as `scripts/stage-cognate.py`. Build needs Flex 2.6.4, Bison 3.8.2, patch and WASI SDK 34 (same loader as native Brainfuck). Both source archives are SHA-256 verified; set `ATO_COGNATE_SOURCE_CACHE` for offline builds. Licenses stage alongside the binary assets.

## Differences from the image

* Release-mode Cognate C emission, Clang `-O1 -fblocks`; no debug REPL, native signals, process launch, arbitrary compiler options or system filesystem. WASI private files and program arguments work. The embedding app terminates a timed-out worker; both streams have separate 128 KiB caps.
* `ANY` is an explicit 64-bit bit pattern. Floating-point boxing uses memcpy, pointer payloads round-trip through wasm32 uintptr_t, tags shift at 64 bits, and records allocate from the actual aligned field offset. Escaping closures use the real 0.4.1 BlocksRuntime copy/dispose and byref machinery, not pointer identity stubs.
* No destructive scan of the Wasm stack, moving collector, setjmp or mmap. Cognate-managed values stay alive without relocation until the worker is discarded. libc handles temporary native buffers and BlocksRuntime bookkeeping. Generated programs cap linear memory at 128 MiB, use a 2 MiB stack at the bottom of memory and a separately bounds-checked 131072-slot data stack. Allocation-heavy long runs can hit exhaustion earlier than upstream. Object formatting uses `open_memstream`, not an unbounded write into unused collector space.
* Not a claim of full native parity. E.g. the upstream `examples/type.cog` reports a record type mismatch on this port; simple record construction and field reads work. Upstream tests are narrower than the language. The upstream file-read test expects a checkout-relative `tests/io.txt`; our test supplies those bytes as `/ATO/input`.

## Check

Serve `public/` (or staged `out/`) on loopback. `ATO_TEST_URL=http://127.0.0.1:8000/ ATO_TEST_CDP=http://127.0.0.1:9222 node frontend/wasm/cognate/smoke.mjs /path/to/cognate-7582199a03830dceb803c294686e09e3746cf814` exercises the catalog example, argv/stdin, tagged records, compiler errors, output truncation and the pinned upstream suite. Omit the final path to run just the standalone cases.
