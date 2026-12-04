// Dev entry (`pnpm dev`). Fake identity lives here, never in src/main.ts.
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildApp } from '../app';
import { loadConfig } from '../config';
import { fakeIdentitySource, readDevDefaultLogin, registerDevRoutes } from './fake-identity';

// ADR 0006: never in production. The container check can be waived explicitly (ADR 0006 addendum),
// only to run the e2e suite inside the dev workspace container, never in the app image.
const inContainer = existsSync('/.dockerenv') && process.env.JUNTO_DEV_ALLOW_CONTAINER !== '1';
if (process.env.NODE_ENV === 'production' || inContainer) {
  console.error('main.dev.ts refuses to run in production or inside a container.');
  process.exit(1);
}

const pkgDir = resolve(import.meta.dirname, '../..');
const envFile = resolve(pkgDir, '.env.dev');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const env = {
  JUNTO_DATA_DIR: '../../.dev/data',
  JUNTO_WORKSPACE_DIR: '../../.dev/workspace',
  JUNTO_HOST_LOGIN: 'john@example.com',
  JUNTO_PUBLIC_DIR: '../web/dist-none', // Vite serves the UI in dev
  JUNTO_ASKPASS: resolve(pkgDir, '../../docker/app/askpass.sh'),
  JUNTO_INSTALL_SCRIPT: resolve(pkgDir, '../../install.sh'),
  JUNTO_DOWNLOADS_DIR: resolve(pkgDir, '../helper/dist/bin'),
  JUNTO_LOG_LEVEL: 'debug',
  ...process.env,
};
const config = loadConfig({
  ...env,
  JUNTO_DATA_DIR: resolve(pkgDir, env.JUNTO_DATA_DIR),
  JUNTO_WORKSPACE_DIR: resolve(pkgDir, env.JUNTO_WORKSPACE_DIR),
  JUNTO_PUBLIC_DIR: resolve(pkgDir, env.JUNTO_PUBLIC_DIR),
});
mkdirSync(config.workspaceDir, { recursive: true });

const app = await buildApp(config, {
  identitySource: fakeIdentitySource(readDevDefaultLogin(process.env)),
  originPolicy: { scheme: 'http', requireTsNet: false },
});
registerDevRoutes(app);

try {
  await app.listen({ host: config.host, port: config.port });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
