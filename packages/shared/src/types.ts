/**
 * AChargeX domain model. Shared by the web app and the OCPP service.
 * Mirrors supabase/migrations/0001_init.sql — keep them in sync.
 */

export type Role = 'guest' | 'driver' | 'owner' | 'operator' | 'admin' | 'super_admin';

export type ListingStatus = 'draft' | 'pending' | 'approved' | 'rejected' | 'suspended';

/** Union of OCPP 1.6 and 2.0.1 connector states, normalised. */
export type ConnectorStatus =
  | 'Available'
  | 'Preparing'
  | 'Charging'
  | 'SuspendedEV'
  | 'SuspendedEVSE'
  | 'Finishing'
  | 'Reserved'
  | 'Unavailable'
  | 'Faulted'
  | 'Offline'
  | 'Unknown';

export type ConnectorType = 'CCS2' | 'Type2' | 'CHAdeMO' | 'GBT' | 'CCS1' | 'Type1';

export type CurrentType = 'AC' | 'DC';

export type OcppVersion = '1.6' | '2.0.1';

/** Where a piece of data came from. Shown to users next to the data. */
export type DataSource = 'demo' | 'simulator' | 'ocpp' | 'owner';

export interface Tariff {
  id: string;
  /** PHP per kWh */
  pricePerKwh: number;
  /** Optional idle/overstay fee, PHP per minute after grace */
  idleFeePerMin?: number;
  idleGraceMin?: number;
  label?: string;
}

export interface Connector {
  id: string;
  chargerId: string;
  /** OCPP connectorId (1-based) on the charger; for 2.0.1 this is evseId */
  ocppConnectorId: number;
  /** Human label printed on the charger, e.g. AX-MTN-B131-1 */
  label: string;
  type: ConnectorType;
  current: CurrentType;
  powerKw: number;
  status: ConnectorStatus;
  statusUpdatedAt: string;
  tariffId: string;
  /** Estimated minutes until free when Charging/Occupied, if known */
  etaFreeMin?: number;
}

export interface Charger {
  id: string;
  stationId: string;
  /** OCPP chargePointId / identity used in the WebSocket URL */
  ocppIdentity: string;
  vendor?: string;
  model?: string;
  firmware?: string;
  ocppVersion?: OcppVersion;
  isSimulated: boolean;
  connected: boolean;
  lastHeartbeatAt?: string;
  commissioned: boolean;
}

export interface Station {
  id: string;
  ownerId: string;
  name: string;
  address: string;
  city: string;
  lat: number;
  lng: number;
  listingStatus: ListingStatus;
  openingHours: string;
  is24h: boolean;
  access: 'public' | 'customers' | 'private';
  amenities: string[];
  deal?: { title: string; detail: string };
  isDemo: boolean;
  source: DataSource;
  updatedAt: string;
  photoUrl?: string;
  /**
   * DEMO test station shown only to the configured test account (Cloudflare
   * backend, supabase 0006). Never listed publicly; the database decides
   * whether a start is allowed.
   */
  testOnly?: boolean;
}

export interface StationWithDetail extends Station {
  chargers: Charger[];
  connectors: Connector[];
  tariffs: Tariff[];
}

export interface Vehicle {
  id: string;
  userId: string;
  make: string;
  model: string;
  nickname?: string;
  batteryKwh?: number;
  connectors: ConnectorType[];
  bodyType: 'sedan' | 'suv' | 'hatch' | 'trike' | 'van';
  plate?: string;
  isSelected: boolean;
}

export type SessionState =
  | 'created'
  | 'authorizing'
  | 'authorized'
  | 'starting'
  | 'charging'
  | 'stopping'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface MeterSample {
  at: string;
  /** cumulative energy register in Wh as reported by charger */
  energyWh: number;
  powerW?: number;
  socPercent?: number;
}

export interface ChargingSession {
  id: string;
  userId: string;
  stationId: string;
  connectorId: string;
  chargerIdentity: string;
  state: SessionState;
  limitPhp: number;
  pricePerKwh: number;
  paymentTransactionId?: string;
  ocppTransactionId?: string;
  meterStartWh?: number;
  meterStopWh?: number;
  energyWh: number;
  powerW: number;
  /** Battery level reported by the charger (SoC %), if the car/charger sends it. */
  socPercent?: number;
  costPhp: number;
  startedAt?: string;
  stoppedAt?: string;
  stopReason?: string;
  /** 'card': waiting for the driver's RFID card instead of a remote start (migration 0013). */
  startMode?: 'card';
  /** Card mode: the card must be tapped before this time. */
  cardTapExpiresAt?: string;
  /** What a voucher took off the energy cost (0016); the amount paid is costPhp − discountPhp. */
  discountPhp?: number;
  isSimulated: boolean;
  /**
   * Paid with the DEMO method (no real money), also possible on a real charger
   * (CF-TEST test charger or an owner's DEMO pilot). Set by the Cloudflare API.
   */
  isDemoPayment?: boolean;
  createdAt: string;
  error?: string;
}

export type PaymentProvider = 'demo' | 'gcash' | 'maya' | 'card' | 'qrph';

export type PaymentState =
  | 'created'
  | 'pending'
  | 'authorized'
  | 'captured'
  | 'partially_refunded'
  | 'refunded'
  | 'voided'
  | 'failed';

export interface PaymentTransaction {
  id: string;
  userId: string;
  sessionId?: string;
  provider: PaymentProvider;
  state: PaymentState;
  /** authorized hold, PHP */
  holdAmount: number;
  /** captured final amount, PHP */
  capturedAmount?: number;
  idempotencyKey: string;
  isDemo: boolean;
  createdAt: string;
  updatedAt: string;
  /** Gateway that serves this payment (Cloudflare backend, migration 0012); absent for DEMO. */
  gateway?: string;
  /** Hosted checkout link while the payment is pending and not expired. */
  checkoutUrl?: string;
  checkoutExpiresAt?: string;
  /** Amount queued for capture after the session ended (≤ hold); 0 = release everything. */
  settleAmount?: number;
  settleRequestedAt?: string;
  settleAttempts?: number;
  settleError?: string;
  /** Set when a gateway reported something that needs an admin (amount or currency mismatch). */
  reviewNote?: string;
  /** Admin view: what can still be refunded. */
  refundable?: number;
  refunds?: PaymentRefund[];
}

/** An RFID card linked to a driver account (Cloudflare backend, migration 0013). */
export interface IdTag {
  id: string;
  /** The card number as the charger reports it (upper case, no separators). */
  tag: string;
  label?: string;
  status: 'active' | 'blocked' | 'expired';
  expiresAt?: string;
  /** Conformance test card: works only on CF-TEST chargers. */
  isTest?: boolean;
  createdAt: string;
}

/** A connector reservation (Cloudflare backend, migration 0015). The idTag stays server-side. */
export interface Reservation {
  id: string;
  /** authorizing: waiting for the fee payment · requested: asked the charger · active: the charger holds it. */
  state: 'authorizing' | 'requested' | 'active' | 'used' | 'cancelled' | 'expired' | 'failed';
  stationId: string;
  stationName?: string;
  connectorId: string;
  ocppConnectorId: number;
  minutes: number;
  feePhp: number;
  expiresAt?: string;
  /** The driver asked to cancel; waiting for the charger's answer. */
  cancelRequested: boolean;
  error?: string;
  isTest: boolean;
  createdAt: string;
  endedAt?: string;
  payment?: { id: string; provider: PaymentProvider; state: PaymentState; isDemo: boolean; holdAmount: number; capturedAmount?: number };
  /** Only right after creating one that needs a gateway checkout. */
  checkoutUrl?: string;
}

export interface PaymentRefund {
  id: string;
  amount: number;
  state: 'requested' | 'processing' | 'succeeded' | 'failed';
  /** 'unused_prepayment' = the unused part of a prepaid (no-hold) payment, returned automatically. */
  kind: 'refund' | 'unused_prepayment';
  reason?: string;
  error?: string;
  createdAt: string;
  /** Admin view: the customer must claim it by then (the link itself is only ever sent to the customer). */
  claimExpiresAt?: string;
  /** Admin view: the gateway itself refused it, so it is safe to send again. */
  gatewayFailed?: boolean;
}

/** A refund the signed-in customer must claim at the gateway (Cloudflare backend, migration 0026). */
export interface RefundClaim {
  refundId: string;
  sessionId?: string | null;
  amount: number;
  url: string;
  expiresAt: string;
  isDemo: boolean;
}

export interface PaymentMethod {
  id: string;
  userId: string;
  provider: PaymentProvider;
  label: string;
  /** e.g. last 4 digits — never full number */
  last4?: string;
  isDemo: boolean;
}

export interface QrCode {
  token: string;
  stationId: string;
  connectorId?: string;
  createdAt: string;
  revokedAt?: string;
  expiresAt?: string;
}

export interface AuditLog {
  id: string;
  at: string;
  actorId: string;
  actorRole: Role;
  action: string;
  target: string;
  detail?: string;
}

export interface OcppLogEntry {
  id: string;
  at: string;
  chargerIdentity: string;
  direction: 'in' | 'out';
  /** raw OCPP-J frame */
  frame: string;
}

/** dispatch_failed: the Worker could not hand the command to the charger's connection (nothing was sent). */
export type CommandStatus = 'pending' | 'Accepted' | 'Rejected' | 'NotSupported' | 'timeout' | 'error' | 'offline' | 'dispatch_failed';

export interface CommandResult {
  id: string;
  chargerIdentity: string;
  command: string;
  status: CommandStatus;
  detail?: unknown;
  issuedAt: string;
  completedAt?: string;
}

export interface Alert {
  id: string;
  at: string;
  severity: 'info' | 'warning' | 'critical';
  chargerIdentity?: string;
  stationId?: string;
  message: string;
  acknowledged: boolean;
}

// ---------------------------------------------------------------- owner settlements (Cloudflare backend, migration 0027)
export interface OwnerTerms {
  commissionPercent: number;
  feeBearer: 'owner' | 'platform';
  holdDays: number;
  minPayout: number;
  /** A label with at most 4 digits, never an account number. */
  account?: string | null;
}

export interface OwnerPayout {
  id: string;
  ownerId: string;
  name?: string;
  amount: number;
  state: 'draft' | 'approved' | 'paid' | 'cancelled' | 'returned';
  account: string;
  reference?: string;
  note?: string;
  createdAt: string;
  paidAt?: string;
  /** Control: the signed-in admin made this draft. */
  mine?: boolean;
}

export type OwnerLedgerKind =
  | 'charging' | 'reservation' | 'voucher' | 'commission' | 'gateway_fee' | 'refund' | 'commission_reversal' | 'payout' | 'payout_reversal' | 'adjustment';

/** Positive: AChargeX owes the owner. */
export interface OwnerLedgerLine {
  id: number;
  kind: OwnerLedgerKind;
  amount: number;
  station?: string;
  note?: string;
  isDemo: boolean;
  at: string;
  availableAt: string;
}

export interface OwnerEarnings {
  available: number;
  pending: number;
  demoBalance: number;
  terms: OwnerTerms | null;
  lines: OwnerLedgerLine[];
  payouts: OwnerPayout[];
}

export interface ControlSettlements {
  payoutsEnabled: boolean;
  secondApprover: boolean;
  owners: {
    ownerId: string;
    name: string;
    terms: OwnerTerms | null;
    available: number;
    pending: number;
    payable: number;
    demoBalance: number;
    /** Real sales waiting because the owner has no terms. */
    unposted: number;
  }[];
  payouts: OwnerPayout[];
}
