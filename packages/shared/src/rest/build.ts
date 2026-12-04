import { z } from 'zod';

/** GET /api/build: which web app build the server is serving ("dev" without one). */
export const BuildInfo = z.object({ id: z.string().min(1).max(64) });
export type BuildInfo = z.infer<typeof BuildInfo>;
