import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts', 'ponte/controllo/src/**/*.test.ts', 'esterna/src/**/*.test.ts'],
    environment: 'node',
    // i computer di GitHub a volte vanno molto più piano: con i 5 s normali fallivano prove sane (24/12/2026)
    testTimeout: 20_000
  }
})
