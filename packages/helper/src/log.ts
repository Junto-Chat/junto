import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';
import { juntoHome } from './config';

const MAX_BYTES = 5 * 1024 * 1024;
const KEEP = 3;
const SECRETISH =
  /\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-ant-[A-Za-z0-9_-]{20,})\b/g;

/** ~/.junto/logs/helper.log, rotated at 5 MB keeping 3 files, secrets scrubbed (PLAN step 7.8). */
export function helperLog(file = path.join(juntoHome(), 'logs', 'helper.log')) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  return (line: string) => {
    try {
      if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) > MAX_BYTES) {
        for (let i = KEEP - 1; i >= 1; i--) {
          try {
            renameSync(`${file}.${i}`, `${file}.${i + 1}`);
          } catch {
            // missing: fine
          }
        }
        renameSync(file, `${file}.1`);
      }
      appendFileSync(
        file,
        `${new Date().toISOString()} ${line.replace(SECRETISH, '[redacted]')}\n`,
      );
    } catch {
      // logging must never break the helper
    }
  };
}
