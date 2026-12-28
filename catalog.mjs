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

export function validate(catalog) {
  keys(catalog, ['schema','revision','apps']);
  assert.equal(catalog.schema, 1);
  assert(Number.isSafeInteger(catalog.revision) && catalog.revision > 0);
  assert(Array.isArray(catalog.apps) && catalog.apps.length <= 32);
  assert.deepEqual(catalog.apps.slice(0,2).map(a => [a.id, a.adapter]), [['nginx','site-certs'],['xray','xray-core']]);
  assert.equal(new Set(catalog.apps.map(a=>a.id)).size, catalog.apps.length);
  for (const [i, app] of catalog.apps.entries()) {
    const tool = i >= 2;
    keys(app, ['id','adapter','name','description', ...(i ? ['releases'] : []), ...(tool ? ['repository'] : [])]);
    if (tool) {
      assert.equal(app.adapter, 'linux-binary');
      assert(typeof app.id === 'string' && /^tool-[a-z0-9][a-z0-9-]{0,39}$/.test(app.id));
      assert(typeof app.repository === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}\/[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(app.repository));
    }
    if (i) validateReleases(app.releases);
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
  const response = await fetch('https://api.github.com/repos/XTLS/Xray-core/releases/latest', {
    headers: process.env.GH_TOKEN ? {Authorization: 'Bearer ' + process.env.GH_TOKEN} : {},
    signal: AbortSignal.timeout(20000),
  });
  assert(response.ok);
  const release = await response.json();
  assert(!release.draft && !release.prerelease && /^v\d+\.\d+\.\d+$/.test(release.tag_name));
  const version = release.tag_name.slice(1);
  if (version !== doc.apps[1].releases[0].version) {
    const digest = name => release.assets.find(a => a.name === name)?.digest?.split(':')[1];
    console.log(JSON.stringify({version,amd64:digest('Xray-linux-64.zip'),arm64:digest('Xray-linux-arm64-v8a.zip')},null,2));
    throw new Error('Upstream changed. Review the release before updating catalog.json.');
  }
}
