# Private GNU GCC 11 browser candidate

`gdc`, `gnat`, and `go_gcc` use the untouched ATO runners, GNU GCC 11.3.0-12 (Debian Bookworm ARM64), and the Unkernel Chromium Linux guest. This is **not native Wasm** and does not reproduce the original rolling Arch AMD64 image. The loader is independent from other Unkernel profiles. See [source and notice status](SOURCE-NOTICES.md).

**Do not publish this profile or a build containing its assets.** Disabled by default. For an explicitly isolated private staging job, supply an external directory containing plain regular files named `unkernel-0.3.0-261211-8c60aa6.tgz`, `debian.erofs`, and `bookworm-gnu-union-1280m.ext4`. Obtain the exact verified inputs from the approved custodian; `assets.lock.json` describes the bytes. This checkout does not build or fetch the sealed root image. Do not copy developer scratch paths into build configuration. Trusted guest provisioning is separate from application staging. Example (private disposable export only):

```sh
export ATO_PRIVATE_UNKERNEL_GCC=1
export ATO_UNKERNEL_GCC_INPUTS=/absolute/path/to/verified-inputs
export ATO_WASM_PORTS=unkernel-gcc
npm run build
```

The stager validates exact logical lengths and SHA-256, copies only the needed SDK code/kernel and original notices, stages the tracked runners by hash, and installs the leaf atomically. The result requires about **1.35 GiB logical** in the stage; a bundler/copy can expand sparse ext4 holes; allow space for independent source/stage/export copies. Do not publish/reuse an old export. Same-origin HTTPS (or local secure context), JSPI and COOP/COEP, stable ETag/Last-Modified and exact Content-Length/Content-Range with identity-encoded image reads required. Paths are relative to the Worker’s hosted base path; root/distro URLs carry content digests. Browser range guards are not a full-image digest proof; serve only the exact stage bytes.

Each invocation has one inline VM in a dedicated ATO Worker with an outer 60s timeout and Stop by Worker termination, 1 guest CPU/768 MiB; read-only disk, nonpersistent bounded guest tmpfs and an unprivileged chroot, no guest net or host filesystem backend. Caps: 128 KiB each code/stdin/output stream, 128 args per vector/16 KiB encoded across both vectors, 4 MiB per Range response, 192 MiB image requests cumulatively; stderr bytes and truncation flags remain distinct. The outer renderer can use more memory than the guest allocation. No claims are made about unsafe or unsupported engine modes. Browser interoperability, actual staged all-three cold catalog, nontrivial compiler input/options, user Stop/quiescence and served-hosted isolation are release gates, not inferred from private provisioning receipts.
