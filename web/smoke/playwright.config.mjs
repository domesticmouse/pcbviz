import { defineConfig } from '@playwright/test'

const HOST = process.env.SMOKE_HOST || '127.0.0.1'
const PORT = Number(process.env.SMOKE_PORT || 4173)
const BASE_URL = `http://${HOST}:${PORT}`

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.mjs',
  timeout: 60_000,
  expect: {
    timeout: 15_000,
  },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: BASE_URL,
    viewport: { width: 1280, height: 800 },
    headless: true,
    launchOptions: {
      // Force Chromium onto the Canvas 2D backend so CI does not depend on
      // SwiftShader WebGPU flags; hardware WebGPU is verified on macOS.
      args: [
        '--disable-gpu',
        '--disable-features=Vulkan,WebGPU',
      ],
    },
  },
  webServer: {
    command: 'node ./server.mjs',
    url: `${BASE_URL}/pcbviz/`,
    reuseExistingServer: !process.env.CI,
    timeout: 15_000,
    env: {
      SMOKE_HOST: HOST,
      SMOKE_PORT: String(PORT),
    },
  },
})
