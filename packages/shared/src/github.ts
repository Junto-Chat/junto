/**
 * v1 clones from GitHub only (SPEC §14.11), over https. Returns the normalised URL
 * (`https://github.com/<owner>/<repo>.git`, never with credentials) or null.
 */
const GITHUB =
  /^https:\/\/github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9_.-]{1,100}?)(?:\.git)?\/?$/;

export function parseGitHubUrl(url: string): { owner: string; repo: string; url: string } | null {
  const m = GITHUB.exec(url.trim());
  if (!m) return null;
  const [, owner, repo] = m as unknown as [string, string, string];
  if (repo === '.' || repo === '..' || repo.startsWith('-')) return null;
  return { owner, repo, url: `https://github.com/${owner}/${repo}.git` };
}
