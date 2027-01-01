import { readFileSync } from 'node:fs';
import { withStore } from './store.js';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { NotFoundError, ValidationError, findProject, openProject } from './index.js';

// Listing a root is independent of its binding. Removing it never deletes a plan.
export const registryHome = () => process.env.PLANTOOL_HOME || path.join(os.homedir(), '.plan');
const registryFile = () => path.join(registryHome(), 'projects.json');
const normalize = root => { const r = path.resolve(root); return process.platform === 'win32' ? r.toLowerCase() : r; };
export const entryId = root => createHash('sha256').update(normalize(root)).digest('hex').slice(0, 12);

function legacyEntries() {
  try {
    const data = JSON.parse(readFileSync(registryFile(), 'utf8'));
    if (!Array.isArray(data.projects)) throw new Error('Expected a projects array');
    return data.projects;
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw new ValidationError('Cannot read legacy registry: ' + e.message);
  }
}

function registry(fn) {
  return withStore(store => {
    const db = store.db;
    const imported = () => db.prepare("SELECT 1 FROM settings WHERE key='registryImported'").get();
    if (!imported()) store.transaction(() => {
      if (imported()) return;
      const insert = db.prepare('INSERT OR IGNORE INTO registry VALUES(?,?,?,?,?,?,?)');
      for (const e of legacyEntries()) {
        if (typeof e.root !== 'string' || !path.isAbsolute(e.root)) throw new ValidationError('Invalid legacy project path');
        insert.run(entryId(e.root), e.root, e.projectId ?? '', e.name ?? path.basename(e.root),
          e.key ?? '', e.addedAt ?? '', e.lastSeenAt ?? '');
      }
      db.exec("INSERT INTO settings VALUES('registryImported','1')");
    });
    return fn(db, store);
  });
}

/** Adds or refreshes a project by its root directory. */
export async function registerProject(project) {
  const root = path.resolve(project.root), id = entryId(root), now = new Date().toISOString();
  return registry(db => ({ ...db.prepare(`
    INSERT INTO registry VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET projectId=excluded.projectId,name=excluded.name,
      key=excluded.key,lastSeenAt=excluded.lastSeenAt RETURNING *
  `).get(id, root, project.config.projectId, project.config.name, project.key, now, now) }));
}

/** Registers the project at or above a path. */
export async function addProjectPath(dir) {
  const root = await findProject(path.resolve(dir));
  if (!root) throw new NotFoundError(`No Plantool project found at or above ${path.resolve(dir)}`);
  return registerProject(await openProject({ cwd: root }));
}

/** Removes an entry by registry id, project key or path; project files are never touched. */
export async function removeProject(ref) {
  const byPath = /[\\/]/.test(ref) || ref === '.' ? entryId(ref) : null;
  return registry((db, store) => store.transaction(() => {
    let hit = db.prepare('SELECT * FROM registry WHERE id=?').get(byPath ?? ref);
    if (!hit) {
      const matches = db.prepare('SELECT * FROM registry WHERE key=?').all(String(ref).toUpperCase());
      if (matches.length > 1) throw new ValidationError('Ambiguous project key. Use a workspace path or registry ID.');
      hit = matches[0];
    }
    if (!hit) throw new NotFoundError('Project not in registry: ' + ref);
    db.prepare('DELETE FROM registry WHERE id=?').run(hit.id);
    return { ...hit };
  }));
}

/** Lists registry entries with a live availability check. */
export async function listProjects() {
  const list = registry(db => db.prepare('SELECT * FROM registry').all());
  list.sort((a,b) => a.name.localeCompare(b.name) || a.root.localeCompare(b.root));
  return Promise.all(list.map(async e => {
    try { const p = await openProject({ cwd: e.root }); return { ...e, projectId: p.config.projectId, storage: p.storage, name: p.config.name, key: p.key, available: path.resolve(p.root) === path.resolve(e.root) }; }
    catch (error) { return { ...e, available: false, problem: error.message }; }
  }));
}

/** Drops entries whose project no longer exists. */
export async function pruneProjects() {
  const missing = (await listProjects()).filter(x => !x.available).map(x => x.id);
  if (!missing.length) return [];
  return registry((db, store) => store.transaction(() => {
    const remove = db.prepare('DELETE FROM registry WHERE id=?');
    return missing.filter(id => remove.run(id).changes > 0);
  }));
}
