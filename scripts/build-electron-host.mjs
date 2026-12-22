import { spawn } from 'node:child_process';
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(appRoot, 'dist-electron');
const production = process.argv.includes('--production');

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

// 1. Bundle Electron main entry (ESM).
// In dev, keep workspace packages external; in production, bundle @nimiplatform/kit
// while keeping native/electron/bruno-electron external so Bruno's runtime assets resolve normally.
const mainOutfile = path.join(outDir, 'main.js');
await build({
  entryPoints: [path.join(appRoot, 'src-electron', 'main.mjs')],
  outfile: mainOutfile,
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  minify: production,
  packages: production ? 'bundle' : 'external',
  external: [
    'electron',
    'original-fs',
    'sharp',
    'wlipsync',
    'three',
    'hls.js',
    'aliyun-rtc-sdk',
    'simplex-noise',
    '@nimiplatform/kit-protected-local-win32-x64',
    '@nimiplatform/kit-protected-local-darwin-arm64'
  ],
  banner: {
    js: "import { createRequire as __nimiCreateRequire } from 'node:module'; const require = __nimiCreateRequire(import.meta.url);"
  },
  define: {
    __NIMI_ELECTRON_PRODUCTION__: String(production)
  },
  logLevel: 'silent'
});

await writeFile(path.join(outDir, 'package.json'), '{"type":"module"}\n');

// Verify syntax of main bundle.
await new Promise((resolve, reject) => {
  const child = spawn(process.execPath, ['--check', mainOutfile], {
    stdio: 'inherit',
    windowsHide: true
  });
  child.once('error', reject);
  child.once('exit', (code, signal) => {
    if (code === 0) resolve();
    else reject(new Error(`Node syntax check failed for ${mainOutfile} (${signal || code})`));
  });
});

// 2. Bundle Electron preload (CJS) with zero external @nimiplatform/* imports.
const preloadOutfile = path.join(outDir, 'preload.cjs');
const preloadResult = await build({
  entryPoints: [path.join(appRoot, 'src-electron', 'preload.cjs')],
  outfile: preloadOutfile,
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  minify: production,
  external: ['electron'],
  metafile: true,
  logLevel: 'silent'
});

for (const output of Object.values(preloadResult.metafile?.outputs || {})) {
  for (const imp of output.imports || []) {
    if (imp.external && imp.path.startsWith('@nimiplatform/')) {
      throw new Error(`Electron preload bundle must not retain external Nimi import: ${imp.path}`);
    }
  }
}

// 3. Copy icons alongside dist-electron for dev & prod window icon lookup.
const pngIcon = path.join(appRoot, 'assets', 'icon.png');
const icoIcon = path.join(appRoot, 'packages', 'bruno-electron', 'resources', 'icons', 'win', 'icon.ico');
if (existsSync(pngIcon)) {
  await copyFile(pngIcon, path.join(outDir, 'app-icon.png'));
}
if (existsSync(icoIcon)) {
  await copyFile(icoIcon, path.join(outDir, 'app-icon.ico'));
}

console.log(`[bruno] Built Electron host (${production ? 'production' : 'development'}) -> ${outDir}`);
