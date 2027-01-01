import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { inspect, validate } from './catalog.mjs';

const repository = 'qiweiff/star-ssh';
const source = 'https://github.com/' + repository;
const bootstrap = {
  tag: 'v0.2.33',
  digest: 'sha256:7b81c89bf209519164f007ddd49626af8fda6c05c8bfc95f403acc4ddb46c5cb',
};
const sync = doc => doc.apps.find(app => app.id === 'compose-star-ssh-sync').compose;
const sha256 = data => 'sha256:' + createHash('sha256').update(data).digest('hex');

async function github(path) {
  const res = await fetch('https://api.github.com/repos/' + repository + '/' + path, {
    redirect: 'error',
    headers: process.env.GH_TOKEN ? {Authorization: 'Bearer ' + process.env.GH_TOKEN} : {},
    signal: AbortSignal.timeout(20000),
  });
  assert(res.ok, path + ' returned ' + res.status);
  return res.json();
}

async function download(url) {
  // This public download may redirect to asset storage. Never send a token.
  const res = await fetch(url, {signal: AbortSignal.timeout(20000)});
  assert(res.ok, 'sync-image.json returned ' + res.status);
  return Buffer.from(await res.arrayBuffer());
}

function version(tag) {
  assert.match(tag, /^v(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2}$/);
  return tag.slice(1).split('.').reduce((n, part) => n * 100000 + Number(part), 0);
}

// Resolve releases independently of repository_dispatch and of the mutable latest image.
export async function resolveSync(doc, latest, api = github, asset = download, read = inspect) {
  validate(doc);
  const {tag: current, image, digest: installed} = sync(doc);
  const release = await api('releases/' + (latest ? 'latest' : 'tags/' + current));
  const tag = release.tag_name;
  assert(release.draft === false && release.prerelease === false && release.published_at, 'Not a published stable release');
  assert(version(tag) >= version(current), 'Refusing a Sync downgrade');
  if (!latest) assert.equal(tag, current);
  const {sha: revision} = await api('commits/' + tag);
  assert.match(revision, /^[a-f0-9]{40}$/);
  const files = release.assets.filter(a => a.name === 'sync-image.json');
  let digest;
  if (tag === bootstrap.tag && !files.length) {
    digest = bootstrap.digest;
  } else {
    assert.equal(files.length, 1, 'Expected one sync-image.json release asset');
    const [file] = files;
    const url = source + '/releases/download/' + tag + '/sync-image.json';
    assert(file.state === 'uploaded' && file.size > 0 && file.size <= 4096 && file.browser_download_url === url);
    const bytes = await asset(url);
    assert.equal(bytes.length, file.size);
    assert.equal(sha256(bytes), file.digest, 'Release metadata hash mismatch');
    const metadata = JSON.parse(bytes);
    digest = metadata.digest;
    assert.match(digest, /^sha256:[a-f0-9]{64}$/);
    assert.deepEqual(metadata, {image, tag, digest, revision});
  }
  if (tag === current) assert.equal(digest, installed, 'Refusing to replace an existing Sync tag');
  const index = read(image + ':' + tag, 'Manifest');
  assert.equal(index.digest, digest, 'Release digest does not match GHCR');
  const images = read(image + '@' + digest, 'Image');
  for (const arch of ['amd64', 'arm64']) {
    assert.equal(index.manifests.filter(m => m.platform?.os === 'linux' && m.platform.architecture === arch).length, 1);
    const platform = images['linux/' + arch];
    assert(platform?.architecture === arch && platform.os === 'linux');
    const labels = platform.config.Labels;
    for (const [key, value] of Object.entries({source, version:tag, revision})) {
      assert.equal(labels['org.opencontainers.image.' + key], value, 'Unexpected ' + arch + ' ' + key);
    }
  }
  if (tag === current) return doc;
  const next = structuredClone(doc);
  Object.assign(sync(next), {tag, digest});
  next.revision++;
  validate(next);
  return next;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [mode, ...rest] = process.argv.slice(2);
  assert(!rest.length && ['--check', '--write', '--verify'].includes(mode), 'Use --check, --write or --verify');
  const path = new URL('./catalog.json', import.meta.url);
  const raw = readFileSync(path, 'utf8');
  const doc = JSON.parse(raw);
  const next = await resolveSync(doc, mode !== '--verify');
  const {tag, digest} = sync(next);
  console.log('StarSSH Sync', sync(doc).tag, '→', tag, digest);
  if (next !== doc && mode === '--write') {
    const content = JSON.stringify(next, null, 2) + '\n';
    assert(Buffer.byteLength(content) <= 32768);
    writeFileSync(path, raw.includes('\r\n') ? content.replaceAll('\n', '\r\n') : content);
  }
}
