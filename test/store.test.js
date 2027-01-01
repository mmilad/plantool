import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PlanStore } from '../src/store.js';

function setup(t) {
  const temp = mkdtempSync(path.join(os.tmpdir(), 'plantool-db-'));
  const connections = [];
  t.after(() => {
    for (const db of connections) db.close();
    rmSync(temp, { recursive: true, force: true });
  });
  const roots = ['one','two','three'].map(name => path.join(temp, name));
  roots.forEach(root => mkdirSync(root));
  const open = (file = 'plantool.db') => {
    const db = new PlanStore(path.join(temp, file));
    connections.push(db);
    return db;
  };
  return { temp, roots, open };
}

test('global store shares live records across connections, isolates projects and rejects stale versions', t => {
  const { roots, open, temp } = setup(t);
  const a = open(), b = open();
  a.create({ projectId: 'aa' }, roots[0]);
  b.bind('aa', roots[1]);
  b.create({ projectId: 'bb' }, roots[2]);
  assert.equal(a.workspace(roots[1]).projectId, 'aa');
  assert.throws(() => b.bind('bb', roots[0]), { code: 'CONFLICT' });
  const v = a.write('aa', 'tickets/1', 'original', 0);
  assert.equal(b.read('aa', 'tickets/1').content, 'original');
  b.write('aa', 'tickets/1', 'updated', v);
  assert.throws(() => a.write('aa', 'tickets/1', 'stale', v), { code: 'CONFLICT' });
  assert.deepEqual(a.history('aa', 2).map(row => row.content), ['updated', 'original']);
  assert.deepEqual(a.list('bb', 'tickets/'), []);
  a.backup(path.join(temp, 'backup.db'));
  const restored = open('backup.db');
  assert.equal(restored.read('aa', 'tickets/1').content, 'updated');
  assert.equal(restored.workspaces().length, 3);
});

test('a failed import rolls back workspace, records and history together', t => {
  const { roots, open } = setup(t);
  const db = open();
  const record = { name: 'tickets/1', content: 'duplicate' };
  assert.throws(() => db.create({ projectId: 'aa' }, roots[0], [record, record]), { code: 'CONFLICT' });
  assert.equal(db.workspace(roots[0]), undefined);
  assert.deepEqual(db.list('aa'), []);
  assert.deepEqual(db.history('aa'), []);
  db.create({ projectId: 'aa' }, roots[0]);
});
