# Rakudo static resolver

The host build is unmodified. NQP `src/NQP/World.nqp::libs` emits
`loadlib(path, path)` followed by `loadext(path, symbol)` for `--vmlibs`;
`rakudo.moarvm` contains `dynext/libperl6_ops_moar.so` and `Rakudo_ops_init`.

An initial variant that called the authentic linked `Rakudo_ops_init` at VM
startup still failed deserialization because the original `loadlib` operation
was rejected. The replacement variant exposes one actual static handle for the
exact compiled operand pair, with a one-entry symbol table pointing to the real
Wasm function. The ordinary MoarVM extension registry resolves and calls it;
no stub extension op or success-only load is installed. No `.so` is staged in
the browser. Other DLL paths and NativeCall are still rejected, and unknown
symbols resolve to null. The handle does not allocate or load a file.

The linked source is byte-for-byte `src/vm/moar/ops/perl6_ops.c` from the Rakudo
2026.11 release, copied as `src/rakudo_ops.c` into the patched MoarVM tree for
its normal Emscripten compile/link recipe. The proof does not establish a
general browser dynamic loader.
