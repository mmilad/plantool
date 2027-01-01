import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { initProject, openProject } from '../src/index.js';

const bin = fileURLToPath(new URL('../bin/plantool.js', import.meta.url));
async function fixture(t) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'portable-plan-'));
  const home = path.join(temp, 'initial');
  const cwd = path.join(temp, 'workspace');
  const old = process.env.PLANTOOL_HOME;
  process.env.PLANTOOL_HOME = home;
  t.after(async () => {
    if (old === undefined) delete process.env.PLANTOOL_HOME;
    else process.env.PLANTOOL_HOME = old;
    await fs.rm(temp, { recursive: true, force: true });
  });
  const cli = (where, dbHome) => async (...args) => {
    const { stdout } = await promisify(execFile)(process.execPath, [bin, ...args, '--format', 'json'], {
      cwd: where, env: { ...process.env, PLANTOOL_HOME:dbHome, PLANTOOL_AGENT:'tester', PLANTOOL_NO_REGISTER:'1' }
    });
    return JSON.parse(stdout);
  };
  await initProject({ cwd, name: 'Portable', key: 'PORT' });
  const p = await openProject({ cwd });
  const tk = await p.tickets.create({ title: 'Initial', files: ['src/parser.ts'] });
  await p.comments.add(tk.id, { body: 'Permanent note' });
  await p.documents.create('plans', { title: 'Design', body: 'Plan text', links: [tk.id] });
  await p.checklists.init('sample');
  await p.blueprints.init('task');
  await p.chat.send({ author: 'worker', body: 'Local conversation' });
  return { temp, home, cwd, cli, p, run:cli(cwd, home) };
}

test('backups include chat and history, restore refuses an existing home and corrupt input', async t => {
  const { temp, home, cwd, cli, run } = await fixture(t);
  const target = path.join(temp, 'full backup.db'), recovered = path.join(temp, 'restored');
  await run('ticket', 'update', 'PORT-1', '--title', 'Revised');
  const page = await run('history', 'PORT-1', '--limit', '1');
  assert.equal(page.items[0].actor, 'tester');
  assert.deepEqual((await run('history', '--file', 'src/parser.ts', '--agent', 'tester', '--since', '1d')).items, page.items);
  assert.deepEqual((await run('history', '--file', 'other.ts')).items, []);
  assert.equal(page.items[0].content, undefined);
  const older = await run('history', 'PORT-1', '--before', String(page.nextBefore), '--full');
  assert.equal(JSON.parse(older.items[0].content).title, 'Initial');
  await run('backup', target);
  await assert.rejects(run('backup', target), /already exists/);
  await assert.rejects(cli(cwd,home)('restore',target), /already exists/);
  const restored = cli(cwd, recovered);
  const invalid = path.join(temp,'broken.db');
  await fs.writeFile(invalid, 'broken data');
  await assert.rejects(restored('restore', invalid));
  await assert.rejects(fs.access(path.join(recovered,'plantool.db')), {code:'ENOENT'});
  await restored('restore', target);
  assert.equal((await restored('chat')).items[0].body,'Local conversation');
  assert.deepEqual(await restored('history','PORT-1','--limit','1'),page);
  assert.equal((await restored('ticket','show','PORT-1')).title,'Revised');
});

test('share one validated plan without chat, history or workspace paths', async t => {
  const { temp, cwd, cli, run, p } = await fixture(t);
  const dest = path.join(temp,'copy'), next = path.join(temp,'new home');
  await fs.mkdir(dest);
  const copy = cli(dest,next);
  const file = path.join(cwd,'plantool.snapshot.json');
  await run('export','--git');
  const text = await fs.readFile(file,'utf8');
  assert.ok(!text.includes('Local conversation') && !text.includes('workspace') && !text.includes('changed_at'));
  const bad = JSON.parse(text);
  bad.records.push({name:'../bad.json',content:'{}'});
  const invalid = path.join(temp,'bad.json');
  await fs.writeFile(invalid,JSON.stringify(bad));
  await assert.rejects(copy('import',invalid), /Unknown snapshot entry/);
  const preview = await copy('import',file,'--dry-run');
  assert.equal(preview.projectId, p.config.projectId);
  await assert.rejects(fs.access(path.join(next,'plantool.db')), {code:'ENOENT'});
  await copy('import',file);
  assert.deepEqual((await copy('chat')).items,[]);
  assert.equal((await copy('ticket','show','PORT-1')).title,'Initial');
  const roundtrip = path.join(temp,'second.json');
  await copy('export',roundtrip);
  assert.equal(await fs.readFile(roundtrip,'utf8'),text);
  await assert.rejects(copy('import',file), /already bound/);
  await assert.rejects(run('export','--git'), /already exists/);
});
