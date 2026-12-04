import type { Message } from '@junto/shared';
import { describe, expect, it } from 'vitest';
import { shouldPing } from '../src/lib/sound';

const ME = 'me';
const msg = (m: Partial<Message>) => m as Message;

describe('shouldPing', () => {
  it("pings for other people's chat messages, not mine", () => {
    expect(shouldPing(msg({ kind: 'chat', authorUserId: 'other' }), ME)).toBe(true);
    expect(shouldPing(msg({ kind: 'chat', authorUserId: ME }), ME)).toBe(false);
  });
  it("pings for other people's AIs, not my own", () => {
    expect(shouldPing(msg({ kind: 'ai', aiOwnerId: 'other' }), ME)).toBe(true);
    expect(shouldPing(msg({ kind: 'ai', aiOwnerId: ME }), ME)).toBe(false);
  });
  it('stays silent for system messages', () => {
    expect(shouldPing(msg({ kind: 'system', authorUserId: null }), ME)).toBe(false);
  });
});
