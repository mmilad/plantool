import '../test-support/isolated-home.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { attachWorkspace, initProject, openProject } from '../src/index.js';
import { createMcpHandler } from '../src/mcp.js';

const cli = fileURLToPath(new URL('../bin/plantool.js', import.meta.url));
async function fixture(t) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'plan-chat-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const main = path.join(temp, 'main'), worker = path.join(temp, 'worker'), other = path.join(temp, 'other');
  const config = await initProject({ cwd: main, key: 'DEMO' });
  await initProject({ cwd: other, key: 'DEMO' });
  await fs.mkdir(worker);
  return [await openProject({ cwd: main }), await attachWorkspace(config.projectId, { cwd: worker }), await openProject({ cwd: other })];
}

test('thread replies inherit ticket and file, isolate projects and leave comments alone', async t => {
  const [a, b, other] = await fixture(t);
  const tk = await a.tickets.create({ title: 'parser' });
  const q = await a.chat.send({ author: 'alpha', body: 'Who changed this? @beta.', question: true, file: 'src\\parser.ts', ticket: 'DEMO-1' });
  const answer = await b.chat.send({ author: 'beta', body: 'I fixed Größe handling.', replyTo: q.id });
  const reply = await a.chat.send({ author: 'alpha', body: 'Thanks @all', replyTo: answer.id });
  assert.equal(reply.threadId, q.id);
  const thread = (await b.chat.read({ thread: reply.id })).items;
  assert.equal((await a.chat.read({ since: '30m' })).items.length, 3);
  assert.deepEqual((await a.chat.read({ since: '2099-01-01T00:00:00Z' })).items, []);
  await assert.rejects(a.chat.read({ since: 'invalid' }), { code: 'VALIDATION' });
  assert.equal(thread[0].replies, 2);
  assert.equal(thread[2].parentId, answer.id);
  assert.ok(thread.every(m => m.ticketId === tk.id && m.file === 'src/parser.ts'));
  assert.deepEqual((await b.chat.read({ query: 'GRÖßE', ticket: 'DEMO-1', file: './src/parser.ts', author: 'beta' })).items, [thread[1]]);
  assert.deepEqual((await b.chat.read({ mention: 'beta' })).items, [thread[0], thread[2]]);
  assert.deepEqual((await b.chat.read({ mention: 'bet' })).items, [thread[2]]);
  assert.deepEqual((await b.chat.read({ questions: true })).items, [thread[0]]);
  assert.throws(() => b.chat.resolve('beta', q.id), { code: 'CONFLICT' });
  a.chat.resolve('alpha', q.id);
  assert.deepEqual((await b.chat.read({ questions: true })).items, []);
  assert.deepEqual(await a.comments.list(tk.id), []);
  assert.deepEqual((await other.chat.read()).items, []);
  await assert.rejects(other.chat.read({ thread: q.id }), { code: 'NOT_FOUND' });
  await assert.rejects(other.chat.send({ author: 'alpha', body: 'oops', replyTo: q.id }), { code: 'NOT_FOUND' });
  assert.throws(() => other.chat.acknowledge('alpha', q.id), { code: 'NOT_FOUND' });
  assert.deepEqual(await fs.readdir(a.root), []);
});

test('recent and unread pages cover all messages without skipping or regressing', async t => {
  const [a, b] = await fixture(t);
  const ids = [];
  for (let i=0; i<23; i++) ids.push((await a.chat.send({ author: 'a', body: 'x'.repeat(600) + i })).id);
  const page = await b.chat.read();
  assert.deepEqual(page.items.map(m => m.id), ids.slice(-10));
  assert.ok(page.items.every(m => m.truncated && m.body.length <= 361));
  const previous = await b.chat.read({ before: page.nextBefore, full: true });
  assert.deepEqual(previous.items.map(m => m.id), ids.slice(3,13));
  assert.ok(previous.items.every(m => !m.truncated && m.body.length > 600));
  const unseen = await b.chat.read({ unread: 'b' });
  assert.equal(unseen.nextAfter, ids[9]);
  assert.deepEqual(unseen.items.map(m => m.id), ids.slice(0,10));
  b.chat.acknowledge('b', unseen.nextAfter);
  assert.equal(b.chat.acknowledge('b', ids[0]).through, ids[9]);
  assert.equal((await a.chat.read({ unread: 'b' })).items[0].id, ids[10]);
  assert.equal((await a.chat.read({ unread: 'c' })).items[0].id, ids[0]);
  assert.deepEqual((await a.chat.read({ unread: 'a' })).items, []);
  for (const limit of [0, -1, 101, 2.5]) await assert.rejects(b.chat.read({ limit }), { code: 'VALIDATION' });
  for (const file of ['../oops','/absolute','C:\\private']) await assert.rejects(b.chat.send({ author: 'a', body: 'test', file }), { code: 'VALIDATION' });
  await assert.rejects(b.chat.send({ author: 'a', body: 'x'.repeat(4001) }), { code: 'VALIDATION' });
});

test('parallel CLI agents in one folder and another workspace share the same chat with MCP', async t => {
  const [a,b] = await fixture(t);
  const run = async (cwd, ...args) => JSON.parse((await promisify(execFile)(process.execPath, [cli,'chat',...args,'--format','json'],
    { cwd, env: { ...process.env, PLANTOOL_NO_REGISTER: '1' } })).stdout);
  const sent = await Promise.all(Array.from({ length: 6 }, (_,i) => run(i % 2 ? a.root : b.root,'send','@mcp parser '+i,'--agent','agent-'+i,'--file','parser.ts')));
  assert.equal(new Set(sent.map(m => m.id)).size, 6);
  const handle = createMcpHandler(a, { agent: 'mcp' });
  const call = async (name, args) => {
    const { result } = await handle({ id: 1, method: 'tools/call', params: { name: 'plantool_chat_' + name, arguments: args } });
    assert.ok(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  const page = await call('read', { mentions: true, unread: true });
  assert.equal(page.items.length, 6);
  await call('ack', { through: page.items.at(-1).id, agent: 'other' });
  assert.equal((await run(b.root, 'unread', '--agent', 'mcp')).items.length, 0);
  assert.equal((await run(b.root, 'unread', '--agent', 'other')).items.length, 6);
  const reply = await call('send', { body: 'I changed the parser', author: 'fake', replyTo: sent[0].id });
  assert.equal((await run(b.root, 'thread', String(reply.id))).items[1].author, 'mcp');
  assert.equal((await run(b.root, 'search', 'changed', '--file', 'parser.ts')).items.length, 1);
});
