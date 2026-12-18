/**
 * Payment gateways on the Worker (migration 0012). Gateway-neutral: the database decides
 * which gateway serves a payment; this module maps that name to an adapter.
 *
 * Adapters available here:
 *   sandbox   development only, PAYMENT_SANDBOX_SECRET ≥ 32 characters, moves no money (DEMO)
 * Real gateways (PayMongo, Xendit, Maya Business, …) are awaiting the maintainer's choice and
 * credentials; docs/payments/GATEWAY_ADAPTERS.md says what an adapter must implement and
 * test/payments/contract.ts is the contract every adapter must pass.
 */
import type { Env } from '../env';
import type { PaymentGateway } from './gateway';
import { SandboxGateway } from './sandbox';

export function sandboxEnabled(env: Env): boolean {
  return env.ENVIRONMENT === 'development' && (env.PAYMENT_SANDBOX_SECRET?.length ?? 0) >= 32;
}

/** The adapter for a gateway name, or null when this Worker cannot serve it. */
export function gatewayAdapter(env: Env, gateway: string): PaymentGateway | null {
  if (gateway === 'sandbox' && sandboxEnabled(env)) return new SandboxGateway(env.PAYMENT_SANDBOX_SECRET!);
  return null;
}

export function sandboxGateway(env: Env): SandboxGateway | null {
  return sandboxEnabled(env) ? new SandboxGateway(env.PAYMENT_SANDBOX_SECRET!) : null;
}
