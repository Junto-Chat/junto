// Build the single-file `junto` binaries with bun (ADR 0016) and their checksums.
//   node scripts/build-binaries.mjs [--targets linux-x64,darwin-arm64]
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const pkgDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(pkgDir, 'dist', 'bin');
const ALL = ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64'];
const i = process.argv.indexOf('--targets');
const targets = i > 0 ? process.argv[i + 1].split(',') : ALL;
const bun = join(pkgDir, 'node_modules', '.bin', 'bun');

execFileSync(process.execPath, [join(pkgDir, 'scripts', 'embed-assets.mjs')], { stdio: 'inherit' });
mkdirSync(out, { recursive: true });
const sums = [];
for (const t of targets) {
  if (!ALL.includes(t)) throw new Error(`unknown target ${t}`);
  const file = join(out, `junto-${t}`);
  console.log(`building junto-${t}`);
  execFileSync(
    bun,
    [
      'build',
      join(pkgDir, 'src', 'cli.ts'),
      '--compile',
      '--minify',
      `--target=bun-${t}`,
      '--outfile',
      file,
    ],
    { stdio: 'inherit', cwd: pkgDir },
  );
  if (t.startsWith('darwin')) {
    // macOS kills unsigned arm64 binaries: ad-hoc sign when a signer is available (G27).
    const signer = ['rcodesign', 'codesign'].find(
      (c) => spawnSync('sh', ['-c', `command -v ${c}`]).status === 0,
    );
    if (signer === 'rcodesign') execFileSync('rcodesign', ['sign', file], { stdio: 'inherit' });
    else if (signer === 'codesign')
      execFileSync('codesign', ['--force', '--sign', '-', file], { stdio: 'inherit' });
    else console.warn(`warning: junto-${t} is NOT signed (install rcodesign or build on a Mac)`);
  }
  sums.push(`${createHash('sha256').update(readFileSync(file)).digest('hex')}  junto-${t}`);
}
writeFileSync(join(out, 'checksums.txt'), sums.join('\n') + '\n');
console.log(`wrote ${out}/checksums.txt`);
