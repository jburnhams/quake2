import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

// The workspace packages export dist/, which a fresh checkout lacks: test against their sources.
const source = (name: string) => ({ find: new RegExp(`^@quake2ts/${name}$`), replacement: resolve(import.meta.dirname, `../${name}/src/index.ts`) });

export default defineConfig({
  resolve: { alias: ['shared', 'formats', 'engine', 'game', 'cgame', 'server'].map(source) },
  test: { environment: 'node', include: ['tests/**/*.test.ts'] },
});
