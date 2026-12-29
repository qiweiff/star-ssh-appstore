import assert from 'node:assert/strict';
import { createPublicKey, sign, verify } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const pub = createPublicKey({ format: 'jwk', key: {
  kty: 'OKP', crv: 'Ed25519', x: 'agGVXI8EXsh57h05z_1mrEnZBY18iwIpocw9k5XThqM',
}});
const { values } = parseArgs({ options: { publish: {type:'boolean'}, upstream: {type:'boolean'} } });
const raw = readFileSync(new URL('./catalog.json', import.meta.url));
const doc = JSON.parse(raw);

function keys(data, fields) {
  assert.deepEqual(Object.keys(data).sort(), fields.sort(), 'Unexpected catalog fields');
}

// A release can change display order without changing adapter privileges.
const builtins = new Map([
  ['nginx', {adapter:'site-certs'}],
  ['docker', {adapter:'docker-engine'}],
  ['xray', {adapter:'xray-core', repo:'XTLS/Xray-core',
    filename: (_,arch) => arch === 'amd64' ? 'Xray-linux-64.zip' : 'Xray-linux-arm64-v8a.zip'}],
  ['frp', {adapter:'frp', repo:'fatedier/frp',
    filename: (version,arch) => `frp_${version}_linux_${arch}.tar.gz`}],
]);

export function validate(catalog) {
  keys(catalog, ['schema','revision','apps']);
  assert.equal(catalog.schema, 1);
  assert(Number.isSafeInteger(catalog.revision) && catalog.revision > 0);
  assert(Array.isArray(catalog.apps) && catalog.apps.length <= 32);
  assert(catalog.revision >= 4, 'Docker requires revision 4 or later');
  const ids = new Set(catalog.apps.map(a => a.id));
  assert.equal(ids.size, catalog.apps.length);
  for (const id of builtins.keys()) assert(ids.has(id), 'Missing built-in app ' + id);
  for (const app of catalog.apps) {
    const builtin = builtins.get(app.id);
    const tool = !builtin;
    const downloads = tool || !!builtin.repo;
    keys(app, ['id','adapter','name','description', ...(downloads ? ['releases'] : []), ...(tool ? ['repository'] : [])]);
    if (builtin) assert.equal(app.adapter, builtin.adapter);
    if (tool) {
      assert.equal(app.adapter, 'linux-binary');
      assert(typeof app.id === 'string' && /^tool-[a-z0-9][a-z0-9-]{0,39}$/.test(app.id));
      assert(typeof app.repository === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}\/[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(app.repository));
    }
    if (downloads) validateReleases(app.releases);
    for (const s of [app.name,app.description]) {
      assert(typeof s === 'string' && s.trim().length > 0 && s.length <= 140 && !/\p{C}/u.test(s));
    }
  }
}
function validateReleases(releases) {
  assert(Array.isArray(releases) && releases.length > 0 && releases.length <= 6);
  let previous = Infinity;
  for (const r of releases) {
    keys(r, ['version','amd64','arm64']);
    assert(typeof r.version === 'string' && /^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2}$/.test(r.version));
    const n = r.version.split('.').reduce((sum,v) => sum * 100000 + Number(v), 0);
    assert(n < previous, 'Newest version first, no duplicates');
    previous = n;
    for (const key of ['amd64','arm64']) assert(typeof r[key] === 'string' && /^[0-9a-f]{64}$/.test(r[key]));
    assert.notEqual(r.amd64, r.arm64);
  }
}
validate(doc);
assert(raw.length <= 32768);
if (values.publish) {
  const signature = sign(null, raw, process.env.CATALOG_SIGNING_KEY);
  assert(verify(null,raw,pub,signature), 'Unexpected signing key');
  writeFileSync('catalog.signed.json', JSON.stringify({
    payload: raw.toString('base64'), signature: signature.toString('base64'),
  }) + '\n', {flag:'wx'});
} else if (values.upstream) {
  await Promise.all(doc.apps.map(app => {
    const builtin = builtins.get(app.id);
    if (builtin?.repo) return checkLatest(app, builtin.repo, builtin.filename);
  }));
}

async function checkLatest(app, repo, filename) {
  const response = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers: process.env.GH_TOKEN ? {Authorization: 'Bearer ' + process.env.GH_TOKEN} : {},
    signal: AbortSignal.timeout(20000),
  });
  assert(response.ok);
  const release = await response.json();
  assert(!release.draft && !release.prerelease && /^v\d+\.\d+\.\d+$/.test(release.tag_name));
  const version = release.tag_name.slice(1);
  const digest = arch => release.assets.find(a => a.name === filename(version, arch))?.digest?.split(':')[1];
  const candidate = {version,amd64:digest('amd64'),arm64:digest('arm64')};
  if (version !== app.releases[0].version) {
    console.log(repo, JSON.stringify(candidate,null,2));
    process.exitCode = 1;
    console.error('Upstream changed. Review the release before updating catalog.json.');
  } else {
    assert.deepEqual(candidate, app.releases[0], repo + ' asset digest changed');
  }
}
