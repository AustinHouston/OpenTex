import { defineConfig } from 'vitest/config'

// Unit tests for the pure parts (src/shared, and main-process code with no Electron calls).
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node'
  }
})
