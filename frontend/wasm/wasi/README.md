# Browser WASI command ports

`frontend/scripts/stage-wasi.py` stages GNU bc 1.08.2, Bracmat at the image
recipe's pinned revision, jq 1.8.1 with bundled Oniguruma and decNumber, lci
0.11.2, and GNU sed 4.9. The versions of rolling Arch packages may differ from ATO's server.

Each invocation gets byte stdin and `/ATO/code`, `/ATO/input`, writable
`/ATO/context` and `/tmp`. No host files, sockets, child processes, signals or
terminal/interactive input. Bracmat's shell primitive and lci's socket library,
interactive prompt and shell expression are disabled; GNU sed cannot run shell
commands and is compiled without NLS or multibyte locale support. Filesystem support is a
WASI Preview 1 subset with UTF-8 paths, no hard links or POSIX permissions,
32 MiB of mutable file buffers, at most 8,192 live nodes and 1,024 descriptor
slots. Each command has up to 256 MiB Wasm memory, 1 MiB Wasm stack, and a
128 KiB stdout/stderr limit per stream. The ATO controller terminates the
worker for Stop or timeout. This is not a full WASI or Linux environment.

The `notices/` and `source/` subdirectories next to the staged Wasm assets
contain the redistribution notices and GPL corresponding source archives.
Build the same ports in an ATO source tree by running `stage-wasi.py`, which
checks the upstream archive hashes. The staged build scripts belong in
`frontend/scripts/`, and `cwd.c` and the patches in `frontend/wasm/wasi/`.
The build uses [WASI SDK 34.0](https://github.com/WebAssembly/wasi-sdk/tree/wasi-sdk-34),
whose bundled wasi-libc source archive is also served under `source/`.

## Verification

```sh
python3 frontend/scripts/stage-wasi.py
python3 -m http.server 8000 --directory frontend/public
# In another terminal:
ATO_TEST_URL=http://127.0.0.1:8000/ ATO_CHROMIUM=/path/to/chromium \
  node frontend/wasm/wasi/test-chromium.cjs
"$WASI_SDK_PATH/bin/clang" frontend/wasm/wasi/{test-vfs,cwd}.c -o /tmp/test-vfs.wasm
node frontend/wasm/wasi/test-vfs.cjs /tmp/test-vfs.wasm
```

The Chromium suite may also connect to an existing browser via `ATO_TEST_CDP`.
