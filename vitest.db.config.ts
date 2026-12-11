import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

// Explicit opt-in: npm test never silently pretends to execute a database suite.
export default defineConfig({
  resolve: { alias: { '@': resolve(process.cwd(), 'src') } },
  test: {
    setupFiles: ['./tests/setup.ts'],
    environment: 'node',
    include: ['tests/db/**/*.integration.ts'],
    fileParallelism: false,
    hookTimeout: 60_000,
    testTimeout: 20_000,
  },
});
