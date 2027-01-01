import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { databasePath, withStore } from './store.js';
import { openProject, validateSnapshot, ValidationError, ConflictError } from './index.js';

const folders = ['tickets', 'relationships', 'comments', 'components', 'types', 'contracts',
  'goals', 'plans', 'decisions', 'blueprints', 'checklists'];

async function readPlan(project) {
  const rows = [];
  async function visit(name, depth, suffix) {
    const file = path.join(project.dir, name);
    const stat = await fs.lstat(file);
    if (depth === 0) {
      if (!stat.isFile() || !name.endsWith(suffix)) throw new ValidationError('Unexpected plan file: ' + name);
      const content = await fs.readFile(file, 'utf8');
      if (suffix === '.json') JSON.parse(content);
      rows.push({ name, content });
      return;
    }
    if (!stat.isDirectory()) throw new ValidationError('Expected a real plan directory: ' + name);
    for (const child of await fs.readdir(file)) await visit(name + '/' + child, depth - 1, suffix);
  }
  await visit('config.json', 0, '.json');
  const present = await fs.readdir(project.dir);
  for (const folder of folders) {
    if (!present.includes(folder)) continue;
    const flat = ['blueprints', 'checklists'].includes(folder);
    await visit(folder, flat ? 1 : 2, ['goals', 'plans', 'decisions'].includes(folder) ? '.md' : '.json');
  }
  const validation = await project.validate();
  if (!validation.valid) throw new ValidationError('Invalid source plan', { errors: validation.errors });
  await project.blueprints.list();
  await project.checklists.list();
  return rows;
}

function equivalent(name, a, b) {
  if (name.endsWith('.json')) return isDeepStrictEqual(JSON.parse(a), JSON.parse(b));
  return a.replaceAll('\r\n', '\n') === b.replaceAll('\r\n', '\n');
}

export async function migrateProject({ cwd = process.cwd(), include = [], dryRun = false } = {}) {
  const first = await openProject({ cwd });
  const id = first.config.projectId;
  const roots = [...new Set([first.root, ...include.map(root => path.resolve(root))])];
  const snapshot = existsSync(databasePath()) ? withStore(store => store.list(id)) : [];
  const known = new Map(snapshot.map(row => [row.name, row]));
  const additions = [], conflicts = [];
  for (const root of roots) {
    const project = await openProject({ cwd: root });
    if (project.root !== root || project.config.projectId !== id) throw new ConflictError('Different project at ' + root);
    if (project.records) continue;
    for (const row of await readPlan(project)) {
      const current = known.get(row.name);
      if (!current) {
        additions.push(row);
        known.set(row.name, row);
      } else if (!equivalent(row.name, current.content, row.content)) {
        conflicts.push({ root, record: row.name });
      }
    }
  }
  if (!conflicts.length) {
    const combined = await validateSnapshot(first.config, [...known.values()]);
    for (const error of combined.errors) conflicts.push({ error });
  }
  const numbers = new Map();
  for (const { name, content } of known.values()) {
    if (!name.startsWith('tickets/')) continue;
    const { number } = JSON.parse(content);
    if (!Number.isInteger(number)) continue;
    if (numbers.has(number)) conflicts.push({ number, records: [numbers.get(number), name] });
    numbers.set(number, name);
  }
  const result = { projectId: id, roots, dryRun, additions: additions.length, conflicts };
  if (!dryRun) {
    if (conflicts.length) throw new ConflictError('Resolve conflicting plans before migrating', result);
    withStore(store => store.importRecords(id, roots, additions, snapshot));
  }
  return result;
}
