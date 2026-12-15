# Native browser runtimes: Brainfuck

## Integration

- Stage: `python3 frontend/scripts/stage-native.py` (from the repository root).
- Importable staging API: `stage(destination=None)` returns
  `{"brainfuck": {"worker": "native-brainfuck", "options": false}}`.
- Worker: `frontend/public/wasm/native-brainfuck.js`.
- Generated asset: `frontend/public/wasm/assets/native-brainfuck.wasm` (ignored).
- Registry/build wiring belongs to the common stager, not this directory.

The classic Worker accepts the shared `{language, code: Uint8Array, input:
Uint8Array, options: string[], programArguments: string[], timeout}` request.
It emits byte-oriented `stdout` / `stderr` messages, then `done` with exit code
and independent truncation flags, or an infrastructure `error`.

Interpreter options are **rejected**, not silently interpreted as new flags.
ATO's original runner places these before the source filename, but the upstream
script only uses `$1`; nonempty options therefore displace its source pathname.
Program arguments after the filename are accepted and ignored, as upstream.
NUL-containing arguments are rejected consistently with other browser runners.

**The caller must enforce `timeout` by terminating the Worker.** The Wasm call
is synchronous, so a timer in the same Worker could not interrupt an infinite
loop. The existing browser API already enforces this from the main thread.
Each request must use a fresh Worker: memory/tape are not reused across runs.

## Provenance and intentional differences

ATO's image recipe pins TryItOnline/brainfuck at
`9ef9a92460bae60188ce45a0ac64c8fb8d0898f8`:

- Source: https://github.com/TryItOnline/brainfuck/tree/9ef9a92460bae60188ce45a0ac64c8fb8d0898f8
- Archive: https://codeload.github.com/TryItOnline/brainfuck/tar.gz/9ef9a92460bae60188ce45a0ac64c8fb8d0898f8
- Archive SHA-256: `92cbbd2f641e4d00f6a90da9f2c28f97b3007bb524379f0041d1c182a0a20bec`
- Original image recipe: `languages/languages/tio_brainfuck/Dockerfile` in ATO's image repo.
- Original runner: `runners/brainfuck` in this repository.

That upstream executable is a **Bash-to-C transpiler invoking `cc -O3`**, not a
standalone native interpreter. This is explicitly a semantic port, **not an
unmodified build of that Bash script** and not a browser C compiler.
`brainfuck.c` preserves the documented wrapping tape (65,536 eight-bit cells),
16-bit wrapping pointer, ignored comments, nested loops, byte I/O, and
`getchar()` EOF behavior (cell becomes zero). An input NUL also becomes zero.

Malformed brackets fail before execution, exit 1, with concise stderr. Their
compiler-specific diagnostic text intentionally differs from upstream GCC.
Host paths, temporary C/executable files, shell behavior and compiler resource
limits do not exist. Source parsing is linear with a four-byte jump-table entry
per source byte; workspace is limited to 256 MiB instead of the server's compiler
limits. Other languages sharing the upstream image are **not** registered or
claimed compatible by this port.

## Build and capabilities

The stager pins WASI SDK **34.0** (LLVM **23.1.0-wasi-sdk**) for Linux x86_64:

- https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-34/wasi-sdk-34.0-x86_64-linux.tar.gz
- SHA-256: `b761e3a0721dbae9c09a0059e5fdb2bf917d1b4a8a7b430fb3b5aafb0984b2c4`

The approximately 183 MiB toolchain download is build-only and cached under
`frontend/.next/cache/ato-native`; it is not shipped to clients. Supply
`WASI_SDK_PATH=/path/to/wasi-sdk-34.0` to use an existing matching SDK, including
on other host architectures. Default extraction requires Python 3.12+ (or a
Python with the `tarfile` data-filter backport), and `curl` downloads over HTTPS
with a verified SHA-256 pin. A preinstalled SDK needs only Python and that SDK.

The generated freestanding, single-threaded module is under 1 KiB. Despite using
WASI SDK as the maintained compiler toolchain, it has **no WASI imports**: only
`ato.read_byte` and `ato.write` are available. There are no filesystem, network,
process, environment, clock, random, dynamic-linking or thread capabilities.
The host fetches only its fixed relative Wasm asset. No source/arguments are
interpolated into JavaScript, and no user-controlled URL is fetched.

Output is capped independently at 128 KiB per stream. Wasm output is chunked in
4 KiB buffers, and excess output is discarded without accumulating messages or
retaining growing buffers. Infinite execution still requires caller termination.

## Validation

```text
node frontend/wasm/native/test.mjs
node frontend/wasm/native/test.mjs --upstream /path/to/pinned/brainfuck
```

The second command executes the actual pinned upstream Bash transpiler with the
host `cc`; it must point at the source revision above. Tests cover the original
catalog hello-world, byte stdin including NUL/high bytes and EOF, cell/pointer
wraparound, nested loops, comments and Bash-read escape examples, ignored argv,
malformed brackets, 100,000-level nesting, output caps, external termination and
option/NUL rejection. The Wasm import allowlist is also asserted.

Initial verified results: **22 Worker checks and 13 upstream differential cases
passed** with Node 22.23.4. Tests exercise the actual production Worker script using
Node's Worker threads and local-file fetch adaptation. Browser integration must
also test the Worker in Chromium and the parent API's Stop/timeout behavior;
Node Worker success alone is not claimed to establish browser/UI compatibility.

Real sandboxed Chromium also passed direct Worker checks for the catalog fixture,
binary stdin/EOF, ignored argv, unmatched brackets, finite output truncation
(131,073 generated bytes, 131,072 retained), and external termination of `+[]`.
The parent app's UI Stop/timeout wiring is a separate integration check.
