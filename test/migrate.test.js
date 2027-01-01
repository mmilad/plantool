import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { initProject, openProject, migrateProject } from '../src/index.js';

async function fixture(t) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'plan-migrate-'));
  const old = process.env.PLANTOOL_HOME;
  const home = process.env.PLANTOOL_HOME = path.join(temp, 'home');
  t.after(async () => {
    if (old === undefined) delete process.env.PLANTOOL_HOME;
    else process.env.PLANTOOL_HOME = old;
    await fs.rm(temp, { recursive: true, force: true });
  });
  const cwd = path.join(temp, 'first'), other = path.join(temp, 'other');
  const cli = (...args) => execFileSync(process.execPath, [fileURLToPath(new URL('../bin/plantool.js', import.meta.url)), ...args],
    { cwd, env: { ...process.env, PLANTOOL_NO_REGISTER: '1' }, encoding: 'utf8' });
  return { home, cwd, other, cli };
}

test('migrate a pair of clones, preserve source files and share live plans', async t => {
  const { home, cwd, other, cli } = await fixture(t);
  await initProject({ cwd, key: 'DEMO', storage: 'files' });
  const old = await openProject({ cwd });
  const ticket = await old.tickets.create({ title: 'original' });
  const doc = await old.documents.create('plans', { title: 'plan', body: 'old' });
  await fs.cp(cwd, other, { recursive: true });
  const second = await openProject({ cwd: other });
  await second.comments.add(ticket.id, { body: 'from clone' });
  const args = ['migrate', '--include', other, '--format', 'json'];
  assert.equal(JSON.parse(cli(...args, '--dry-run')).additions, 4);
  await assert.rejects(fs.access(path.join(home, 'plantool.db')), { code: 'ENOENT' });
  assert.equal(JSON.parse(cli(...args)).conflicts.length, 0);
  const a = await openProject({ cwd, cache: true }), b = await openProject({ cwd: other });
  assert.equal(a.storage, 'sqlite');
  assert.equal((await a.comments.list(ticket.id))[0].body, 'from clone');
  await b.documents.update('plans', doc.id, { body: 'new' });
  assert.equal((await a.documents.list('plans'))[0].body.trim(), 'new');
  const [x,y] = await Promise.all([a.tickets.create({ title: 'x' }), b.tickets.create({ title: 'y' })]);
  assert.notEqual(x.number, y.number);
  const edge = await b.relations.add(x.id, y.id, 'blocks');
  await a.relations.remove(edge.id);
  assert.deepEqual(await b.relations.list(), []);
  await a.claim(ticket.id, { agent: 'one' });
  await assert.rejects(b.claim(ticket.id, { agent: 'two' }), { code: 'CONFLICT' });
  await a.release(ticket.id, { agent: 'one' });
  assert.equal((await old.tickets.list()).length, 1);
  assert.equal((await old.documents.get('plans', doc.id)).body.trim(), 'old');
  assert.equal((await migrateProject({ cwd })).additions, 0);
});

test('migration reports divergent records and refuses a partial import', async t => {
  const { cwd, other } = await fixture(t);
  await initProject({ cwd, storage: 'files' });
  const ticket = await (await openProject({ cwd })).tickets.create({ title: 'base' });
  await fs.cp(cwd, other, { recursive: true });
  await (await openProject({ cwd: other })).tickets.update(ticket.id, { title: 'diverged' });
  const options = { cwd, include: [other] };
  assert.equal((await migrateProject({ ...options, dryRun: true })).conflicts.length, 1);
  await assert.rejects(migrateProject(options), { code: 'CONFLICT' });
  assert.equal((await openProject({ cwd })).storage, 'files');
});

test('SQLite-only workspace persists templates and configuration without .plan', async t => {
  const { cwd, cli } = await fixture(t);
  await fs.mkdir(cwd);
  cli('init', '--storage', 'sqlite', '--name', 'Demo');
  const p = await openProject({ cwd });
  await p.blueprints.init('task');
  await p.blueprints.save('task', { template: 'example' });
  await p.checklists.init('demo');
  await p.saveConfig({ ...p.config, name: 'Updated' });
  cli('ticket', 'create', '--title', 'test');
  const fresh = await openProject({ cwd });
  assert.equal(fresh.config.name, 'Updated');
  assert.equal((await fresh.tickets.list())[0].description, 'example');
  assert.ok((await fresh.checklists.list()).some(x => x.name === 'demo'));
  assert.deepEqual(await fs.readdir(cwd), []);
});

test('migration rejects a blocking cycle formed only by combining two valid plans', async t => {
  const { cwd, other } = await fixture(t);
  await initProject({ cwd, storage: 'files' });
  const a = await openProject({ cwd });
  const x = await a.tickets.create({ title: 'x' });
  const y = await a.tickets.create({ title: 'y' });
  await fs.cp(cwd, other, { recursive: true });
  const b = await openProject({ cwd: other });
  await a.relations.add(x.id, y.id, 'blocks');
  await b.relations.add(y.id, x.id, 'blocks');
  const preview = await migrateProject({ cwd, include: [other], dryRun: true });
  assert.match(preview.conflicts[0].error, /cycle/);
  assert.equal((await openProject({ cwd: other })).storage, 'files');
});
