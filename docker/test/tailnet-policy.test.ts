// The tailnet policy's security properties (SPEC F1, §9, ADR 0022), checked on docker/tailnet-policy.hujson as
// `junto up` prints it. These are what must survive any rewording of the file.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HOST_LOGIN_PLACEHOLDER, tailnetPolicy } from '../../packages/helper/src/up/policy';

type Rule = { src: string[]; dst: string[]; ip?: string[]; action?: string; users?: string[] };
type Policy = {
  groups: Record<string, string[]>;
  tagOwners: Record<string, string[]>;
  grants: Rule[];
  ssh: Rule[];
};

const SOURCE = readFileSync(join(import.meta.dirname, '..', 'tailnet-policy.hujson'), 'utf8');

/** HuJSON → JSON: drops // and /* *\/ comments outside strings, then trailing commas. */
function parseHujson(text: string): unknown {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"') {
      const end = /^"(?:[^"\\]|\\.)*"/.exec(text.slice(i))![0];
      out += end;
      i += end.length - 1;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2) + 1;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

const policy = parseHujson(tailnetPolicy('sam@example.com', SOURCE)) as Policy;
const JUNTO_TAGS = ['tag:junto-app', 'tag:junto-ws'];
const touchesJunto = (r: Rule) => r.dst.some((d) => JUNTO_TAGS.includes(d));

describe('tailnet policy', () => {
  it('is valid HuJSON with the host in group:junto', () => {
    expect(policy.groups['group:junto']).toEqual(['sam@example.com']);
    expect(tailnetPolicy('sam@example.com', SOURCE)).not.toContain(HOST_LOGIN_PLACEHOLDER);
  });

  it('defines both tags, owned by admins', () => {
    for (const t of JUNTO_TAGS) expect(policy.tagOwners[t]).toEqual(['autogroup:admin']);
  });

  it('gives the workspace no access to anything', () => {
    for (const r of [...policy.grants, ...policy.ssh]) {
      expect(r.src).not.toContain('tag:junto-ws');
      expect(r.src).not.toContain('*');
    }
  });

  it('lets only group:junto reach the room containers', () => {
    const rules = [...policy.grants, ...policy.ssh].filter(touchesJunto);
    expect(rules.length).toBe(2);
    for (const r of rules) expect(r.src).toEqual(['group:junto']);
  });

  it('allows workspace SSH as dev only, without an interactive check', () => {
    const ssh = policy.ssh.filter(touchesJunto);
    expect(ssh).toEqual([
      { action: 'accept', src: ['group:junto'], dst: ['tag:junto-ws'], users: ['dev'] },
    ]);
  });

  it('refuses a login that could break out of the JSON string', () => {
    expect(() => tailnetPolicy('a"], "x": ["b', SOURCE)).toThrow();
    expect(() => tailnetPolicy('', SOURCE)).toThrow();
  });
});
