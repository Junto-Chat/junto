import { describe, expect, it } from 'vitest';
import { createGeneratorParser, genLine, generatorLaunch } from '../src/providers/generator';
import {
  createOpenRouterParser,
  deepseekProvider,
  ollamaBaseUrl,
  ollamaProvider,
  openrouterProvider,
  parseOllamaList,
} from '../src/providers/via-opencode';
import type { TurnOptions } from '../src/providers/types';

const o: TurnOptions = {
  sessionId: 's',
  resume: false,
  systemPrompt: 'SYS',
  alias: 'junto-ws',
  hookCommand: ['/usr/bin/junto'],
  cwd: '/tmp/scratch',
  prompt: 'TURN',
};

describe('DeepSeek, OpenRouter and Ollama through opencode (ADR 0050)', () => {
  it('runs opencode with the model under its provider prefix', () => {
    expect(deepseekProvider.commandId).toBe('opencode');
    const d = deepseekProvider.launch(o);
    expect(d.args.slice(d.args.indexOf('--model'), d.args.indexOf('--model') + 2)).toEqual([
      '--model',
      'deepseek/deepseek-chat',
    ]);
    const r = openrouterProvider.launch({
      ...o,
      model: 'openrouter/qwen/qwen3-coder',
      effort: 'high',
    });
    expect(r.args).toContain('openrouter/qwen/qwen3-coder');
    expect(r.args).not.toContain('--variant');
    expect(r.files?.['.opencode/plugin/junto-guard.js']).toContain('pretooluse');
  });

  it('declares Ollama as an OpenAI-compatible provider with the chosen model', () => {
    const l = ollamaProvider.launch({ ...o, model: 'qwen3:8b' });
    expect(l.args).toContain('ollama/qwen3:8b');
    const config = JSON.parse(l.files!['opencode.json']!) as {
      provider: { ollama: { options: { baseURL: string }; models: Record<string, unknown> } };
      agent: { junto: { permission: { '*': string } } };
    };
    expect(config.provider.ollama.models['qwen3:8b']).toBeDefined();
    expect(config.agent.junto.permission['*']).toBe('deny');
    expect(ollamaBaseUrl({})).toBe('http://127.0.0.1:11434');
    expect(ollamaBaseUrl({ OLLAMA_HOST: '0.0.0.0:9999/' })).toBe('http://0.0.0.0:9999');
  });

  it('reads `ollama list`', () => {
    const out =
      'NAME            ID      SIZE   MODIFIED\nqwen3:8b  abc  5 GB  2 days ago\nllama3.3:latest def 40 GB 1 week ago\n';
    expect(parseOllamaList(out)).toEqual(['qwen3:8b', 'llama3.3:latest']);
  });
});

describe('generator AIs (ADR 0050)', () => {
  it('runs this helper with the request on stdin, not the whole turn', () => {
    const l = generatorLaunch(
      { ...o, hookCommand: ['node', 'cli.js'], request: 'a red panda' },
      'image',
      'x/img',
    );
    expect(l.command).toBe('node');
    expect(l.args).toEqual([
      'cli.js',
      'gen',
      'openrouter',
      '--kind',
      'image',
      '--model',
      'x/img',
      '--out',
      '/tmp/scratch/generated',
    ]);
    expect(l.stdin).toBe('a red panda');
    expect(generatorLaunch(o, 'image', 'x/img').stdin).toBe('');
  });

  it('turns its lines into a reply naming the files', () => {
    const p = createGeneratorParser();
    expect(p.line(genLine({ type: 'status', text: 'asking' }))).toEqual([]);
    const ev = p.line(genLine({ type: 'done', files: ['/x/generated/cat-1.png'], costUsd: 0.04 }));
    expect(ev[1]).toEqual({ type: 'text', text: 'Made `cat-1.png`.' });
    expect(ev[2]).toMatchObject({ type: 'result', isError: false, costUsd: 0.04 });
    expect(p.end()).toEqual([]);
  });

  it('reports errors and a silent exit', () => {
    const p = createGeneratorParser();
    expect(p.line(genLine({ type: 'error', error: 'HTTP 402' }))[0]).toMatchObject({
      isError: true,
      result: 'HTTP 402',
    });
    expect(createGeneratorParser().end()[0]).toMatchObject({ isError: true });
  });

  it("OpenRouter's parser follows whichever output the run prints", () => {
    const gen = createOpenRouterParser();
    gen.line(genLine({ type: 'done', files: [] }));
    expect(gen.end()).toEqual([]);
    const oc = createOpenRouterParser();
    oc.line(JSON.stringify({ type: 'text', sessionID: 'ses_1', part: { text: 'hi' } }));
    expect(oc.end()[0]).toMatchObject({ type: 'result', sessionId: 'ses_1' });
  });
});
