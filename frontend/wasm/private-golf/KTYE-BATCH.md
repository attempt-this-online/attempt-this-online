# Modern K (ktye/i) batch profile

This profile runs the **actual unmodified K interpreter** from the March 28, 2026 [upstream release](https://github.com/ktye/i/releases), asset `383569638` associated with [`d1eaeffc287d3db3fa36a1f0641bc6989007d242`](https://github.com/ktye/i/tree/d1eaeffc287d3db3fa36a1f0641bc6989007d242). Its generated `k.c` has SHA-256 `25ddbd6bb11ff9fb0d4440cf7aefd21b33bb89bbe8f5044d4adfb387cabd4daa`. The [upstream reference](https://github.com/ktye/i/blob/d1eaeffc287d3db3fa36a1f0641bc6989007d242/readme.md) documents the CLI and dyadic `<` for writing. The left empty symbol writes to stdout, e.g. `` ` < "modern stdout\n" `` (no mandatory spaces). Bytes are written as given; a newline is not added by `<`.

**Do not publish.** The exact generated release asset still lacks a verified redistribution grant. The opt-in ATO `ktye` profile uses the current release and the documented `<` stdout syntax in its catalog sample. The existing diagnostic continues testing the old, unadapted invocation. **The retained legacy fixture remains red:** `` `0:"Hello, World!" `` runs with exit 0 and no stdout/stderr. Native and browser agree. It is not rewritten or counted as a pass.

## Reproduction on loopback

With Emscripten 3.1.69, frontend npm dependencies, a permitted copy of the exact source, and sandboxed Chromium:

```sh
private=$(mktemp -d)
source=/private/k.c
ATO_PRIVATE_GOLF=1 python3 frontend/wasm/private-golf/stage.py "$private/build" --k-c "$source"
ATO_PRIVATE_GOLF=1 python3 frontend/wasm/private-golf/stage-k-batch.py "$private/batch" --k-assets "$private/build"
cc "$source" -lm -o "$private/k-native"
python3 -u -m http.server 8000 --bind 127.0.0.1 --directory "$private/batch"
# In another terminal, with an existing sandboxed Chromium:
ATO_TEST_URL=http://127.0.0.1:8000 ATO_TEST_CDP=http://127.0.0.1:9222 \
  ATO_K_NATIVE="$private/k-native" node frontend/wasm/private-golf/smoke.mjs k_ktye_batch
```

An existing private build can replace the first command. The new stager requires opt-in, inputs and a destination outside the checkout, and matches the exact known `k.js` and `k.wasm` byte sizes and SHA-256 digests before staging with the Emscripten notice. It writes `private-receipt.json` for inspection. This run rebuilt both assets from original `k.c` and reproduced `681581b29605a63d55b0c027568c1aca79e78257e65617aeccd98f31414348ab` (JS), `63254405c51b0b424e13469cca6379af80ca657d9642390704b16edfca8a09ea` (Wasm). `ATO_K_NATIVE` is optional, but the paired native test was run and should be used for compatibility verification. Stop the loopback server and keep the result out of every static export.

## Exact adapter and limitations

- Use a fresh **classic dedicated Worker** at `k_ktye_batch.js` with `webvm-cli.js`, `k.js`, and `k.wasm` as siblings. Send the usual ATO worker request `{language: 'k_ktye', code: Uint8Array, input: Uint8Array, options: string[], programArguments: string[], timeout}`. Responses are `stdout` / `stderr` with byte arrays and `done` (exit `code`, `truncated` pair), or a worker `error`. TERM/Stop and deadline are host-side `worker.terminate()`, not in-guest features.
- The standard MEMFS host preserves `/ATO/code`, `/ATO/input`, `/ATO/options`, `/ATO/arguments` and cwd `/ATO/context`. The adapter creates `/ATO/code.k` as a symlink to `/ATO/code`; upstream decides what to execute by filename suffix. It calls upstream `main` with options, `/ATO/code.k`, then program args, adding a final bare `-e` only if no caller argument is exactly `-e`. The first `-e` optionally evaluates its successor and ends the CLI; without it the interpreter starts its REPL. Explicit `-e` is not duplicated and can cut off later args or skip the file, by design. Options and program arguments are forwarded unmodified, including empty and Unicode strings, and their NUL-separated files contain only caller values. The actual CLI pathname and implicit batch flag do differ from the original ATO invocation. In K, ordinary positional arguments are file inputs; they do not have generic `ARGV` semantics. This is a batch adapter, not a claim about interactive prompts, REPL EOF behavior, or a full Linux filesystem.
- Tested binary block read via `` <`$"/dev/stdin" `` with NUL and non-UTF-8 bytes and binary writes to both streams. This does not change the pinned interpreter's line-oriented `ReadIn` (`fgets` + `strnlen`), including its limitations with embedded NUL on that path. The browser caps stdout and stderr independently at 128 KiB without modifying interpreter writes. Malformed files can exit 0 silently; malformed `-e` expressions can emit diagnostic bytes on stdout and still exit 0. The host forwards that behavior; it does not invent an error classifier.

**Observed in sandboxed Chromium 156.0.8078.4 as `albedo-test`:** documented stdout, vector arithmetic, relative MEMFS reads/writes and a fresh filesystem, raw stdout and stderr, option precedence, Unicode/empty args and explicit bare `-e`, both syntax-diagnostic cases, exact VFS records and alias bytes, independent output caps, live Stop followed by a fresh successful run. Twelve cases were checked independently with the native build; the native tight loop exceeded its deadline. Requests outside the loopback site and to `/api/` are disallowed by the browser test. The browser and native tests both record the original fixture separately as **RED**.

### ATO host integration test

`ATO_K_NATIVE=/path/to/k-native node frontend/wasm/private-golf/app-batch-smoke.mjs PRIVATE_STAGE SANDBOXED_CHROMIUM_CDP` serves only the staged assets on loopback. It transpiles `frontend/lib/api.ts` with a private registry entry and nonempty base path and replays the parity suite through `runLocal` (including output caps, Stop and fresh worker recovery). The optional `product` argument exercises the actual `out/wasm` layout instead of the standalone layout. The legacy fixture is a separate, intentionally red result.

### Opt-in static ATO build

After producing the standalone verified stage, set `ATO_WASM_PORTS=ktye`,
`ATO_WASM_EXPERIMENTAL=1`, and `ATO_KTYE_BUILD=/absolute/path/to/batch` when
running the frontend build. The stager does not download the runtime. It
checks the locked JS/Wasm SHA-256 digests and keeps the attribution and toolchain
notice alongside the assets. The otherwise empty profile is omitted when not
selected. The modern catalog sample and full native/browser parity suite
passed against the staged static build.
