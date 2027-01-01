import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const manifest = () => JSON.parse(readFileSync('package.json', 'utf8'));
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const npm = (...args) => execFileSync(process.execPath, [process.env.npm_execpath, ...args], { stdio: 'inherit' });

function release() {
  const [mode = 'current', flag, ...extra] = process.argv.slice(2);
  if (!['current', 'patch', 'minor', 'major'].includes(mode) ||
      (flag !== undefined && flag !== '--publish') || extra.length ||
      !process.env.npm_config_user_agent?.startsWith('npm/')) {
    throw new Error('Usage: npm run release -- [current|patch|minor|major] [--publish]');
  }
  const publish = flag === '--publish';
  const { name, version } = manifest();
  const assertReady = () => {
    if (git('branch', '--show-current') !== 'main' || git('status', '--porcelain')) {
      throw new Error('Publishing requires a clean main branch.');
    }
  };
  if (publish) assertReady();
  console.log(name, version, mode, publish ? 'publish' : 'preview only');
  npm('run', 'check');
  npm('pack', '--dry-run');
  if (!publish) return;

  npm('whoami');
  assertReady();
  if (mode !== 'current') npm('version', mode);
  const tag = 'v' + manifest().version;
  assertReady();
  console.log('Publishing', tag, '— if publishing fails, retry with current after checking npm.');
  npm('publish', '--access', 'public');
  console.log('Published', tag, '— push separately with git push origin main --follow-tags');
}

try {
  release();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
