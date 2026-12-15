# Rebuild the private Scala.js bridge and byte-stream helper

This recipe uses the **published, SHA-pinned** LiveCodes `@live-codes/scala-wasm@0.1.2` browser Dotty 3.8.3 bootstrap and Scala.js 1.20.2. It builds `../Bridge.scala` and `../AtoByteStreams.scala` using the existing `../build-worker.js`. It neither recompiles upstream Dotty from source nor compiles or embeds any user submission. Keep all generated files outside the checkout; this is not a release stage or redistribution clearance. See [the corresponding-source inventory](../source/README.md) for the separate ancestry/notice gate.

## Offline inputs and tools

Put these four immutable files in a private cache, using the exact URLs, byte lengths (where specified), and digests in [the parent asset lock](../assets.lock.json) (`npm.tarball`, `npm_sha256`, and `bridge_build_inputs.maven`):

- `scala-wasm-0.1.2.tgz` from the exact npm tarball URL;
- `scalajs-linker_sjs1_2.13-1.20.2.jar`;
- `scalajs-linker-interface_sjs1_2.13-1.20.2.jar`;
- `scalajs-ir_sjs1_2.13-1.20.2.jar`.

No command below downloads those inputs. Use Python 3.11+, Info-ZIP `unzip`, Node with the frontend's lock-installed `playwright-core`, and a fresh JSPI-capable, sandboxed Linux Chromium. The retained build used sandboxed Chrome for Testing `156.0.8078.4`. Do not add a remote CDN, external server, or `--no-sandbox`. Use a private test user/profile, loopback-only OS network namespace (host drivers and browser in that same namespace), and the existing deny-proxy arrangement for background traffic. The launcher checks Linux renderer UID, seccomp and no-new-privileges; it does not create that namespace or launch the browser for you.

## Prepare, rebuild once, verify

From the repository root, set `CACHE` to the input directory and `SCRATCH` to a new private scratch directory **outside** this repository. Leave the following input site unchanged after preparing it. The first step independently reads each of the 1,971 `.sjsir` inputs via Python ZIP/CRC and Info-ZIP, then verifies exact packed/index hashes and hashes of the npm members it extracts. The only build-serving files are the allowlisted outputs of `prepare.py`.

```sh
REBUILD=frontend/wasm/scala3-js/rebuild
python3 "$REBUILD/prepare.py" prepare "$CACHE" "$SCRATCH/site"
python3 "$REBUILD/serve.py" "$SCRATCH/site"  # prints its loopback port
```

In another shell **inside the same isolated namespace**, use the port printed above and the port of the fresh Chromium CDP listener:

```sh
node "$REBUILD/build.mjs" "$HTTP_PORT" "$CDP_PORT" "$SCRATCH/output"
python3 "$REBUILD/prepare.py" verify "$SCRATCH/output"
```

The driver enforces one 420-second Worker deadline and a separate 422-second host deadline. Budget 512 MiB incremental disk, >20 GiB root free and >2 GiB available memory, as in the retained private experiment; enforce these externally while running, then close the server and dedicated browser. This is a serial, offline build-time bootstrap, not the application run deadline. The requested output directory appears only after both hashes match; `build-receipt.json` records actual progress and hashes. If output hashes differ, bounded outputs and their receipt are retained under the separate private `NEW_OUTPUT_DIR.mismatch` path, and the command fails. Do not retry with weaker validation or change pins to accommodate drift.

| Asset | Bytes | SHA-256 |
| --- | ---: | --- |
| `linker-ir.pack` | 8,251,099 | `9d80547bdb2e4135c4e30520c957f42ac960f5b2835f43a5f2742a8d2980ee4f` |
| `linker-ir.json` | 448,870 | `7d646c918ffa5f9bdd7ad53823b26b0a67f968e91017ea40144c0d1ac3fc57e3` |
| `bridge.mjs` | 14,285,862 | `855e1d0498374c385308703ad2bc386b3974fdd11dd5524ac7b5ee46e77f69b4` |
| `helper-ir.json` | 9,822 | `60483efdaea946f73aa9ac65a4baab884a745e1d92cb09f65314480cc4b568b0` |

## Evidence and remaining gap

The original browser bootstrap completed in about 62 seconds. One fresh replay through this portable driver then reconstructed the exact IR pack/index and produced **byte-identical `bridge.mjs` and `helper-ir.json`** from the four locked archives. Sandbox-verified Chrome for Testing `156.0.8078.4` completed in 67.642 s Worker time (71.749 s under the independent host watchdog). The isolated namespace had only loopback and no IPv4 or IPv6 main routes; the allowlisted server recorded 27 successful GETs and the deny proxy recorded none. Peak allocated scratch was 50,105,344 bytes, including the prepared build inputs; both output hashes also passed `prepare.py verify`.

This establishes reproducibility of the two app-owned generated outputs using the pinned published bootstrap, not a reconstruction of the npm package or recovery of its unavailable original packaging commit. It is not public Scala.js admission.
