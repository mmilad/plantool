import { createRequire } from 'node:module';
import { mkdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const databasePath = () => path.resolve(process.env.PLANTOOL_HOME || path.join(os.homedir(), '.plan'), 'plantool.db');

function workspaceKey(root) {
  const resolved = realpathSync.native(root);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function conflict(message) {
  return Object.assign(new Error(message), { code: 'CONFLICT' });
}

const schema = `
  CREATE TABLE projects (id TEXT PRIMARY KEY NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE workspaces (
    location TEXT PRIMARY KEY NOT NULL, root TEXT NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id)
  );
  CREATE INDEX project_workspaces ON workspaces(project_id);
  CREATE TABLE records (
    project_id TEXT NOT NULL REFERENCES projects(id),
    name TEXT NOT NULL, content TEXT NOT NULL, version INTEGER NOT NULL,
    PRIMARY KEY(project_id, name)
  );
  CREATE TABLE history (
    seq INTEGER PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
    name TEXT NOT NULL, content TEXT NOT NULL, changed_at TEXT NOT NULL, actor TEXT
  );
  CREATE INDEX project_history ON history(project_id, seq);
  PRAGMA user_version=1;
`;

const registrySchema = `
  CREATE TABLE registry (
    id TEXT PRIMARY KEY NOT NULL, root TEXT NOT NULL, projectId TEXT NOT NULL,
    name TEXT NOT NULL, key TEXT NOT NULL, addedAt TEXT NOT NULL, lastSeenAt TEXT NOT NULL
  );
  CREATE TABLE settings (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
  PRAGMA user_version=2;
`;

// Transactions are synchronous: never hold a writer lock across an await.
export class PlanStore {
  constructor(file = databasePath()) {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
    const db = this.db = new DatabaseSync(file);
    try {
      db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;');
      if (db.prepare('PRAGMA user_version').get().user_version !== 2) this.transaction(() => {
        const version = db.prepare('PRAGMA user_version').get().user_version;
        if (version === 0) db.exec(schema);
        if (version < 2) db.exec(registrySchema);
        else if (version !== 2) throw new Error('Unsupported Plantool database version: ' + version);
      });
    } catch (error) {
      db.close();
      throw error;
    }
  }

  close() { this.db.close(); }

  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      if (result?.then) throw new TypeError('Expected a synchronous transaction');
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  workspace(root) {
    return this.db.prepare('SELECT project_id AS projectId, root FROM workspaces WHERE location=?').get(workspaceKey(root));
  }

  workspaces() {
    return this.db.prepare('SELECT project_id AS projectId, root FROM workspaces ORDER BY root').all();
  }

  bind(projectId, root) {
    const location = workspaceKey(root);
    const existing = this.workspace(root);
    if (existing && existing.projectId !== projectId) throw conflict('Workspace already belongs to another project');
    this.db.prepare('INSERT INTO workspaces VALUES(?,?,?) ON CONFLICT(location) DO NOTHING')
      .run(location, path.resolve(root), projectId);
  }

  create(config, root, records = []) {
    const id = config.projectId;
    return this.transaction(() => {
      if (this.read(id, 'config.json')) throw conflict('Project already exists: ' + id);
      this.db.prepare('INSERT INTO projects VALUES(?,?)').run(id, new Date().toISOString());
      this.bind(id, root);
      this.#write(id, 'config.json', JSON.stringify(config), 0);
      for (const { name, content } of records) this.#write(id, name, content, 0);
    });
  }

  importRecords(id, roots, records, snapshot) {
    this.transaction(() => {
      const current = this.list(id);
      if (current.length !== snapshot.length || current.some((row, i) => row.version !== snapshot[i].version)) {
        throw conflict('Project changed during migration. Run the preview again.');
      }
      if (!current.length) this.db.prepare('INSERT INTO projects VALUES(?,?)').run(id, new Date().toISOString());
      for (const root of roots) this.bind(id, root);
      for (const { name, content } of records) this.#write(id, name, content, 0);
    });
  }

  read(id, name) {
    return this.db.prepare('SELECT content, version FROM records WHERE project_id=? AND name=?').get(id, name);
  }

  list(id, prefix = '') {
    return this.db.prepare('SELECT name, content, version FROM records WHERE project_id=? AND instr(name,?)=1 ORDER BY name').all(id, prefix);
  }

  // Version zero means create only. Each successful write gets its history sequence as a revision.
  write(id, name, content, expectedVersion) {
    return this.transaction(() => this.#write(id, name, content, expectedVersion));
  }

  remove(id, name) {
    return this.transaction(() => {
      if (!this.read(id, name)) return false;
      this.#write(id, name, '', this.read(id, name).version);
      this.db.prepare('DELETE FROM records WHERE project_id=? AND name=?').run(id, name);
      return true;
    });
  }

  #write(id, name, content, expectedVersion) {
    const current = this.read(id, name);
    if ((current?.version ?? 0) !== expectedVersion) throw conflict('Record changed: ' + name);
    const { lastInsertRowid } = this.db.prepare('INSERT INTO history(project_id,name,content,changed_at,actor) VALUES(?,?,?,?,?)')
      .run(id, name, content, new Date().toISOString(), process.env.PLANTOOL_AGENT || null);
    this.db.prepare('INSERT INTO records VALUES(?,?,?,?) ON CONFLICT(project_id,name) DO UPDATE SET content=excluded.content, version=excluded.version')
      .run(id, name, content, lastInsertRowid);
    return lastInsertRowid;
  }

  history(id, limit = 10) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('Expected a positive history limit');
    return this.db.prepare('SELECT * FROM history WHERE project_id=? ORDER BY seq DESC LIMIT ?').all(id, limit);
  }

  backup(destination) {
    this.db.prepare('VACUUM INTO ?').run(path.resolve(destination));
  }
}

export function withStore(fn, file = databasePath()) {
  const store = new PlanStore(file);
  try { return fn(store); } finally { store.close(); }
}
