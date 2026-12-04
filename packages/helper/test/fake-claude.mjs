#!/usr/bin/env node
// A stand-in for `claude` in tests and UI work: prints a fixture line by line, records its argv
// and stdin. Env: FAKE_CLAUDE_FIXTURE, FAKE_CLAUDE_RECORD (dir), FAKE_CLAUDE_DELAY_MS,
// FAKE_CLAUDE_EXIT, FAKE_CLAUDE_STDERR, FAKE_CLAUDE_HANG=1.
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('2.1.330 (Claude Code)');
  process.exit(0);
}
if (args[0] === 'auth') {
  console.log(JSON.stringify({ loggedIn: true }));
  process.exit(0);
}
let stdin = '';
for await (const c of process.stdin) stdin += c;
const rec = process.env.FAKE_CLAUDE_RECORD;
if (rec)
  appendFileSync(
    join(rec, 'calls.jsonl'),
    JSON.stringify({ args, stdin, cwd: process.cwd(), runId: process.env.JUNTO_RUN_ID ?? null }) +
      '\n',
  );
if (process.env.FAKE_CLAUDE_STDERR) process.stderr.write(process.env.FAKE_CLAUDE_STDERR);
const delay = Number(process.env.FAKE_CLAUDE_DELAY_MS ?? 5);
const lines = readFileSync(process.env.FAKE_CLAUDE_FIXTURE, 'utf8').split('\n').filter(Boolean);
for (const l of lines) {
  process.stdout.write(l + '\n');
  await new Promise((r) => setTimeout(r, delay));
}
if (process.env.FAKE_CLAUDE_HANG === '1')
  setInterval(() => {}, 1000); // keep running until killed
else process.exit(Number(process.env.FAKE_CLAUDE_EXIT ?? 0));
