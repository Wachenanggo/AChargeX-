import { defineWorkersConfig } from '@cloudflare/vitest-pool-workers/config';

export default defineWorkersConfig({
  test: {
    // The first test in a fresh workerd runtime pays the Worker and Durable Object cold start,
    // which took over 5 s on a GitHub runner (run 50352639914). Assertions are unchanged.
    testTimeout: 15_000,
    include: ['test/*.test.ts', 'test/payments/*.test.ts'],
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
