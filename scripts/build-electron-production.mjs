import { spawn } from 'node:child_process';
import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile
} from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packager } from '@electron/packager';
import { build } from 'esbuild';

const APP_EXECUTABLE_NAME = 'bruno';
const APP_PRODUCT_NAME = 'Bruno';
const APP_BUNDLE_ID = 'ai.nimi.apps.io.github.nimiplatform.bruno';

function resolveWindowsResourceVersion(appVersion) {
  const semverPattern = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?(?:\+[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/u;
  if (typeof appVersion !== 'string' || !semverPattern.test(appVersion)) {
    throw new Error(`Windows production packaging requires an exact semantic App version: ${String(appVersion)}`);
  }
  const coreComponents = appVersion.split(/[+-]/u, 1)[0].split('.');
  if (coreComponents.some((component) => BigInt(component) > 65535n)) {
    throw new Error(`Windows production packaging requires App version core components in the 0..65535 range: ${appVersion}`);
  }
  return `${coreComponents.join('.')}.0`;
}

const targetArg = process.argv.find((arg) => arg.startsWith('--target='))?.slice('--target='.length);
const MACOS_BUILD = process.platform === 'darwin' && process.arch === 'arm64';
const WIN_BUILD = process.platform === 'win32' && process.arch === 'x64';
const HOST_TARGET = MACOS_BUILD ? 'macos-aarch64' : WIN_BUILD ? 'windows-x86_64' : null;

if (!HOST_TARGET || (targetArg && targetArg !== HOST_TARGET)) {
  throw new Error(
    `Electron production packaging for ${targetArg || 'Bruno'} requires a matching windows-x86_64 or macos-aarch64 build host.`
  );
}

const NATIVE_PLATFORM = MACOS_BUILD ? 'darwin' : 'win32';
const NATIVE_ARCH = MACOS_BUILD ? 'arm64' : 'x64';
const NATIVE_BINDING_PACKAGE = MACOS_BUILD
  ? '@nimiplatform/kit-protected-local-darwin-arm64'
  : '@nimiplatform/kit-protected-local-win32-x64';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outputRoot = path.join(appRoot, 'dist-electron-package');
const requireFromApp = createRequire(path.join(appRoot, 'package.json'));

const appPackage = JSON.parse(await readFile(path.join(appRoot, 'package.json'), 'utf8'));
const APP_VERSION = appPackage.version;
const RESOURCE_VERSION = MACOS_BUILD ? APP_VERSION : resolveWindowsResourceVersion(APP_VERSION);

const electronPackage = JSON.parse(await readFile(requireFromApp.resolve('electron/package.json'), 'utf8'));
const kitEntry = requireFromApp.resolve('@nimiplatform/kit/shell/electron/main');
const kitRoot = await findPackageRoot(kitEntry, '@nimiplatform/kit');
const requireFromKit = createRequire(path.join(kitRoot, 'package.json'));
const nativeEntry = requireFromKit.resolve(NATIVE_BINDING_PACKAGE);
const nativePackageRoot = await findPackageRoot(nativeEntry, NATIVE_BINDING_PACKAGE);

// Ensure workspace packages are built and build a fresh renderer output
// so production packages never ship a stale renderer bundle.
const pnpmCmd = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const requiredPackageArtifacts = [
  path.join(appRoot, 'packages', 'bruno-filestore', 'dist', 'cjs', 'index.js'),
  path.join(appRoot, 'packages', 'bruno-requests', 'dist', 'cjs', 'index.js'),
  path.join(appRoot, 'packages', 'bruno-js', 'src', 'sandbox', 'bundle-browser-rollup.js'),
  path.join(appRoot, 'packages', 'bruno-app', 'src', 'utils', 'codemirror', 'generated', 'script-api-manifest.json')
];
if (requiredPackageArtifacts.some((artifactPath) => !existsSync(artifactPath))) {
  await runCommand(pnpmCmd, ['run', 'build:packages'], appRoot);
}

const rendererDistDir = path.join(appRoot, 'packages', 'bruno-app', 'dist');
const reuseWeb = process.argv.includes('--reuse-web') && existsSync(path.join(rendererDistDir, 'index.html'));
if (!reuseWeb) {
  await rm(rendererDistDir, { recursive: true, force: true });
  await runCommand(pnpmCmd, ['run', 'build:web'], appRoot);
}

await rm(outputRoot, { recursive: true, force: true });
const stagingParent = path.join(appRoot, '.nimi', 'local', 'build');
await mkdir(stagingParent, { recursive: true });
const stagingRoot = await realpath(await mkdtemp(path.join(stagingParent, 'electron-')));
const productionSourceRoot = path.join(stagingRoot, 'app');
const packagerTempRoot = path.join(stagingRoot, 'packager');
let packageCompleted = false;

try {
  // 1. Build production dist-electron/main.js & preload.cjs
  await runCommand(process.execPath, [path.join(appRoot, 'scripts', 'build-electron-host.mjs'), '--production'], appRoot);

  const mainBundlePath = path.join(appRoot, 'dist-electron', 'main.js');
  const preloadBundlePath = path.join(appRoot, 'dist-electron', 'preload.cjs');
  await realpath(mainBundlePath);
  await realpath(preloadBundlePath);

  // 2. Stage clean app root
  await mkdir(path.join(productionSourceRoot, 'dist-electron'), { recursive: true });
  const productionManifest = {
    name: appPackage.name,
    version: APP_VERSION,
    type: 'module',
    main: 'dist-electron/main.js',
    license: appPackage.license || 'MIT',
    author: appPackage.author || 'Anoop M D and Bruno contributors'
  };
  await writeFile(
    path.join(productionSourceRoot, 'package.json'),
    `${JSON.stringify(productionManifest, null, 2)}\n`
  );

  // Copy dist-electron bundles & icons
  for (const name of ['main.js', 'preload.cjs', 'package.json', 'app-icon.png', 'app-icon.ico']) {
    const src = path.join(appRoot, 'dist-electron', name);
    if (existsSync(src)) {
      await copyFile(src, path.join(productionSourceRoot, 'dist-electron', name));
    }
  }

  // Copy built renderer web bundle (without sourcemaps)
  await cp(rendererDistDir, path.join(productionSourceRoot, 'web'), {
    recursive: true,
    filter: (srcPath) => !srcPath.endsWith('.map')
  });

  // Copy packages/bruno-electron runtime source
  const brunoElectronSrc = path.join(appRoot, 'packages', 'bruno-electron');
  const brunoElectronDest = path.join(productionSourceRoot, 'packages', 'bruno-electron');
  await mkdir(brunoElectronDest, { recursive: true });
  await copyFile(path.join(brunoElectronSrc, 'package.json'), path.join(brunoElectronDest, 'package.json'));
  await cp(path.join(brunoElectronSrc, 'src'), path.join(brunoElectronDest, 'src'), {
    recursive: true,
    filter: (srcPath) => !/\.(?:spec|test)\.[cm]?[jt]sx?$/i.test(srcPath)
  });

  // Copy runtime dependencies of packages/bruno-electron cleanly via dependency graph walk
  const brunoElectronPkg = JSON.parse(await readFile(path.join(brunoElectronSrc, 'package.json'), 'utf8'));
  const rootDepsToWalk = Object.keys(brunoElectronPkg.dependencies || {}).filter(
    (dep) => !dep.startsWith('@nimiplatform/')
  );
  await stageRuntimeDependencies({
    rootPackages: rootDepsToWalk,
    searchStart: brunoElectronSrc,
    destNodeModules: path.join(productionSourceRoot, 'node_modules')
  });

  // Stage platform-matched @nimiplatform/kit-protected-local-*
  const installedNativePackage = path.join(productionSourceRoot, 'node_modules', ...NATIVE_BINDING_PACKAGE.split('/'));
  const nativeDestination = MACOS_BUILD
    ? path.join(stagingRoot, 'nimi-native', 'protected-local')
    : installedNativePackage;
  await mkdir(path.dirname(nativeDestination), { recursive: true });
  await cp(nativePackageRoot, nativeDestination, { recursive: true, dereference: true, force: false });

  // Stage sample-collection.json into extraResource data/ directory
  const extraDataDir = path.join(stagingRoot, 'data');
  await mkdir(extraDataDir, { recursive: true });
  await copyFile(
    path.join(brunoElectronSrc, 'resources', 'data', 'sample-collection.json'),
    path.join(extraDataDir, 'sample-collection.json')
  );

  await mkdir(packagerTempRoot, { recursive: true });

  const iconPath = MACOS_BUILD
    ? path.join(brunoElectronSrc, 'resources', 'icons', 'mac', 'icon.icns')
    : path.join(brunoElectronSrc, 'resources', 'icons', 'win', 'icon.ico');

  const packagePaths = await packager({
    dir: productionSourceRoot,
    icon: iconPath,
    platform: NATIVE_PLATFORM,
    arch: NATIVE_ARCH,
    appBundleId: APP_BUNDLE_ID,
    name: APP_EXECUTABLE_NAME,
    executableName: APP_EXECUTABLE_NAME,
    appVersion: RESOURCE_VERSION,
    buildVersion: RESOURCE_VERSION,
    electronVersion: electronPackage.version,
    out: outputRoot,
    tmpdir: packagerTempRoot,
    overwrite: false,
    asar: {
      unpack: '{*.{node,dylib,dll,exe},**/node_modules/@vscode/ripgrep-universal/bin/**,**/node_modules/@lydell/node-pty*/**}'
    },
    extraResource: [
      extraDataDir,
      ...(MACOS_BUILD ? [path.join(stagingRoot, 'nimi-native')] : [])
    ],
    prune: false,
    quiet: true,
    derefSymlinks: true,
    ...(MACOS_BUILD
      ? {
          osxSign: {
            identity: '-',
            identityValidation: false,
            preAutoEntitlements: false,
            preEmbedProvisioningProfile: false,
            strictVerify: true,
            continueOnError: false,
            optionsForFile: () => ({ entitlements: [], hardenedRuntime: false, timestamp: 'none' })
          }
        }
      : {}),
    beforeAsar: [async ({ buildPath }) => {
      const packagedManifestPath = path.join(buildPath, 'package.json');
      const packagedManifest = JSON.parse(await readFile(packagedManifestPath, 'utf8'));
      packagedManifest.version = APP_VERSION;
      await writeFile(packagedManifestPath, `${JSON.stringify(packagedManifest, null, 2)}\n`);
    }],
    win32metadata: {
      CompanyName: 'Bruno',
      ProductName: APP_PRODUCT_NAME,
      FileDescription: APP_PRODUCT_NAME,
      InternalName: APP_EXECUTABLE_NAME,
      OriginalFilename: `${APP_EXECUTABLE_NAME}.exe`,
      'requested-execution-level': 'asInvoker'
    }
  });

  if (!Array.isArray(packagePaths) || packagePaths.length !== 1) {
    throw new Error('Electron packager returned an ambiguous production package.');
  }
  const expectedPackageRoot = path.join(outputRoot, `${APP_EXECUTABLE_NAME}-${NATIVE_PLATFORM}-${NATIVE_ARCH}`);
  if (path.resolve(packagePaths[0]).toLowerCase() !== path.resolve(expectedPackageRoot).toLowerCase()) {
    throw new Error('Electron packager returned an unexpected production package path.');
  }

  await realpath(MACOS_BUILD
    ? path.join(expectedPackageRoot, `${APP_EXECUTABLE_NAME}.app`, 'Contents', 'MacOS', APP_EXECUTABLE_NAME)
    : path.join(expectedPackageRoot, `${APP_EXECUTABLE_NAME}.exe`));

  const resourcesRoot = MACOS_BUILD
    ? path.join(expectedPackageRoot, `${APP_EXECUTABLE_NAME}.app`, 'Contents', 'Resources')
    : path.join(expectedPackageRoot, 'resources');
  await assertCleanAppBundle(resourcesRoot);

  packageCompleted = true;
  process.stdout.write(`[bruno] Electron production package: ${expectedPackageRoot}\n`);
} finally {
  const cleanupTasks = [rm(stagingRoot, { recursive: true, force: true })];
  if (!packageCompleted) cleanupTasks.push(rm(outputRoot, { recursive: true, force: true }));
  await Promise.all(cleanupTasks);
}

async function runCommand(cmd, args, cwd) {
  await new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      stdio: 'inherit',
      shell: process.platform === 'win32' && cmd.endsWith('.cmd'),
      windowsHide: true
    });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`Command failed (${signal || code}): ${cmd} ${args.join(' ')}`));
    });
  });
}

async function resolveInstalledPackageDir(packageName, fromRoot) {
  const parts = packageName.split('/');
  let current = fromRoot;
  for (;;) {
    const candidates = [path.join(current, 'node_modules', ...parts)];
    if (path.basename(current) === 'node_modules') {
      candidates.unshift(path.join(current, ...parts));
    }
    for (const candidate of candidates) {
      try {
        return await realpath(candidate);
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  try {
    return await realpath(path.join(appRoot, 'node_modules', ...parts));
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

function isWrongPlatformPackage(pkgName) {
  const lower = pkgName.toLowerCase();
  if (MACOS_BUILD) {
    return /win32|linux|android|freebsd|openbsd|sunos|x64|ia32/.test(lower) && !/darwin-arm64/.test(lower);
  }
  // Windows x64 host
  if (/darwin|linux|android|freebsd|openbsd|sunos|musl|arm64|arm-|ia32/.test(lower)) {
    return true;
  }
  return false;
}

function shouldIncludeFile(srcPath) {
  const normalized = srcPath.replace(/\\/g, '/');
  if (normalized.endsWith('.map')) return false;
  if (/\/(?:__tests__|tests|test|docs|examples|\.github)\//i.test(normalized)) return false;
  if (/\.(?:spec|test)\.[cm]?[jt]sx?$/i.test(normalized)) return false;
  if (MACOS_BUILD) {
    if (/\.(?:dll|exe)$/i.test(normalized)) return false;
    if (/\/(?:win32|linux)[^/]*\//i.test(normalized)) return false;
  } else {
    if (/\.dylib$/i.test(normalized)) return false;
    if (/(?:darwin|linux)[^/]*\.node$/i.test(normalized)) return false;
    if (/\/prebuilds\/(?:darwin|linux|win32-arm64|win32-ia32)[^/]*\//i.test(normalized)) return false;
    if (/\/ripgrep-universal\/bin\/(?:darwin|linux|win32-arm64)/i.test(normalized)) return false;
  }
  return true;
}

async function stageRuntimeDependencies({ rootPackages, searchStart, destNodeModules }) {
  const staged = new Set();
  const queue = [];

  for (const name of rootPackages) {
    const dir = await resolveInstalledPackageDir(name, searchStart);
    if (dir) queue.push([name, dir]);
  }

  while (queue.length > 0) {
    const [pkgName, pkgRoot] = queue.shift();
    if (staged.has(pkgName)) continue;
    if (pkgName === 'typescript' || pkgName === 'electron' || pkgName.startsWith('@img/sharp-')) continue;
    if (isWrongPlatformPackage(pkgName)) continue;

    staged.add(pkgName);
    const destDir = path.join(destNodeModules, ...pkgName.split('/'));
    await mkdir(path.dirname(destDir), { recursive: true });

    await cp(pkgRoot, destDir, {
      recursive: true,
      dereference: true,
      force: true,
      filter: (src) => {
        const rel = path.relative(pkgRoot, src).replace(/\\/g, '/');
        if (!rel) return true;
        if (rel === 'node_modules' || rel.startsWith('node_modules/')) return false;
        return shouldIncludeFile(src);
      }
    });

    let manifest;
    try {
      manifest = JSON.parse(await readFile(path.join(pkgRoot, 'package.json'), 'utf8'));
    } catch {
      continue;
    }

    const nextDeps = new Set([
      ...Object.keys(manifest.dependencies || {}),
      ...Object.keys(manifest.optionalDependencies || {})
    ]);

    for (const depName of nextDeps) {
      if (staged.has(depName)) continue;
      if (isWrongPlatformPackage(depName)) continue;
      const depRoot = await resolveInstalledPackageDir(depName, pkgRoot);
      if (depRoot) {
        queue.push([depName, depRoot]);
      }
    }
  }
}

async function findPackageRoot(entry, expectedName) {
  let current = path.dirname(await realpath(entry));
  for (;;) {
    const manifestPath = path.join(current, 'package.json');
    try {
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      if (manifest.name === expectedName) return current;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    const parent = path.dirname(current);
    if (parent === current) throw new Error(`Unable to locate installed package ${expectedName}.`);
    current = parent;
  }
}

async function listAsarPaths(asarPath) {
  const handle = await open(asarPath, 'r');
  try {
    const headerPrefix = Buffer.alloc(16);
    const prefixRead = await handle.read(headerPrefix, 0, 16, 0);
    if (prefixRead.bytesRead !== 16) throw new Error('Invalid app.asar header.');
    const jsonLength = headerPrefix.readUInt32LE(12);
    if (jsonLength === 0 || jsonLength > 64 * 1024 * 1024) throw new Error('Invalid app.asar header length.');
    const jsonBuffer = Buffer.alloc(jsonLength);
    const jsonRead = await handle.read(jsonBuffer, 0, jsonLength, 16);
    if (jsonRead.bytesRead !== jsonLength) throw new Error('Truncated app.asar header.');
    const root = JSON.parse(jsonBuffer.toString('utf8'));
    const entries = [];
    const walk = (node, prefix) => {
      for (const [name, child] of Object.entries(node?.files || {})) {
        const next = prefix ? `${prefix}/${name}` : name;
        if (child && typeof child === 'object' && child.files) walk(child, next);
        else entries.push(next);
      }
    };
    walk(root, '');
    return entries;
  } finally {
    await handle.close();
  }
}

async function listTreePaths(rootDir, prefix = '') {
  let items;
  try {
    items = await readdir(rootDir, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
  const paths = [];
  for (const item of items) {
    const rel = prefix ? `${prefix}/${item.name}` : item.name;
    if (item.isDirectory()) paths.push(...(await listTreePaths(path.join(rootDir, item.name), rel)));
    else paths.push(rel);
  }
  return paths;
}

async function assertCleanAppBundle(resourcesRoot) {
  const asarPaths = await listAsarPaths(path.join(resourcesRoot, 'app.asar'));
  const unpackedPaths = await listTreePaths(path.join(resourcesRoot, 'app.asar.unpacked'));
  const allPaths = [...asarPaths, ...unpackedPaths];
  const forbiddenPatterns = [
    /(?:^|\/)@electron-internal(?:\/|$)/,
    /(?:^|\/)node_modules\/typescript(?:\/|$)/,
    /(?:^|\/)@img\/sharp-/,
    ...(MACOS_BUILD
      ? [/\.dll$/i, /(?:^|\/)kit-protected-local-win32-x64(?:\/|$)/, /win32-x64.*\.node$/i, /linux-.*\.node$/i]
      : [/\.dylib$/i, /(?:^|\/)kit-protected-local-darwin-arm64(?:\/|$)/, /darwin-arm64.*\.node$/i, /linux-.*\.node$/i])
  ];
  for (const entryPath of allPaths) {
    for (const pattern of forbiddenPatterns) {
      if (pattern.test(entryPath)) {
        throw new Error(`Unexpected contaminated payload entry in Electron bundle: ${entryPath}`);
      }
    }
  }
}
