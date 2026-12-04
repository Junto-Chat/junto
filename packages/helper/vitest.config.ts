import { defineProject } from 'vitest/config';

export default defineProject({
  test: { name: 'helper', include: ['test/**/*.test.ts'], environment: 'node' },
});
