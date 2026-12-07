import { resolve } from 'path'
import { defineConfig } from 'electron-vite'

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        // The app's main process, and the MCP server for AI reviewers (src/mcp/server.ts), which
        // runs on its own as `ELECTRON_RUN_AS_NODE=1 <OpenTex> out/main/mcp.js` (see src/main/changes.ts).
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          mcp: resolve(__dirname, 'src/mcp/server.ts')
        }
      }
    }
  },
  preload: {},
  renderer: {}
})
