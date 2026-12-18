import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, ipcMain, Menu, protocol, session, webContents } from 'electron';
import { configureNimiElectronAppHostProfile } from '@nimiplatform/kit/shell/electron/host-profile';

// Must execute before any session, window, or app.whenReady() call.
try {
  configureNimiElectronAppHostProfile(app);
} catch (error) {
  process.stderr.write(
    `[bruno-nimi-host-profile] ${error instanceof Error ? error.message : String(error)}\n`
  );
  app.exit(78);
  throw error;
}

const {
  createNimiElectronAppChromeHost,
  NIMI_ELECTRON_APP_ASSET_PROTOCOL_REGISTRATION,
  registerNimiElectronAppBridge
} = await import('@nimiplatform/kit/shell/electron/main');

const APP_ID = 'io.github.nimiplatform.bruno';
const NATIVE_BUNDLE_IDENTIFIER = 'ai.nimi.apps.io.github.nimiplatform.bruno';
const IS_PRODUCTION_BUNDLE = typeof __NIMI_ELECTRON_PRODUCTION__ !== 'undefined' && __NIMI_ELECTRON_PRODUCTION__;

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(currentDir, '..');
const preloadPath = path.join(currentDir, 'preload.cjs');

const developmentRendererUrl = readDevelopmentRendererUrl();
const productionIndexPath = path.join(appRoot, 'web', 'index.html');
const productionRendererUrl = pathToFileURL(productionIndexPath).href;
const rendererUrl = developmentRendererUrl || productionRendererUrl;

const iconCandidates = [
  path.join(currentDir, process.platform === 'win32' ? 'app-icon.ico' : 'app-icon.png'),
  path.join(appRoot, 'packages', 'bruno-electron', 'src', 'about', '256x256.png'),
  path.join(appRoot, 'assets', 'icon.png')
];
const windowIcon = iconCandidates.find((candidate) => existsSync(candidate));

app.setName('Bruno');
if (process.platform === 'win32') {
  app.setAppUserModelId(
    IS_PRODUCTION_BUNDLE ? NATIVE_BUNDLE_IDENTIFIER : `ai.nimi.dev.apps.${APP_ID}`
  );
}

// Register both Nimi asset media scheme and Bruno's sandboxed app preview scheme
// in a single combined call before app.ready.
protocol.registerSchemesAsPrivileged([
  NIMI_ELECTRON_APP_ASSET_PROTOCOL_REGISTRATION,
  {
    scheme: 'bruno-app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true
    }
  }
]);

const allowedRendererUrls = [rendererUrl];
const chromeHost = createNimiElectronAppChromeHost({
  metadata: { name: 'Bruno', version: app.getVersion() },
  allowedRendererUrls,
  app,
  appCommands: [
    { id: 'app.nimi-account', menu: 'file', labels: { en: 'Nimi account', zh: 'Nimi 账号' } }
  ],
  menu: {
    buildFromTemplate: (template) => Menu.buildFromTemplate(template),
    setApplicationMenu: (menu) => Menu.setApplicationMenu(menu)
  }
});

const requireFromHere = createRequire(import.meta.url);
const brunoMainEntry = IS_PRODUCTION_BUNDLE
  ? path.join(appRoot, 'packages', 'bruno-electron', 'src', 'index.js')
  : path.join(appRoot, 'packages', 'bruno-electron', 'src', 'index.js');

const { startBrunoHost } = requireFromHere(brunoMainEntry);

startBrunoHost({
  nimiSupervised: true,
  isDevelopmentRenderer: Boolean(developmentRendererUrl),
  rendererUrl,
  preloadPath,
  windowIcon,
  chromeHost,
  registerNimiBridge: ({ onSessionInvalidated }) =>
    registerNimiElectronAppBridge({
      chromeHost,
      appId: APP_ID,
      allowedRendererUrls,
      assetMediaPlatform: {
        protocol,
        webRequest: session.defaultSession.webRequest,
        webContents
      },
      ipcMain,
      onSessionInvalidated
    })
});

function readDevelopmentRendererUrl() {
  const flag = '--nimi-dev-renderer-url';
  const prefix = '--nimi-dev-renderer-url=';
  const hasDevelopmentRendererArgument = process.argv.some(
    (value) => value === flag || value.startsWith(prefix)
  );
  if (IS_PRODUCTION_BUNDLE && hasDevelopmentRendererArgument) {
    throw new Error('The production Electron bundle rejects --nimi-dev-renderer-url.');
  }
  if (process.argv.includes(flag)) {
    throw new Error('Nimi development renderer URL is missing.');
  }
  const values = process.argv.filter((value) => value.startsWith(prefix));
  if (values.length === 0) return '';
  if (values.length !== 1) {
    throw new Error('Nimi development renderer URL must be singular.');
  }
  const selected = values[0];
  if (!selected) throw new Error('Nimi development renderer URL is missing.');
  const raw = selected.slice(prefix.length);
  const parsed = new URL(raw);
  if (
    parsed.protocol !== 'http:'
    || !['127.0.0.1', 'localhost', '[::1]', '::1'].includes(parsed.hostname.toLowerCase())
    || !parsed.port
    || parsed.username
    || parsed.password
    || (parsed.pathname !== '/' && parsed.pathname !== '')
    || parsed.search
    || parsed.hash
  ) {
    throw new Error('Nimi development renderer URL must be exact loopback.');
  }
  return parsed.origin;
}
