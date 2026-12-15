# GCC Objective-C / Objective-C++ on wasm32-WASI (opt-in)

Genuine GCC 17 development frontends `cc1obj` and `cc1objplus`, from the same
public [GCC Wasm fork and dependency locks](../gcc/lock.json) used for the C
port (`762c13c12af93bc43d934c0111e4df4c82418bd2`). Objective-C++ reuses the
[C++ browser-host build](../gxx/README.md). These are not the original Linux
GCC 11 environment, and no Clang frontend compiles user code or libobjc here.
The browser toolchain uses the existing Emscripten 3.1.69 host, pinned WABT
assembler, browser LLD and WASI sysroot, not a Linux Objective-C environment.
GCC is GPLv3+; GNU libobjc is GPLv3+ with the GCC Runtime Library Exception.
The matching source archives/notices are listed in [the C port](../gcc/README.md).
The patches in this directory are the additional corresponding source for the
GCC frontends and GNU libobjc. Do not publish the temporary binaries alone.

## Result in sandboxed Chromium as `albedo-test`

- Both original `languages.json` fixtures returned exit 0 with exactly
  `Hello, World!\n` and empty stderr.
- Both patched frontends returned exit 0 on [dispatch.m](dispatch.m). The
  genuine GNU runtime registered the class, ran `+load` and `+initialize`
  once each, and dispatched both its class method and three distinct instance
  methods. Object-pointer, `double`, and `void` nil sends all evaluated the
  runtime-dependent receiver and argument exactly once, but did not call an
  implementation. The `.mm` case exercises a C++ template inside a method.
- The identical test with unpatched `cc1obj` and the same linked GNU libobjc
  traps with `function signature mismatch`. See also the smaller
  `nil_method` isolation probe below.

`wasm-typed-nil.patch` applies at GCC's GNU runtime typed message lowering, not
in JavaScript. It uses the existing saved receiver, branches on nil, evaluates
converted arguments, and produces a value of the call's type. A non-nil
receiver still goes through `objc_msg_lookup` and the typed indirect call.
It is Wasm-target-only and does not change `super` lookup or the direct
`objc_msg_lookup` API. Aggregate, vararg, C++ nontrivial return and cleanup
semantics are not established by this regression.

`wasm-libobjc.patch` removes unused internal C++ compiler headers from the
runtime C build, invokes `+load`/`+initialize` through their `void (id, SEL)`
signatures, and reports unsupported default forwarding before any invalid
indirect call. The typed forwarding hook APIs are not removed. The probe
archive is single-threaded, without GC, exception support, or GNUstep, and
uses LLD `--whole-archive` so `Object` and its registration constructor are
present before the program runs. Neither branch fabricates dispatch in JS.

## Class links and limits

`wasm-class-markers.patch` fixes the original duplicate linker symbol for
named sends to classes implemented in the same translation unit. At GCC's
GNU metadata emission it skips only the redundant link-forcing reference,
not the class definition or runtime class-reference translation. External
references still emit an archive-driving marker. Both frontends passed
named class sends, class and instance `super` sends, and a cross-unit test
with the superclass compiled separately in the browser. The original
compiler emitted both import and definition of `__objc_class_name_Counter`
for the named-send fixture, which LLD rejected. The separate-TU test is a
probe capability, not a feature of the one-file ATO worker.

## Opt-in staging

```sh
python3 frontend/scripts/stage-gxx.py
python3 frontend/scripts/stage-objc.py [destination] [--support path/to/gxx/assets]
```

The default destination is `frontend/public/wasm/assets/objc`. The stager
verifies every binary and supporting source archive against `lock.json`;
copy the **whole** leaf when publishing it, including licenses and source.
It is about 261 MiB on disk including accompanying source. Per run the
worker fetches only the chosen frontend (about 31–36 MiB compressed), the
shared assembler/linker/sysroot payloads and ~113 KiB of GNU libobjc. The
worker is `objc-wasi.js` for both language IDs; staging does not edit the
registry or install native GCC at runtime. Both variants default to `-O1`
and accept validated standards/optimization/warnings/macros and `-lobjc`
or `-lm`. The Objective-C++ variant uses pinned WASI libc++ 22 rather than
GNU libstdc++ and defaults to GNU++17 without exceptions; no GNUstep,
threads, arbitrary linker flags, external programs or multiple source files
are supported. Compiler memory is limited to 512 MiB, executable memory
256 MiB, and stdout/stderr to 128 KiB per stream. Do not treat this as full
Linux GCC or Apple Objective-C compatibility.

## Run the probe again

The retained local test inputs are under `/tmp/ato-objc-0ibzydp6`: `site/`
has a probe-only asset set, `gcc/` and `gxx/gcc/` are sparse overlays pointing
at prior host build objects, `sources/` contains the patched frontend source,
`libobjc/` contains GNU target source/objects, and `target/` is the existing
packed WASI sysroot unpacked for the native-host compiler. See [build notes](build-notes.md)
for the incremental build. Serve the retained site on loopback with
`python3 -m http.server 8765 --bind 127.0.0.1 --directory /tmp/ato-objc-0ibzydp6/site`,
then run from the repo (with `frontend` dependencies installed):

```sh
node frontend/wasm/objc/dispatch-smoke.mjs http://127.0.0.1:8765/ "$sandboxed_chromium_cdp"
node frontend/wasm/objc/dispatch-smoke.mjs http://127.0.0.1:8765/ "$sandboxed_chromium_cdp" staged
```

The first command tests both unpatched controls and separate translation
units in the diagnostic worker. The second runs the opt-in leaf through the
single-file worker, with the local `site/wasm/objc-production-wasi.js` name
pointing at `frontend/public/wasm/objc-wasi.js`.

## Original runtime isolation probe

Use the existing staged GCC worker (see `../gcc/README.md`), a sandboxed Chromium CDP URL, and the extracted source tree at commit `762c13c12af93bc43d934c0111e4df4c82418bd2`:

```sh
node frontend/wasm/objc/probe.mjs "$url" "$cdp" "$gcc_src"
```

This is a runtime isolation test, **not an Objective-C frontend or catalog test**. It compiles the fork's actual `nil_method.c` with its two headers inlined via the existing browser-hosted GCC C frontend, WABT and LLD. A volatile function pointer prevents optimizing away indirect dispatch. In sandboxed Chromium the matching `(id, SEL)` call returned zero; the `(id, SEL, int)` call trapped with `function signature mismatch` instead of returning nil. Both used `-O1` and independent workers. No Clang replacement or compiler tree copy was made.
