import { KeyProvider } from '@junto/shared';
import { KEY_LABELS, keysFile, loadKeys, maskKey, saveKey } from './keys';

/** Read a secret: from a pipe as is, or from the terminal without echoing it. */
async function readSecret(prompt: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    let text = '';
    for await (const chunk of stdin) text += String(chunk);
    return text.trim();
  }
  process.stderr.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding('utf8');
  return new Promise((resolve, reject) => {
    let value = '';
    const done = (fn: () => void) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off('data', onData);
      process.stderr.write('\n');
      fn();
    };
    const onData = (s: string) => {
      for (const ch of s) {
        if (ch === '\r' || ch === '\n') return done(() => resolve(value.trim()));
        if (ch === '\u0003') return done(() => reject(new Error('cancelled')));
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

const names = KeyProvider.options.join('|');

/** `junto key set|list|rm` (ADR 0050): API keys stay on this laptop, never on the server. */
export async function keyCommand(action: 'set' | 'rm' | 'list', name?: string): Promise<number> {
  if (action === 'list') {
    const keys = loadKeys();
    for (const k of KeyProvider.options) {
      const v = keys[k];
      process.stdout.write(`${KEY_LABELS[k].padEnd(16)} ${k.padEnd(11)} ${v ? maskKey(v) : '-'}\n`);
    }
    process.stdout.write(`\nStored in ${keysFile()} (only you can read it).\n`);
    return 0;
  }
  const k = KeyProvider.safeParse(name);
  if (!k.success) {
    process.stderr.write(`Which key? junto key ${action} <${names}>\n`);
    return 1;
  }
  if (action === 'rm') {
    await saveKey(k.data, null);
    process.stdout.write(`Removed your ${KEY_LABELS[k.data]} key.\n`);
    return 0;
  }
  let value: string;
  try {
    value = await readSecret(`${KEY_LABELS[k.data]} API key (not shown): `);
  } catch {
    return 130;
  }
  if (!value || /\s/.test(value)) {
    process.stderr.write("That doesn't look like an API key: nothing saved.\n");
    return 1;
  }
  await saveKey(k.data, value);
  process.stdout.write(
    `Saved your ${KEY_LABELS[k.data]} key (${maskKey(value)}). It stays on this laptop.\n` +
      'In Settings → AIs, set an AI to "API key" to use it.\n',
  );
  return 0;
}
