import { defineProject } from 'vitest/config';

export default defineProject({
  test: { name: 'docker', include: ['test/**/*.test.ts'], environment: 'node' },
});
