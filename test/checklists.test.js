import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { initProject, openProject } from '../src/index.js';

async function project(t) { const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'plantool-bp-')); t.after(() => fs.rm(cwd, { recursive: true, force: true })); await initProject({ storage: 'files', cwd }); return openProject({ cwd }); }

test('checklists resolve inheritance, suggest by title and expand a ticket into child tickets', async t => {
  const p = await project(t);
  const tagged = await p.tickets.create({ title: 'Tagged ticket', labels: ['checklist:header', 'checklist:footer'] });
  assert.deepEqual(tagged.checklists.map(x => x.name), ['header', 'footer']);
  const relabelled = await p.tickets.update(tagged.id, { labels: ['checklist:footer'] });
  assert.deepEqual(relabelled.checklists.map(x => x.name), ['footer']);
  const header = await p.checklists.get('header');
  assert.ok(header.items.some(i => i.id === 'logo') && header.items.some(i => i.id === 'a11y' && i.from === 'ui-component'));
  const h = await p.tickets.create({ title: 'Site header' });
  assert.equal((await p.checklists.suggest(h.id))[0].name, 'header');
  assert.deepEqual(await p.checklists.suggest((await p.tickets.create({ title: 'Database migrations' })).id), []);
  assert.equal((await p.checklists.suggest((await p.tickets.create({ title: 'Trade offers', kind: 'feature' })).id))[0].name, 'feature');
  const dry = await p.checklists.apply(h.id, 'header', { dryRun: true });
  assert.ok(dry.create.every(i => !i.optional)); assert.equal((await p.tickets.get(h.id)).checklist, undefined);
  const r = await p.checklists.apply(h.id, 'header');
  assert.equal(r.created.length, dry.create.length);
  const child = await p.tickets.get(r.created[0].id);
  assert.equal(child.parentId, h.id); assert.deepEqual(child.origin, { checklist: 'header', item: r.created[0].item });
  assert.deepEqual(r.coverage.missing, []); assert.ok(r.coverage.undecided.includes('cart'));
  // re-applying never duplicates; --only adds an optional item
  assert.equal((await p.checklists.apply(h.id, 'header')).created.length, 0);
  assert.equal((await p.checklists.apply(h.id, 'header', { only: ['cart'] })).created.length, 1);
  await assert.rejects(p.checklists.skip(h.id, 'sticky', ' '), { code: 'VALIDATION' });
  const c = await p.checklists.skip(h.id, 'sticky', 'static header');
  assert.equal(c.items.find(i => i.id === 'sticky').state, 'skipped');
  assert.equal((await p.checklists.skip(h.id, 'sticky', null)).items.find(i => i.id === 'sticky').state, 'open');
  const footer = await p.checklists.apply(h.id, 'footer', { only: [] });
  assert.equal(footer.created.length, 0);
  const both = await p.checklists.coverage(h.id);
  assert.deepEqual(both.checklists.map(x => x.checklist.name), ['header', 'footer']);
  assert.ok((await p.tickets.get(h.id)).labels.includes('checklist:footer'));
  const multiContext = await p.context(h.id, { budget: 1e9 });
  assert.deepEqual(multiContext.checklist.checklists.map(x => x.name), ['header', 'footer']);
  assert.ok(multiContext.checklist.undecided.includes('header:sticky'));
  const footerItem = (await p.checklists.get('footer')).items[0];
  await p.checklists.answer(h.id, 'footer:' + footerItem.id, 'documented');
  assert.equal((await p.checklists.coverage(h.id)).checklists[1].items.find(i => i.id === footerItem.id).state, 'answered');
  const manual = await p.checklists.addItem(h.id, 'Check the responsive layout');
  assert.equal((await p.checklists.coverage(h.id)).customItems[0].id, manual.item.id);
  await p.checklists.updateItem(h.id, manual.item.id, true);
  assert.equal((await p.checklists.coverage(h.id)).customItems[0].done, true);
  await p.checklists.removeItem(h.id, manual.item.id);
  assert.equal((await p.checklists.coverage(h.id)).customItems.length, 0);
  await p.checklists.detach(h.id, 'footer');
  // an item can be answered on the ticket itself instead of becoming a ticket; attaching creates nothing
  const feat = await p.tickets.create({ title: 'Trade offers', kind: 'feature' });
  const attached = await p.checklists.apply(feat.id, 'feature', { only: [] });
  assert.equal(attached.created.length, 0); assert.equal(attached.coverage.missing.length, 3);
  await assert.rejects(p.checklists.answer(feat.id, 'states', ''), { code: 'VALIDATION' });
  const ans = await p.checklists.answer(feat.id, 'states', 'see description');
  assert.equal(ans.items.find(i => i.id === 'states').state, 'answered'); assert.ok(!ans.missing.includes('states'));
  assert.equal((await p.checklists.apply(feat.id, 'feature')).created.length, 2);
  assert.equal((await p.checklists.answer(feat.id, 'states', null)).items.find(i => i.id === 'states').state, 'open');
  const ctx = await p.context(h.id, { budget: 1e9 });
  assert.equal(ctx.checklist.name, 'header'); assert.ok(ctx.checklist.undecided.includes('sticky'));
  const check = await p.check();
  assert.ok(check.warnings.some(w => w.code === 'CHECKLIST_UNDECIDED'));
});

test('project checklists in .plan/checklists override built-ins and are validated', async t => {
  const p = await project(t);
  const r = await p.checklists.init('header');
  const file = path.join(p.root, r.file); const bp = JSON.parse(await fs.readFile(file, 'utf8'));
  bp.items.push({ id: 'language', title: 'Language switch in the header' }); await fs.writeFile(file, JSON.stringify(bp));
  assert.ok((await p.checklists.get('header')).items.some(i => i.id === 'language'));
  assert.equal((await p.checklists.list()).find(b => b.name === 'header').source, 'project');
  await assert.rejects(p.checklists.init('header'), { code: 'CONFLICT' });
  await fs.writeFile(path.join(p.dir, 'checklists', 'bad.json'), JSON.stringify({ name: 'bad', items: [{ id: 'X Y', title: 'x' }] }));
  await assert.rejects(p.checklists.list(), { code: 'VALIDATION' });
});

test('product checklist orders its items: the stack waits for the platform, the UI structure waits for stack and features', async t => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'plantool order ')); t.after(() => fs.rm(cwd, { recursive: true, force: true }));
  await initProject({ storage: 'files', cwd, name: 'Shop' }); const p = await openProject({ cwd });
  const root = await p.tickets.create({ title: 'Shop app' });
  const r = await p.checklists.apply(root.id, 'product');
  const byItem = new Map(r.created.map(c => [c.item, c.id]));
  const rels = await p.relations.list();
  const has = (from, to) => rels.some(x => x.type === 'blocks' && x.sourceId === byItem.get(from) && x.targetId === byItem.get(to));
  assert.ok(has('platform', 'stack')); assert.ok(has('stack', 'ui-structure')); assert.ok(has('core-features', 'ui-structure'));
  assert.ok(has('goal', 'platform'));
  assert.ok(!has('ui-structure', 'stack'));
});
