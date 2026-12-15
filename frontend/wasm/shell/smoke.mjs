// Serve a static tree with /wasm/shell.js and /wasm/assets/shell/ before running this test.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const base = new URL(process.env.ATO_TEST_URL || 'http://127.0.0.1:8000/');
if (!base.pathname.endsWith('/')) base.pathname += '/';
const catalog = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url), 'utf8'));
const languages = process.argv.slice(2).length ? process.argv.slice(2) : ['bash', 'zsh'];
const external = process.env.ATO_TEST_CDP;
const browser = external
  ? await chromium.connectOverCDP(external)
  : await chromium.launch({ executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true });
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  const escaped = [];
  context.on('request', request => {
    const url = new URL(request.url());
    if (url.origin !== base.origin || url.pathname.includes('/api/')) escaped.push(request.url());
  });
  await page.goto(base.href);
  async function invoke(language, fixture) {
    return page.evaluate(({ language, fixture, base }) => new Promise((resolve, reject) => {
      const worker = new Worker(new URL('wasm/shell.js', base));
      const timer = setTimeout(() => { worker.terminate(); reject(Error(`${language} timed out`)); }, 15_000);
      const out = [], err = [];
      function finish() { clearTimeout(timer); worker.terminate(); }
      worker.onerror = event => { finish(); reject(Error(event.message)); };
      worker.onmessage = ({ data }) => {
        switch (data.type) {
          case 'stdout': out.push(...data.bytes); break;
          case 'stderr': err.push(...data.bytes); break;
          case 'error': finish(); reject(Error(data.message)); break;
          case 'done': {
            finish();
            const decode = bytes => new TextDecoder().decode(Uint8Array.from(bytes));
            resolve({ code: data.code, stdout: decode(out), stderr: decode(err),
              out, err, truncated: data.truncated });
            break;
          }
          default: finish(); reject(Error('Unexpected message'));
        }
      };
      worker.postMessage({
        language, code: new TextEncoder().encode(fixture.code),
        input: Array.isArray(fixture.input) ? Uint8Array.from(fixture.input)
          : new TextEncoder().encode(fixture.input || ''),
        options: fixture.options || [], programArguments: fixture.arguments || [], timeout: 15,
      });
    }), { language, fixture, base: base.href });
  }
  for (const language of languages) {
    assert.ok(language === 'bash' || language === 'zsh', `Unknown shell ${language}`);
    const hello = catalog[language].hello_world;
    const fixture = await invoke(language, hello);
    assert.equal(fixture.code, 0, `${language}: ${fixture.stderr}`);
    assert.equal(fixture.stdout, hello.output);
    assert.equal(fixture.stderr, '');
    assert.deepEqual(fixture.truncated, [false, false]);
    const builtins = await invoke(language, {
      code: String.raw`f() { for x in {1..3}; do printf '%s' "$((x * 2))"; done; }
             printf '%s\n' "$PWD" "$0" "$#" "<$1>" "<$2>"
             f; printf '\n'
             IFS= read -r line; printf 'in:<%s>\n' "$line"
             printf 'line\n' > tempfile; IFS= read -r line < tempfile
             printf 'file:<%s>\n' "$line"
             printf '\000\377' >&2
             exit 7`,
      input: ' hello\\world \n', arguments: ['', 'two words'],
    });
    assert.equal(builtins.code, 7, `${language}: ${builtins.stderr}`);
    assert.equal(builtins.stdout, '/ATO/context\n/ATO/code\n2\n<>\n<two words>\n246\nin:< hello\\world >\nfile:<line>\n');
    assert.deepEqual(builtins.err, [0, 255]);
    const binary = await invoke(language, {
      code: `IFS= read -r value; printf '%s' "$value"`, input: [255, 254, 10],
    });
    assert.equal(binary.code, 0, `${language}: ${binary.stderr}`);
    assert.deepEqual(binary.out, [255, 254]);
    if (language === 'zsh') {
      const tmp = await invoke(language, { code: `[[ -d $TMPPREFIX ]] && printf '%s' "$TMPPREFIX"` });
      assert.equal(tmp.code, 0);
      assert.equal(tmp.stdout, '/ATO/tmp');
    }
    const options = await invoke(language, {
      code: 'printf "bad"', options: ['-c', 'printf "%s\n" "$0" "$#" "<$1>"'], arguments: [''],
    });
    assert.equal(options.code, 0, `${language}: ${options.stderr}`);
    assert.equal(options.stdout, '/ATO/code\n1\n<>\n');
    const isolated = await invoke(language, { code: '[[ ! -e tempfile ]] && printf "clean\n"' });
    assert.equal(isolated.code, 0, `${language}: ${isolated.stderr}`);
    assert.equal(isolated.stdout, 'clean\n');
    const cap = await invoke(language, { code: `printf '%0131073d' 0; printf '%0131074d' 0 >&2` });
    assert.equal(cap.code, 0, `${language}: ${cap.stderr.slice(0, 100)}`);
    assert.equal(cap.out.length, 131072);
    assert.equal(cap.err.length, 131072);
    assert.deepEqual(cap.truncated, [true, true]);
    const nativeSemantics = await invoke(language, { code: language === 'bash' ? String.raw`
      declare -A map=([key]=answer)
      value=${'${map[key]}'}
      [[ $value =~ ^an(swer)$ ]] || exit 23
      printf 'assigned=%s\n' "$value" > script
      source ./script || exit 24
      printf '%s\n' "$assigned $BASH_VERSION"
    ` : String.raw`
      typeset -A map
      map[key]=answer
      [[ $map[key] = an* && 3 = <1-4> ]] || exit 23
      printf 'assigned=%s\n' "$map[key]" > script
      source ./script || exit 24
      printf '%s\n' "$assigned $ZSH_VERSION"
    ` });
    assert.equal(nativeSemantics.code, 0, `${language}: ${nativeSemantics.stderr}`);
    if (language === 'bash') assert.match(nativeSemantics.stdout, /^answer 5\.3\.0\(\d+\)-release\n$/);
    else assert.equal(nativeSemantics.stdout, 'answer 5.9\n');
    const externalCommand = await invoke(language, { code: 'ato_nonexistent' });
    assert.notEqual(externalCommand.code, 0);
    assert.equal(externalCommand.stdout, '');
    assert.ok(externalCommand.stderr.length);
    const pipeline = await invoke(language, { code: 'printf pipe | read answer' });
    assert.notEqual(pipeline.code, 0);
    assert.equal(pipeline.stdout, '');
    assert.ok(pipeline.stderr.length);
    console.log(`ok ${language}: pristine catalog fixture, argv and -c, builtins, loops, byte stderr, stdin, VFS, status, caps, arrays, sourcing, shell-specific matching, process denial`);
  }
  assert.deepEqual(escaped, []);
  await context.close();
} finally {
  await browser.close();
}
