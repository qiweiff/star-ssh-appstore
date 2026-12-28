import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { validate } from './catalog.mjs';

const source = JSON.parse(readFileSync(new URL('./catalog.json', import.meta.url)));
test('tools use a signed declaration, never a command, service or URL', () => {
  const doc = structuredClone(source);
  doc.apps = doc.apps.slice(0, 2);
  const tool = { id:'tool-example', adapter:'linux-binary', name:'Example', description:'Test fixture',
    repository:'example/Example', releases:structuredClone(doc.apps[1].releases) };
  doc.apps.push(tool);
  validate(doc);
  for (const patch of [{id:'xray'},{id:'tool-..'},{repository:'example/../private'},{repository:'a/b?cmd'},
    {url:'https://example.org'}, {command:'postinstall'}, {adapter:'shell'},{releases:[]}]) {
    doc.apps[doc.apps.length-1] = {...tool,...patch};
    assert.throws(() => validate(doc));
  }
  doc.apps.pop();
  doc.apps.push(tool,tool);
  assert.throws(() => validate(doc));
  doc.apps.length = 2;
  for (let i = 0; i < 30; ++i) doc.apps.push({ ...tool, id: 'tool-' + i });
  validate(doc);
  doc.apps.push(tool);
  assert.throws(() => validate(doc));
});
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
