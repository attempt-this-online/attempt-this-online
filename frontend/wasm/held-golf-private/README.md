# Private-only normal-build Husk and J-uby adapters

These adapters generate the actual held runtime from operator-supplied, lawfully held source files. **There is no redistribution clearance. Do not deploy or publish this build.** No downstream override, fallback interpreter, embedded upstream source, existing PoC bundle, or prebuilt held runtime is used. Use a disposable checkout and a private loopback static server; the marker and opt-ins are accidental-exposure guardrails, not a publication mechanism.

In the isolated checkout root, after preparing verified source and toolchain inputs:

```sh
export ATO_PRIVATE_BUILD_ROOT="$PWD"
printf 'ATO private build; do not deploy\n' > .ato-private-build
export ATO_WASM_EXPERIMENTAL=1 ATO_PRIVATE_HUSK=1 ATO_PRIVATE_J_UBY=1
export ATO_HUSK_ARCHIVE=/private/Husk-03b3cf96.tgz
export ATO_HUSK_TOOLCHAIN=/private/haskell-cache/toolchain
export ATO_J_UBY_FUNC=/private/J-uby/func.rb
export ATO_WASM_PORTS=ghchost,husk-private,ruby,j-uby-private
# The Python group is unrelated; disable it for this focused private build.
export ATO_WASM_PYTHON=0
cd frontend
npm run build
```

The scheduler must run `ghchost` before `husk-private` and `ruby` before `j-uby-private`. The two individual stagers also validate the exact marker, profile flags, empty scheduler destination and external inputs. Prepare the separate relocated Husk build toolchain with the checksum-pinned `stage-haskell.py` recipe using an external `ATO_HASKELL_CACHE`; the private adapter accepts only the resulting relocated 9.10.3.20260731 toolchain and does not download one. The ordinary `ghchost` stage still supplies the 9.14 browser assets and uses its own pinned cache. Starting the above workflow with empty shared caches can require large toolchain downloads; populate verified caches first if storage or network is restricted.

| Private profile | Exact source input | Asset separation |
|---|---|---|
| `husk-private` | Barbuz/Husk `03b3cf96e93824075cc70cef4bb3fd7242bd2ad0`, archive SHA-256 `83351f8c765213683385f7d82765b742a72bdbd15c4f5833a62dae045a8e1884` | Generator Wasm built from the pinned source with the standalone harness's handoff, original dictionary bytes and adapted support modules in `assets/husk-private/`; shared GHC is read through an absolute worker-relative `assets/ghchost/` URL. No symlink or copy of the preexisting private profile. |
| `j-uby-private` | cyoce/J-uby `d95e2d0786ee639a7cf63f48a1404d657c56fbcd`, exact 6,304-byte `func.rb`, SHA-256 `f37c4674ebe99857811e9f9bfb4ba46e209c0ad7fb8c4086218949170cf23a5b` | Private VFS overlay under `assets/j-uby-private/` (original extension plus `Fixnum` compatibility prelude). A dedicated classic worker wraps the existing Ruby worker's argv and VFS loader. The Ruby executable and ordinary Ruby pack are shared and unmodified. Caller NUL-separated files contain only caller values. |

Each leaf has a private output hash receipt. The worker option ordering, raw bytes and one-worker-per-run cancellation design are the same as the prior standalone harnesses. The new integration was checked by focused guard/packaging tests and source inspection; it is not a new end-to-end catalog result. After a successful private build, before any use beyond prior harness evidence, run both original fixtures and focused CLI/Stop cases in sandboxed Chromium on loopback. `python3 frontend/scripts/test-private-golf-stages.py` needs no protected input or downloads.
