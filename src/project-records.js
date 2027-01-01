import { existsSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { databasePath, withStore } from './store.js';

export function binding(root) {
  if (!existsSync(databasePath()) || !existsSync(root)) return;
  return withStore(store => store.workspace(root));
}

export function projectRecords(id, dir) {
  const file = databasePath();
  const use = fn => withStore(fn, file);
  const name = target => path.relative(dir, target).split(path.sep).join('/');
  return {
    id,
    use,
    read(target) {
      const row = use(store => store.read(id, name(target)));
      if (!row) throw Object.assign(new Error('Missing record: ' + name(target)), { code: 'ENOENT' });
      return row.content;
    },
    list(folder) {
      return use(store => store.list(id, folder + '/'));
    },
    save(target, content, { create = false, expectedRevision } = {}) {
      return use(store => {
        const key = name(target);
        const row = store.read(id, key);
        if (create && row) throw Object.assign(new Error('Already exists: ' + key), { code: 'EEXIST' });
        if (expectedRevision && (!row || createHash('sha256').update(row.content).digest('hex') !== expectedRevision)) {
          throw Object.assign(new Error('Record changed: ' + key), { code: 'CONFLICT' });
        }
        return store.write(id, key, content, row?.version ?? 0);
      });
    },
    remove(target) {
      if (!use(store => store.remove(id, name(target)))) throw Object.assign(new Error('Missing record'), { code: 'ENOENT' });
    },
    version() {
      return use(store => {
        const parts = { tree: '0', documents: '0', comments: '0', config: '0' };
        const rows = store.db.prepare(`SELECT CASE
          WHEN name LIKE 'comments/%' THEN 'comments'
          WHEN name LIKE 'goals/%' OR name LIKE 'plans/%' OR name LIKE 'decisions/%' THEN 'documents'
          WHEN name='config.json' OR name LIKE 'blueprints/%' OR name LIKE 'checklists/%' THEN 'config'
          ELSE 'tree' END AS part, max(seq) AS seq
          FROM history WHERE project_id=? GROUP BY part`).all(id);
        for (const row of rows) parts[row.part] = String(row.seq);
        return { version: Object.values(parts).join('-'), parts };
      });
    }
  };
}
