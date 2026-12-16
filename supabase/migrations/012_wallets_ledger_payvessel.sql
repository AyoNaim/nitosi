-- Migration 012: Customer & Merchant Wallets, Double-Entry Ledger, PayVessel Virtual Accounts, KYC & Payouts

-- 1. Widen orders & payments provider and status constraints for WALLET + partial/full refunds
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN (
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'orders'::regclass
      AND contype = 'c'
      AND (
        pg_get_constraintdef(oid) ILIKE '%payment_provider%'
        OR pg_get_constraintdef(oid) ILIKE '%payment_status%'
      )
  ) LOOP
    EXECUTE format('ALTER TABLE orders DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;

  FOR r IN (
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'payments'::regclass
      AND contype = 'c'
      AND (
        pg_get_constraintdef(oid) ILIKE '%provider%'
        OR pg_get_constraintdef(oid) ILIKE '%status%'
      )
  ) LOOP
    EXECUTE format('ALTER TABLE payments DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;
END $$;

ALTER TABLE orders ADD COLUMN IF NOT EXISTS refunded_kobo INTEGER NOT NULL DEFAULT 0 CHECK (refunded_kobo >= 0);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS refunded_kobo INTEGER NOT NULL DEFAULT 0 CHECK (refunded_kobo >= 0);

ALTER TABLE orders
  ADD CONSTRAINT orders_payment_provider_check
    CHECK (payment_provider IN ('FLUTTERWAVE', 'PAYSTACK', 'WALLET')),
  ADD CONSTRAINT orders_payment_status_check
    CHECK (payment_status IN ('PENDING', 'INITIALIZED', 'PAID', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED'));

ALTER TABLE payments
  ADD CONSTRAINT payments_provider_check
    CHECK (provider IN ('FLUTTERWAVE', 'PAYSTACK', 'WALLET')),
  ADD CONSTRAINT payments_status_check
    CHECK (status IN ('PENDING', 'INITIALIZED', 'PAID', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED'));

-- 2. Seed wallet & settlement defaults in system_configurations
INSERT INTO system_configurations (key, value, description, updated_at) VALUES
  ('merchant_commission_bps', '1000', 'Platform commission in basis points (1000 = 10%) retained from merchant item subtotal', NOW()),
  ('merchant_withdrawal_fee_kobo', '5000', 'Transfer fee in kobo deducted when merchants withdraw funds to Nigerian bank accounts', NOW()),
  ('customer_daily_wallet_topup_limit_kobo', '50000000', 'Maximum daily wallet top-up volume per customer in kobo', NOW()),
  ('settlement_release_trigger', 'DELIVERED', 'Order milestone that releases merchant pending earnings to available balance', NOW())
ON CONFLICT (key) DO NOTHING;

-- 3. Wallets (Customer, Business/Merchant, Platform Clearing/Revenue/Settlement)
CREATE TABLE IF NOT EXISTS wallets (
  id TEXT PRIMARY KEY,
  owner_type TEXT NOT NULL CHECK (owner_type IN ('CUSTOMER', 'BUSINESS', 'PLATFORM')),
  owner_id TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'NGN' CHECK (currency = 'NGN'),
  available_balance_kobo BIGINT NOT NULL DEFAULT 0 CHECK (available_balance_kobo >= 0),
  pending_balance_kobo BIGINT NOT NULL DEFAULT 0 CHECK (pending_balance_kobo >= 0),
  reserved_balance_kobo BIGINT NOT NULL DEFAULT 0 CHECK (reserved_balance_kobo >= 0),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'FROZEN', 'CLOSED')),
  freeze_reason TEXT,
  frozen_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  frozen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (owner_type, owner_id)
);

CREATE INDEX IF NOT EXISTS idx_wallets_owner ON wallets (owner_type, owner_id);
CREATE INDEX IF NOT EXISTS idx_wallets_status ON wallets (status);

-- 4. Double-entry ledger accounts
CREATE TABLE IF NOT EXISTS ledger_accounts (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  account_category TEXT NOT NULL CHECK (account_category IN ('ASSET', 'LIABILITY', 'REVENUE', 'EXPENSE', 'CLEARING')),
  wallet_id TEXT REFERENCES wallets(id) ON DELETE RESTRICT,
  currency TEXT NOT NULL DEFAULT 'NGN' CHECK (currency = 'NGN'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ledger_accounts_wallet ON ledger_accounts (wallet_id) WHERE wallet_id IS NOT NULL;

-- 5. Wallet transactions (idempotent journal header)
CREATE TABLE IF NOT EXISTS wallet_transactions (
  id TEXT PRIMARY KEY,
  wallet_id TEXT REFERENCES wallets(id) ON DELETE RESTRICT,
  transaction_type TEXT NOT NULL CHECK (
    transaction_type IN (
      'FUNDING_CREDIT',
      'ORDER_DEBIT',
      'REFUND_CREDIT',
      'MERCHANT_EARNING_PENDING',
      'MERCHANT_SETTLEMENT_RELEASE',
      'MERCHANT_REFUND_REVERSAL',
      'WITHDRAWAL_RESERVE',
      'WITHDRAWAL_FINALIZE',
      'WITHDRAWAL_RELEASE',
      'ADMIN_ADJUSTMENT_CREDIT',
      'ADMIN_ADJUSTMENT_DEBIT'
    )
  ),
  status TEXT NOT NULL DEFAULT 'POSTED' CHECK (status IN ('PENDING', 'POSTED', 'REVERSED', 'FAILED')),
  reference TEXT NOT NULL UNIQUE,
  external_reference TEXT,
  amount_kobo BIGINT NOT NULL CHECK (amount_kobo > 0),
  fee_kobo BIGINT NOT NULL DEFAULT 0 CHECK (fee_kobo >= 0),
  net_amount_kobo BIGINT NOT NULL CHECK (net_amount_kobo >= 0),
  direction TEXT NOT NULL CHECK (direction IN ('CREDIT', 'DEBIT', 'INTERNAL')),
  balance_after_available_kobo BIGINT NOT NULL DEFAULT 0,
  balance_after_pending_kobo BIGINT NOT NULL DEFAULT 0,
  balance_after_reserved_kobo BIGINT NOT NULL DEFAULT 0,
  order_id TEXT REFERENCES orders(id) ON DELETE SET NULL,
  withdrawal_id TEXT,
  funding_intent_id TEXT,
  narration TEXT NOT NULL,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_wallet_transactions_wallet ON wallet_transactions (wallet_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wallet_transactions_order ON wallet_transactions (order_id) WHERE order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_wallet_transactions_external_ref ON wallet_transactions (external_reference) WHERE external_reference IS NOT NULL;

-- 6. Double-entry ledger lines (append-only journal entries)
CREATE TABLE IF NOT EXISTS ledger_entries (
  id TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL REFERENCES wallet_transactions(id) ON DELETE RESTRICT,
  ledger_account_id TEXT NOT NULL REFERENCES ledger_accounts(id) ON DELETE RESTRICT,
  entry_type TEXT NOT NULL CHECK (entry_type IN ('DEBIT', 'CREDIT')),
  amount_kobo BIGINT NOT NULL CHECK (amount_kobo > 0),
  bucket TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (bucket IN ('AVAILABLE', 'PENDING', 'RESERVED', 'PLATFORM')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ledger_entries_tx ON ledger_entries (transaction_id);
CREATE INDEX IF NOT EXISTS idx_ledger_entries_acct ON ledger_entries (ledger_account_id, created_at DESC);

-- 7. PayVessel virtual accounts (STATIC permanent & DYNAMIC single-use)
CREATE TABLE IF NOT EXISTS virtual_accounts (
  id TEXT PRIMARY KEY,
  wallet_id TEXT NOT NULL REFERENCES wallets(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  provider TEXT NOT NULL DEFAULT 'PAYVESSEL' CHECK (provider IN ('PAYVESSEL')),
  account_type TEXT NOT NULL CHECK (account_type IN ('STATIC', 'DYNAMIC')),
  bank_code TEXT NOT NULL,
  bank_name TEXT NOT NULL,
  account_number TEXT NOT NULL UNIQUE,
  account_name TEXT NOT NULL,
  tracking_reference TEXT NOT NULL UNIQUE,
  business_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'USED', 'EXPIRED', 'CLOSED')),
  kyc_level TEXT NOT NULL DEFAULT 'UNVERIFIED',
  daily_limit_kobo BIGINT,
  expected_amount_kobo BIGINT,
  expires_at TIMESTAMPTZ,
  provider_response_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_virtual_accounts_wallet ON virtual_accounts (wallet_id, account_type, status);
CREATE INDEX IF NOT EXISTS idx_virtual_accounts_user ON virtual_accounts (user_id, account_type);

-- 8. Identity verifications (BVN / NIN - hashed & masked, NEVER raw plaintext)
CREATE TABLE IF NOT EXISTS identity_verifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  verification_type TEXT NOT NULL CHECK (verification_type IN ('BVN', 'NIN')),
  identifier_hash TEXT NOT NULL,
  masked_identifier TEXT NOT NULL,
  encrypted_token TEXT,
  status TEXT NOT NULL CHECK (status IN ('VERIFIED', 'FAILED', 'PENDING_REVIEW')),
  provider TEXT NOT NULL DEFAULT 'PAYVESSEL',
  provider_reference TEXT,
  provider_name_match BOOLEAN,
  verified_first_name TEXT,
  verified_last_name TEXT,
  consent_accepted BOOLEAN NOT NULL DEFAULT FALSE,
  consent_recorded_at TIMESTAMPTZ,
  raw_metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, verification_type)
);

CREATE INDEX IF NOT EXISTS idx_identity_verifications_hash ON identity_verifications (verification_type, identifier_hash);

-- 9. Wallet funding intents (DYNAMIC bank transfers & STATIC unexpected credits)
CREATE TABLE IF NOT EXISTS wallet_funding_intents (
  id TEXT PRIMARY KEY,
  wallet_id TEXT NOT NULL REFERENCES wallets(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  virtual_account_id TEXT REFERENCES virtual_accounts(id) ON DELETE SET NULL,
  reference TEXT NOT NULL UNIQUE,
  idempotency_key TEXT,
  expected_amount_kobo BIGINT NOT NULL CHECK (expected_amount_kobo >= 0),
  received_amount_kobo BIGINT NOT NULL DEFAULT 0 CHECK (received_amount_kobo >= 0),
  settlement_amount_kobo BIGINT NOT NULL DEFAULT 0 CHECK (settlement_amount_kobo >= 0),
  fee_kobo BIGINT NOT NULL DEFAULT 0 CHECK (fee_kobo >= 0),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (
    status IN ('PENDING', 'SETTLED', 'PARTIAL_PAID', 'OVERPAID', 'EXPIRED', 'FAILED', 'UNMATCHED')
  ),
  payment_channel TEXT NOT NULL DEFAULT 'PAYVESSEL_DYNAMIC',
  provider_tracking_ref TEXT,
  expires_at TIMESTAMPTZ,
  settled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_wallet_funding_intents_user ON wallet_funding_intents (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wallet_funding_intents_va ON wallet_funding_intents (virtual_account_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_wallet_funding_idempotency
  ON wallet_funding_intents (user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- 10. Merchant bank accounts (encrypted at rest, masked in responses)
CREATE TABLE IF NOT EXISTS merchant_bank_accounts (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  bank_code TEXT NOT NULL,
  bank_name TEXT NOT NULL,
  encrypted_account_number TEXT NOT NULL,
  account_number_hash TEXT NOT NULL,
  masked_account_number TEXT NOT NULL,
  account_number_last4 TEXT NOT NULL,
  account_name TEXT NOT NULL,
  verification_status TEXT NOT NULL DEFAULT 'VERIFIED' CHECK (verification_status IN ('VERIFIED', 'PENDING')),
  verified_at TIMESTAMPTZ,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (business_id, bank_code, account_number_hash)
);

CREATE INDEX IF NOT EXISTS idx_merchant_bank_accounts_org ON merchant_bank_accounts (organisation_id, is_default);

-- 11. Merchant per-order earnings & settlement tracking
CREATE TABLE IF NOT EXISTS merchant_order_earnings (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  wallet_id TEXT NOT NULL REFERENCES wallets(id) ON DELETE RESTRICT,
  gross_subtotal_kobo BIGINT NOT NULL CHECK (gross_subtotal_kobo >= 0),
  platform_commission_kobo BIGINT NOT NULL CHECK (platform_commission_kobo >= 0),
  net_merchant_kobo BIGINT NOT NULL CHECK (net_merchant_kobo >= 0),
  refunded_commission_kobo BIGINT NOT NULL DEFAULT 0 CHECK (refunded_commission_kobo >= 0),
  refunded_merchant_kobo BIGINT NOT NULL DEFAULT 0 CHECK (refunded_merchant_kobo >= 0),
  settlement_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (
    settlement_status IN ('PENDING', 'RELEASED', 'REVERSED', 'PARTIALLY_REVERSED')
  ),
  released_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_merchant_order_earnings_org ON merchant_order_earnings (organisation_id, settlement_status, created_at DESC);

-- 12. Merchant payouts / withdrawals
CREATE TABLE IF NOT EXISTS merchant_withdrawals (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  wallet_id TEXT NOT NULL REFERENCES wallets(id) ON DELETE RESTRICT,
  bank_account_id TEXT NOT NULL REFERENCES merchant_bank_accounts(id) ON DELETE RESTRICT,
  reference TEXT NOT NULL UNIQUE,
  idempotency_key TEXT,
  provider TEXT NOT NULL DEFAULT 'PAYVESSEL' CHECK (provider IN ('PAYVESSEL')),
  provider_session_id TEXT,
  amount_kobo BIGINT NOT NULL CHECK (amount_kobo > 0),
  fee_kobo BIGINT NOT NULL DEFAULT 0 CHECK (fee_kobo >= 0),
  total_debited_kobo BIGINT NOT NULL CHECK (total_debited_kobo > 0),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PROCESSING', 'SUCCESS', 'FAILED')),
  failure_reason TEXT,
  narration TEXT NOT NULL DEFAULT '',
  requested_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  provider_response_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_merchant_withdrawals_org ON merchant_withdrawals (organisation_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_merchant_withdrawals_status ON merchant_withdrawals (status, requested_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_merchant_withdrawals_idempotency
  ON merchant_withdrawals (organisation_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- 13. Dual-approval admin manual wallet adjustment requests
CREATE TABLE IF NOT EXISTS wallet_adjustments (
  id TEXT PRIMARY KEY,
  wallet_id TEXT NOT NULL REFERENCES wallets(id) ON DELETE RESTRICT,
  direction TEXT NOT NULL CHECK (direction IN ('CREDIT', 'DEBIT')),
  amount_kobo BIGINT NOT NULL CHECK (amount_kobo > 0),
  reason TEXT NOT NULL,
  reference TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL' CHECK (status IN ('PENDING_APPROVAL', 'APPROVED', 'REJECTED')),
  requested_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  approval_note TEXT,
  wallet_transaction_id TEXT REFERENCES wallet_transactions(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_wallet_adjustments_status ON wallet_adjustments (status, created_at DESC);

-- 14. PayVessel webhook event store (replay protection + unmatched investigation)
CREATE TABLE IF NOT EXISTS payvessel_webhook_events (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL,
  reference TEXT NOT NULL,
  tracking_reference TEXT,
  account_number TEXT,
  amount_kobo BIGINT NOT NULL DEFAULT 0,
  settlement_amount_kobo BIGINT NOT NULL DEFAULT 0,
  fee_kobo BIGINT NOT NULL DEFAULT 0,
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  source_ip TEXT,
  processing_status TEXT NOT NULL DEFAULT 'PROCESSED' CHECK (
    processing_status IN ('PROCESSED', 'DUPLICATE', 'UNMATCHED', 'REJECTED', 'FAILED', 'RESOLVED')
  ),
  processing_note TEXT,
  resolved_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  resolved_at TIMESTAMPTZ,
  payload_json JSONB NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payvessel_webhooks_ref ON payvessel_webhook_events (reference);
CREATE INDEX IF NOT EXISTS idx_payvessel_webhooks_status ON payvessel_webhook_events (processing_status, processed_at DESC);

-- 15. Periodic reconciliation snapshots
CREATE TABLE IF NOT EXISTS payvessel_reconciliation_snapshots (
  id TEXT PRIMARY KEY,
  checked_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  healthy BOOLEAN NOT NULL,
  payvessel_available_kobo BIGINT,
  payvessel_ledger_kobo BIGINT,
  platform_liability_kobo BIGINT NOT NULL,
  variance_kobo BIGINT,
  summary_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Enable Row Level Security on all financial tables
ALTER TABLE wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE virtual_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_funding_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE merchant_bank_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE merchant_order_earnings ENABLE ROW LEVEL SECURITY;
ALTER TABLE merchant_withdrawals ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE payvessel_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE payvessel_reconciliation_snapshots ENABLE ROW LEVEL SECURITY;
