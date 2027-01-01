import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { checkoutInfo } from '../src/server.js';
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
  const code = html.slice(html.indexOf('function projectRows('), html.indexOf('function renderProjects('));
  const identity = value => value;
  const { projectRows, toggleWorktrees } = vm.runInNewContext(code + '({projectRows,toggleWorktrees})',
    { esc: identity, avatarColor: identity, appPath: identity, relTime: identity });
  const rows = projectRows(list, false);
  assert.match(rows, /2 worktrees/);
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
