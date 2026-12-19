import { defineWorkersConfig } from '@cloudflare/vitest-pool-workers/config';

/**
 * Registry-backed tests: the Durable Object reads its own bindings, so this run
 * gives it a test-only Supabase registry (intercepted by fetchMock, never real).
 */
export default defineWorkersConfig({
  test: {
    // The first test in a fresh workerd runtime pays the Worker and Durable Object cold start,
    // which took over 5 s on a GitHub runner (run 50352639914). Assertions are unchanged.
    testTimeout: 15_000,
    include: ['test/registry/**/*.test.ts'],
    poolOptions: {
      workers: {
        isolatedStorage: false,
        singleWorker: true,
        wrangler: { configPath: './wrangler.jsonc' },
        miniflare: {
          bindings: {
            ENVIRONMENT: 'development',
            ALLOWED_ORIGINS: 'http://localhost:5173',
            OCPP_DEV_MODE: 'true',
            HEARTBEAT_INTERVAL_S: '30',
            SUPABASE_URL: 'https://registry.test',
            SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_only',
            OCPP_LOOKUP_TOKEN: 'test-only-lookup-token-0123456789abcdef',
            OWNER_API: 'true',
            CONTROL_API: 'true',
            PUBLIC_APP_URL: 'https://app.achargex.test',
            // Sandbox payment gateway (development only) and the payment jobs, for test/registry/payments.test.ts.
            PAYMENT_SANDBOX_SECRET: 'sandbox-secret-for-tests-0123456789abcdef',
            PAYMENT_JOBS: 'true',
          },
        },
      },
    },
  },
});
