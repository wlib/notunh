// The site through real browsers (tests/browser/), apart from vitest, after `npx playwright install chromium webkit`
// once. The site is built once into a temporary folder first (tests/browser/setup.mts). docs/testing.md has the whole
// of it
//
//   npm run test:browser         the harness, each feature's tests, and the flows, but those tagged @slow, in both
//                                engines
//   npm run test:browser:grids   the grids alone (tests/browser/grids/), every kind or state of a thing, but @slow
//   npm run test:browser:full    everything
//   npm run test:ios             tests/ios/ alone, in Mobile Safari in a booted iOS Simulator, through safaridriver
//
// Chromium is the "chromium" channel, the new headless mode, as the headless shell that's the default hangs on the
// map's WebGL. Two workers, as each runs a browser drawing a map, which is all a laptop's memory takes

import { defineConfig, devices } from "@playwright/test"

/** Whether the simulator's tests are what's asked for, which are never part of the browsers' */
const isIos = process.env.NOTUNH_IOS === "1"

/** Whether every test is asked for, the slow ones too */
const isFull = process.env.NOTUNH_FULL === "1"

/** Whether the grids are asked for, which the default run leaves out, as they're most of its time */
const hasGrids = isFull || process.env.NOTUNH_GRIDS === "1"

export default defineConfig({
  testDir: "tests/browser",
  testMatch: "**/*.browser.mts",
  testIgnore: hasGrids ? undefined : "**/grids/**",
  globalSetup: "./tests/browser/setup.mts",
  fullyParallel: true,
  workers: 2,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  grepInvert: isFull || isIos ? undefined : /@slow/,
  // Every context is cut off from the internet by a dead proxy that only this machine bypasses, whatever a spec uses,
  // as `phone` and `desktop` (support/contexts.mts) are too
  use: { trace: "retain-on-failure", proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" } },
  projects: isIos
    ? [{ name: "ios", testDir: "tests/ios", testMatch: "*.ios.mts", fullyParallel: false, workers: 1 }]
    : [
        { name: "chromium", use: { ...devices["Desktop Chrome"], channel: "chromium" } },
        { name: "webkit",   use: devices["Desktop Safari"] }
      ]
})
