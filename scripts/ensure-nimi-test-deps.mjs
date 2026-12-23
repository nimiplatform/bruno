import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const requiredPackageArtifacts = [
  path.join(rootDir, 'packages', 'bruno-filestore', 'dist', 'cjs', 'index.js'),
  path.join(rootDir, 'packages', 'bruno-requests', 'dist', 'cjs', 'index.js'),
  path.join(rootDir, 'packages', 'bruno-js', 'src', 'sandbox', 'bundle-browser-rollup.js'),
  path.join(rootDir, 'packages', 'bruno-app', 'src', 'utils', 'codemirror', 'generated', 'script-api-manifest.json')
];

if (requiredPackageArtifacts.some((artifactPath) => !existsSync(artifactPath))) {
  execFileSync(process.execPath, [path.join(rootDir, 'scripts', 'build-packages.mjs')], {
    cwd: rootDir,
    stdio: 'inherit'
  });
}
