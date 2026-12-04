import { describe, expect, it } from 'vitest';
import { useDrafts } from '../src/stores/drafts';

describe('message drafts', () => {
  it('keeps unsent text per table and forgets it once blank', () => {
    const { save } = useDrafts.getState();
    save('t1', { text: 'half a thought', picks: [] });
    save('t2', { text: '   ', picks: [] });
    expect(useDrafts.getState().drafts).toEqual({ t1: { text: 'half a thought', picks: [] } });
    save('t1', { text: '', picks: [] });
    expect(useDrafts.getState().drafts).toEqual({});
  });
});
