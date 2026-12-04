const BEGIN = '# >>> junto-helper managed >>>';
const END = '# <<< junto-helper managed <<<';

/** The managed ~/.ssh/config block (SPEC §7, G19): the alias points at the WORKSPACE node. */
export function sshBlock(alias: string, workspaceHost: string): string {
  return [
    BEGIN,
    `Host ${alias}`,
    `  HostName ${workspaceHost}`,
    '  User dev',
    '  StrictHostKeyChecking accept-new',
    '  ControlMaster auto',
    '  ControlPath ~/.junto/ssh/%C',
    '  ControlPersist 10m',
    END,
  ].join('\n');
}

/** Insert or replace the block. Everything outside the markers stays byte-for-byte the same. */
export function upsertBlock(text: string, block: string): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const b = block.split('\n').join(eol);
  const start = text.indexOf(BEGIN);
  const endAt = text.indexOf(END, start);
  if (start >= 0 && endAt >= 0) return text.slice(0, start) + b + text.slice(endAt + END.length);
  if (text === '') return b + eol;
  const sep = text.endsWith(eol) ? eol : eol + eol;
  return text + (text.endsWith(eol + eol) ? '' : sep) + b + eol;
}

/** Remove the block (and the blank line before it, if we added one). */
export function removeBlock(text: string): string {
  const start = text.indexOf(BEGIN);
  const endAt = text.indexOf(END, start);
  if (start < 0 || endAt < 0) return text;
  let before = text.slice(0, start);
  let after = text.slice(endAt + END.length);
  after = after.replace(/^\r?\n/, '');
  if (after === '') before = before.replace(/(\r?\n)\r?\n$/, '$1');
  return before + after;
}
