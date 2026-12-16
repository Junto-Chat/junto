import { describe, expect, it, vi } from 'vitest';
import pkg from '../package.json' with { type: 'json' };
import * as commands from '../src/commands';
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

  it('git pr passes a body that starts with a dash through as text (ADR 0055)', async () => {
    const broker = vi.spyOn(commands, 'broker').mockResolvedValue(0);
    const body = '- one\n- two --verbose';
    await buildProgram().parseAsync(['node', 'junto', 'git', 'pr', 'sid/x', 'Add x', body]);
    expect(broker).toHaveBeenCalledWith({ op: 'pr', branch: 'sid/x', title: 'Add x', body });
    broker.mockRestore();
  });
});
