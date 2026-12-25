import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { validate } from './catalog.mjs';

const source = JSON.parse(readFileSync(new URL('./catalog.json', import.meta.url)));
for (const [name, mutate] of Object.entries({
  'no commands': d => d.apps[1].command = 'unexpected',
  'no alternate download hosts': d => d.apps[1].releases[0].url = 'https://example.org',
  'fixed adapter': d => d.apps[1].adapter = 'shell',
  'known schema': d => d.schema++,
  'positive revision': d => d.revision = 0,
  'digest required': d => delete d.apps[1].releases[0].arm64,
  'duplicate version': d => d.apps[1].releases.unshift(d.apps[1].releases[0]),
  'version cannot contain a path': d => d.apps[1].releases[0].version = '../a',
})) {
  test(name, () => {
    const d = structuredClone(source);
    mutate(d);
    assert.throws(() => validate(d));
  });
}
