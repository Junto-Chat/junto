import { z } from 'zod';
import { monotonicFactory } from 'ulid';

/** A ULID: 26 Crockford base32 characters. Sorting by ID sorts by creation time. */
export const Ulid = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/, 'invalid ULID');
export type Ulid = z.infer<typeof Ulid>;

// Monotonic, so IDs created within the same millisecond still sort in creation order.
const nextUlid = monotonicFactory();

export function newId(now: number = Date.now()): Ulid {
  return nextUlid(now);
}
