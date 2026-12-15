# C++ (GCC) in a browser worker

Genuine GCC 17 development fork targeting wasm32-WASI, not GCC 11 on Linux.
One classic worker runs cc1plus → WABT → LLD → WASI. Target libc++ 22 headers,
libc++ and libc++abi come from the pinned @live-codes/clang-wasm 0.3.0 archive;
Clang is not used to compile user source. Default GNU++17 at -O1, no exceptions, no
Boost, no threads, no external programs. Only validated standard, optimization,
warning and macro flags are supported; compiler 512 MiB, executable 256 MiB,
binary streams 128 KiB each. Heavy headers can exceed the runner timeout;
not all upstream compiler or standard library features work on this fork.

Stage with `python3 frontend/scripts/stage-gxx.py <destination>`; distribute
the entire leaf including corresponding source archives, notices and recipes.
Use the C port README to build the locked and patched browser `cc1` first.
Then `bash frontend/wasm/gxx/build-cc1plus.sh <C-host-build> <new-scratch>
<out>` in the same environment (Emscripten 3.1.69, LLVM 19). Absolute paths
and build time can affect the frontend checksum. Run `node
frontend/wasm/gxx/smoke.mjs <static-page-url> <sandboxed-chromium-CDP>` to
verify from actual catalog source, not a precompiled example.

`-O0` is rejected: the fork returned 0 for `std::vector<int>{21,42}[1]`
without optimization but correctly returned 42 at -O1. `<iostream>` is not
verified: the test did not complete in the available browser budget. Use
`<cstdio>` for output in the verified subset. No GCC 11/Linux ABI or full
libstdc++/Boost compatibility is claimed. Full staged release size is about
227 MiB, mostly corresponding source; the compiler transfer is ~32 MiB.
