// No protected runtime files are stored here. The native oracle is user-supplied.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

const bytes = value => Array.from(Buffer.from(value));
const result = (stdout, truncated = [false, false], stderr = []) => ({
  stdout: bytes(stdout), stderr: bytes(stderr), code: 0, truncated,
});
const binary = [0, 255, 65, 10];
const short = '`<"modern stdout\n"';
const loop = '`<8192#"r";while[1;0]';
const cases = [
  { name: 'documented stdout', code: short, output: 'modern stdout\n' },
  { name: 'vector transform and reduction', code: 'a:2 3 4;`<($+/a*a),"\n"', output: '29\n' },
  { name: 'working-directory file round-trip', code: '`relative<"roundtrip";`<<`relative', output: 'roundtrip' },
  { name: 'fresh worker / no previous file', code: '`<<`relative', output: '' },
  { name: 'raw block stdin/stdout', code: '`<<`$"/dev/stdin"', input: binary, output: binary },
  { name: 'raw stderr separate from stdout', code: '(`$"/dev/stderr")<<`$"/dev/stdin";`<"ok\\n"',
    input: binary, output: 'ok\n', stderr: binary },
  { name: 'option before file', code: short, options: ['-e', '6*7'], output: '42\n' },
  { name: 'Unicode argument evaluated after file by upstream -e', code: short, args: ['-e', '`<"λ\n"'],
    output: 'modern stdout\nλ\n"λ\\n"\n' },
  { name: 'empty argument after -e', code: short, args: ['-e', ''], output: 'modern stdout\n' },
  { name: 'caller-provided bare -e', code: short, args: ['-e'], output: 'modern stdout\n' },
  { name: 'upstream read of malformed script', code: '(2+', output: '' },
  { name: 'upstream diagnostic in expression mode', code: short, options: ['-e', '(2+'], output: '2+\n' },
];

function nativeRun(executable, item, { timeout = 3000 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ktye-native-'));
  try {
    writeFileSync(join(dir, 'code'), item.code);
    symlinkSync('code', join(dir, 'code.k'));
    writeFileSync(join(dir, 'input'), Buffer.from(item.input ?? []));
    const argv = [...item.options ?? [], 'code.k', ...item.args ?? []];
    if (!argv.includes('-e')) argv.push('-e');
    const out = join(dir, 'stdout');
    const err = join(dir, 'stderr');
    // K reopens /dev/stdin and /dev/stderr. Node's spawnSync pipe may be a
    // socketpair and cannot be reopened on Linux; redirect to regular files.
    const fds = [openSync(join(dir, 'input'), 'r'), openSync(out, 'w'), openSync(err, 'w')];
    let p;
    try { p = spawnSync(executable, argv, { cwd: dir, stdio: fds, timeout }); }
    finally { fds.forEach(fd => closeSync(fd)); }
    return { ...p, stdout: readFileSync(out), stderr: readFileSync(err) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export async function testKBatch(run, legacy) {
  const executable = process.env.ATO_K_NATIVE;
  if (executable) assert.ok(isAbsolute(executable), 'ATO_K_NATIVE must be an absolute path');
  for (const item of cases) {
    const expected = result(item.output, undefined, item.stderr);
    assert.deepEqual(await run(item.code, item), expected, item.name);
    if (executable) {
      const p = nativeRun(executable, item);
      assert.ifError(p.error);
      assert.deepEqual({ stdout: bytes(p.stdout), stderr: bytes(p.stderr), code: p.status, truncated: [false, false] },
        expected, `native: ${item.name}`);
    }
  }
  const spec = {
    code: '`<<`$"/ATO/options";`<<`$"/ATO/arguments"', options: ['/ATO/input'], args: ['λ', ''], input: binary,
  };
  assert.deepEqual(await run(spec.code, spec), result('/ATO/input\0λ\0\0'), 'VFS keeps the exact option/arg byte records');
  const alias = '`<($(<`$"/ATO/code")~<`$"/ATO/code.k"),"\n"';
  assert.deepEqual(await run(alias), result('1\n'), 'script alias exposes the original file bytes');
  assert.deepEqual(await run('`<131073#"q";(`$"/dev/stderr")<131073#"e"'),
    result('q'.repeat(131072), [true, true], 'e'.repeat(131072)), 'independent output caps');
  assert.deepEqual(await run(loop, { stopAfterStdout: true }), { stopped: true, stdout: Array(4096).fill(114) });
  assert.deepEqual(await run(short), result('modern stdout\n'), 'fresh worker after cancellation');
  if (executable) {
    const cancelled = nativeRun(executable, { code: loop }, { timeout: 750 });
    assert.equal(cancelled.error?.code, 'ETIMEDOUT', 'native loop is not a terminating program');
    assert.ok(cancelled.stdout.length >= 4096 && cancelled.stdout.every(b => b === 114), 'native loop started');
    console.log(`ok native K: ${cases.length} modern cases and a real timeout control`);
  }
  console.log('ok K batch: documented stdout, unrelated scripts, byte stdio, options, args, VFS, diagnostics, cap, Stop and recovery');

  const got = await run(legacy.code);
  const expected = result(legacy.output);
  assert.deepEqual(got, result(''), 'observed red legacy compatibility: no bytes; status 0');
  assert.notDeepEqual(got, expected, 'must not count the original fixture as passing');
  if (executable) {
    const p = nativeRun(executable, { code: legacy.code });
    assert.ifError(p.error);
    assert.deepEqual({ stdout: bytes(p.stdout), stderr: bytes(p.stderr), code: p.status }, { stdout: [], stderr: [], code: 0 });
  }
  console.log(`RED legacy fixture (expected mismatch, not a catalog pass): wanted ${JSON.stringify(legacy.output)}, got no bytes (status 0)`);
}
