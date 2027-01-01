import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const sha = /^[a-f0-9]{40}$/;

// Run entirely on the trusted main checkout. No code or artifacts from the PR.
export async function mergeSync(env, api, ready, regenerateTree, sleep = delay) {
  const { GITHUB_REPOSITORY: repo, GITHUB_SHA: base, HEAD_SHA: head, TREE: tree,
    BRANCH: branch, NUMBER: number, APP_SLUG: app } = env;
  assert.equal(repo, 'qiweiff/star-ssh-appstore');
  assert(sha.test(base) && sha.test(head) && sha.test(tree) && /^[1-9]\d*$/.test(number));
  assert(/^feature\/sync-v\d+\.\d+\.\d+$/.test(branch) && /^[a-z0-9-]+$/.test(app ?? ''));
  const pull = 'pulls/' + number;
  async function verify(draft) {
    const pr = await api(pull);
    assert(pr.state === 'open' && !pr.merged && pr.draft === draft && pr.commits === 1 &&
      pr.changed_files === 1 && pr.user.type === 'Bot' && pr.user.login === app + '[bot]' &&
      pr.base.repo.full_name === repo && pr.base.ref === 'main' && pr.base.sha === base &&
      pr.head.repo.full_name === repo && pr.head.ref === branch && pr.head.sha === head, 'Unexpected pull request');
  }
  async function verifyTree(commit) {
    const data = await api('git/commits/' + commit);
    assert(data.tree.sha === tree && data.parents.length === 1 && data.parents[0].sha === base, 'Unexpected changes or base');
  }
  await verifyTree(head);
  for (let attempt = 0; ; attempt++) {
    await verify(true);
    const {workflow_runs: runs} = await api('actions/workflows/catalog.yml/runs?event=pull_request&head_sha=' + head);
    const run = runs.find(r => r.event === 'pull_request' && r.head_sha === head && r.head_branch === branch &&
      r.head_repository?.full_name === repo && r.pull_requests.some(p =>
        p.number === Number(number) && p.head.sha === head && p.base.sha === base));
    if (run?.status === 'completed') {
      assert.equal(run.conclusion, 'success', 'Catalog CI failed');
      const {jobs} = await api('actions/runs/' + run.id + '/jobs');
      const checks = jobs.filter(job => job.name === 'catalog-check');
      assert(checks.length === 1 && checks[0].head_sha === head && checks[0].status === 'completed'
        && checks[0].conclusion === 'success', 'Missing or failed catalog-check');
      break;
    }
    assert(attempt < 60, 'Timed out waiting for catalog-check');
    await sleep(12000);
  }
  assert.equal(await regenerateTree(), tree, 'Latest stable release changed during CI');
  await verify(true);
  assert.equal((await api('git/ref/heads/main')).object.sha, base, 'main advanced during CI');
  await ready(number);
  await verify(false);
  assert.equal((await api('git/ref/heads/main')).object.sha, base, 'main advanced before merge');
  const result = await api(pull + '/merge', {sha:head, merge_method:'squash'});
  assert(result.merged && sha.test(result.sha), 'Could not merge the tested catalog');
  await verifyTree(result.sha);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const repo = process.env.GITHUB_REPOSITORY;
  const api = (path, body) => JSON.parse(execFileSync('gh', [
    'api', 'repos/' + repo + '/' + path, ...(body ? ['--method','PUT','--input','-'] : []),
  ], {input:JSON.stringify(body), maxBuffer:8 * 1024 * 1024}));
  const ready = number => execFileSync('gh', ['pr','ready',number,'--repo',repo], {stdio:'inherit'});
  await mergeSync(process.env, api, ready, () => {
    execFileSync(process.execPath, ['sync-release.mjs','--write'], {stdio:'inherit'});
    execFileSync('git', ['add','--','catalog.json']);
    return execFileSync('git', ['write-tree'], {encoding:'utf8'}).trim();
  });
}
