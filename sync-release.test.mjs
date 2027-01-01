import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { resolveSync } from './sync-release.mjs';
import { mergeSync } from './sync-merge.mjs';
import { nextPublication } from './catalog-publication.mjs';

test('retry interrupted signing only for an unpublished revision', () => {
  const release = {tag_name:'catalog-7', draft:false, prerelease:false, published_at:'today',
    assets:[{name:'catalog.signed.json', state:'uploaded', size:1024}]};
  const check = (tagExists, data) => nextPublication(7, (cmd, args) => {
    if (cmd === 'git') {
      assert.equal(args.at(-1), 'refs/tags/catalog-7');
      return tagExists ? 'sha refs/tags/catalog-7' : '';
    }
    assert.equal(cmd, 'gh');
    if (!tagExists) return data;
    assert(args[1].endsWith('/tags/catalog-7'));
    return JSON.stringify(data);
  });
  assert.equal(check(false, 'catalog-6\ncatalog-5\n'), 'catalog-7');
  assert.equal(check(true, release), '');
  assert.throws(() => check(false, 'catalog-7\ncatalog-6\n'));
  for (const change of [{draft:true}, {prerelease:true}, {assets:[]}, {published_at:null},
    {assets:[{...release.assets[0], size:0}]}, {assets:[{...release.assets[0], state:'new'}]}]) {
    assert.throws(() => check(true, {...release, ...change}));
  }
  assert.throws(() => nextPublication(7, () => { throw new Error('network'); }), /network/);
});

const sync = doc => doc.apps.find(app => app.id === 'compose-star-ssh-sync').compose;
const source = 'https://github.com/qiweiff/star-ssh';
const tag = 'v0.2.34';
const revision = 'a'.repeat(40);
const digest = 'sha256:' + 'b'.repeat(64);
const pinned = 'sha256:7b81c89bf209519164f007ddd49626af8fda6c05c8bfc95f403acc4ddb46c5cb';

function fixture(newTag = tag, newDigest = digest) {
  const doc = JSON.parse(readFileSync(new URL('./catalog.json', import.meta.url)));
  Object.assign(sync(doc), {tag:'v0.2.33', digest:pinned});
  const {image} = sync(doc);
  const metadata = {image, tag:newTag, digest:newDigest, revision};
  const file = {name:'sync-image.json', state:'uploaded',
    browser_download_url:source + '/releases/download/' + newTag + '/sync-image.json'};
  const release = {tag_name:newTag, published_at:'2027-01-01', draft:false, prerelease:false, assets:[file]};
  const index = {digest:newDigest, manifests:[]};
  const images = {};
  for (const architecture of ['amd64','arm64']) {
    const platform = {os:'linux', architecture};
    index.manifests.push({platform});
    images['linux/' + architecture] = {...platform, config:{Labels:{
      'org.opencontainers.image.source':source,
      'org.opencontainers.image.version':newTag,
      'org.opencontainers.image.revision':revision,
    }}};
  }
  function run(latest = true, corrupt = false) {
    const data = Buffer.from(JSON.stringify(metadata));
    file.size = data.length;
    file.digest = 'sha256:' + createHash('sha256').update(data).digest('hex');
    return resolveSync(doc, latest, path => {
      if (path === 'commits/' + newTag) return {sha:revision};
      assert.equal(path, latest ? 'releases/latest' : 'releases/tags/' + sync(doc).tag);
      return release;
    }, url => {
      assert.equal(url, file.browser_download_url);
      if (corrupt) data[0]++;
      return data;
    }, (ref, field) => {
      if (field === 'Manifest') {
        assert.equal(ref, image + ':' + newTag);
        return index;
      }
      assert.equal(field, 'Image');
      assert.equal(ref, image + '@' + newDigest);
      return images;
    });
  }
  return {doc, metadata, index, release, file, images, run};
}

test('stable Sync release changes only the version, digest and revision once', async () => {
  const {doc, run} = fixture();
  const expected = structuredClone(doc);
  Object.assign(sync(expected), {tag, digest});
  expected.revision++;
  const updated = await run();
  assert.deepEqual(updated, expected);
  assert.equal(sync(doc).tag, 'v0.2.33');
  Object.assign(doc, updated);
  assert.equal(await run(), doc);
  assert.equal(await run(false), doc);
});

test('only the initial v0.2.33 release may lack metadata and still requires its pinned digest', async () => {
  const f = fixture('v0.2.33', pinned);
  f.release.assets = [];
  assert.equal(await f.run(false), f.doc);
  f.index.digest = digest;
  await assert.rejects(f.run());
  for (const candidate of ['v0.2.32', 'v0.2.33', 'v0.2.34-beta', 'v0.02.34']) {
    await assert.rejects(fixture(candidate).run());
  }
  await assert.rejects(fixture().run(true, true));
});

for (const [name, change] of Object.entries({
  draft: f => f.release.draft = true,
  prerelease: f => f.release.prerelease = true,
  'missing asset': f => f.release.assets = [],
  'duplicate assets': f => f.release.assets.push(f.file),
  'unexpected URL': f => f.file.browser_download_url = 'https://example.com',
  'incomplete upload': f => f.file.state = 'open',
  'alternate image': f => f.metadata.image = 'ghcr.io/untrusted/sync',
  'wrong tag': f => f.metadata.tag = 'v0.2.35',
  'wrong commit': f => f.metadata.revision = 'e'.repeat(40),
  'moved image': f => f.index.digest = pinned,
  'missing platform': f => f.index.manifests.pop(),
  'duplicate architecture': f => f.index.manifests.push(f.index.manifests[0]),
  'untrusted source': f => f.images['linux/amd64'].config.Labels['org.opencontainers.image.source'] = 'other',
  'wrong architecture': f => f.images['linux/arm64'].architecture = 'amd64',
  'missing labels': f => delete f.images['linux/arm64'].config.Labels,
})) {
  test('rejects ' + name, async () => {
    const f = fixture();
    change(f);
    await assert.rejects(f.run());
    assert.equal(sync(f.doc).tag, 'v0.2.33');
  });
}

function automation() {
  const base = revision, head = 'c'.repeat(40), tree = 'd'.repeat(40), number = 4;
  const repo = {full_name:'qiweiff/star-ssh-appstore'};
  const ref = 'feature/sync-' + tag;
  const env = {GITHUB_REPOSITORY:repo.full_name, GITHUB_SHA:base, HEAD_SHA:head, TREE:tree,
    BRANCH:ref, NUMBER:String(number), APP_SLUG:'sync'};
  const pr = {state:'open', draft:true, commits:1, changed_files:1, user:{type:'Bot', login:'sync[bot]'},
    head:{repo,ref,sha:head}, base:{repo,ref:'main',sha:base}};
  const ci = {event:'pull_request', head_sha:head, head_branch:ref, head_repository:repo, id:100,
    pull_requests:[{number, head:{sha:head}, base:{sha:base}}], status:'completed', conclusion:'success'};
  const job = {name:'catalog-check', head_sha:head, status:'completed', conclusion:'success'};
  const commit = {tree:{sha:tree}, parents:[{sha:base}]};
  const calls = [];
  const f = {pr, ci, job, commit, calls, tree, main:base};
  f.run = () => mergeSync(env, (path, body) => {
    if (path.startsWith('git/commits/')) return commit;
    if (path === 'git/ref/heads/main') return {object:{sha:f.main}};
    if (path === 'pulls/4') return pr;
    if (path === 'actions/workflows/catalog.yml/runs?event=pull_request&head_sha=' + head) return {workflow_runs:[ci]};
    if (path === 'actions/runs/100/jobs') return {jobs:[job]};
    assert.equal(path, 'pulls/4/merge');
    assert.deepEqual(body, {sha:head, merge_method:'squash'});
    calls.push('merge');
    return {merged:true, sha:'f'.repeat(40)};
  }, () => {
    calls.push('ready');
    pr.draft = false;
    f.onReady?.();
  }, () => f.tree, async () => {});
  return f;
}

test('ready and merge only the single verified catalog change', async () => {
  const f = automation();
  await f.run();
  assert.deepEqual(f.calls, ['ready','merge']);
});

for (const [name, change] of Object.entries({
  'different PR author': f => f.pr.user.login = 'someone[bot]',
  'unrelated changes': f => f.pr.changed_files++,
  'unexpected tree': f => f.commit.tree.sha = 'f'.repeat(40),
  'different parent': f => f.commit.parents[0].sha = 'f'.repeat(40),
  'outdated main': f => f.pr.base.sha = 'f'.repeat(40),
  'main changed without PR refresh': f => f.main = 'f'.repeat(40),
  'main changed after ready': f => f.onReady = () => f.main = 'f'.repeat(40),
  'closed PR': f => f.pr.state = 'closed',
  'wrong check': f => f.job.name = 'other',
  'skipped check': f => f.job.conclusion = 'skipped',
  'different CI run': f => f.ci.pull_requests[0].number++,
  'missing CI': f => f.ci.status = 'pending',
  'changed upstream': f => f.tree = 'f'.repeat(40),
  'changed PR after ready': f => f.onReady = () => f.pr.head.sha = 'f'.repeat(40),
})) {
  test('never merges with ' + name, async () => {
    const f = automation();
    change(f);
    await assert.rejects(f.run());
    assert(!f.calls.includes('merge'));
  });
}
