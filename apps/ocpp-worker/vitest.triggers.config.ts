import { defineWorkersConfig } from '@cloudflare/vitest-pool-workers/config';

/** Test-only trigger API (tzi-OCTT) switched on, with a test-only token. Never in production. */
export default defineWorkersConfig({
  test: {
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
