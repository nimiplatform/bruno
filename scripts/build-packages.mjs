import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pnpmCmd = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';

const steps = [
  ['--dir', 'packages/bruno-graphql-docs', 'run', 'build'],
  ['--dir', 'packages/bruno-query', 'run', 'build'],
  ['--dir', 'packages/bruno-common', 'run', 'build'],
  ['--dir', 'packages/bruno-converters', 'run', 'build'],
  ['--dir', 'packages/bruno-requests', 'run', 'build'],
  ['--dir', 'packages/bruno-schema-types', 'run', 'build'],
  ['--dir', 'packages/bruno-filestore', 'run', 'build'],
  ['--dir', 'packages/bruno-io', 'run', 'build'],
  ['--dir', 'packages/bruno-sqlite', 'run', 'build'],
  ['--dir', 'packages/bruno-js', 'run', 'sandbox:bundle-libraries'],
  [
    '--dir',
    'packages/bruno-js',
    'run',
    'generate:script-api',
    '--',
    '--manifest-only',
    '--manifest-out',
    'packages/bruno-app/src/utils/codemirror/generated/script-api-manifest.json'
  ]
];

for (const args of steps) {
  console.log(`[bruno] pnpm ${args.join(' ')}`);
  execFileSync(pnpmCmd, args, {
    cwd: rootDir,
    stdio: 'inherit',
    shell: process.platform === 'win32'
  });
}
