import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {chromium} from "playwright-core";

const [url, cdp] = process.argv.slice(2);
assert.ok(url && cdp, "Usage: node frontend/wasm/fortran-probe/product-smoke.mjs <static-page-url> <chromium-cdp>");
const catalog = JSON.parse(await readFile(new URL("../../../languages.json", import.meta.url), "utf-8"));
const browser = await chromium.connectOverCDP(cdp);
const context = await browser.newContext();
const page = await context.newPage();
try {
  await page.goto(url);
  function run(code, input = [], options = [], programArguments = [], timeout = 24000) {
    return page.evaluate(async ({code, input, options, programArguments, timeout}) => {
      const worker = new Worker(new URL("./wasm/fortran-wasi.js", location.href));
      return new Promise((resolve) => {
        const stdout = [], stderr = [];
        let stdoutSize = 0, stderrSize = 0;
        const complete = (result) => {
          clearTimeout(timer);
          worker.terminate();
          resolve({...result, stdout, stderr, stdoutSize, stderrSize});
        };
        const timer = setTimeout(() => complete({type: "timeout"}), timeout);
        worker.onerror = (error) => complete({type: "error", message: error.message});
        worker.onmessage = ({data}) => {
          if (data.type === "stdout") {
            stdoutSize += data.bytes.length;
            stdout.push(...data.bytes.subarray(0, 4096));
          } else if (data.type === "stderr") {
            stderrSize += data.bytes.length;
            stderr.push(...data.bytes.subarray(0, 4096));
          } else {
            complete(data);
          }
        };
        worker.postMessage({language: "gfortran", code: new TextEncoder().encode(code),
          input: Uint8Array.from(input), options, programArguments, timeout});
      });
    }, {code, input, options, programArguments, timeout});
  }
  const text = (bytes) => Buffer.from(bytes).toString();
  const hello = catalog.gfortran.hello_world;
  const fixture = await run(hello.code);
  assert.equal(fixture.code, 0, JSON.stringify(fixture));
  assert.equal(text(fixture.stdout), hello.output);
  assert.equal(fixture.stderrSize, 0);
  console.log("PASS: original catalog fixture");

  const io = await run(`character c, arg*8
integer stat, n
call get_command_argument(1, length=n)
if(n/=0.or.command_argument_count()/=2) stop 31
call get_command_argument(2, arg)
if(arg/='a b') stop 32
do
 call fget(c,stat)
 if (stat/=0) exit
 call fput(c)
end do
call fputc(0, achar(42))
open(unit=21,file='scratch',access='stream',form='unformatted',status='replace')
write(21) achar(66)
close(21)
open(unit=22,file='scratch',access='stream',form='unformatted')
read(22) c
if(c/='B') stop 33
stop 7, quiet=.true.
end`, [255,0,254,10], ['-O1','-std=gnu'], ['', 'a b']);
  assert.equal(io.code, 7, JSON.stringify(io));
  assert.deepEqual(io.stdout,[255,0,254,10]); assert.deepEqual(io.stderr,[42]);
  assert.deepEqual(io.truncated,[false,false]); console.log('PASS byte stdin/out/err, argv, VFS, flags, status');
  const invalid = await run('not a valid statement');
  assert.equal(invalid.type, 'done'); assert.ok(invalid.code); assert.match(text(invalid.stderr),/code.f90/);
  const unresolved = await run('call frobnicate()\nend');
  assert.equal(unresolved.type, 'done'); assert.ok(unresolved.code); assert.match(text(unresolved.stderr),/undefined symbol: frobnicate_/);
  const unsupported = await run(hello.code, [], ['-fplugin=/oops']);
  assert.equal(unsupported.code,1); assert.match(text(unsupported.stderr),/Unsupported browser Fortran option/);
  console.log('PASS compiler/linker diagnostics and rejected options');
  const caps = await run(`character(1024) :: block
block=repeat('x',len(block))
do i=1,130
 write(6,'(A)') block
 write(0,'(A)') block
end do
end`);
  assert.equal(caps.code, 0, JSON.stringify({...caps,stdout:[],stderr:[]}));
  assert.deepEqual(caps.truncated,[true,true]); assert.equal(caps.stdoutSize,131072); assert.equal(caps.stderrSize,131072);
  console.log('PASS 128 KiB independent caps');
  const infinite = await run(`write(0,'(A)') 'started'
flush(0)
do
end do
end`, [], [], [], 14000);
  assert.equal(infinite.type,'timeout'); assert.equal(text(infinite.stderr),'started\n');
  const fresh = await run(hello.code);
  assert.equal(fresh.code, 0);
  assert.equal(text(fresh.stdout), hello.output);
  console.log("PASS: worker termination and fresh execution");
} finally {
  await context.close();
  await browser.close();
}
