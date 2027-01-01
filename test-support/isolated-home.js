import { after } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Keep SDK calls and CLI subprocesses in the same disposable database.
const home = mkdtempSync(join(tmpdir(), 'plantool-test-home-'));
process.env.PLANTOOL_HOME = home;
after(() => rmSync(home, { recursive: true, force: true }));
