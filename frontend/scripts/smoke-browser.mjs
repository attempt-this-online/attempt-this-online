// Start a static server serving frontend/out, then set ATO_TEST_URL to its base URL.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { deflateRawSync } from 'node:zlib';
import { encode } from '@msgpack/msgpack';
import { chromium } from 'playwright-core';
import { runSmokeWorker } from './smoke-worker.mjs';
import { runChapelSmoke } from './smoke-chapel.mjs';
import { check106, exact106, usesChapel, verify106 } from './smoke-target.mjs';
import { elmGate, isPreviewRequest, isRakuGlue } from './smoke-requests.mjs';

const base = new URL(process.env.ATO_TEST_URL || 'http://127.0.0.1:8000/');
if (!base.pathname.endsWith('/')) base.pathname += '/';
const readJSON = async name => JSON.parse(await readFile(new URL(name, import.meta.url), 'utf8'));
const requested = process.argv.slice(2);
const full106 = exact106(process.env, requested);
const [registry, catalog] = await Promise.all([
  process.env.ATO_TEST_REGISTRY
    ? JSON.parse(await readFile(process.env.ATO_TEST_REGISTRY, 'utf8'))
    : readJSON('../lib/wasm-runtimes.generated.json'),
  readJSON('../../languages.json'),
]);
if (full106) check106(catalog, registry);
if (process.env.ATO_TEST_EXPECT_104 === '1') {
  assert.equal(requested.length, 0, 'Use the full smoke suite for the 104-runtime target');
  const expected = Object.keys(catalog).filter(id => id !== 'chapel' && id !== 'dyalog_apl').sort();
  assert.equal(expected.length, 104, 'The 104-runtime acceptance target needs review after a catalog change');
  const actual = Object.keys(registry).sort();
  const missing = expected.filter(id => !Object.hasOwn(registry, id));
  const extra = actual.filter(id => !expected.includes(id));
  assert.ok(!missing.length && !extra.length,
    `104-runtime target mismatch: missing=${missing.join(',') || 'none'}; extra=${extra.join(',') || 'none'}`);
}
for (const language of requested) assert.ok(Object.hasOwn(registry, language), `Not staged: ${language}`);
// Match the editor’s 60-second run window for release verification.
const fixtureTimeout = Number(process.env.ATO_TEST_FIXTURE_TIMEOUT || 60_000);
assert.ok(Number.isInteger(fixtureTimeout) && fixtureTimeout > 0 && fixtureTimeout <= 60_000,
  'Fixture deadline must be between 1 and 60000 ms');
if (process.env.ATO_TEST_EXPECT_104 === '1') {
  assert.equal(fixtureTimeout, 60_000, 'The 104-runtime acceptance suite requires the editor deadline');
}
const external = process.env.ATO_TEST_CDP;
const browser = external
  ? await chromium.connectOverCDP(external)
  : await chromium.launch({ executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true });
try {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  const escaped = [];
  let rakuHash, glueCheck, elm;
  const extraFixtures = { backhand: { code: "\"ol!,ld elWHro\"", output: 'Hello, World!' }, labyrinth: { code: '72.101.108:..111.44.32.87.111.114.108.100.33.@', output: 'Hello, World!' } }; // Upstream Labyrinth example
  context.on('request', request => {
    const url = new URL(request.url());
    if (isPreviewRequest(url, base)) return;
    if (elm && url.protocol === 'blob:' && elm.observe(request)) return;
    if (rakuHash && !glueCheck && url.protocol === 'blob:') {
      // Only one import during the Raku fixture. Missing/unreadable bodies fail closed.
      glueCheck = isRakuGlue(request, base, rakuHash).catch(() => false);
    } else escaped.push(request.url());
  });
  await page.goto(base.href);
  const failures = [], passed = [];
  let verifiedElm = 0, verifiedRaku = 0;
  for (const [language, runtime] of Object.entries(registry)) {
    if (requested.length && !requested.includes(language)) continue;
    let elmPage;
    try {
      if (language === 'raku' && runtime.worker === 'raku') {
        const pins = await readFile(new URL('../wasm/raku-modern/rakudo-evidence/sha256.txt', import.meta.url), 'utf8');
        rakuHash = /^([a-f0-9]{64}) +moar\.js$/m.exec(pins)[1];
      }
      const fixture = catalog[language].hello_world || extraFixtures[language];
      assert.ok(fixture, `No catalog fixture for ${language}`);
      if (language === 'elm') {
        const source = await readFile(new URL('../public/wasm/elm-cli.js', import.meta.url));
        // Earlier fixtures can still have terminating pthreads. Keep the same
        // context-wide request monitor, but require a new page for this import.
        elmPage = await context.newPage();
        await elmPage.exposeFunction('verifyElmImport', () => elm?.verify() ?? false);
        await elmPage.goto(base.href);
        elm = elmGate({ base, fixture, worker: runtime.worker, source, page: elmPage });
      }
      const dispatch = usesChapel(language, runtime) ? runChapelSmoke : runSmokeWorker;
      const result = await (elmPage ?? page).evaluate(dispatch, {
        language, runtime, fixture, base: base.href, fixtureTimeout,
      });
      if (elm) {
        assert.ok(elm.verified, 'Missing verified Elm response');
        verifiedElm++;
        console.log('Verified Elm compiled.js import against fixture pin');
      }
      if (full106 && language === 'raku') {
        assert.ok(glueCheck && await glueCheck, 'Missing verified Raku response');
      }
      // The exact Exceptionally fixture prints before its explicit division by zero.
      const expectedCode = language === 'exceptionally' ? 1 : 0;
      assert.equal(result.code, expectedCode, `${language}: ${result.stderr}`);
      if (language === 'exceptionally') assert.match(result.stderr, /ZeroDivisionError/);
      // Upstream marks Elm xfail: pinned native elm-line prints lowercase hello.
      const expectedOutput = { elm: 'hello\n', picat: 'Hello, World!' }[language] ?? fixture.output;
      assert.deepEqual(result.truncated, [false, false], `${language}: unexpected output truncation`);
      assert.deepEqual(Buffer.from(result.stdout), Buffer.from(expectedOutput), `${language} stdout bytes`);
      passed.push(language);
      console.log(`ok ${language}`);
    } catch (error) {
      failures.push(new Error(`${language}: ${error.message}`));
      console.error(`not ok ${language}: ${error.message}`);
    } finally {
      elm = undefined;
      if (elmPage) await elmPage.close();
      rakuHash = undefined;
      if (glueCheck) {
        assert.ok(await glueCheck, 'Unexpected or unverified blob request during Raku');
        verifiedRaku++;
        console.log('Verified local Raku bootstrap blob against moar.js pin');
        glueCheck = undefined;
      }
    }
  }
  if (!requested.length) {
    const link = (language, code, input = '', argv = [], extra = []) => {
      const data = [language, '', '', 'utf-8', code, 'utf-8', '', 'utf-8', JSON.stringify(argv), input, 'utf-8', ...extra];
      return new URL(`run/?1=${deflateRawSync(encode(data)).toString('base64url')}`, base).href;
    };
    const execute = page.getByRole('button', { name: 'Execute', exact: true });
    if (registry.python) {
      await page.goto(link('python', "import sys\nprint(input(),sys.argv[1])\nprint('stderr',file=sys.stderr)\nsys.exit(7)", 'stdin\n', ['argv']));
      await execute.click();
      await page.getByText('Exited with status code 7', { exact: true }).waitFor();
      assert.equal(await page.locator('#stdout').inputValue(), 'stdin argv\n');
      assert.equal(await page.locator('#stderr').inputValue(), 'stderr\n');
      await page.goto(link('python', 'while True: pass'));
      await execute.click();
      await page.getByRole('button', { name: 'Stop', exact: true }).click();
      await page.getByText('Stopped', { exact: true }).waitFor();
      await page.goto(link('python', "print('x' * 150000)"));
      await execute.click();
      await page.getByText('stdout exceeded 128KiB and was truncated').waitFor();
      assert.equal((await page.locator('#stdout').inputValue()).length, 128 * 1024);
      console.log('ok editor stdin/argv/stderr/status, Stop and truncation');
    } else if (registry.brainfuck) {
      await page.goto(link('brainfuck', ',.', 'N'));
      await execute.click();
      await page.getByText('Exited with status code 0', { exact: true }).waitFor();
      assert.equal(await page.locator('#stdout').inputValue(), 'N');
      await page.goto(link('brainfuck', '+[]'));
      await execute.click();
      await page.getByRole('button', { name: 'Stop', exact: true }).click();
      await page.getByText('Stopped', { exact: true }).waitFor();
      await page.goto(link('brainfuck', ',.', 'R'));
      await execute.click();
      await page.getByText('Exited with status code 0', { exact: true }).waitFor();
      assert.equal(await page.locator('#stdout').inputValue(), 'R');
      console.log('ok native editor stdin/stdout/status, Stop and recovery');
    }
    const unavailable = Object.keys(catalog).find(language => !Object.hasOwn(registry, language));
    if (unavailable) {
      const savedCode = 'Unstaged language fixture';
      await page.goto(link(unavailable, savedCode));
      await page.getByText('No browser runtime for this language yet.', { exact: false }).waitFor();
      assert.ok(await execute.isDisabled());
      assert.equal(await page.locator('#code').inputValue(), savedCode);
    }
    // In an advanced permalink the options slot stores the custom script.
    const advancedLanguage = Object.keys(registry)[0];
    if (advancedLanguage) {
      await page.goto(link(advancedLanguage, '', '', [], ['utf-8']));
      await page.getByText('Custom shell runners are not supported in the browser.').waitFor();
      assert.ok(await execute.isDisabled());
    }
    console.log('ok legacy links');
  }
  assert.deepEqual(escaped, [], 'No code execution endpoint or third-party asset requests');
  if (failures.length) throw new AggregateError(failures, 'Browser runtime fixture failures');
  if (full106) verify106(passed, verifiedElm, verifiedRaku);
  await context.close();
  assert.deepEqual(escaped, [], 'No escaped requests during teardown');
} finally {
  await browser.close();
}
