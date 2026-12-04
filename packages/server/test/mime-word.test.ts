import { describe, expect, it } from 'vitest';
import { decodeMimeWord } from '../src/auth/mime-word';

describe('decodeMimeWord', () => {
  it.each([
    ['John', 'John'],
    ['=?utf-8?q?St=C3=A9f?=', 'Stéf'],
    ['=?UTF-8?Q?St=C3=A9f_Dupont?=', 'Stéf Dupont'],
    ['=?utf-8?b?U3TDqWY=?=', 'Stéf'],
    ['=?iso-8859-1?q?St=E9f?=', 'Stéf'],
    ['=?utf-8?q?St=C3?= =?utf-8?q?=A9f?=', 'Stéf'], // split across words
    ['Hi =?utf-8?q?St=C3=A9f?= there', 'Hi Stéf there'],
  ])('%s → %s', (input, expected) => {
    expect(decodeMimeWord(input)).toBe(expected);
  });

  it.each([
    '=?nope-charset?q?abc?=',
    '=?utf-8?q?bad=ZZ?=',
    '=?utf-8?b?!!!?=',
    '=?utf-8?q?=FF=FE?=', // not valid UTF-8
    '=?utf-8?x?abc?=',
  ])('leaves malformed input alone: %s', (input) => {
    expect(decodeMimeWord(input)).toBe(input);
  });
});
