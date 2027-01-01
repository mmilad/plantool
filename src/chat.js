import path from 'node:path';
import { ValidationError, NotFoundError, ConflictError } from './index.js';

function positive(value, name) {
  if (!Number.isSafeInteger(value) || value < 1) throw new ValidationError(name + ' must be a positive integer');
  return value;
}

function text(value, name, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(value)) {
    throw new ValidationError(name + ' must contain 1 to ' + max + ' printable characters');
  }
  return value.trim();
}

function actor(value) {
  const name = text(value, 'Agent', 80);
  if (!/^[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/u.test(name)) throw new ValidationError('Use a single agent name with letters, digits, dots, underscores or hyphens');
  return name;
}

function relativeFile(value) {
  const file = path.posix.normalize(text(value, 'File', 512).replaceAll('\\', '/'));
  if (/^(?:\/|[a-z]:|\.\.(?:\/|$)|\.$)/i.test(file) || /[\t\n]/.test(file) || file.endsWith('/')) throw new ValidationError('Use a project-relative file path');
  return file;
}

export function sinceTime(value) {
  const input = text(value, 'Since', 40);
  const match = /^(\d+)([mhd])$/.exec(input);
  const ms = match ? Date.now() - Number(match[1]) * {m:60000, h:3600000, d:86400000}[match[2]] : Date.parse(input);
  if (!Number.isFinite(new Date(ms).getTime())) throw new ValidationError('Expected a time such as 30m, 2h, 1d or an ISO timestamp');
  return new Date(ms).toISOString();
}

function message(db, projectId, id) {
  const row = db.prepare('SELECT * FROM messages WHERE project_id=? AND id=?').get(projectId, positive(id, 'Message ID'));
  if (!row) throw new NotFoundError('Chat message not found: ' + id);
  return row;
}

export function chatApi(project) {
  const id = project.config.projectId;
  function use(fn) {
    if (!project.records) throw new ValidationError('Chat requires SQLite. Review plantool migrate --dry-run first.');
    return project.records.use(fn);
  }

  async function send({ author, body, replyTo, file, ticket, question = false }) {
    author = actor(author);
    body = text(typeof body === 'string' ? body.replaceAll('\r\n', '\n') : body, 'Message', 4000);
    if (typeof question !== 'boolean' || (question && replyTo !== undefined)) throw new ValidationError('Start a new thread for a question');
    const ticketId = ticket === undefined ? null : (await project.tickets.get(text(ticket, 'Ticket', 80))).id;
    const filename = file === undefined ? null : relativeFile(file);
    return use(store => store.transaction(() => {
      const db = store.db;
      const parent = replyTo === undefined ? null : message(db, id, replyTo);
      const threadId = parent?.threadId ?? parent?.id ?? null;
      const result = db.prepare(
        'INSERT INTO messages(project_id,author,body,createdAt,parentId,threadId,file,ticketId,question) VALUES(?,?,?,?,?,?,?,?,?)'
      ).run(id, author, body, new Date().toISOString(), parent?.id ?? null, threadId,
        filename ?? parent?.file ?? null, ticketId ?? parent?.ticketId ?? null, Number(question));
      const insert = db.prepare('INSERT OR IGNORE INTO mentions VALUES(?,?,?)');
      for (const match of body.matchAll(/(?:^|[^\p{L}\p{N}_.-])@([\p{L}\p{N}_][\p{L}\p{N}_.-]*)/gu)) {
        const name = match[1].replace(/\.+$/, '');
        if (name.length <= 80) insert.run(id, name, result.lastInsertRowid);
      }
      return { id: result.lastInsertRowid, threadId: threadId ?? result.lastInsertRowid };
    }));
  }

  async function read(options = {}) {
    const { before, after, thread, author, file, ticket, query, mention, unread, questions, full } = options;
    const limit = positive(options.limit ?? 10, 'Limit');
    if (limit > 100) throw new ValidationError('Limit cannot exceed 100');
    const forward = after !== undefined || unread !== undefined;
    if (forward && before !== undefined) throw new ValidationError('Cannot combine before with unread or after');
    const filters = ['m.project_id=?'], params = [id];
    function where(sql, ...values) { filters.push(sql); params.push(...values); }
    if (before !== undefined) where('m.id<?', positive(before, 'Before'));
    if (after !== undefined) where('m.id>?', positive(after, 'After'));
    if (options.since !== undefined) where('m.createdAt>=?', sinceTime(options.since));
    if (author !== undefined) where('m.author=?', actor(author));
    if (file !== undefined) where('m.file=?', relativeFile(file));
    if (ticket !== undefined) where('m.ticketId=?', (await project.tickets.get(text(ticket, 'Ticket', 80))).id);
    if (query !== undefined) where('instr(chat_lower(m.body),?)>0', text(query, 'Query', 512).toLowerCase());
    if (mention !== undefined) where("m.id IN (SELECT message_id FROM mentions WHERE project_id=? AND agent IN (?, 'all'))", id, actor(mention));
    if (questions) where('m.question=1 AND m.resolvedBy IS NULL');
    if (unread !== undefined) {
      const reader = actor(unread);
      where('m.author<>? AND m.id>coalesce((SELECT last_id FROM chat_cursors WHERE project_id=? AND agent=?),0)', reader, id, reader);
    }
    return use(({db}) => {
      if (thread !== undefined) {
        const selected = message(db, id, thread);
        const root = selected.threadId ?? selected.id;
        where('(m.id=? OR m.threadId=?)', root, root);
      }
      if (query !== undefined) db.function('chat_lower', value => value.toLowerCase());
      const rows = db.prepare(
        'SELECT m.id,m.author,m.body,m.createdAt,m.parentId,coalesce(m.threadId,m.id) AS threadId,m.file,m.ticketId,m.question,m.resolvedBy,' +
        ' (SELECT count(*) FROM messages r WHERE r.project_id=m.project_id AND r.threadId=m.id) AS replies' +
        ' FROM messages m WHERE ' + filters.join(' AND ') + ' ORDER BY m.id ' + (forward ? 'ASC' : 'DESC') + ' LIMIT ?'
      ).all(...params, limit + 1);
      const more = rows.length > limit;
      if (more) rows.pop();
      if (!forward) rows.reverse();
      const ticket = db.prepare('SELECT content FROM records WHERE project_id=? AND name=?');
      const keys = new Map();
      const items = rows.map(row => {
        if (row.ticketId && !keys.has(row.ticketId)) {
          const record = ticket.get(id, 'tickets/' + row.ticketId.slice(0, 2) + '/' + row.ticketId + '.json');
          keys.set(row.ticketId, record ? project.ticketKey(JSON.parse(record.content)) : null);
        }
        const preview = full ? row.body : Array.from(row.body).slice(0, 360).join('');
        const truncated = preview.length < row.body.length;
        return { ...row, ticketKey: keys.get(row.ticketId) ?? null, question: !!row.question, truncated, body: truncated ? preview + '…' : preview };
      });
      return { items, nextBefore: more && !forward ? items[0].id : null, nextAfter: more && forward ? items.at(-1).id : null };
    });
  }

  function acknowledge(agent, through) {
    return use(({db}) => {
      message(db, id, through);
      return { through: db.prepare(
        'INSERT INTO chat_cursors VALUES(?,?,?) ON CONFLICT(project_id,agent) DO UPDATE SET last_id=max(last_id,excluded.last_id) RETURNING last_id'
      ).get(id, actor(agent), through).last_id };
    });
  }

  function resolve(agent, question) {
    return use(({db}) => {
      const row = message(db, id, question);
      if (!row.question) throw new ValidationError('Expected a question ID');
      if (row.author !== actor(agent)) throw new ConflictError('Only the author can resolve this question');
      db.prepare('UPDATE messages SET resolvedBy=? WHERE project_id=? AND id=?').run(agent, id, question);
      return { id: question, resolvedBy: agent };
    });
  }

  return { send, read, acknowledge, resolve };
}
