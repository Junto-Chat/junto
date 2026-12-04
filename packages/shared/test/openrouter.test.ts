import { describe, expect, it } from 'vitest';
import { classifyOpenRouter } from '../src/openrouter';

describe('OpenRouter model kinds (ADR 0050)', () => {
  it('sorts models by what they do in Junto', () => {
    const models = classifyOpenRouter({
      chat: [
        {
          id: 'a/coder',
          name: 'Coder',
          supported_parameters: ['tools'],
          architecture: { output_modalities: ['text'] },
        },
        {
          id: 'b/chat',
          name: 'Chat',
          supported_parameters: [],
          architecture: { output_modalities: ['text'] },
        },
        { id: 'g/flash-image', architecture: { output_modalities: ['image', 'text'] } },
        { id: 'x/img', name: 'dup in chat list', supported_parameters: ['tools'] },
      ],
      images: [{ id: 'x/img', name: 'Img' }],
      videos: [{ id: 'v/veo', name: 'Veo' }],
      speech: [{ id: 's/tts', name: 'TTS' }],
    });
    expect(Object.fromEntries(models.map((m) => [m.id, m.kind]))).toEqual({
      'a/coder': 'agent',
      'b/chat': 'text',
      'g/flash-image': 'image',
      's/tts': 'audio',
      'v/veo': 'video',
      'x/img': 'image',
    });
    expect(models.find((m) => m.id === 'x/img')?.name).toBe('Img');
  });
});
