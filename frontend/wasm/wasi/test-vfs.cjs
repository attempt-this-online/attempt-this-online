// node test-vfs.cjs /tmp/test-vfs.wasm
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
require('../../public/wasm/wasi-host.js');
(async () => {
  const module = await WebAssembly.compile(readFileSync(process.argv[2]));
  const result = await runWasi(module, {
    args: ['test-vfs'], cwd: '/ATO/context', env: ['PWD=/ATO/context'],
    write(fd, bytes) { (fd === 2 ? process.stderr : process.stdout).write(bytes); },
  });
  assert.equal(result.code, 17);
  assert.deepEqual(result.readFile('result'), Uint8Array.of(111, 107));
  assert.equal(result.readFile('moved'), undefined);
  console.log('ok WASI cwd, file create/pread/seek/truncate/rename/unlink, symlinks, directory listing, and allocation ceiling');
})().catch(err => { console.error(err); process.exitCode = 1; });
