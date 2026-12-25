import { resolve } from 'node:path'
import { defineConfig } from '@playwright/test'

const local = process.env.E2E_EXTERNAL !== '1'
const ports = { auth: 14000, mcp: 14001, web: 13000 }
export default defineConfig({
  workers: 1,
  timeout: 150_000,
  expect: { timeout: 15_000 },
  use: { ignoreHTTPSErrors: true, actionTimeout: 15_000 },
  webServer: local
    ? Object.entries(ports).map(([name, port]) => ({
        command: 'pnpm --filter @hunter/' + name + ' start',
        port,
        env: {
          DATABASE_URL: process.env.TEST_DATABASE_URL ?? '',
          CONFIG_PATH: resolve('fixtures.yaml'),
          PORT: String(port),
        },
      }))
    : [],
})
