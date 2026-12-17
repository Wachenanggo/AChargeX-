import { defineWorkersConfig } from '@cloudflare/vitest-pool-workers/config';

export default defineWorkersConfig({
  test: {
    include: ['test/**/*.test.ts'],
    poolOptions: {
      workers: {
        // WebSockets held by Durable Objects don't work with per-test isolated
        // storage; each test uses its own charger identity instead.
        isolatedStorage: false,
        singleWorker: true,
        wrangler: { configPath: './wrangler.jsonc' },
        miniflare: {
          // Test-only overrides. Production config keeps OCPP_DEV_MODE=false.
          bindings: { ENVIRONMENT: 'development', OCPP_DEV_MODE: 'true', HEARTBEAT_INTERVAL_S: '30' },
        },
      },
    },
  },
});
