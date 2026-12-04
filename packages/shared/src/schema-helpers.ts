import { z } from 'zod';
import { utf8Bytes } from './limits';

/** A string whose UTF-8 encoding is at most `max` bytes. */
export const boundedString = (max: number) =>
  z.string().refine((s) => utf8Bytes(s) <= max, { message: `must be at most ${max} bytes` });

/** Milliseconds since the Unix epoch. */
export const Timestamp = z.number().int().nonnegative();
