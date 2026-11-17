// Runs Vitest from a cwd with an upper-case drive letter. On Windows a lower-case drive (`c:\...`,
// common in VS Code terminals) makes Vitest load its runner twice and every suite fails with
// "Cannot read properties of undefined (reading 'config')".
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upperDrive = (p) => (process.platform === 'win32' && /^[a-z]:/.test(p) ? p[0].toUpperCase() + p.slice(1) : p);
const cwd = upperDrive(process.cwd());
const bin = upperDrive(join(dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs'));
const res = spawnSync(process.execPath, [bin, ...process.argv.slice(2)], { cwd, stdio: 'inherit' });
process.exit(res.status ?? 1);
