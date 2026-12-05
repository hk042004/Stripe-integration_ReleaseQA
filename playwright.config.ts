import { defineConfig } from "@playwright/test";

const port = process.env.PLAYWRIGHT_PORT ?? "3010";
const baseURL = "http://127.0.0.1:" + port;
export default defineConfig({
  testDir: "./tests",
  use: { baseURL, channel: process.env.PLAYWRIGHT_CHANNEL || undefined },
  webServer: process.env.PLAYWRIGHT_SKIP_WEBSERVER ? undefined : {
    command: (process.env.PLAYWRIGHT_PRODUCTION ? "pnpm start" : "pnpm dev") + " --hostname 127.0.0.1 --port " + port,
    url: baseURL, timeout: 90_000,
  },
});

