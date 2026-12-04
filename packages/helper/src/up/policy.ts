import { TAILNET_POLICY } from '../generated/assets';

export const HOST_LOGIN_PLACEHOLDER = '__HOST_LOGIN__';

/** The tailnet policy (docker/tailnet-policy.hujson) with the host in group:junto (ADR 0022). */
export function tailnetPolicy(hostLogin: string, source = TAILNET_POLICY): string {
  // A tailnet login is an email-like name; anything that could break out of the JSON string is refused.
  if (!/^[^\s"\\,[\]{}]+$/.test(hostLogin))
    throw new Error(`unexpected tailnet login: ${hostLogin}`);
  if (!source.includes(HOST_LOGIN_PLACEHOLDER)) throw new Error('policy has no host placeholder');
  return source.replaceAll(HOST_LOGIN_PLACEHOLDER, hostLogin);
}

/** What `junto up` prints above the policy. */
export const POLICY_INSTRUCTIONS = [
  '\nOne-time tailnet setup (admin console → Access controls). It lets the people in group:junto reach the',
  'Room, and gives the workspace container NO access to anything.',
  '  • Fresh tailnet (still the default policy): replace the whole file with the policy below.',
  '  • Already have your own rules: add each "Junto" block to the END of the matching section, skip the',
  '    "fresh tailnet only" blocks, and DELETE the default allow-all rule ("src": ["*"]) if it is still there.',
  'Later, each teammate you invite must be added to group:junto.\n',
].join('\n');
