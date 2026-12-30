import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { validate } from './catalog.mjs';

const source = JSON.parse(readFileSync(new URL('./catalog.json', import.meta.url)));
const builtinApps = d => d.apps.filter(app => app.adapter !== 'linux-binary');
const get = (d, id) => d.apps.find(app => app.id === id);

test('a new Compose app needs no built-in registration', () => {
  const d = structuredClone(source);
  const extra = structuredClone(get(d,'compose-star-ssh-sync'));
  extra.id = 'compose-demo';
  extra.compose = { ...extra.compose, image:'docker.io/example/demo', port:8080, environment: {MODE:'demo'} };
  d.apps.push(extra);
  validate(d);
  for (const patch of [{image:'localhost/demo'},{command:'sh'},{privileged:true},{volumes:['/:/host']},
    {dataPath:'/../../etc'}, {port:65536}, {port:0}, {healthPath:'//host/path'}, {digest:'sha256:bad'},
    {environment:{VAR:'$HOME'}}, {tag:'latest'}, {environment:['TEST']}]) {
    const copy = structuredClone(d);
    Object.assign(get(copy,extra.id).compose,patch);
    assert.throws(() => validate(copy));
  }
});

test('database profiles bind the engine to a single image and data layout', () => {
  for (const engine of ['redis','mysql','postgres']) {
    const id = 'compose-' + engine;
    for (const patch of [{database:'other'}, {image:'docker.io/example/db'}, {port:123}, {environment:{PASSWORD:'public'}},
      {tag:'99.1'}, {dataPath:'/etc'}, {healthPath:'/health'}, {command:'sh'}]) {
      const d = structuredClone(source);
      Object.assign(get(d,id).compose, patch);
      assert.throws(() => validate(d));
    }
  }
  const d = structuredClone(source);
  d.revision = 5;
  assert.throws(() => validate(d));
});

test('display order never changes the adapter or its download rules', () => {
  const doc = structuredClone(source);
  doc.apps.reverse();
  validate(doc);
  get(doc, 'nginx').releases = get(doc, 'xray').releases;
  assert.throws(() => validate(doc));
});

test('tools use a signed declaration, never a command, service or URL', () => {
  const doc = structuredClone(source);
  doc.apps = builtinApps(doc);
  const tool = { id:'tool-example', adapter:'linux-binary', name:'Example', description:'Test fixture',
    repository:'example/Example', releases:structuredClone(get(doc, 'xray').releases) };
  doc.apps.unshift(tool);
  validate(doc);
  doc.apps.push(doc.apps.shift());
  for (const patch of [{id:'xray'},{id:'tool-..'},{repository:'example/../private'},{repository:'a/b?cmd'},
    {url:'https://example.org'}, {command:'postinstall'}, {adapter:'shell'},{releases:[]}]) {
    doc.apps[doc.apps.length-1] = {...tool,...patch};
    assert.throws(() => validate(doc));
  }
  doc.apps.pop();
  doc.apps.push(tool,tool);
  assert.throws(() => validate(doc));
  doc.apps = builtinApps(doc);
  for (let i = doc.apps.length; i < 32; ++i) doc.apps.push({ ...tool, id: 'tool-' + i });
  validate(doc);
  doc.apps.push(tool);
  assert.throws(() => validate(doc));
});
for (const [name, mutate] of Object.entries({
  'no commands': d => get(d, 'xray').command = 'unexpected',
  'requires sync': d => d.apps = d.apps.filter(app => !app.compose),
  'no earlier revision with Compose': d => d.revision = 4,
  'protected sync repository': d => get(d,'compose-star-ssh-sync').compose.image = 'ghcr.io/other/sync',
  'protected sync environment': d => get(d,'compose-star-ssh-sync').compose.environment.OTHER = 'value',
  'no compose on a native app': d => get(d,'docker').compose = get(d,'compose-star-ssh-sync').compose,
  'no alternate download hosts': d => get(d, 'xray').releases[0].url = 'https://example.org',
  'requires frp': d => d.apps = d.apps.filter(app => app.id !== 'frp'),
  'requires Docker': d => d.apps = d.apps.filter(app => app.id !== 'docker'),
  'no earlier revision with Docker': d => d.revision = 3,
  'Docker cannot switch adapters': d => get(d, 'docker').adapter = 'linux-binary',
  'no Docker package payload': d => get(d, 'docker').releases = get(d, 'xray').releases,
  'no Docker install script': d => get(d, 'docker').command = 'postinstall',
  'no custom frp repo': d => get(d, 'frp').repository = 'test/frp',
  'no alternate frp adapter': d => get(d, 'frp').adapter = 'linux-binary',
  'no alternate frp URL': d => get(d, 'frp').releases[0].url = 'https://example.org',
  'fixed adapter': d => get(d, 'xray').adapter = 'shell',
  'no earlier revision with frp': d => d.revision = 2,
  'requires xray': d => d.apps = d.apps.filter(app => app.id !== 'xray'),
  'known schema': d => d.schema++,
  'positive revision': d => d.revision = 0,
  'digest required': d => delete get(d, 'xray').releases[0].arm64,
  'duplicate version': d => get(d, 'xray').releases.unshift(get(d, 'xray').releases[0]),
  'version cannot contain a path': d => get(d, 'xray').releases[0].version = '../a',
})) {
  test(name, () => {
    const d = structuredClone(source);
    mutate(d);
    assert.throws(() => validate(d));
  });
}
