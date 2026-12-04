const TOKEN = /\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g;
// Credentials embedded in URLs: https://user:secret@host
const URL_CREDS = /(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi;

/** Remove anything token-shaped. Applied to every git stderr and to log output. */
export function scrubSecrets(text: string): string {
  return text.replace(TOKEN, '[redacted]').replace(URL_CREDS, '$1[redacted]@');
}
