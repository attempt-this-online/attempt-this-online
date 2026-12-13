import test from 'node:test';
import assert from 'node:assert/strict';
import {request,forward,streamLimit} from './request.mjs';
const msg = (overrides = {}) => ({language:'dyalog_apl',code:new Uint8Array([0xe2,0xff]),
  input:new Uint8Array([0,13,0xff]),options:[],programArguments:[],timeout:60,...overrides});

test('UTF-8 options policy and zero-length versus singleton-empty argv', () => {
  const base = msg(); const value = request(base);
  assert.equal(value.code,base.code); assert.equal(value.input,base.input);
  assert.deepEqual([...value.args],[]);
  assert.deepEqual([...request(msg({programArguments:['','λ','a b']})).args],[0,206,187,0,97,32,98,0]);
});
test('invalid inputs never reach guest creation', () => {
  for (const change of [{recipe:{}},{custom_runner:new Uint8Array()},{language:'node'},{timeout:0},{timeout:61},
    {options:['bad']},{programArguments:['\0']},{programArguments:['\ud800']},{programArguments:[new Uint8Array([255])]},
    {programArguments:new Array(1)},{programArguments:Array(129).fill('')},{input:'text'},{code:new Uint8Array(65537)}])
    assert.throws(() => request(msg(change)));
});
test('each stream remains byte-exact and caps independently', async () => {
  const stream = (n,b) => new ReadableStream({start(controller){controller.enqueue(new Uint8Array(n).fill(b));controller.close();}});
  const out=[],err=[];
  assert.deepEqual(await Promise.all([forward(stream(streamLimit+1,255),'stdout',(_,b)=>out.push(b)),
    forward(stream(3,128),'stderr',(_,b)=>err.push(...b))]),[true,false]);
  assert.equal(out[0].length,streamLimit); assert.ok(out[0].every(b=>b===255)); assert.deepEqual(err,[128,128,128]);
});
