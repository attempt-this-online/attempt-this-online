// Serve a static tree with wasm/ml-ocaml.js and wasm/assets/ml/*, then run:
// ATO_TEST_URL=http://127.0.0.1:9418/ ATO_CHROMIUM=/path/to/chrome node frontend/wasm/ml/smoke.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const base = new URL(process.env.ATO_TEST_URL || 'http://127.0.0.1:9418/');
const catalog = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url), 'utf8'));
const cases = [
  { name: 'catalog hello', code: catalog.ocaml.hello_world.code, stdout: catalog.ocaml.hello_world.output },
  { name: 'argv, options, stdin and working directory', code: `
Printf.printf "%s|%s|%S|%s|%s" Sys.argv.(0) (read_line ()) Sys.argv.(1) Sys.argv.(2) (Sys.getcwd ());
`, options: ['-w', '-a'], arguments: ['', '☃'], input: 'bytes in\n', stdout: '/ATO/code|bytes in|""|☃|/ATO/context' },
  { name: 'virtual files and binary stdio', code: `
let () =
  let input = open_in_bin "/ATO/input" in
  let temp = open_out_bin "scratch" in
  output_string temp (really_input_string input 3);
  close_out temp;
  let temp = open_in_bin "scratch" in
  output_string stdout (really_input_string temp 3);
  output_char stderr '\\000';
  output_char stderr (input_char stdin);
  exit 7
`, input: [255, 0, 130], stdout: [255, 0, 130], stderr: [0, 255], status: 7 },
  { name: 'no persisted files', code: 'print_string (string_of_bool (Sys.file_exists "scratch"))', stdout: 'false' },
  { name: 'syntax error', code: 'let x =', stdout: '', stderr: /File "\/ATO\/code"[\s\S]*Syntax error/, status: 2 },
  { name: 'runtime exception', code: 'failwith "bang"', stdout: '', stderr: /Exception: Failure "bang"/, status: 2 },
  { name: 'option selecting a different script', options: ['-stdin'], code: 'failwith "not read"', input: 'print_string Sys.argv.(1)', stdout: '/ATO/code' },
  { name: 'invalid option', options: ['--bogus'], code: 'print_string "not run"', stdout: '', stderr: /unknown option .--bogus./, status: 2 },
  { name: 'real Wasm target integer size', code: 'Printf.printf "%d/%d" Sys.word_size Sys.int_size', stdout: '32/31' },
  { name: 'no subprocess bridge', code: 'ignore (Sys.command "echo should-not-run")', stdout: '', stderr: /Invalid_argument "Sys.command not implemented"/, status: 2 },
  { name: 'early option status' , options: ['-version'], code: 'failwith "not read"', stdout: /version 5\.3\.0/ },
  { name: 'two independent raw output caps', code: 'print_string (String.make 140000 \'x\'); prerr_string (String.make 140000 \'y\')', stdout: 'x'.repeat(131072), stderr: 'y'.repeat(131072), truncated: [true, true] },
];

const browser = process.env.ATO_TEST_CDP
  ? await chromium.connectOverCDP(process.env.ATO_TEST_CDP)
  : await chromium.launch({ executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true });
try {
  const page = await browser.newPage();
  page.on('console', msg => { if (msg.type() === 'error') console.error(msg.text()); });
  const unexpected = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.origin !== base.origin || url.pathname.includes('/api/')) unexpected.push(url.href);
  });
  await page.goto(base.href);
  for (const test of cases) {
    const { code, stdout, stderr, truncated } = await page.evaluate(({ code, input, options, args }) => new Promise((resolve, reject) => {
      const worker = new Worker(new URL('wasm/ml-ocaml.js', document.baseURI));
      const timer = setTimeout(() => { finish(); reject(Error('Timed out')); }, 20000);
      function finish() { clearTimeout(timer); worker.terminate(); }
      const result = { stdout: [], stderr: [] };
      worker.onerror = event => { finish(); reject(Error(event.message)); };
      worker.onmessage = ({ data }) => {
        switch (data.type) {
          case 'stdout': case 'stderr': result[data.type].push(...data.bytes); break;
          case 'done': finish(); resolve({ ...result, code: data.code, truncated: data.truncated }); break;
          case 'error': finish(); reject(Error(data.message + ": " + new TextDecoder().decode(Uint8Array.from(result.stderr)))); break;
          default: finish(); reject(Error(`Unexpected result: ${data.type}`));
        }
      };
      const encode = value => Array.isArray(value) ? Uint8Array.from(value) : new TextEncoder().encode(value);
      worker.postMessage({ language: 'ocaml', code: encode(code), input: encode(input), options, programArguments: args, timeout: 20 });
    }), { code: test.code, input: test.input ?? '', options: test.options ?? [], args: test.arguments ?? [] });
    const decode = bytes => new TextDecoder().decode(Uint8Array.from(bytes));
    assert.equal(code, test.status ?? 0, `${test.name}: ${decode(stderr)}`);
    function compare(bytes, expected) {
      if (Array.isArray(expected)) assert.deepEqual(bytes, expected);
      else if (expected instanceof RegExp) assert.match(decode(bytes), expected);
      else assert.equal(decode(bytes), expected);
    }
    compare(stdout, test.stdout);
    compare(stderr, test.stderr ?? '');
    assert.deepEqual(truncated, test.truncated ?? [false, false]);
    console.log(`ok ${test.name}`);
  }
  assert.deepEqual(unexpected, []);
} finally {
  await browser.close();
}
