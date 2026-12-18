import { defineWorkersConfig } from '@cloudflare/vitest-pool-workers/config';

/** Test-only trigger API (tzi-OCTT) switched on, with a test-only token. Never in production. */
export default defineWorkersConfig({
  test: {
    // The first test in a fresh workerd runtime pays the Worker and Durable Object cold start,
    // which took over 5 s on a GitHub runner (run 50352639914). Assertions are unchanged.
    testTimeout: 15_000,
    include: ['test/triggers/**/*.test.ts'],
    poolOptions: {
      workers: {
        isolatedStorage: false,
        singleWorker: true,
        wrangler: { configPath: './wrangler.jsonc' },
        miniflare: {
          bindings: {
            ENVIRONMENT: 'development',
            OCPP_DEV_MODE: 'true',
            HEARTBEAT_INTERVAL_S: '30',
            OCPP_TEST_TRIGGERS: 'true',
            OCPP_TEST_TRIGGER_TOKEN: 'test-only-trigger-token-0123456789abcdef',
          },
        },
      },
    },
  },
});
