// Serve a static tree with the staged assets and Worker, using the headers in README.md.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../node_modules/playwright-core/index.mjs';

const base = process.env.ATO_BEAM_URL;
const browser = process.env.ATO_BEAM_CDP
  ? await chromium.connectOverCDP(process.env.ATO_BEAM_CDP)
  : await chromium.launch({ executablePath: process.env.ATO_BEAM_CHROMIUM });
const page = await browser.newPage();
const languages = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url)));
const text = bytes => new TextDecoder().decode(Uint8Array.from(bytes));
const requests = [];
page.on('request', request => requests.push(request.url()));
const run = (language, code, options = [], args = [], input = [], timeout = 25000) => page.evaluate(
  ({ language, code, options, args, input, timeout }) => new Promise(resolve => {
    const worker = new Worker(new URL('wasm/beam.js', location.href));
    const streams = { stdout: [], stderr: [] };
    function finish(data) {
      clearTimeout(timer);
      worker.terminate();
      resolve({ ...data, ...streams });
    }
    const timer = setTimeout(() => finish({ type: 'timeout' }), timeout);
    worker.onmessage = ({ data }) => {
      if (data.bytes) streams[data.type].push(...data.bytes);
      else finish(data);
    };
    worker.onerror = event => finish({ type: 'error', message: event.message });
    worker.postMessage({ language, code: typeof code === 'string' ? new TextEncoder().encode(code) : Uint8Array.from(code),
      options, programArguments: args, input: Uint8Array.from(input), timeout: timeout / 1000 });
  }), { language, code, options, args, input, timeout });

function checkDone(result, code) {
  assert.equal(result.type, 'done', result.message);
  assert.equal(result.code, code, text(result.stderr));
}

try {
  await page.goto(base);
  assert.equal(await page.evaluate(() => crossOriginIsolated), true);
  for (const language of ['erlang', 'elixir', '05ab1e']) {
    const { code, output } = languages[language].hello_world;
    const result = await run(language, code);
    checkDone(result, 0);
    assert.equal(text(result.stdout), output);
    assert.equal(text(result.stderr), '');
    console.log(`${language}: original catalog fixture`);
  }
  const erlang = await run('erlang', `
main(Args)->
  true = Args =:= [[], "-q", [8364]],
  {ok,"/ATO/context"} = file:get_cwd(),
  {ok,<<16#ff,0,10,65>>} = file:read_file("/ATO/input"),
  ok = io:setopts([{encoding,latin1}, binary]),
  <<195,191,0,10>> = io:get_line(""), % OTP 29’s transcoded Latin-1 fallback
  <<65>> = io:get_line(""),
  eof = io:get_line(""),
  S = self(), spawn(fun()->S ! ran end), receive ran->ok end,
  file:write_file("touched", "private"),
  io:format("stdout",[]), io:format(standard_error,"stderr",[]), halt(7).
`, ['-c'], ['', '-q', '€'], [255, 0, 10, 65]);
  checkDone(erlang, 7);
  assert.equal(text(erlang.stdout), 'stdout');
  assert.equal(text(erlang.stderr), 'stderr');
  const fresh = await run('erlang', '\nmain([])->false=filelib:is_file("touched"), eof=io:get_line(""), ok.');
  checkDone(fresh, 0);
  assert.equal(text(fresh.stdout), '');
  const elixir = await run('elixir', `
["", "-x", "€"] = System.argv()
"/ATO/context" = File.cwd!()
"β\n" = IO.gets("")
:eof = IO.gets("")
IO.puts(:stderr, "error")
System.halt(23)
`, ['--no-color'], ['', '-x', '€'], [206, 178, 10]);
  checkDone(elixir, 23);
  assert.equal(text(elixir.stdout), '');
  const evalResult = await run('elixir', 'raise "not run in eval mode"', ['-e', 'IO.inspect(System.argv())'], ['']);
  checkDone(evalResult, 0);
  assert.equal(text(evalResult.stdout), '["/ATO/code", ""]\n');
  assert.equal(text(elixir.stderr), 'error\n');
  console.log('Erlang and Elixir stdin/EOF, cwd, separate byte streams, arguments, options and exit codes');
  const osabie = await run('05ab1e', 'I', ['--safe'], [], [55, 10]);
  checkDone(osabie, 0);
  assert.equal(text(osabie.stdout), '7\n');
  const invalid = await run('erlang', '\nmain([])-> invalid(');
  assert.equal(invalid.type, 'done');
  assert.notEqual(invalid.code, 0);
  assert.match(text(invalid.stderr) + text(invalid.stdout), /syntax error|compilation errors/);
  const capped = await run('elixir', 'IO.write(String.duplicate("x", 140000)); IO.write(:stderr, String.duplicate("y", 140000))');
  checkDone(capped, 0);
  assert.deepEqual(capped.truncated, [true, true]);
  assert.equal(text(capped.stdout), 'x'.repeat(131072));
  assert.equal(text(capped.stderr), 'y'.repeat(131072));
  console.log('05AB1E options/stdin, compiler failure and both independent 128 KiB stream caps');
  const blocked = await run('erlang', `
main([]) ->
  denied = try open_port({spawn, "echo forbidden"}, []) of _ -> unexpectedly_open catch error:_ -> denied end,
  {error,_} = gen_tcp:connect({127,0,0,1}, 80, [], 100),
  io:format("offline").
`);
  checkDone(blocked, 0);
  assert.equal(text(blocked.stdout), 'offline');
  const timed = await run('erlang', '\nmain([])->io:format("started"), loop().\nloop()->loop().', [], [], [], 5000);
  assert.equal(timed.type, 'timeout');
  assert.equal(text(timed.stdout), 'started');
  checkDone(await run('erlang', '\nmain([])->ok.'), 0);
  const allowedAssets = /\/wasm\/(beam\.js|assets\/beam\/(beam\.emu\.mjs|beam\.wasm|otp\.bin\.gz|elixir\.bin\.gz|osabie))$/;
  assert.ok(requests.filter(url => url !== new URL(base).href).every(url => url.startsWith(new URL(base).origin + '/') && allowedAssets.test(url)), requests.join('\n'));
  console.log('No host subprocess or socket access, fixed same-origin assets and cancellation/re-run');
  if (process.env.ATO_BEAM_UNISOLATED_URL) {
    await page.goto(process.env.ATO_BEAM_UNISOLATED_URL);
    assert.equal(await page.evaluate(() => crossOriginIsolated), false);
    const unavailable = await run('erlang', '\nmain([])->ok.');
    assert.equal(unavailable.type, 'error');
    assert.match(unavailable.message, /cross-origin-isolated/);
    console.log('Non-isolated frontend rejects BEAM before loading runtime assets');
  }
} finally {
  await page.close();
  await browser.close();
}
