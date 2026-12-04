import { z } from 'zod';
import { Ulid } from '../ids';
import { Timestamp } from '../schema-helpers';

/**
 * Every WebSocket event is `{type, tableId?, payload, ts}` (SPEC §8.2).
 * Unknown fields are stripped (Zod's default), never passed through.
 */
export const event = <T extends string, P extends z.ZodType>(type: T, payload: P) =>
  z.object({
    type: z.literal(type),
    tableId: Ulid.optional(),
    payload,
    ts: Timestamp,
  });

/** Build a well-formed event value. Callers still validate with the matching schema. */
export function makeEvent<T extends string, P>(
  type: T,
  payload: P,
  tableId?: string,
): { type: T; payload: P; ts: number; tableId?: string } {
  return tableId === undefined
    ? { type, payload, ts: Date.now() }
    : { type, tableId, payload, ts: Date.now() };
}
