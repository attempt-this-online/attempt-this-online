import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {chromium} from "playwright-core";

const [url, cdp] = process.argv.slice(2);
assert.ok(url && cdp, "Usage: node frontend/wasm/rustlang/smoke.mjs <static-page-url> <chromium-cdp>");
const catalog = JSON.parse(await readFile(new URL("../../../languages.json", import.meta.url), "utf8"));
const browser = await chromium.connectOverCDP(cdp);
const context = await browser.newContext();
const page = await context.newPage();
const requests = [];
context.on("request", request => requests.push(request.url()));
const text = bytes => Buffer.from(bytes).toString();
try {
  await page.goto(url);
  assert.equal(await page.evaluate(() => crossOriginIsolated), false, "No isolation headers needed");
  function run(code, input = [], options = [], programArguments = [], timeout = 20000) {
    return page.evaluate(({code, input, options, programArguments, timeout}) => new Promise(resolve => {
      const worker = new Worker(new URL("./wasm/rustlang-wasi.js", location.href));
      const stdout = [], stderr = [];
      let stdoutSize = 0, stderrSize = 0;
      const finish = result => {
        worker.terminate();
        clearTimeout(timer);
        resolve({...result, stdout, stderr, stdoutSize, stderrSize});
      };
      const timer = setTimeout(() => finish({type: "timeout"}), timeout);
      worker.onerror = event => finish({type: "error", message: event.message});
      worker.onmessage = ({data}) => {
        if (data.type === "stdout") {
          stdoutSize += data.bytes.length;
          stdout.push(...data.bytes.subarray(0, Math.max(0, 4096 - stdout.length)));
        } else if (data.type === "stderr") {
          stderrSize += data.bytes.length;
          stderr.push(...data.bytes.subarray(0, Math.max(0, 4096 - stderr.length)));
        } else finish(data);
      };
      worker.postMessage({language: "rust", code: new TextEncoder().encode(code),
        input: Uint8Array.from(input), options, programArguments, timeout: timeout / 1000});
    }), {code, input, options, programArguments, timeout});
  }
  const hello = catalog.rust.hello_world;
  const fixture = await run(hello.code);
  assert.equal(fixture.code, 0, JSON.stringify(fixture));
  assert.equal(text(fixture.stdout), hello.output);
  assert.equal(fixture.stderrSize, 0);
  console.log("PASS: original catalog fixture compiled, linked and executed");

  const io = await run(`use std::io::{Read, Write};
fn main() {
    assert!(cfg!(example = "enabled"));
    assert_eq!(std::env::args().collect::<Vec<_>>(), ["/ATO/exe", "", "a b"]);
    let mut bytes = vec![];
    std::io::stdin().read_to_end(&mut bytes).unwrap();
    assert_eq!(std::fs::read("/ATO/input").unwrap(), bytes);
    std::fs::write("scratch", &bytes).unwrap();
    assert_eq!(std::fs::read("scratch").unwrap(), bytes);
    std::io::stdout().write_all(&bytes).unwrap();
    std::io::stdout().flush().unwrap();
    std::io::stderr().write_all(&[254]).unwrap();
    std::process::exit(7);
}`, [255, 0, 254, 10], ["--edition=2024", "--cfg", 'example="enabled"', "-O"], ["", "a b"]);
  assert.equal(io.code, 7, JSON.stringify(io));
  assert.deepEqual(io.stdout, [255, 0, 254, 10]);
  assert.deepEqual(io.stderr, [254]);
  assert.deepEqual(io.truncated, [false, false]);
  console.log("PASS: byte stdin/stdout/stderr, flags, argv boundaries, VFS, nonzero exit");

  const invalid = await run("fn main() { unresolved_symbol(); }");
  assert.equal(invalid.type, "done", JSON.stringify(invalid));
  assert.notEqual(invalid.code, 0);
  assert.match(text(invalid.stderr), /cannot find function.*unresolved_symbol/);
  assert.match(text(invalid.stderr), /\/ATO\/code:1:/);
  const unsupported = await run(hello.code, [], ["--target=x86_64-linux-gnu"]);
  assert.equal(unsupported.code, 1, JSON.stringify(unsupported));
  assert.match(text(unsupported.stderr), /Unsupported browser Rust option/);
  console.log("PASS: rustc stderr on bad input and rejected host-target overrides");

  const caps = await run(`use std::io::Write;
fn main() {
    std::io::stdout().write_all(&vec![b'x'; 200000]).unwrap();
    std::io::stderr().write_all(&vec![b'y'; 200000]).unwrap();
}`);
  assert.equal(caps.code, 0, text(caps.stderr.slice(0, 512)));
  assert.deepEqual(caps.truncated, [true, true]);
  assert.equal(caps.stdoutSize, 131072);
  assert.equal(caps.stderrSize, 131072);
  console.log("PASS: 128 KiB per-stream caps");

  const infinite = await run('fn main() { eprint!("started"); loop { std::hint::spin_loop() } }', [], [], [], 7000);
  assert.equal(infinite.type, "timeout");
  assert.equal(text(infinite.stderr), "started");
  const fresh = await run(hello.code);
  assert.equal(fresh.code, 0);
  assert.equal(text(fresh.stdout), hello.output);
  console.log("PASS: worker termination and fresh execution");

  const allowed = new Set(["./", "./wasm/rustlang-wasi.js", "./wasm/wasi-host.js",
    "./wasm/assets/rustlang/rustc.wasm.gz", "./wasm/assets/rustlang/sysroot.pack.gz"].map(path => new URL(path, url).href));
  assert.deepEqual(requests.filter(request => !allowed.has(request)), []);
  console.log("PASS: only local static requests");
} finally {
  await context.close();
  await browser.close();
}
