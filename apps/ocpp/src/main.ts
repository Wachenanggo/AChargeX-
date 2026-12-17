/** AChargeX OCPP service entrypoint — configuration comes from environment variables. */
import { createOcppServer } from './app';
import { loadConfig } from './config';

// Throws (and refuses to start) on unsafe production settings; see config.ts.
const app = createOcppServer(loadConfig(process.env as Record<string, string | undefined>));

app.start().catch((e) => {
  console.error(e);
  process.exit(1);
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    void app.stop().finally(() => process.exit(0));
  });
}
