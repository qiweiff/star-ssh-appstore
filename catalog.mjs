import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createPublicKey, sign, verify } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const pub = createPublicKey({ format: 'jwk', key: {
  kty: 'OKP', crv: 'Ed25519', x: 'agGVXI8EXsh57h05z_1mrEnZBY18iwIpocw9k5XThqM',
}});
const { values } = parseArgs({ args: process.argv[1] === fileURLToPath(import.meta.url) ? process.argv.slice(2) : [],
  options: { publish: {type:'boolean'}, upstream: {type:'boolean'}, images: {type:'boolean'} } });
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

const databases = new Map([
  ['compose-redis', ['redis', 6379, '/data', /^7\.4\.\d+-alpine$/]],
  ['compose-mysql', ['mysql', 3306, '/var/lib/mysql', /^8\.4\.\d+(\.\d+)?$/]],
  ['compose-postgres', ['postgres', 5432, '/var/lib/postgresql/data', /^17\.\d+-bookworm$/]],
]);

export function validate(catalog) {
  keys(catalog, ['schema','revision','apps']);
  assert.equal(catalog.schema, 1);
  assert(Number.isSafeInteger(catalog.revision) && catalog.revision > 0);
  assert(Array.isArray(catalog.apps) && catalog.apps.length <= 32);
  assert(catalog.revision >= 6, 'Databases require revision 6 or later');
  assert(catalog.apps.some(a => a.id === 'compose-star-ssh-sync'), 'Missing StarSSH Sync');
  const ids = new Set(catalog.apps.map(a => a.id));
  for (const id of databases.keys()) assert(ids.has(id), 'Missing database ' + id);
  assert.equal(ids.size, catalog.apps.length);
  for (const id of builtins.keys()) assert(ids.has(id), 'Missing built-in app ' + id);
  for (const app of catalog.apps) {
    const builtin = builtins.get(app.id);
    const compose = app.adapter === 'docker-compose';
    const tool = !builtin && !compose;
    const downloads = tool || !!builtin?.repo;
    keys(app, ['id','adapter','name','description', ...(downloads ? ['releases'] : []), ...(tool ? ['repository'] : []), ...(compose ? ['compose'] : [])]);
    if (compose) validateCompose(app.id, app.compose);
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
function validateCompose(id, c) {
  assert(typeof id === 'string' && /^compose-[a-z0-9][a-z0-9-]{0,39}$/.test(id));
  const profile = databases.get(id);
  keys(c, ['image','tag','digest','port','dataPath','environment',profile ? 'database' : 'healthPath']);
  for (const s of [c.image,c.tag,c.digest,c.dataPath,c.database ?? c.healthPath]) assert(typeof s === 'string' && s.length <= 150);
  assert(/^(ghcr\.io|docker\.io)\/[a-z0-9][a-z0-9_-]*\/[a-z0-9][a-z0-9_.-]*$/.test(c.image));
  assert(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/.test(c.tag) && c.tag !== 'latest');
  assert(/^sha256:[0-9a-f]{64}$/.test(c.digest));
  assert(Number.isInteger(c.port) && c.port > 0 && c.port <= 65535);
  for (const path of profile ? [c.dataPath] : [c.dataPath,c.healthPath]) assert(/^(\/[a-zA-Z0-9_-]+)+$/.test(path));
  if (profile) {
    const [engine, port, dataPath, version] = profile;
    assert.equal(c.database, engine);
    assert.equal(c.image, 'docker.io/library/' + engine);
    assert.equal(c.dataPath, dataPath);
    assert.equal(c.port, port);
    assert.match(c.tag, version);
    assert.deepEqual(c.environment, {});
  }
  assert(c.environment && typeof c.environment === 'object' && !Array.isArray(c.environment));
  assert(Object.keys(c.environment).length <= 32);
  for (const [key,value] of Object.entries(c.environment)) {
    assert(/^[A-Z][A-Z0-9_]{0,63}$/.test(key));
    assert(typeof value === 'string' && /^[A-Za-z0-9_./:@,+ -]{1,200}$/.test(value));
  }
  if (id === 'compose-star-ssh-sync') {
    assert.equal(c.image,'ghcr.io/qiweiff/star-ssh-sync');
    assert.match(c.tag, /^v(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2}$/);
    assert.equal(c.port,14403);
    assert.equal(c.dataPath,'/app/data');
    assert.equal(c.healthPath,'/health');
    assert.deepEqual(c.environment, { STAR_SSH_SYNC_ADDR:':14403', STAR_SSH_SYNC_DATA_DIR:'/app/data' });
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
export function inspect(ref, field) {
  return JSON.parse(execFileSync('docker', ['buildx','imagetools','inspect',ref,'--format','{{json .' + field + '}}'], {timeout:90000}));
}
if (values.images) {
  for (const {compose: c} of doc.apps) {
    if (!c) continue;
    const ref = c.image + ':' + c.tag;
    const index = inspect(ref, 'Manifest');
    assert.equal(index.digest, c.digest, ref + ' digest changed');
    for (const arch of ['amd64','arm64']) {
      assert(index.manifests.some(m => m.platform?.os === 'linux' && m.platform.architecture === arch), ref + ' missing ' + arch);
    }
    console.log(ref, c.digest, 'linux/amd64 + linux/arm64 OK');
  }
}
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
