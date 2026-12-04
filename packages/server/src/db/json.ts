import type { z } from 'zod';

/** Parse a JSON TEXT column with a schema. Corrupt or invalid data becomes null, never a crash. */
export function parseJsonColumn<T extends z.ZodType>(
  schema: T,
  text: string | null,
): z.infer<T> | null {
  if (text === null) return null;
  try {
    const result = schema.safeParse(JSON.parse(text));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
