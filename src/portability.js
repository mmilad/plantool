import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { databasePath, withStore } from './store.js';
import { sinceTime } from './chat.js';
import { ConflictError, ValidationError, NotFoundError, validateSnapshot } from './index.js';

// Publish only a complete file. Linking in the destination directory also prevents
// a concurrent process from creating a file we would then overwrite.
async function publishNew(destination, prepare) {
  const file = path.resolve(destination);
  if (existsSync(file)) throw new ConflictError('Destination already exists: ' + file);
  const dir = path.dirname(file);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const staging = await fs.mkdtemp(path.join(dir, '.plantool-'));
  const temp = path.join(staging, 'snapshot');
  try {
    await prepare(temp);
    await fs.chmod(temp, 0o600);
    await fs.link(temp, file);
    return file;
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
  }
}

function verifyDatabase(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
        db.prepare('PRAGMA foreign_key_check').get()) throw new ValidationError('Failed SQLite integrity checks');
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (![1,2,3].includes(version)) throw new ValidationError('Unsupported database version');
    db.prepare('SELECT p.id,w.location,r.name,h.seq FROM projects p,workspaces w,records r,history h LIMIT 0');
    if (version >= 2) db.prepare('SELECT root FROM registry LIMIT 0');
    if (version >= 3) db.prepare('SELECT body FROM messages LIMIT 0');
  } finally { db.close(); }
}

export async function backup(destination) {
  if (!existsSync(databasePath())) throw new NotFoundError('No Plantool database to back up');
  const file = await publishNew(destination, temp => {
    withStore(store => store.backup(temp));
    verifyDatabase(temp);
  });
  return { file };
}

export async function restore(source) {
  const target = databasePath();
  const file = await publishNew(target, async temp => {
    for (const suffix of ['-wal','-shm','-journal']) {
      if (existsSync(target + suffix) || existsSync(source + suffix)) throw new ConflictError('Use a standalone backup and a fresh Plantool home');
    }
    await fs.copyFile(source, temp);
    verifyDatabase(temp);
  });
  return { file };
}

function requireSQLite(project) {
  if (!project.records) throw new ValidationError('This command requires SQLite. Review plantool migrate --dry-run first.');
}

export async function exportPlan(project, destination) {
  requireSQLite(project);
  const rows = project.records.use(store => store.list(project.records.id));
  const records = rows.map(({name, content}) => ({ name, content }));
  const snapshot = { format: 'plantool-plan', version: 1, records };
  const file = await publishNew(destination, temp => fs.writeFile(temp, JSON.stringify(snapshot, null, 2) + '\n', { flag: 'wx' }));
  return { file, projectId: project.records.id, records: records.length };
}

export async function importPlan(source, { cwd = process.cwd(), dryRun = false } = {}) {
  const root = path.resolve(cwd);
  if (existsSync(path.join(root, '.plan'))) throw new ConflictError('Use a fresh workspace without a legacy plan');
  const snapshot = JSON.parse(await fs.readFile(source, 'utf8'));
  if (snapshot?.format !== 'plantool-plan' || snapshot.version !== 1 || !Array.isArray(snapshot.records)) {
    throw new ValidationError('Expected a portable Plantool plan');
  }
  const records = snapshot.records;
  const settings = records.find(row => row?.name === 'config.json');
  if (!settings) throw new ValidationError('Missing project configuration');
  const config = JSON.parse(settings.content);
  const check = await validateSnapshot(config, records);
  if (!check.valid) throw new ValidationError('Invalid plan', { errors: check.errors });
  const projectId = config.projectId;
  if (existsSync(databasePath())) withStore(store => {
    if (store.workspace(root)) throw new ConflictError('Workspace already bound');
    if (store.read(projectId, 'config.json')) throw new ConflictError('Project already exists. Use workspace attach to share the local plan.');
  });
  if (!dryRun) withStore(store => store.importRecords(projectId, [root], records, []));
  return { projectId, dryRun, records: records.length, warnings: check.warnings };
}

export async function history(project, { ticket, limit = 10, before, agent, file, since, full = false } = {}) {
  requireSQLite(project);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new ValidationError('Limit must be 1 to 100');
  const filters = ['project_id=?'], params = [project.records.id];
  if (ticket) {
    const id = await project.resolveTicket(ticket);
    filters.push('name=?');
    params.push('tickets/' + id.slice(0,2) + '/' + id + '.json');
  }
  if (before !== undefined) {
    if (!Number.isSafeInteger(before) || before < 1) throw new ValidationError('Expected a positive revision number');
    filters.push('seq<?');
    params.push(before);
  }
  if (agent) { filters.push('actor=?'); params.push(agent); }
  if (since) { filters.push('changed_at>=?'); params.push(sinceTime(since)); }
  if (file) {
    filters.push(`name LIKE 'tickets/%' AND EXISTS (
      SELECT 1 FROM json_each(CASE WHEN json_valid(content) THEN content END,'$.files') WHERE replace(value,char(92),'/')=?
      UNION ALL
      SELECT 1 FROM json_each(CASE WHEN json_valid(content) THEN content END,'$.outcome.changedFiles') WHERE replace(value,char(92),'/')=?
    )`);
    const target = file.replaceAll('\\', '/');
    params.push(target, target);
  }
  return project.records.use(({db}) => {
    const fields = "seq, name, changed_at AS changedAt, actor, CASE WHEN content='' THEN 'remove' ELSE 'write' END AS action";
    const rows = db.prepare('SELECT ' + fields + (full ? ',content' : '') + ' FROM history WHERE ' +
      filters.join(' AND ') + ' ORDER BY seq DESC LIMIT ?').all(...params, limit + 1);
    const items = rows.slice(0, limit);
    return { items, nextBefore: rows.length > limit ? items.at(-1).seq : null };
  });
}
