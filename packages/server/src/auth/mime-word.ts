/**
 * Decode RFC 2047 "encoded words" such as `=?utf-8?q?St=C3=A9f?=`. Tailscale may encode
 * non-ASCII display names this way in `Tailscale-User-Name`. Anything that isn't a
 * well-formed encoded word is returned unchanged.
 */
// A run of encoded words separated only by whitespace (RFC 2047 §6.2: that whitespace is dropped).
const RUN = /=\?[^?\s]+\?[QqBb]\?[^?\s]*\?=(?:\s+=\?[^?\s]+\?[QqBb]\?[^?\s]*\?=)*/g;
const WORD = /=\?([^?\s]+)\?([QqBb])\?([^?\s]*)\?=/g;

export function decodeMimeWord(input: string): string {
  if (!input.includes('=?')) return input;
  return input.replace(RUN, (run) => decodeRun(run) ?? run);
}

/** Decode one run. Adjacent words in the same charset share a byte buffer, so a
 *  multi-byte character split across two words still decodes. */
function decodeRun(run: string): string | null {
  let out = '';
  let charset: string | null = null;
  let bytes: number[] = [];
  const flush = (): boolean => {
    if (charset === null) return true;
    const text = decode(charset, bytes);
    if (text === null) return false;
    out += text;
    bytes = [];
    return true;
  };
  for (const [, cs, enc, text] of run.matchAll(WORD)) {
    const lower = cs!.toLowerCase();
    if (charset !== null && lower !== charset && !flush()) return null;
    charset = lower;
    const chunk = enc!.toUpperCase() === 'B' ? base64Bytes(text!) : qBytes(text!);
    if (!chunk) return null;
    bytes.push(...chunk);
  }
  return flush() ? out : null;
}

function decode(charset: string, bytes: number[]): string | null {
  try {
    return new TextDecoder(charset, { fatal: true }).decode(Uint8Array.from(bytes));
  } catch {
    return null;
  }
}

function qBytes(text: string): number[] | null {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '_') out.push(0x20);
    else if (c === '=') {
      const hex = text.slice(i + 1, i + 3);
      if (!/^[0-9A-Fa-f]{2}$/.test(hex)) return null;
      out.push(parseInt(hex, 16));
      i += 2;
    } else out.push(c.charCodeAt(0) & 0xff);
  }
  return out;
}

function base64Bytes(text: string): number[] | null {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return null;
  return [...Buffer.from(text, 'base64')];
}
