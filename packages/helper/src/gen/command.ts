import { OpenRouterKind } from '@junto/shared';
import { genLine } from '../providers/generator';
import { generate } from './openrouter';

/**
 * `junto gen openrouter --kind <k> --model <id> --out <dir>` (used internally): a generator AI's turn
 * (ADR 0050). The prompt comes on stdin; the key from OPENROUTER_API_KEY, which the helper sets for this
 * run from keys.json. Prints one JSON line per step.
 */
export async function genCommand(o: { kind: string; model: string; out: string }): Promise<number> {
  const print = (l: string) => process.stdout.write(`${l}\n`);
  let prompt = '';
  for await (const chunk of process.stdin) prompt += String(chunk);
  prompt = prompt.trim();
  const kind = OpenRouterKind.safeParse(o.kind);
  if (!kind.success) {
    print(genLine({ type: 'error', error: `Unknown kind: ${o.kind}` }));
    return 1;
  }
  if (!prompt) {
    print(
      genLine({
        type: 'done',
        files: [],
        text: 'Nothing to hand off: this AI makes a file from each message and keeps no conversation.',
      }),
    );
    return 0;
  }
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) {
    print(
      genLine({ type: 'error', error: 'No OpenRouter API key: run `junto key set openrouter`.' }),
    );
    return 1;
  }
  print(genLine({ type: 'status', text: `asking ${o.model}` }));
  try {
    const r = await generate(kind.data, { model: o.model, prompt, outDir: o.out, key });
    print(
      genLine({
        type: 'done',
        files: r.files,
        ...(r.text ? { text: r.text } : {}),
        ...(r.costUsd !== undefined ? { costUsd: r.costUsd } : {}),
      }),
    );
    return 0;
  } catch (e) {
    // Never echo the key: errors come from OpenRouter's JSON or our own messages.
    print(genLine({ type: 'error', error: (e as Error).message.slice(0, 1000) }));
    return 1;
  }
}
