import { ValidationError } from './index.js';

export async function chatCommand(project, args, parse) {
  const { opts, positional } = parse(args);
  const action = positional.shift() ?? 'read';
  const chat = project.chat;
  const agent = opts.agent ?? process.env.PLANTOOL_AGENT;
  const json = opts.format === 'json';
  const report = result => console.log(json ? JSON.stringify(result) : result.through
    ? 'Read through #' + result.through
    : result.resolvedBy ? 'Resolved #' + result.id : 'Sent #' + result.id + ' in thread #' + result.threadId);

  if (['send', 'ask', 'reply'].includes(action)) {
    const replyTo = action === 'reply' ? Number(positional.shift()) : undefined;
    return report(await chat.send({ author: agent, body: positional.join(' '), question: action === 'ask',
      replyTo, file: opts.file, ticket: opts.ticket }));
  }
  if (action === 'ack') return report(chat.acknowledge(agent, Number(positional[0])));
  if (action === 'resolve') return report(chat.resolve(agent, Number(positional[0])));
  if (!['read','search','thread','mentions','unread','questions'].includes(action)) throw new ValidationError('Unknown chat command: ' + action);
  if (['mentions','unread'].includes(action) && !agent) throw new ValidationError('Set --agent NAME or PLANTOOL_AGENT');
  const number = value => value === undefined ? undefined : Number(value);
  const page = await chat.read({
    query: action === 'search' && positional.length ? positional.join(' ') : undefined,
    thread: action === 'thread' ? Number(positional[0]) : undefined,
    mention: action === 'mentions' ? agent : undefined,
    unread: action === 'unread' ? agent : undefined,
    author: action === 'search' ? opts.agent : opts.from,
    questions: action === 'questions', file: opts.file, ticket: opts.ticket,
    before: number(opts.before), after: number(opts.after), since: opts.since, limit: number(opts.limit), full: opts.full
  });
  if (json) return console.log(JSON.stringify(page));
  if (!page.items.length) console.log('No matching messages.');
  for (const m of page.items) {
    const labels = [m.parentId && 'reply to #' + m.parentId, m.file, m.ticketKey ?? m.ticketId,
      m.question && (m.resolvedBy ? 'resolved' : 'question'), m.replies && m.replies + ' replies'].filter(Boolean);
    console.log('#' + m.id + ' ' + m.createdAt + ' ' + m.author + (labels.length ? ' [' + labels.join(' · ') + ']' : ''));
    console.log('  ' + m.body.split('\n').join('\n  '));
  }
  if (page.nextBefore) console.log('Older: --before ' + page.nextBefore);
  if (page.nextAfter) console.log('Newer: --after ' + page.nextAfter);
  if (action === 'unread' && page.items.length) console.log('Acknowledge with plantool chat ack ' + page.items.at(-1).id + ' --agent ' + agent);
}
