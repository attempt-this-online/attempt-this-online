# Brainfuck dialects in the browser

This freestanding WebAssembly VM is an independent semantic implementation in
ATO (AGPL-3.0; see `LICENCE.txt`) rather than a build of the upstream scripts.
Behavioral reference: [TryItOnline/brainfuck at
9ef9a92460bae60188ce45a0ac64c8fb8d0898f8](https://github.com/TryItOnline/brainfuck/tree/9ef9a92460bae60188ce45a0ac64c8fb8d0898f8),
which is the revision in the ATO image recipe. The GitHub archive for that
revision has SHA-256 `92cbbd2f641e4d00f6a90da9f2c28f97b3007bb524379f0041d1c182a0a20bec`.
The inspected source does not specify a redistribution license; it is not
bundled. Rebuild uses ATO's shared pinned WASI SDK 34.0; no SDK code or runtime
libraries are linked into this module.

All dialects use 65,536 wrapping 8-bit cells. Brainbool supports `-b` (read
raw input bytes MSB first, with 1 bits on EOF) and `-B` (pack output MSB first,
discarding an incomplete final byte); it accepts combined short flags. Other
dialects ignore program arguments and reject interpreter options. For Brainbool,
option-like arguments after the code are also parsed, as in GNU getopt, but
selecting another input file or passing an unknown option is unsupported. In
Alphuck only `aceijops` are commands; literal Brainfuck punctuation is ignored.
In TinyBF direction is a compile-time state and applies even to dead blocks.
Random Brainfuck uses browser Web Crypto in place of `/dev/urandom`; streams
are intentionally nondeterministic and Web Crypto failure reports a Worker error.

This worker reads byte arrays, does not expose a host filesystem, compiles to
internal bytecode before executing, and reports malformed blocks with its own
errors rather than reproducing compiler diagnostics. The source cap is 4 MiB,
Wasm memory is capped at 32 MiB, and the worker sends at most 128 KiB per output
stream. Output is buffered in 4 KiB chunks. Timeout/cancellation is managed by
terminating the disposable worker.

## Differential tests

On Linux with GNU coreutils, Bash, GNU getopt/grep, cc and Node.js:

```sh
assets=$(mktemp -d)
ref=$(mktemp)
python3 frontend/scripts/stage-tiny.py "$assets"
curl -fsSL 'https://github.com/TryItOnline/brainfuck/archive/9ef9a92460bae60188ce45a0ac64c8fb8d0898f8.tar.gz' -o "$ref"
node frontend/wasm/tiny/test.mjs "$assets" "$ref"
rm -rf "$assets" "$ref"
```

The harness checks the archive hash before running the native translators and
compares exit status and raw stdout/stderr for the original seven catalog fixtures
and additional dialect-specific cases. It separately checks the entropy bridge,
output and source caps, and option validation.
