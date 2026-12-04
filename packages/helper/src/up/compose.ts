import { COMPOSE_YAML } from '../generated/assets';

/**
 * The host's ~/.junto/compose.yaml: the repo's compose file with `build:` (and `pull_policy: build`) replaced by versioned
 * images (built by `junto up`). Every hardening line stays exactly as reviewed.
 */
export function hostCompose(version: string, source = COMPOSE_YAML): string {
  const out = source
    .split('\n')
    .filter((l) => !/^\s+(build|pull_policy):\s/.test(l))
    .join('\n')
    .replace(/image: junto\/app:dev/g, `image: junto/app:${version}`)
    .replace(/image: junto\/workspace:dev/g, `image: junto/workspace:${version}`);
  if (out.includes(':dev\n') || /^\s+(build|pull_policy):/m.test(out))
    throw new Error('compose transform failed');
  return out;
}
