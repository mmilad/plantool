import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { gitCommonDir } from './claims.js';
import { entryId } from './registry.js';

// Read only the local config. Never contact remotes or return their credentials.
async function origin(common) {
  const config = await fs.readFile(path.join(common, 'config'), 'utf8');
  let active = false;
  for (const line of config.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) active = /^\s*\[remote\s+"origin"\]/i.test(line);
    const match = active && /^\s*url\s*=\s*(.+)$/i.exec(line);
    if (match) return match[1].trim().replace(/^"(.*)"$/, '$1').replaceAll('\\\\', '\\');
  }
}

function remoteId(value) {
  const scp = /^(?:[^@/:]+@)?([^/:]+):(.+)$/.exec(value);
  const url = new URL(/^(https?|ssh|git):\/\//i.test(value) ? value :
    scp ? 'ssh://' + scp[1] + '/' + scp[2] : value);
  if (!['https:', 'http:', 'ssh:', 'git:'].includes(url.protocol)) return;
  let repo = url.pathname.replace(/\/+$/, '').replace(/\.git$/, '');
  if (!repo || repo === '/') return;
  if (url.hostname === 'github.com') repo = repo.toLowerCase();
  const host = url.protocol === 'ssh:' && url.port === '22' ? url.hostname : url.host;
  return createHash('sha256').update(host + repo).digest('hex').slice(0, 24);
}

async function repositoryId(start) {
  let common = start;
  const seen = new Set();
  while (!seen.has(common) && seen.size < 16) {
    seen.add(common);
    const value = await origin(common).catch(() => null);
    if (!value) return entryId(common);
    const local = /^file:/i.test(value) ? fileURLToPath(value) : value;
    if (/^[\\/]{2}/.test(local)) break;
    if (!path.isAbsolute(local) && !/^\.\.?[\\/]/.test(local)) return remoteId(local);
    const root = path.resolve(path.dirname(common), local);
    // Do not walk up from a missing clone into an unrelated parent repository.
    if (!await fs.stat(path.join(root, '.git')).catch(() => null)) break;
    const target = await gitCommonDir(root);
    if (!target) break;
    common = await fs.realpath(target);
  }
  return entryId(start);
}

export async function checkoutInfo(root) {
  try {
    const common = await gitCommonDir(root);
    if (!common) return {};
    const physical = await fs.realpath(common);
    const id = await repositoryId(physical).catch(() => null);
    return { repositoryId: id || entryId(physical), mainCheckout: path.resolve(root, '.git') === common };
  } catch {
    return {};
  }
}
