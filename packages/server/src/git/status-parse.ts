import type { GitFile } from '@junto/shared';

export type ParsedStatus = {
  oid: string | null;
  head: string | null;
  detached: boolean;
  files: GitFile[];
};

/**
 * Parse `git status --porcelain=v2 -z --branch --untracked-files=all`. Records are NUL
 * separated; a rename (`2 …`) is followed by one more NUL field with the original path.
 */
export function parseStatusV2(out: string): ParsedStatus {
  const fields = out.split('\0');
  const res: ParsedStatus = { oid: null, head: null, detached: false, files: [] };
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i]!;
    if (!f) continue;
    if (f.startsWith('# ')) {
      const [, key, ...rest] = f.split(' ');
      const value = rest.join(' ');
      if (key === 'branch.oid') res.oid = value === '(initial)' ? null : value;
      if (key === 'branch.head') {
        res.detached = value === '(detached)';
        res.head = res.detached ? null : value;
      }
      continue;
    }
    const type = f[0];
    if (type === '1') {
      // 1 XY sub mH mI mW hH hI path
      const parts = f.split(' ');
      const xy = parts[1]!;
      res.files.push({
        path: parts.slice(8).join(' '),
        index: xy[0]!,
        worktree: xy[1]!,
        kind: 'changed',
      });
    } else if (type === '2') {
      // 2 XY sub mH mI mW hH hI Xscore path \0 origPath
      const parts = f.split(' ');
      const xy = parts[1]!;
      const origPath = fields[++i] ?? '';
      res.files.push({
        path: parts.slice(9).join(' '),
        origPath,
        index: xy[0]!,
        worktree: xy[1]!,
        kind: 'renamed',
      });
    } else if (type === 'u') {
      // u XY sub m1 m2 m3 mW h1 h2 h3 path
      const parts = f.split(' ');
      const xy = parts[1]!;
      res.files.push({
        path: parts.slice(10).join(' '),
        index: xy[0]!,
        worktree: xy[1]!,
        kind: 'unmerged',
      });
    } else if (type === '?') {
      res.files.push({ path: f.slice(2), index: '?', worktree: '?', kind: 'untracked' });
    }
  }
  return res;
}

/** Parse `git diff-tree -r --root --no-commit-id --name-status -z <sha>`. */
export function parseNameStatusZ(
  out: string,
): { status: string; path: string; origPath?: string }[] {
  const fields = out.split('\0').filter((f, i, a) => f !== '' || i < a.length - 1);
  const files: { status: string; path: string; origPath?: string }[] = [];
  for (let i = 0; i < fields.length; i++) {
    const status = fields[i]!;
    if (!status) continue;
    if (status[0] === 'R' || status[0] === 'C') {
      const origPath = fields[++i]!;
      const path = fields[++i]!;
      files.push({ status: status[0], path, origPath });
    } else {
      files.push({ status, path: fields[++i]! });
    }
  }
  return files;
}
