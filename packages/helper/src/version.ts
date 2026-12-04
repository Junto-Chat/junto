// The helper must stay free of native modules: it compiles to a single binary with bun (M7).
// Importing package.json as JSON lets both tsx and bun inline the version.
import pkg from '../package.json' with { type: 'json' };

export const VERSION: string = pkg.version;
