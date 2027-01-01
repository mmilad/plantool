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

test('upgrading a v2 database retains its project, workspace and history', t => {
  const { open, roots } = setup(t);
  const previous = open();
  previous.create({ projectId: 'original' }, roots[0]);
  previous.write('original', 'tickets/1', 'preserved', 0);
  // Recreate the schema from the release before coordination was added.
  previous.db.exec('DROP TABLE chat_cursors; DROP TABLE mentions; DROP TABLE messages; PRAGMA user_version=2;');
  const current = open();
  assert.equal(current.workspace(roots[0]).projectId, 'original');
  assert.equal(current.read('original', 'tickets/1').content, 'preserved');
  assert.equal(current.history('original').length, 2);
  assert.deepEqual(current.db.prepare('SELECT * FROM messages').all(), []);
});
