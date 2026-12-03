import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['cjs'],
  clean: true,
  noExternal: ['@astrology/db'],
  external: ['@prisma/client', '@prisma/client/runtime/library', '.prisma/client'],
});
