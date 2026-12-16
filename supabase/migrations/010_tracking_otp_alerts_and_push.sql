-- ============================================================================
-- Nítòsí PostgreSQL Migration
-- Migration: 010_tracking_otp_alerts_and_push
--
-- Purpose:
--   1. Idempotently reconciles rider & dispatch tables/columns shared with
--      nitosi-rider (safe on both fresh dev databases and shared Supabase DB).
--   2. Adds email verification columns on users (existing rows default TRUE;
--      new email/password signups explicitly start with email_verified = FALSE).
--   3. Adds auth_otp_codes (hashed, purpose-bound, rate-limited 6-digit OTPs).
--   4. Adds business_order_alerts & push_subscriptions for real-time merchant
--      order alerts and VAPID Web Push notifications.
--   5. Adds orders dispatch tracking columns (dispatched_at, dispatch_status, is_demo).
--   6. Adds private Supabase Realtime channel RLS policies for order:{order_id}
--      and org:{organisation_id} where privileges permit.
-- ============================================================================

-- 1. Users email verification support (existing legacy/demo accounts remain TRUE)
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;

-- 2. Orders dispatch tracking metadata
ALTER TABLE orders ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS dispatch_status TEXT NOT NULL DEFAULT 'NOT_REQUIRED';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;

-- 3. Hashed, purpose-bound email OTP codes
CREATE TABLE IF NOT EXISTS auth_otp_codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('EMAIL_VERIFY', 'PASSWORD_RESET')),
  code_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  requested_ip TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_auth_otp_lookup
  ON auth_otp_codes (LOWER(email), purpose, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_auth_otp_user
  ON auth_otp_codes (user_id, purpose, created_at DESC);

-- 4. Authoritative merchant realtime order alerts
CREATE TABLE IF NOT EXISTS business_order_alerts (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  order_number TEXT NOT NULL,
  alert_type TEXT NOT NULL CHECK (alert_type IN ('NEW_ORDER', 'STATUS_UPDATE')),
  summary_text TEXT NOT NULL,
  total_kobo INTEGER NOT NULL,
  fulfilment_method TEXT NOT NULL,
  acknowledged_at TIMESTAMPTZ,
  acknowledged_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (order_id, alert_type)
);

CREATE INDEX IF NOT EXISTS idx_business_order_alerts_org
  ON business_order_alerts (organisation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_business_order_alerts_unack
  ON business_order_alerts (organisation_id, acknowledged_at)
  WHERE acknowledged_at IS NULL;

-- 5. Merchant Web Push subscriptions (VAPID)
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT NOT NULL DEFAULT '',
  last_success_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_org
  ON push_subscriptions (organisation_id, user_id);

-- 6. Reconcile shared rider & dispatch schema (safe if already applied by nitosi-rider)
CREATE TABLE IF NOT EXISTS rider_profiles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  residential_address TEXT NOT NULL DEFAULT '',
  operating_area TEXT NOT NULL DEFAULT 'Oke-Fia',
  vehicle_type TEXT NOT NULL DEFAULT 'MOTORCYCLE',
  plate_number TEXT NOT NULL DEFAULT '',
  vehicle_model TEXT NOT NULL DEFAULT 'Bajaj Boxer BM150',
  emergency_contact_name TEXT NOT NULL DEFAULT '',
  emergency_contact_phone TEXT NOT NULL DEFAULT '',
  verification_status TEXT NOT NULL DEFAULT 'NOT_SUBMITTED',
  availability_status TEXT NOT NULL DEFAULT 'OFFLINE',
  operational_state TEXT NOT NULL DEFAULT 'OFFLINE',
  location_permission_granted BOOLEAN NOT NULL DEFAULT FALSE,
  approved_at TIMESTAMPTZ,
  approved_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  rejected_at TIMESTAMPTZ,
  rejection_reason TEXT,
  suspended_at TIMESTAMPTZ,
  suspension_reason TEXT,
  last_active_at TIMESTAMPTZ,
  idle_since_at TIMESTAMPTZ,
  completed_deliveries_count INTEGER NOT NULL DEFAULT 0,
  declined_offers_count INTEGER NOT NULL DEFAULT 0,
  expired_offers_count INTEGER NOT NULL DEFAULT 0,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE rider_profiles ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE rider_profiles ADD COLUMN IF NOT EXISTS completed_deliveries_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE rider_profiles ADD COLUMN IF NOT EXISTS declined_offers_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE rider_profiles ADD COLUMN IF NOT EXISTS expired_offers_count INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS rider_latest_location (
  rider_id TEXT PRIMARY KEY REFERENCES rider_profiles(id) ON DELETE CASCADE,
  latitude DOUBLE PRECISION NOT NULL,
  longitude DOUBLE PRECISION NOT NULL,
  accuracy_meters DOUBLE PRECISION NOT NULL DEFAULT 15,
  heading_degrees DOUBLE PRECISION,
  speed_mps DOUBLE PRECISION,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  active_delivery_id TEXT
);

CREATE TABLE IF NOT EXISTS rider_location_history (
  id TEXT PRIMARY KEY,
  rider_id TEXT NOT NULL REFERENCES rider_profiles(id) ON DELETE CASCADE,
  latitude DOUBLE PRECISION NOT NULL,
  longitude DOUBLE PRECISION NOT NULL,
  accuracy_meters DOUBLE PRECISION NOT NULL DEFAULT 15,
  heading_degrees DOUBLE PRECISION,
  speed_mps DOUBLE PRECISION,
  active_delivery_id TEXT,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE delivery_requests ADD COLUMN IF NOT EXISTS rider_id TEXT REFERENCES rider_profiles(id) ON DELETE SET NULL;
ALTER TABLE delivery_requests ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMPTZ;
ALTER TABLE delivery_requests ADD COLUMN IF NOT EXISTS arrived_pickup_at TIMESTAMPTZ;
ALTER TABLE delivery_requests ADD COLUMN IF NOT EXISTS picked_up_at TIMESTAMPTZ;
ALTER TABLE delivery_requests ADD COLUMN IF NOT EXISTS arrived_dropoff_at TIMESTAMPTZ;
ALTER TABLE delivery_requests ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;
ALTER TABLE delivery_requests ADD COLUMN IF NOT EXISTS estimated_earnings_kobo INTEGER NOT NULL DEFAULT 60000;
ALTER TABLE delivery_requests ADD COLUMN IF NOT EXISTS emergency_status TEXT;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'delivery_requests'
      AND column_name = 'partner_id'
      AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE delivery_requests ALTER COLUMN partner_id DROP NOT NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_delivery_requests_rider ON delivery_requests (rider_id, status);

CREATE TABLE IF NOT EXISTS dispatch_cycles (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
  current_wave INTEGER NOT NULL DEFAULT 1,
  current_radius_meters INTEGER NOT NULL DEFAULT 2000,
  status TEXT NOT NULL DEFAULT 'SEARCHING',
  is_emergency_rescue BOOLEAN NOT NULL DEFAULT FALSE,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  next_wave_at TIMESTAMPTZ,
  assigned_rider_id TEXT REFERENCES rider_profiles(id) ON DELETE SET NULL,
  assigned_at TIMESTAMPTZ,
  escalation_reason TEXT,
  candidates_snapshot_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE dispatch_cycles ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE dispatch_cycles ADD COLUMN IF NOT EXISTS candidates_snapshot_json JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS delivery_offers (
  id TEXT PRIMARY KEY,
  dispatch_cycle_id TEXT NOT NULL REFERENCES dispatch_cycles(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  rider_id TEXT NOT NULL REFERENCES rider_profiles(id) ON DELETE CASCADE,
  dispatch_wave INTEGER NOT NULL DEFAULT 1,
  dispatch_source TEXT NOT NULL DEFAULT 'AUTO_WAVE',
  dispatched_by_admin_id TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING',
  estimated_pickup_seconds INTEGER NOT NULL DEFAULT 300,
  estimated_pickup_distance_meters INTEGER NOT NULL DEFAULT 1000,
  estimated_earnings_kobo INTEGER NOT NULL DEFAULT 60000,
  is_emergency_rescue BOOLEAN NOT NULL DEFAULT FALSE,
  ranking_summary TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  responded_at TIMESTAMPTZ,
  accepted_at TIMESTAMPTZ,
  declined_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_delivery_offers_rider_status ON delivery_offers (rider_id, status, expires_at);
CREATE INDEX IF NOT EXISTS idx_delivery_offers_order_status ON delivery_offers (order_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_delivery_offers_unique_active_rider_order
  ON delivery_offers (order_id, rider_id)
  WHERE status = 'PENDING';

CREATE TABLE IF NOT EXISTS dispatch_audit_events (
  id TEXT PRIMARY KEY,
  dispatch_cycle_id TEXT REFERENCES dispatch_cycles(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  dispatch_wave INTEGER,
  rider_id TEXT REFERENCES rider_profiles(id) ON DELETE SET NULL,
  details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_dispatch_audit_order ON dispatch_audit_events (order_id, created_at DESC);

-- 7. Enable RLS on newly created backend-owned tables
ALTER TABLE auth_otp_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE business_order_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE rider_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE rider_latest_location ENABLE ROW LEVEL SECURITY;
ALTER TABLE rider_location_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE dispatch_cycles ENABLE ROW LEVEL SECURITY;
ALTER TABLE delivery_offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE dispatch_audit_events ENABLE ROW LEVEL SECURITY;

-- 8. Private Supabase Realtime broadcast authorization policies
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'realtime'
      AND table_name = 'messages'
  ) THEN
    BEGIN
      DROP POLICY IF EXISTS nitosi_order_private_realtime_read ON realtime.messages;
      CREATE POLICY nitosi_order_private_realtime_read
        ON realtime.messages
        FOR SELECT
        TO authenticated
        USING (
          realtime.topic() = ('order:' || COALESCE(auth.jwt() ->> 'order_id', ''))
          OR realtime.topic() = ('org:' || COALESCE(auth.jwt() ->> 'organisation_id', ''))
        );
    EXCEPTION
      WHEN insufficient_privilege OR undefined_function OR undefined_object THEN
        RAISE NOTICE 'Could not create realtime.messages SELECT policy from migration role; run CREATE POLICY nitosi_order_private_realtime_read in Supabase SQL Editor.';
    END;
  END IF;
END $$;
