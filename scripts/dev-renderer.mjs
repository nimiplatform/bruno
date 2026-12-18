import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const brunoAppDir = path.join(rootDir, 'packages', 'bruno-app');

process.chdir(brunoAppDir);
process.env.BRUNO_DEV_HOST = process.env.BRUNO_DEV_HOST || '127.0.0.1';
process.env.BRUNO_DEV_PORT = process.env.BRUNO_DEV_PORT || '4424';

const requireFromApp = createRequire(path.join(brunoAppDir, 'package.json'));
const { createRsbuild, loadConfig } = requireFromApp('@rsbuild/core');

const { content } = await loadConfig({
  cwd: brunoAppDir,
  path: path.join(brunoAppDir, 'rsbuild.config.mjs')
});

const rsbuild = await createRsbuild({
  cwd: brunoAppDir,
  rsbuildConfig: {
    ...content,
    server: {
      ...(content?.server || {}),
      host: process.env.BRUNO_DEV_HOST,
      port: Number(process.env.BRUNO_DEV_PORT),
      strictPort: true,
      open: false
    }
  }
});

const { server } = await rsbuild.startDevServer();

const shutdown = async () => {
  try {
    await server.close();
  } finally {
    process.exit(0);
  }
};

process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());
