import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Acceptance oracle only. Never supply these data to the runner or stager.
// The independently checked 105 worker/mode/recipe choices plus the single
// private Chapel profile. Review explicitly when a worker or catalog changes.
const pinned = JSON.parse(readFileSync(new URL('smoke-106.json', import.meta.url), 'utf8'));

// Call before opening any candidate registry (even an empty override is a mistake).
export function exact106(env, requested) {
  if (!Object.hasOwn(env, 'ATO_TEST_EXPECT_106')) return false;
  assert.equal(env.ATO_TEST_EXPECT_106, '1', 'Set ATO_TEST_EXPECT_106=1 or unset it');
  assert.equal(requested.length, 0, 'Use the full smoke suite for the 106-runtime target');
  for (const key of ['ATO_TEST_EXPECT_104', 'ATO_TEST_REGISTRY', 'ATO_TEST_FIXTURE_TIMEOUT']) {
    assert.ok(!Object.hasOwn(env, key), `${key} is not allowed in 106-runtime acceptance`);
  }
  return true;
}

export function check106(catalog, registry) {
  const ids = Object.keys(pinned).sort();
  assert.equal(ids.length, 106);
  assert.deepEqual(Object.keys(catalog).sort(), ids, 'Review the 106-runtime catalog IDs');
  assert.deepEqual(Object.keys(registry).sort(), ids, 'Expected exactly 106 staged IDs');
  for (const id of ids) {
    assert.deepEqual(registry[id], pinned[id], `Review the 106-runtime profile for ${id}`);
  }
}

export function verify106(passed, elm, raku) {
  assert.deepEqual([...passed].sort(), Object.keys(pinned).sort(), 'Expected one success for each of the 106 IDs');
  assert.equal(elm, 1, 'Expected one verified Elm import');
  assert.equal(raku, 1, 'Expected one verified Raku import');
}

// Even in a focused smoke, do not let an ordinary worker stand in for the
// Chapel broker, or route another profile through the inert bootstrap.
export function usesChapel(language, runtime) {
  if (language === 'chapel') {
    assert.deepEqual(runtime, pinned.chapel, 'Expected the private Chapel compiler profile');
    return true;
  }
  assert.notEqual(runtime.worker, 'chapel-private', 'Unexpected Chapel registration');
  return false;
}
