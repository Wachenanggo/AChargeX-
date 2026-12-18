import { defineWorkersConfig } from '@cloudflare/vitest-pool-workers/config';

/**
 * Registry-backed tests: the Durable Object reads its own bindings, so this run
 * gives it a test-only Supabase registry (intercepted by fetchMock, never real).
 */
export default defineWorkersConfig({
  test: {
    include: ['test/registry/**/*.test.ts'],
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
            SUPABASE_URL: 'https://registry.test',
            SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_only',
            OCPP_LOOKUP_TOKEN: 'test-only-lookup-token-0123456789abcdef',
          },
        },
      },
    },
  },
});
