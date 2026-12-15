# Funky2 v1.1 — private local profile; do not deploy

The pinned [upstream archive](https://codeload.github.com/TehFlaminTaco/Funky2/tar.gz/refs/tags/v1.1)
contains no identifiable redistribution license. The build requires a locally supplied archive and explicit private-use opt-in. Do not copy upstream sources, compiled assemblies, or this build's static asset tree into a public release. The worker and host here contain no upstream interpreter code. The built tree includes .NET's license and third-party notices; they do not license Funky2.

The original parser, evaluator, CLI, math, string, list, events, clock and file I/O run on single-threaded Mono .NET 10.0.15 (not .NET Core 3.0). Graphics (Windows only upstream) and audio are unavailable. Invariant-globalization regex/number behavior, clock and error stacks may differ. The Wasm assembly search directory maps to `/ATO/context`. The upstream `io.stdin` list has no read method; use the original `io.open("/ATO/input").readall()` path, including NULs and UTF-8. Runner argv is options, `/ATO/code`, program arguments. Caught Funky errors write stderr and return zero as upstream; unhandled CLI errors return 134. Each run uses a fresh worker, private in-memory files and no host execution API. Output limit is 128 KiB per stream; native heap maximum is 256 MiB; caller terminates the worker on deadline.

Use a private scratch directory outside the checkout. Install the exact SDK/workload as in [managed](../managed/README.md).

```sh
export ATO_DOTNET=/path/to/sdk/dotnet ATO_PRIVATE_FUNKY2=1
export ATO_FUNKY2_ARCHIVE=/private/path/to/Funky2-v1.1.tar.gz
www=$(mktemp -d)
mkdir -p "$www/wasm"
python3 frontend/scripts/stage-legacymes.py "$www/wasm/assets/legacymes"
cp frontend/public/wasm/legacymes-funky2.js "$www/wasm/"
printf '<!doctype html><title>Private test</title>' > "$www/index.html"
python3 -m http.server 8000 --bind 127.0.0.1 --directory "$www"
# In another terminal, with ATO_TEST_CDP or ATO_CHROMIUM set:
ATO_TEST_URL=http://127.0.0.1:8000 node frontend/wasm/legacymes/smoke-funky2.mjs
```

The `funky2` registry contract is `{ "worker": "legacymes-funky2", "options": true }`
with the worker under `wasm/` and its assets under `wasm/assets/legacymes/funky2/`.
No shared registry or public export is changed by the stage. The catalog fixture is
exactly `print("Hello, World!")` → UTF-8 `Hello, World!\n`. The focused test also
checks empty/Unicode argv, options preceding the filename, exact stdin-file bytes
for valid UTF-8 and NUL, language errors, CLI file errors, a UTF-8 sequence cut at
the byte cap, and termination of a busy worker after it has started producing output.
The .NET text path is not a general binary passthrough for invalid UTF-8.

Upstream: TehFlaminTaco/Funky2 v1.1, commit
`27fc5a44f0ab23af9a80f8ef10c2cd7d66d0a897`, archive SHA-256
`f6cec2fdf0df19b587bbf4abf0876ba980c24fa65ba84af2d26e58d70af0bef5`.
Build toolchain: .NET SDK and wasm-tools workload set 10.0.404; browser runtime
10.0.15 (Mono); Emscripten 3.1.56. Use the existing SDK/workload cache; installing
it again costs much more disk than reusing the ~2 MiB staged profile. Serve only
on loopback; stop the server when finished.
