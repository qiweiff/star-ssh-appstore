import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Both the hourly check and the serialized signer must agree. Never replace a
// tag or an incomplete release, including a draft with no tag yet.
export function nextPublication(revision, run = (bin, args) => execFileSync(bin, args, {encoding:'utf8'})) {
  assert(Number.isSafeInteger(revision) && revision > 0);
  const tag = 'catalog-' + revision;
  const path = 'repos/qiweiff/star-ssh-appstore/releases';
  const existing = run('git', ['ls-remote', '--refs', 'origin', 'refs/tags/' + tag]).trim();
  if (!existing) {
    const releases = run('gh', ['api', path + '?per_page=100', '--paginate', '--jq', '.[].tag_name']);
    assert(!releases.split(/\s+/).includes(tag), tag + ' has a release without a tag. Check it manually.');
    return tag;
  }
  const release = JSON.parse(run('gh', ['api', path + '/tags/' + tag]));
  const assets = release.assets.filter(a => a.name === 'catalog.signed.json');
  assert(release.tag_name === tag && release.draft === false && release.prerelease === false &&
    release.published_at && assets.length === 1 && assets[0].state === 'uploaded' && assets[0].size > 0,
    tag + ' has an incomplete release. Check it manually.');
  return '';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const {revision} = JSON.parse(readFileSync(new URL('./catalog.json', import.meta.url), 'utf8'));
  console.log('tag=' + nextPublication(revision));
}
