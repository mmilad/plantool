import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { renderAppHtml } from '../src/ui.js';

test('Projects groups only explicitly bound SQLite workspaces and reveals search matches', () => {
  const item = (id, root, projectId, storage = 'sqlite') => ({
    id, root, projectId, storage, name: 'Demo', key: 'DEMO', available: true
  });
  const list = [item('linked', '/agent', 'a'), item('clone', '/clone', 'b'), item('main', '/Demo', 'a')];
  const html = renderAppHtml('test');
  const code = html.slice(html.indexOf('function folderName('), html.indexOf('function renderProjects('));
  const identity = value => value;
  const { projectRows, toggleWorktrees } = vm.runInNewContext(code + '({projectRows,toggleWorktrees})',
    { esc: identity, avatarColor: identity, appPath: identity, relTime: identity });
  const rows = projectRows(list, false);
  assert.match(rows, /2 workspaces/);
  assert.match(rows, /class="worktree-row" hidden/);
  assert.deepEqual([...rows.matchAll(/data-open-project="(.*?)"/g)].map(m => m[1]), ['main','linked','clone']);
  assert.doesNotMatch(projectRows(list, true), / hidden[ >]/);
  assert.doesNotMatch(projectRows(list.slice(0, 1), true), /data-worktrees| hidden[ >]/);
  const legacy = item('file', '/file', 'a', 'files');
  assert.doesNotMatch(projectRows([legacy, list[0]], false), /data-worktrees/);
  const child = { hidden: true };
  const button = { dataset: { worktrees: '1' }, closest: () => ({ nextElementSibling: child }),
    getAttribute() { return this.expanded; }, setAttribute(_, value) { this.expanded = value; } };
  toggleWorktrees(button);
  assert.equal(child.hidden, false);
  toggleWorktrees(button);
  assert.equal(child.hidden, true);
});
