import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { checkoutInfo } from '../src/checkout.js';
import { renderAppHtml } from '../src/ui.js';

test('Projects groups linked worktrees under the main checkout and reveals search results', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'plantool-group-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const main = path.join(temp, 'main'), linked = path.join(temp, 'linked'), clone = path.join(temp, 'clone');
  const metadata = path.join(main, '.git', 'worktrees', 'linked');
  await fs.mkdir(metadata, { recursive: true });
  await fs.mkdir(path.join(clone, '.git'), { recursive: true });
  await fs.mkdir(linked);
  assert.deepEqual(await checkoutInfo(linked), {});
  await fs.writeFile(path.join(linked, '.git'), 'gitdir: ' + metadata);
  await fs.writeFile(path.join(metadata, 'commondir'), '../..');
  const list = await Promise.all([linked, clone, main].map(async root => ({
    ...await checkoutInfo(root), root, id: path.basename(root), name: 'Demo', key: 'DEMO', available: true
  })));
  const html = renderAppHtml('test');
  const code = html.slice(html.indexOf('function folderName('), html.indexOf('function renderProjects('));
  const identity = value => value;
  const { projectRows, toggleWorktrees } = vm.runInNewContext(code + '({projectRows,toggleWorktrees})',
    { esc: identity, avatarColor: identity, appPath: identity, relTime: identity });
  const rows = projectRows(list, false);
  assert.match(rows, /2 checkouts/);
  assert.match(rows, /class="worktree-row" hidden/);
  assert.deepEqual([...rows.matchAll(/data-open-project="(.*?)"/g)].map(m => m[1]), ['main','linked','clone']);
  assert.doesNotMatch(projectRows(list, true), / hidden[ >]/);
  assert.doesNotMatch(projectRows(list.slice(0, 1), true), /data-worktrees| hidden[ >]/);
  const child = { hidden: true };
  const button = { dataset: { worktrees: '1' }, closest: () => ({ nextElementSibling: child }),
    getAttribute() { return this.expanded; }, setAttribute(_, value) { this.expanded = value; } };
  toggleWorktrees(button);
  assert.equal(child.hidden, false);
  toggleWorktrees(button);
  assert.equal(child.hidden, true);
});

test('Projects resolves SSH, HTTPS and chained local origins without exposing credentials', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'plantool-origin-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  async function checkout(name, url) {
    const root = path.join(temp, name);
    await fs.mkdir(path.join(root, '.git'), { recursive: true });
    const config = '[remote "upstream"]\n url = https://example.com/other.git\n[remote "origin"]\n url = ' + url + '\n';
    await fs.writeFile(path.join(root, '.git', 'config'), config);
    return root;
  }
  const ssh = await checkout('Demo', 'git@github.com:Owner/Demo.git');
  const https = await checkout('agent', 'https://user:secret@github.com/owner/demo/');
  const local = await checkout('local', https.replaceAll('\\', '\\\\'));
  const chained = await checkout('nested', '../local');
  const expected = await checkoutInfo(ssh);
  assert.ok(expected.repositoryId);
  for (const root of [https, local, chained]) assert.deepEqual(await checkoutInfo(root), expected);
  assert.doesNotMatch(JSON.stringify(expected), /secret|github/);
  const fork = await checkout('fork', 'ssh://git@github.com/another/demo.git');
  assert.notEqual((await checkoutInfo(fork)).repositoryId, expected.repositoryId);
  const a = await checkout('a', '../b'), b = await checkout('b', '../a');
  assert.notEqual((await checkoutInfo(a)).repositoryId, (await checkoutInfo(b)).repositoryId);
  const missing = await checkout('missing', '../gone');
  assert.ok((await checkoutInfo(missing)).repositoryId);
  const html = renderAppHtml('test');
  const helpers = html.slice(html.indexOf('function folderName('), html.indexOf('function projectRows('));
  const rank = vm.runInNewContext(helpers + 'checkoutRank');
  assert.ok(rank({ ...expected, name: 'Demo', root: ssh }) > rank({ ...expected, name: 'Demo', root: https }));
});
