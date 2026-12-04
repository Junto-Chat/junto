// Production entry. Never import anything from ./dev/ here.
import { missingRoomEnv } from '@junto/shared';
import { buildApp } from './app';
import { loadConfig } from './config';

// Required room env must have reached the container (ADR 0021): no host means no Invite and no settings.
const missing = missingRoomEnv(process.env);
if (missing.length > 0) {
  console.error(
    `junto-app: missing ${missing.join(', ')}. Run \`junto up\` and choose [u]pdate, or set them in ~/.junto/.env.`,
  );
  process.exit(1);
}

const config = loadConfig();
const app = await buildApp(config, { defaultTable: true });
if (!config.githubClientId)
  app.log.warn(
    'No GitHub OAuth App client ID: Connect GitHub is off (set JUNTO_GITHUB_CLIENT_ID).',
  );

try {
  await app.listen({ host: config.host, port: config.port });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
