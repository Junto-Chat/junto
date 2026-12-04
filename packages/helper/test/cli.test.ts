import { describe, expect, it } from 'vitest';
import pkg from '../package.json' with { type: 'json' };
import { buildProgram } from '../src/program';

describe('junto CLI', () => {
  it('--version prints the package version', async () => {
    let out = '';
    const program = buildProgram()
      .exitOverride()
      .configureOutput({ writeOut: (s) => (out += s) });
    await expect(program.parseAsync(['node', 'junto', '--version'])).rejects.toMatchObject({
      code: 'commander.version',
    });
    expect(out.trim()).toBe(pkg.version);
  });
});
