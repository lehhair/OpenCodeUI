#!/usr/bin/env node
/**
 * Run the live integration suites against real OpenCode servers.
 *
 * Prerequisites (the defaults used by the existing live tests):
 *   OPENCODE_PASSWORD=test123 opencode serve --port 4096 --hostname 127.0.0.1
 *   OPENCODE_PASSWORD=test123 opencode serve --port 4199 --hostname 127.0.0.1
 *
 *   npm run test:live
 *   npm run test:live -- src/test/e2e.send.live.test.ts
 *
 * The reconnect suite is run separately because it needs the 4096 server to be
 * killed and restarted from outside while the test is waiting:
 *   npm run test:live:reconnect
 */
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const vitest = resolve(root, 'node_modules/vitest/vitest.mjs')
const defaultFiles = [
  'src/test/e2e.live.test.ts',
  'src/test/e2e.send.live.test.ts',
  'src/test/endpoint-probe.live.test.ts',
  'src/test/endpoint-latency.live.test.ts',
  'src/test/endpoint-switch.live.test.ts',
]

const requestedFiles = process.argv.slice(2)
const files = requestedFiles.length > 0 ? requestedFiles : defaultFiles
const result = spawnSync(process.execPath, [vitest, 'run', ...files], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, VITE_OPENCODE_LIVE_E2E: '1' },
})

if (result.error) {
  console.error(result.error)
  process.exit(1)
}
process.exit(result.status ?? 1)
