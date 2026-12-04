import { z } from 'zod';

/** Every non-2xx JSON response: `{ error }`. */
export const ApiError = z.object({ error: z.string() });
export type ApiError = z.infer<typeof ApiError>;
