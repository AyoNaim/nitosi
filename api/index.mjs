// src/server/vercelHandler.ts
import "dotenv/config";

// src/server/db/client.ts
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
var dbInstance = null;
function getDbPath() {
  if (process.env.NITOSI_DB_PATH) {
    return process.env.NITOSI_DB_PATH;
  }
  if (process.env.VERCEL || process.env.VERCEL_ENV) {
    const tmpDir = os.tmpdir();
    if (!fs.existsSync(tmpDir)) {
      fs.mkdirSync(tmpDir, { recursive: true });
    }
    return path.join(tmpDir, "nitosi.sqlite");
  }
  const dataDir = path.resolve(process.cwd(), ".data");
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
  return path.join(dataDir, "nitosi.sqlite");
}
function getDb() {
  if (dbInstance) {
    return dbInstance;
  }
  const dbPath = getDbPath();
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA foreign_keys = ON;");
  if (dbPath !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
  }
  dbInstance = db;
  return db;
}
function withTransaction(fn) {
  const db = getDb();
  db.exec("BEGIN IMMEDIATE;");
  try {
    const result = fn(db);
    db.exec("COMMIT;");
    return result;
  } catch (err) {
    try {
      db.exec("ROLLBACK;");
    } catch {
    }
    throw err;
  }
}

// src/server/db/migrations.ts
var MIGRATIONS = [
  {
    id: "001_initial_schema",
    sql: `
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        full_name TEXT NOT NULL,
        phone TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('CUSTOMER', 'MERCHANT_OWNER', 'MERCHANT_STAFF', 'ADMIN')),
        default_area TEXT NOT NULL DEFAULT 'Oke-Fia',
        saved_address TEXT NOT NULL DEFAULT '',
        notify_sms INTEGER NOT NULL DEFAULT 1,
        notify_email INTEGER NOT NULL DEFAULT 1,
        is_suspended INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS organisations (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        slug TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS organisation_memberships (
        id TEXT PRIMARY KEY,
        organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('MERCHANT_OWNER', 'MERCHANT_STAFF')),
        created_at TEXT NOT NULL,
        UNIQUE(organisation_id, user_id)
      );

      CREATE TABLE IF NOT EXISTS businesses (
        id TEXT PRIMARY KEY,
        organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        type TEXT NOT NULL CHECK (type IN ('PHARMACY', 'RESTAURANT', 'LOCAL_BUSINESS')),
        category_label TEXT NOT NULL,
        tagline TEXT NOT NULL,
        description TEXT NOT NULL,
        verification_status TEXT NOT NULL DEFAULT 'PENDING_REVIEW'
          CHECK (verification_status IN ('VERIFIED', 'PENDING_REVIEW', 'UNVERIFIED', 'SUSPENDED')),
        pcn_license_ref TEXT,
        superintendent_pharmacist TEXT,
        area TEXT NOT NULL,
        address TEXT NOT NULL,
        landmark TEXT NOT NULL DEFAULT '',
        latitude REAL NOT NULL,
        longitude REAL NOT NULL,
        phone TEXT NOT NULL,
        email TEXT NOT NULL,
        hero_image_url TEXT NOT NULL,
        is_featured INTEGER NOT NULL DEFAULT 0,
        hours_verified INTEGER NOT NULL DEFAULT 0,
        average_response_minutes INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS business_hours (
        id TEXT PRIMARY KEY,
        business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
        day_of_week INTEGER NOT NULL CHECK (day_of_week >= 0 AND day_of_week <= 6),
        open_time TEXT NOT NULL,
        close_time TEXT NOT NULL,
        is_closed INTEGER NOT NULL DEFAULT 0,
        UNIQUE(business_id, day_of_week)
      );

      CREATE TABLE IF NOT EXISTS business_verifications (
        id TEXT PRIMARY KEY,
        business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
        submitted_license_ref TEXT NOT NULL DEFAULT '',
        submitted_pharmacist_name TEXT NOT NULL DEFAULT '',
        reviewer_id TEXT REFERENCES users(id),
        decision_status TEXT NOT NULL CHECK (decision_status IN ('VERIFIED', 'PENDING_REVIEW', 'UNVERIFIED', 'SUSPENDED')),
        review_note TEXT NOT NULL DEFAULT '',
        reviewed_at TEXT
      );

      CREATE TABLE IF NOT EXISTS pharmacy_products (
        id TEXT PRIMARY KEY,
        business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        generic_name TEXT NOT NULL DEFAULT '',
        strength_or_pack TEXT NOT NULL,
        category TEXT NOT NULL,
        requires_pharmacist_review INTEGER NOT NULL DEFAULT 0,
        availability_confidence TEXT NOT NULL DEFAULT 'UNVERIFIED'
          CHECK (availability_confidence IN ('PROVIDER_CONFIRMED', 'AWAITING_CONFIRMATION', 'UNVERIFIED', 'UNAVAILABLE')),
        indicative_price_kobo INTEGER,
        last_confirmed_at TEXT,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS availability_enquiries (
        id TEXT PRIMARY KEY,
        reference_code TEXT NOT NULL UNIQUE,
        customer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
        pharmacy_product_id TEXT REFERENCES pharmacy_products(id) ON DELETE SET NULL,
        requested_query TEXT NOT NULL,
        quantity_requested INTEGER NOT NULL DEFAULT 1,
        customer_note TEXT NOT NULL DEFAULT '',
        fulfilment_preference TEXT NOT NULL CHECK (fulfilment_preference IN ('COLLECTION', 'DELIVERY')),
        status TEXT NOT NULL DEFAULT 'PENDING'
          CHECK (status IN ('PENDING', 'RESPONDED', 'CONFIRMED_AVAILABLE', 'UNAVAILABLE', 'EXPIRED', 'CANCELLED')),
        expires_at TEXT NOT NULL,
        responded_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS enquiry_responses (
        id TEXT PRIMARY KEY,
        enquiry_id TEXT NOT NULL UNIQUE REFERENCES availability_enquiries(id) ON DELETE CASCADE,
        responder_user_id TEXT NOT NULL REFERENCES users(id),
        responder_name TEXT NOT NULL,
        status_set TEXT NOT NULL CHECK (status_set IN ('RESPONDED', 'CONFIRMED_AVAILABLE', 'UNAVAILABLE')),
        availability_confidence TEXT NOT NULL CHECK (availability_confidence IN ('PROVIDER_CONFIRMED', 'AWAITING_CONFIRMATION', 'UNVERIFIED', 'UNAVAILABLE')),
        quoted_price_kobo INTEGER,
        collection_ready_text TEXT,
        eligible_for_local_delivery INTEGER NOT NULL DEFAULT 0,
        pharmacist_note TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS menu_items (
        id TEXT PRIMARY KEY,
        business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
        menu_category TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        price_kobo INTEGER NOT NULL CHECK (price_kobo > 0),
        prep_time_minutes INTEGER NOT NULL DEFAULT 20,
        is_available INTEGER NOT NULL DEFAULT 1,
        dietary_note TEXT,
        image_url TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY,
        order_number TEXT NOT NULL UNIQUE,
        customer_id TEXT NOT NULL REFERENCES users(id),
        business_id TEXT NOT NULL REFERENCES businesses(id),
        fulfilment_method TEXT NOT NULL CHECK (fulfilment_method IN ('DELIVERY', 'COLLECTION')),
        delivery_area TEXT NOT NULL,
        delivery_address TEXT NOT NULL,
        delivery_instructions TEXT NOT NULL DEFAULT '',
        subtotal_kobo INTEGER NOT NULL,
        delivery_fee_kobo INTEGER NOT NULL,
        service_fee_kobo INTEGER NOT NULL,
        total_kobo INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING'
          CHECK (status IN ('PENDING', 'ACCEPTED', 'PREPARING', 'READY', 'OUT_FOR_DELIVERY', 'DELIVERED', 'REJECTED', 'CANCELLED', 'PAYMENT_FAILED')),
        payment_status TEXT NOT NULL DEFAULT 'PENDING'
          CHECK (payment_status IN ('PENDING', 'INITIALIZED', 'PAID', 'FAILED', 'REFUNDED')),
        payment_provider TEXT NOT NULL CHECK (payment_provider IN ('FLUTTERWAVE', 'PAYSTACK')),
        payment_reference TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS order_items (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        menu_item_id TEXT NOT NULL REFERENCES menu_items(id),
        item_name TEXT NOT NULL,
        unit_price_kobo INTEGER NOT NULL,
        quantity INTEGER NOT NULL CHECK (quantity > 0),
        line_total_kobo INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS order_status_history (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        status TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        actor_name TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS delivery_partners (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        phone TEXT NOT NULL,
        zone TEXT NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS delivery_requests (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
        partner_id TEXT NOT NULL REFERENCES delivery_partners(id),
        status TEXT NOT NULL CHECK (status IN ('REQUESTED', 'ASSIGNED', 'PICKED_UP', 'IN_TRANSIT', 'DELIVERED', 'ISSUE_REPORTED')),
        estimated_minutes INTEGER NOT NULL DEFAULT 30,
        proof_note TEXT,
        issue_report TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS payments (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
        provider TEXT NOT NULL CHECK (provider IN ('FLUTTERWAVE', 'PAYSTACK')),
        reference TEXT NOT NULL UNIQUE,
        amount_kobo INTEGER NOT NULL,
        currency TEXT NOT NULL DEFAULT 'NGN',
        status TEXT NOT NULL CHECK (status IN ('PENDING', 'INITIALIZED', 'PAID', 'FAILED', 'REFUNDED')),
        gateway_transaction_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS payment_webhook_events (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        event_id TEXT NOT NULL UNIQUE,
        reference TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        verified INTEGER NOT NULL DEFAULT 0,
        processed_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS notifications (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        category TEXT NOT NULL CHECK (category IN ('ENQUIRY', 'ORDER', 'SYSTEM')),
        is_read INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS support_tickets (
        id TEXT PRIMARY KEY,
        reference_code TEXT NOT NULL UNIQUE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        subject TEXT NOT NULL,
        category TEXT NOT NULL CHECK (category IN ('ENQUIRY_ISSUE', 'ORDER_DELIVERY', 'VERIFICATION', 'PAYMENT', 'GENERAL')),
        description TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'IN_PROGRESS', 'RESOLVED')),
        resolution_note TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        actor_id TEXT NOT NULL,
        actor_email TEXT NOT NULL,
        actor_role TEXT NOT NULL,
        action TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        details TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS system_configurations (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        description TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS background_jobs (
        id TEXT PRIMARY KEY,
        job_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED')),
        attempts INTEGER NOT NULL DEFAULT 0,
        run_at TEXT NOT NULL,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS analytics_events (
        id TEXT PRIMARY KEY,
        event_name TEXT NOT NULL,
        actor_role TEXT,
        metadata_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_businesses_type_area ON businesses(type, area);
      CREATE INDEX IF NOT EXISTS idx_businesses_org ON businesses(organisation_id);
      CREATE INDEX IF NOT EXISTS idx_pharmacy_products_biz ON pharmacy_products(business_id);
      CREATE INDEX IF NOT EXISTS idx_enquiries_biz_status ON availability_enquiries(business_id, status);
      CREATE INDEX IF NOT EXISTS idx_enquiries_customer ON availability_enquiries(customer_id);
      CREATE INDEX IF NOT EXISTS idx_orders_biz_status ON orders(business_id, status);
      CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id);
      CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, is_read);
      CREATE INDEX IF NOT EXISTS idx_jobs_status_run ON background_jobs(status, run_at);
    `
  },
  {
    id: "002_fts5_search",
    sql: `
      CREATE VIRTUAL TABLE IF NOT EXISTS search_index USING fts5(
        entity_id UNINDEXED,
        entity_type UNINDEXED,
        business_id UNINDEXED,
        title,
        subtitle,
        area,
        tokenize = 'porter unicode61'
      );
    `
  },
  {
    id: "003_pharmaceutical_ordering",
    disableForeignKeys: true,
    sql: `
      CREATE TABLE pharmacy_products_new (
        id TEXT PRIMARY KEY,
        business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        brand TEXT NOT NULL DEFAULT '',
        generic_name TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        image_url TEXT,
        strength_or_pack TEXT NOT NULL,
        category TEXT NOT NULL,
        requires_pharmacist_review INTEGER NOT NULL DEFAULT 0,
        requires_prescription INTEGER NOT NULL DEFAULT 0,
        regulatory_classification TEXT NOT NULL DEFAULT 'NOT_APPROVED'
          CHECK (regulatory_classification IN (
            'ELIGIBLE_ORDINARY',
            'REQUIRES_PHARMACIST_REVIEW',
            'REQUIRES_PRESCRIPTION',
            'PROHIBITED_CONTROLLED',
            'NOT_APPROVED'
          )),
        listing_status TEXT NOT NULL DEFAULT 'PENDING_ADMIN_APPROVAL'
          CHECK (listing_status IN ('ACTIVE', 'PAUSED', 'PENDING_ADMIN_APPROVAL')),
        availability_confidence TEXT NOT NULL DEFAULT 'UNVERIFIED'
          CHECK (availability_confidence IN ('PROVIDER_CONFIRMED', 'AWAITING_CONFIRMATION', 'UNVERIFIED', 'UNAVAILABLE')),
        indicative_price_kobo INTEGER,
        stock_quantity INTEGER NOT NULL DEFAULT 15 CHECK (stock_quantity >= 0),
        last_confirmed_at TEXT,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      INSERT INTO pharmacy_products_new (
        id, business_id, name, brand, generic_name, description, image_url,
        strength_or_pack, category, requires_pharmacist_review, requires_prescription,
        regulatory_classification, listing_status, availability_confidence,
        indicative_price_kobo, stock_quantity, last_confirmed_at, notes, created_at, updated_at
      )
      SELECT
        id,
        business_id,
        name,
        CASE
          WHEN name LIKE 'Coartem%' THEN 'Novartis'
          WHEN name LIKE 'Emzor%' THEN 'Emzor'
          WHEN name LIKE 'Lantus%' THEN 'Sanofi'
          WHEN name LIKE 'Augmentin%' THEN 'GSK'
          WHEN name LIKE 'Ventolin%' THEN 'GSK'
          WHEN name LIKE 'Vitamin%' THEN 'Vitabiotics'
          ELSE 'Licensed Formulary'
        END,
        generic_name,
        notes,
        '/src/assets/images/pharm_alafia_counter.jpg',
        strength_or_pack,
        category,
        requires_pharmacist_review,
        CASE
          WHEN name LIKE 'Augmentin%' OR name LIKE 'Lantus%' OR name LIKE 'Ventolin%' THEN 1
          ELSE 0
        END,
        CASE
          WHEN name LIKE 'Augmentin%' OR name LIKE 'Lantus%' OR name LIKE 'Ventolin%' THEN 'REQUIRES_PRESCRIPTION'
          WHEN requires_pharmacist_review = 1 THEN 'REQUIRES_PHARMACIST_REVIEW'
          WHEN availability_confidence = 'UNVERIFIED' THEN 'NOT_APPROVED'
          ELSE 'ELIGIBLE_ORDINARY'
        END,
        CASE
          WHEN availability_confidence = 'UNVERIFIED' THEN 'PENDING_ADMIN_APPROVAL'
          ELSE 'ACTIVE'
        END,
        availability_confidence,
        indicative_price_kobo,
        CASE WHEN availability_confidence = 'UNAVAILABLE' THEN 0 ELSE 18 END,
        last_confirmed_at,
        notes,
        created_at,
        updated_at
      FROM pharmacy_products;

      DROP TABLE pharmacy_products;
      ALTER TABLE pharmacy_products_new RENAME TO pharmacy_products;
      CREATE INDEX IF NOT EXISTS idx_pharmacy_products_biz ON pharmacy_products(business_id);

      CREATE TABLE orders_new (
        id TEXT PRIMARY KEY,
        order_number TEXT NOT NULL UNIQUE,
        order_category TEXT NOT NULL DEFAULT 'RESTAURANT' CHECK (order_category IN ('PHARMACY', 'RESTAURANT')),
        customer_id TEXT NOT NULL REFERENCES users(id),
        business_id TEXT NOT NULL REFERENCES businesses(id),
        fulfilment_method TEXT NOT NULL CHECK (fulfilment_method IN ('DELIVERY', 'COLLECTION')),
        delivery_area TEXT NOT NULL,
        delivery_address TEXT NOT NULL,
        delivery_instructions TEXT NOT NULL DEFAULT '',
        requires_pharmacist_confirmation INTEGER NOT NULL DEFAULT 0,
        requires_prescription_validation INTEGER NOT NULL DEFAULT 0,
        prescription_reference TEXT,
        prescription_verified INTEGER NOT NULL DEFAULT 0,
        subtotal_kobo INTEGER NOT NULL,
        delivery_fee_kobo INTEGER NOT NULL,
        service_fee_kobo INTEGER NOT NULL,
        total_kobo INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING'
          CHECK (status IN (
            'PENDING',
            'AWAITING_PHARMACY_CONFIRMATION',
            'AWAITING_PRESCRIPTION_VERIFICATION',
            'ACCEPTED',
            'PREPARING',
            'READY',
            'READY_FOR_COLLECTION',
            'READY_FOR_DISPATCH',
            'OUT_FOR_DELIVERY',
            'DELIVERED',
            'REJECTED',
            'CANCELLED',
            'PAYMENT_FAILED',
            'REFUND_PENDING',
            'REFUNDED'
          )),
        payment_status TEXT NOT NULL DEFAULT 'PENDING'
          CHECK (payment_status IN ('PENDING', 'INITIALIZED', 'PAID', 'FAILED', 'REFUNDED')),
        payment_provider TEXT NOT NULL CHECK (payment_provider IN ('FLUTTERWAVE', 'PAYSTACK')),
        payment_reference TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      INSERT INTO orders_new (
        id, order_number, order_category, customer_id, business_id, fulfilment_method,
        delivery_area, delivery_address, delivery_instructions,
        requires_pharmacist_confirmation, requires_prescription_validation,
        prescription_reference, prescription_verified,
        subtotal_kobo, delivery_fee_kobo, service_fee_kobo, total_kobo,
        status, payment_status, payment_provider, payment_reference, created_at, updated_at
      )
      SELECT
        o.id,
        o.order_number,
        CASE WHEN b.type = 'PHARMACY' THEN 'PHARMACY' ELSE 'RESTAURANT' END,
        o.customer_id,
        o.business_id,
        o.fulfilment_method,
        o.delivery_area,
        o.delivery_address,
        o.delivery_instructions,
        0,
        0,
        NULL,
        0,
        o.subtotal_kobo,
        o.delivery_fee_kobo,
        o.service_fee_kobo,
        o.total_kobo,
        o.status,
        o.payment_status,
        o.payment_provider,
        o.payment_reference,
        o.created_at,
        o.updated_at
      FROM orders o
      JOIN businesses b ON b.id = o.business_id;

      DROP TABLE orders;
      ALTER TABLE orders_new RENAME TO orders;
      CREATE INDEX IF NOT EXISTS idx_orders_biz_status ON orders(business_id, status);
      CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id);

      CREATE TABLE order_items_new (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        menu_item_id TEXT REFERENCES menu_items(id),
        pharmacy_product_id TEXT REFERENCES pharmacy_products(id),
        item_name TEXT NOT NULL,
        unit_price_kobo INTEGER NOT NULL,
        quantity INTEGER NOT NULL CHECK (quantity > 0),
        line_total_kobo INTEGER NOT NULL,
        CHECK (menu_item_id IS NOT NULL OR pharmacy_product_id IS NOT NULL)
      );

      INSERT INTO order_items_new (id, order_id, menu_item_id, pharmacy_product_id, item_name, unit_price_kobo, quantity, line_total_kobo)
      SELECT id, order_id, menu_item_id, NULL, item_name, unit_price_kobo, quantity, line_total_kobo
      FROM order_items;

      DROP TABLE order_items;
      ALTER TABLE order_items_new RENAME TO order_items;

      ALTER TABLE delivery_requests ADD COLUMN is_approaching_destination INTEGER NOT NULL DEFAULT 0;

      UPDATE businesses
      SET description = REPLACE(description, 'Nitosi', 'N\xEDt\xF2s\xED')
      WHERE description LIKE '%Nitosi%';

      UPDATE system_configurations
      SET value = 'true',
          description = 'Regulatory gate (PCN Electronic Pharmacy Regulations 2026): sandbox demo enabled when true; must stay disabled in live production until PCN aggregator registration is confirmed.'
      WHERE key = 'pharmacy_online_checkout_enabled';
    `
  },
  {
    id: "004_v2_auth_intents_and_real_imagery",
    sql: `
      CREATE TABLE IF NOT EXISTS oauth_accounts (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        provider TEXT NOT NULL CHECK (provider IN ('GOOGLE')),
        provider_subject TEXT NOT NULL,
        email TEXT NOT NULL COLLATE NOCASE,
        email_verified INTEGER NOT NULL DEFAULT 0,
        avatar_url TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(provider, provider_subject)
      );
      CREATE INDEX IF NOT EXISTS idx_oauth_accounts_user ON oauth_accounts(user_id);

      CREATE TABLE IF NOT EXISTS oauth_states (
        state TEXT PRIMARY KEY,
        nonce TEXT NOT NULL,
        code_verifier TEXT NOT NULL,
        redirect_uri TEXT NOT NULL,
        return_route TEXT NOT NULL DEFAULT 'home',
        intent_id TEXT,
        flow_mode TEXT NOT NULL DEFAULT 'popup',
        expires_at TEXT NOT NULL,
        consumed_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS oauth_handoffs (
        code TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        intent_id TEXT,
        return_route TEXT NOT NULL DEFAULT 'home',
        is_new_account INTEGER NOT NULL DEFAULT 0,
        linked_existing_account INTEGER NOT NULL DEFAULT 0,
        expires_at TEXT NOT NULL,
        consumed_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS purchase_intents (
        id TEXT PRIMARY KEY,
        intent_type TEXT NOT NULL CHECK (intent_type IN ('DIRECT_CHECKOUT', 'CART_CHECKOUT', 'PHARMACY_ENQUIRY')),
        user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
        business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
        business_slug TEXT NOT NULL,
        return_route TEXT NOT NULL DEFAULT 'business-detail',
        payload_json TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        consumed_order_id TEXT REFERENCES orders(id) ON DELETE SET NULL,
        consumed_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_purchase_intents_expires ON purchase_intents(expires_at);

      ALTER TABLE orders ADD COLUMN idempotency_key TEXT;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_customer_idempotency
        ON orders(customer_id, idempotency_key)
        WHERE idempotency_key IS NOT NULL;

      UPDATE businesses SET hero_image_url = '/src/assets/images/pharm_oluyole_store.jpg'
        WHERE slug = 'oluyole-care-pharmacy-oke-fia' OR hero_image_url LIKE '%pharmacy_interior_modern%';
      UPDATE businesses SET hero_image_url = '/src/assets/images/pharm_alafia_counter.jpg'
        WHERE slug = 'alafia-communal-pharmacy-olaiya' OR hero_image_url LIKE '%pharmacy_apothecary_care%';
      UPDATE businesses SET hero_image_url = '/src/assets/images/pharm_ibukun_dispensary.jpg'
        WHERE slug = 'ibukun-oluwa-pharmacy-oja-oba';
      UPDATE businesses SET hero_image_url = '/src/assets/images/rest_oriolokun_dining.jpg'
        WHERE slug = 'ori-olokun-heritage-kitchen-dada-estate' OR hero_image_url LIKE '%restaurant_nigerian_bistro%';
      UPDATE businesses SET hero_image_url = '/src/assets/images/rest_asawa_grill.jpg'
        WHERE slug = 'asawa-contemporary-bistro-lameco' OR hero_image_url LIKE '%restaurant_artisan_kitchen%';
      UPDATE businesses SET hero_image_url = '/src/assets/images/local_odua_botanical.jpg'
        WHERE slug = 'odua-botanical-home-goods-alekuwodo' OR hero_image_url LIKE '%hero_osogbo_commerce%';

      UPDATE pharmacy_products SET image_url = '/src/assets/images/prod_coartem_blister.jpg' WHERE name LIKE 'Coartem%';
      UPDATE pharmacy_products SET image_url = '/src/assets/images/prod_paracetamol_pack.jpg' WHERE name LIKE 'Emzor Paracetamol%';
      UPDATE pharmacy_products SET image_url = '/src/assets/images/prod_insulin_pen.jpg' WHERE name LIKE 'Lantus%';
      UPDATE pharmacy_products SET image_url = '/src/assets/images/prod_tramadol_restricted.jpg' WHERE name LIKE 'Tramadol%';
      UPDATE pharmacy_products SET image_url = '/src/assets/images/prod_augmentin_pack.jpg' WHERE name LIKE 'Augmentin%';
      UPDATE pharmacy_products SET image_url = '/src/assets/images/prod_ors_zinc.jpg' WHERE name LIKE 'ORS%';
      UPDATE pharmacy_products SET image_url = '/src/assets/images/prod_ventolin_inhaler.jpg' WHERE name LIKE 'Ventolin%';
      UPDATE pharmacy_products SET image_url = '/src/assets/images/prod_vitaminc_effervescent.jpg' WHERE name LIKE 'Vitamin C%';
      UPDATE pharmacy_products SET image_url = '/src/assets/images/pharm_alafia_counter.jpg'
        WHERE image_url LIKE '%17962122%' OR image_url IS NULL;

      UPDATE menu_items SET image_url = '/src/assets/images/menu_jollof_goat.jpg' WHERE name LIKE '%Jollof%';
      UPDATE menu_items SET image_url = '/src/assets/images/menu_iyan_egusi.jpg' WHERE name LIKE '%Iyan%';
      UPDATE menu_items SET image_url = '/src/assets/images/menu_zobo_drink.jpg' WHERE name LIKE '%Zobo%';
      UPDATE menu_items SET image_url = '/src/assets/images/menu_suya_platter.jpg' WHERE name LIKE '%Suya%';
      UPDATE menu_items SET image_url = '/src/assets/images/menu_ofada_rice.jpg' WHERE name LIKE '%Ofada%';
      UPDATE menu_items SET image_url = '/src/assets/images/menu_tigernut_drink.jpg' WHERE name LIKE '%Tigernut%';
      UPDATE menu_items SET image_url = '/src/assets/images/menu_jollof_goat.jpg'
        WHERE image_url LIKE '%17962122%' OR image_url IS NULL;
    `
  },
  {
    id: "005_ussd_discovery_and_stock_images",
    disableForeignKeys: true,
    sql: `
      -- 1. Support USSD guest customers (phone identity without invented email or password)
      CREATE TABLE users_new (
        id TEXT PRIMARY KEY,
        email TEXT UNIQUE COLLATE NOCASE,
        password_hash TEXT,
        full_name TEXT NOT NULL,
        phone TEXT NOT NULL,
        phone_normalized TEXT,
        is_ussd_guest INTEGER NOT NULL DEFAULT 0,
        role TEXT NOT NULL CHECK (role IN ('CUSTOMER', 'MERCHANT_OWNER', 'MERCHANT_STAFF', 'ADMIN')),
        default_area TEXT NOT NULL DEFAULT 'Oke-Fia',
        saved_address TEXT NOT NULL DEFAULT '',
        notify_sms INTEGER NOT NULL DEFAULT 1,
        notify_email INTEGER NOT NULL DEFAULT 1,
        is_suspended INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      INSERT INTO users_new (
        id, email, password_hash, full_name, phone, phone_normalized, is_ussd_guest,
        role, default_area, saved_address, notify_sms, notify_email, is_suspended, created_at, updated_at
      )
      SELECT
        id, email, password_hash, full_name, phone, NULL, 0,
        role, default_area, saved_address, notify_sms, notify_email, is_suspended, created_at, updated_at
      FROM users;

      DROP TABLE users;
      ALTER TABLE users_new RENAME TO users;
      CREATE INDEX IF NOT EXISTS idx_users_phone_normalized ON users(phone_normalized);

      -- 2. Extend businesses with is_demo flag and REJECTED status while preserving all real businesses
      CREATE TABLE businesses_new (
        id TEXT PRIMARY KEY,
        organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        type TEXT NOT NULL CHECK (type IN ('PHARMACY', 'RESTAURANT', 'LOCAL_BUSINESS')),
        category_label TEXT NOT NULL,
        tagline TEXT NOT NULL,
        description TEXT NOT NULL,
        verification_status TEXT NOT NULL DEFAULT 'PENDING_REVIEW'
          CHECK (verification_status IN ('VERIFIED', 'PENDING_REVIEW', 'UNVERIFIED', 'REJECTED', 'SUSPENDED')),
        pcn_license_ref TEXT,
        superintendent_pharmacist TEXT,
        area TEXT NOT NULL,
        address TEXT NOT NULL,
        landmark TEXT NOT NULL DEFAULT '',
        latitude REAL NOT NULL,
        longitude REAL NOT NULL,
        phone TEXT NOT NULL,
        email TEXT NOT NULL,
        hero_image_url TEXT NOT NULL,
        is_featured INTEGER NOT NULL DEFAULT 0,
        is_demo INTEGER NOT NULL DEFAULT 0,
        hours_verified INTEGER NOT NULL DEFAULT 0,
        average_response_minutes INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      INSERT INTO businesses_new (
        id, organisation_id, slug, name, type, category_label, tagline, description,
        verification_status, pcn_license_ref, superintendent_pharmacist,
        area, address, landmark, latitude, longitude, phone, email, hero_image_url,
        is_featured, is_demo, hours_verified, average_response_minutes, created_at, updated_at
      )
      SELECT
        id, organisation_id, slug, name, type, category_label, tagline, description,
        verification_status, pcn_license_ref, superintendent_pharmacist,
        area, address, landmark, latitude, longitude, phone, email, hero_image_url,
        CASE WHEN slug IN (
          'oluyole-care-pharmacy-oke-fia',
          'alafia-communal-pharmacy-olaiya',
          'ibukun-oluwa-pharmacy-oja-oba',
          'ori-olokun-heritage-kitchen-dada-estate',
          'asawa-contemporary-bistro-lameco',
          'odua-botanical-home-goods-alekuwodo'
        ) THEN 0 ELSE is_featured END,
        CASE WHEN slug IN (
          'oluyole-care-pharmacy-oke-fia',
          'alafia-communal-pharmacy-olaiya',
          'ibukun-oluwa-pharmacy-oja-oba',
          'ori-olokun-heritage-kitchen-dada-estate',
          'asawa-contemporary-bistro-lameco',
          'odua-botanical-home-goods-alekuwodo'
        ) THEN 1 ELSE 0 END,
        hours_verified, average_response_minutes, created_at, updated_at
      FROM businesses;

      DROP TABLE businesses;
      ALTER TABLE businesses_new RENAME TO businesses;
      CREATE INDEX IF NOT EXISTS idx_businesses_type_area ON businesses(type, area);
      CREATE INDEX IF NOT EXISTS idx_businesses_org ON businesses(organisation_id);
      CREATE INDEX IF NOT EXISTS idx_businesses_pub ON businesses(verification_status, is_demo);

      CREATE TABLE business_verifications_new (
        id TEXT PRIMARY KEY,
        business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
        submitted_license_ref TEXT NOT NULL DEFAULT '',
        submitted_pharmacist_name TEXT NOT NULL DEFAULT '',
        reviewer_id TEXT REFERENCES users(id),
        decision_status TEXT NOT NULL CHECK (decision_status IN ('VERIFIED', 'PENDING_REVIEW', 'UNVERIFIED', 'REJECTED', 'SUSPENDED')),
        review_note TEXT NOT NULL DEFAULT '',
        reviewed_at TEXT
      );

      INSERT INTO business_verifications_new
      SELECT id, business_id, submitted_license_ref, submitted_pharmacist_name, reviewer_id, decision_status, review_note, reviewed_at
      FROM business_verifications;

      DROP TABLE business_verifications;
      ALTER TABLE business_verifications_new RENAME TO business_verifications;

      -- 3. Track order channel (WEB vs USSD) and USSD session link on orders
      ALTER TABLE orders ADD COLUMN order_channel TEXT NOT NULL DEFAULT 'WEB' CHECK (order_channel IN ('WEB', 'USSD'));
      ALTER TABLE orders ADD COLUMN ussd_session_id TEXT;

      -- 4. Persistent network-mediated USSD sessions & idempotency callback log
      CREATE TABLE IF NOT EXISTS ussd_sessions (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL DEFAULT 'AFRICAS_TALKING',
        provider_session_id TEXT NOT NULL,
        phone_number TEXT NOT NULL,
        service_code TEXT NOT NULL,
        menu_state TEXT NOT NULL,
        context_json TEXT NOT NULL,
        last_input_seq INTEGER NOT NULL DEFAULT 0,
        order_id TEXT REFERENCES orders(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        UNIQUE(provider, provider_session_id)
      );
      CREATE INDEX IF NOT EXISTS idx_ussd_sessions_phone ON ussd_sessions(phone_number);
      CREATE INDEX IF NOT EXISTS idx_ussd_sessions_expires ON ussd_sessions(expires_at);

      CREATE TABLE IF NOT EXISTS ussd_callback_events (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        provider_session_id TEXT NOT NULL,
        input_seq INTEGER NOT NULL,
        raw_text TEXT NOT NULL,
        response_text TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(provider, provider_session_id, input_seq, raw_text)
      );

      -- 5. Migrate all stale /src/assets/images/* references to local public /images/*.jpg stock assets
      UPDATE businesses SET hero_image_url = REPLACE(hero_image_url, '/src/assets/images/', '/images/')
        WHERE hero_image_url LIKE '/src/assets/images/%';
      UPDATE pharmacy_products SET image_url = REPLACE(image_url, '/src/assets/images/', '/images/')
        WHERE image_url LIKE '/src/assets/images/%';
      UPDATE menu_items SET image_url = REPLACE(image_url, '/src/assets/images/', '/images/')
        WHERE image_url LIKE '/src/assets/images/%';
    `
  },
  {
    id: "006_exclusivity_verification_discovery",
    disableForeignKeys: true,
    sql: `
      -- 1. Server-side session table for genuine logout invalidation & expiry checking
      CREATE TABLE IF NOT EXISTS user_sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('CUSTOMER', 'MERCHANT_OWNER', 'MERCHANT_STAFF', 'ADMIN')),
        expires_at TEXT NOT NULL,
        revoked_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_user_sessions_user_active ON user_sessions(user_id, revoked_at, expires_at);

      -- 2. Enforce 1-to-1 user-to-organisation exclusivity at the DB boundary
      CREATE UNIQUE INDEX IF NOT EXISTS idx_org_memberships_user_unique ON organisation_memberships(user_id);

      -- 3. Expand businesses.verification_status to support PENDING & RESUBMISSION_REQUIRED without data loss
      CREATE TABLE businesses_v6 (
        id TEXT PRIMARY KEY,
        organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        type TEXT NOT NULL CHECK (type IN ('PHARMACY', 'RESTAURANT', 'LOCAL_BUSINESS')),
        category_label TEXT NOT NULL,
        tagline TEXT NOT NULL,
        description TEXT NOT NULL,
        verification_status TEXT NOT NULL DEFAULT 'UNVERIFIED'
          CHECK (verification_status IN (
            'UNVERIFIED', 'PENDING', 'PENDING_REVIEW', 'VERIFIED', 'REJECTED', 'RESUBMISSION_REQUIRED', 'SUSPENDED'
          )),
        pcn_license_ref TEXT,
        superintendent_pharmacist TEXT,
        area TEXT NOT NULL,
        address TEXT NOT NULL,
        landmark TEXT NOT NULL DEFAULT '',
        latitude REAL NOT NULL,
        longitude REAL NOT NULL,
        phone TEXT NOT NULL,
        email TEXT NOT NULL,
        hero_image_url TEXT NOT NULL,
        is_featured INTEGER NOT NULL DEFAULT 0,
        is_demo INTEGER NOT NULL DEFAULT 0,
        hours_verified INTEGER NOT NULL DEFAULT 0,
        average_response_minutes INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      INSERT INTO businesses_v6 (
        id, organisation_id, slug, name, type, category_label, tagline, description,
        verification_status, pcn_license_ref, superintendent_pharmacist,
        area, address, landmark, latitude, longitude, phone, email, hero_image_url,
        is_featured, is_demo, hours_verified, average_response_minutes, created_at, updated_at
      )
      SELECT
        id, organisation_id, slug, name, type, category_label, tagline, description,
        verification_status, pcn_license_ref, superintendent_pharmacist,
        area, address, landmark, latitude, longitude, phone, email, hero_image_url,
        is_featured, is_demo, hours_verified, average_response_minutes, created_at, updated_at
      FROM businesses;

      DROP TABLE businesses;
      ALTER TABLE businesses_v6 RENAME TO businesses;
      CREATE INDEX IF NOT EXISTS idx_businesses_type_area ON businesses(type, area);
      CREATE INDEX IF NOT EXISTS idx_businesses_org ON businesses(organisation_id);
      CREATE INDEX IF NOT EXISTS idx_businesses_pub ON businesses(verification_status, is_demo);
      CREATE INDEX IF NOT EXISTS idx_businesses_discovery_cursor ON businesses(verification_status, is_demo, created_at DESC, id DESC);

      -- 4. Expand business_verifications with minimal verification submission fields & timestamps
      CREATE TABLE business_verifications_v6 (
        id TEXT PRIMARY KEY,
        business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
        submitted_business_name TEXT NOT NULL DEFAULT '',
        submitted_category TEXT NOT NULL DEFAULT '',
        submitted_address TEXT NOT NULL DEFAULT '',
        submitted_area TEXT NOT NULL DEFAULT '',
        submitted_phone TEXT NOT NULL DEFAULT '',
        submitted_license_ref TEXT NOT NULL DEFAULT '',
        submitted_pharmacist_name TEXT NOT NULL DEFAULT '',
        submitted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
        submitted_at TEXT,
        reviewer_id TEXT REFERENCES users(id) ON DELETE SET NULL,
        decision_status TEXT NOT NULL CHECK (decision_status IN (
          'UNVERIFIED', 'PENDING', 'PENDING_REVIEW', 'VERIFIED', 'REJECTED', 'RESUBMISSION_REQUIRED', 'SUSPENDED'
        )),
        review_note TEXT NOT NULL DEFAULT '',
        reviewed_at TEXT
      );

      INSERT INTO business_verifications_v6 (
        id, business_id, submitted_business_name, submitted_category, submitted_address, submitted_area, submitted_phone,
        submitted_license_ref, submitted_pharmacist_name, submitted_by, submitted_at,
        reviewer_id, decision_status, review_note, reviewed_at
      )
      SELECT
        bv.id, bv.business_id, COALESCE(b.name, ''), COALESCE(b.type, ''), COALESCE(b.address, ''), COALESCE(b.area, ''), COALESCE(b.phone, ''),
        bv.submitted_license_ref, bv.submitted_pharmacist_name, NULL, bv.reviewed_at,
        bv.reviewer_id, bv.decision_status, bv.review_note, bv.reviewed_at
      FROM business_verifications bv
      LEFT JOIN businesses b ON b.id = bv.business_id;

      DROP TABLE business_verifications;
      ALTER TABLE business_verifications_v6 RENAME TO business_verifications;
      CREATE INDEX IF NOT EXISTS idx_business_verifications_biz ON business_verifications(business_id, reviewed_at DESC, submitted_at DESC);

      -- 5. Private verification photographs (stored in private object/file storage, metadata only in DB)
      CREATE TABLE IF NOT EXISTS business_verification_photos (
        id TEXT PRIMARY KEY,
        business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
        verification_id TEXT REFERENCES business_verifications(id) ON DELETE SET NULL,
        original_filename TEXT NOT NULL,
        mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
        size_bytes INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 5242880),
        storage_key TEXT NOT NULL UNIQUE,
        uploaded_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_verification_photos_biz ON business_verification_photos(business_id, verification_id);
    `
  }
];
function runMigrations(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);
  const appliedRows = db.prepare("SELECT id FROM schema_migrations").all();
  const applied = new Set(appliedRows.map((r) => r.id));
  for (const migration of MIGRATIONS) {
    if (!applied.has(migration.id)) {
      if (migration.disableForeignKeys) {
        db.exec("PRAGMA foreign_keys = OFF;");
      }
      db.exec("BEGIN IMMEDIATE;");
      try {
        db.exec(migration.sql);
        db.prepare("INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)").run(
          migration.id,
          (/* @__PURE__ */ new Date()).toISOString()
        );
        db.exec("COMMIT;");
      } catch (err) {
        db.exec("ROLLBACK;");
        throw err;
      } finally {
        if (migration.disableForeignKeys) {
          db.exec("PRAGMA foreign_keys = ON;");
        }
      }
    }
  }
}

// src/server/db/seed.ts
import crypto2 from "node:crypto";

// src/server/middleware/auth.ts
import crypto from "node:crypto";

// src/server/middleware/errorHandler.ts
import { ZodError } from "zod";
var AppError = class extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
};
var UnauthorizedError = class extends AppError {
  constructor(message = "Authentication required.") {
    super(401, "UNAUTHORIZED", message);
  }
};
var ForbiddenError = class extends AppError {
  constructor(message = "Forbidden.") {
    super(403, "FORBIDDEN", message);
  }
};
var NotFoundError = class extends AppError {
  constructor(message = "Resource not found.") {
    super(404, "NOT_FOUND", message);
  }
};
var ConflictError = class extends AppError {
  constructor(message = "Action violates current workflow state.") {
    super(409, "CONFLICT", message);
  }
};
function logObservedError(context, err) {
  const payload = {
    timestamp: (/* @__PURE__ */ new Date()).toISOString(),
    context,
    message: err instanceof Error ? err.message : String(err),
    stack: process.env.NODE_ENV !== "production" && err instanceof Error ? err.stack : void 0
  };
  console.error("[NITOSI_MONITOR]", JSON.stringify(payload));
}
function errorHandler(err, req, res, _next) {
  if (err instanceof ZodError) {
    res.status(400).json({
      error: {
        code: "VALIDATION_ERROR",
        message: err.issues[0]?.message || "Invalid request input.",
        issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message }))
      }
    });
    return;
  }
  if (err instanceof AppError) {
    if (err.statusCode >= 500) {
      logObservedError(`${req.method} ${req.path}`, err);
    }
    res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message
      }
    });
    return;
  }
  logObservedError(`${req.method} ${req.path}`, err);
  res.status(500).json({
    error: {
      code: "INTERNAL_ERROR",
      message: "An unexpected error occurred while processing your request."
    }
  });
}

// src/server/middleware/auth.ts
var FALLBACK_SESSION_SECRET = crypto.randomBytes(32).toString("hex");
var SESSION_COOKIE_NAME = "nitosi_session";
var SESSION_TTL_MS = 1e3 * 60 * 60 * 24 * 7;
function getSessionSecret() {
  return process.env.SESSION_SECRET?.trim() || FALLBACK_SESSION_SECRET;
}
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}
function verifyPassword(password, storedHash) {
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  try {
    const keyBuf = Buffer.from(keyHex, "hex");
    const derivedBuf = crypto.scryptSync(password, salt, 64);
    if (keyBuf.length !== derivedBuf.length) return false;
    return crypto.timingSafeEqual(keyBuf, derivedBuf);
  } catch {
    return false;
  }
}
function signAuthToken(userId, role) {
  const sid = crypto.randomUUID();
  const expMs = Date.now() + SESSION_TTL_MS;
  const createdAt = (/* @__PURE__ */ new Date()).toISOString();
  const expiresAt = new Date(expMs).toISOString();
  const db = getDb();
  db.prepare(
    `INSERT INTO user_sessions (id, user_id, role, expires_at, revoked_at, created_at)
     VALUES (?, ?, ?, ?, NULL, ?)`
  ).run(sid, userId, role, expiresAt, createdAt);
  const payload = {
    sub: userId,
    role,
    sid,
    exp: expMs
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", getSessionSecret()).update(payloadB64).digest("base64url");
  return `${payloadB64}.${sig}`;
}
function verifyAuthTokenSignature(token) {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payloadB64, sig] = parts;
  if (!payloadB64 || !sig) return null;
  const expectedSig = crypto.createHmac("sha256", getSessionSecret()).update(payloadB64).digest("base64url");
  try {
    const sigBuf = Buffer.from(sig, "utf8");
    const expectedBuf = Buffer.from(expectedSig, "utf8");
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      return null;
    }
    const decoded = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    if (!decoded.sub || !decoded.role || !decoded.sid || !decoded.exp || decoded.exp <= Date.now()) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}
function verifyAuthToken(token) {
  const decoded = verifyAuthTokenSignature(token);
  if (!decoded) return null;
  const db = getDb();
  const sessionRow = db.prepare(
    `SELECT id, user_id, revoked_at, expires_at
       FROM user_sessions
       WHERE id = ? AND user_id = ?
       LIMIT 1`
  ).get(decoded.sid, decoded.sub);
  if (!sessionRow || sessionRow.revoked_at !== null) {
    return null;
  }
  if (new Date(sessionRow.expires_at).getTime() <= Date.now()) {
    return null;
  }
  return decoded;
}
function revokeAuthSession(sessionId) {
  if (!sessionId) return;
  const db = getDb();
  db.prepare("UPDATE user_sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?").run(
    (/* @__PURE__ */ new Date()).toISOString(),
    sessionId
  );
}
function revokeAllUserSessions(userId) {
  const db = getDb();
  db.prepare("UPDATE user_sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE user_id = ?").run(
    (/* @__PURE__ */ new Date()).toISOString(),
    userId
  );
}
function parseCookies(cookieHeader) {
  const result = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}
function isHttpsRequest(req) {
  const proto = typeof req.headers["x-forwarded-proto"] === "string" ? req.headers["x-forwarded-proto"].split(",")[0]?.trim().toLowerCase() : "";
  return req.secure || proto === "https";
}
function setSessionCookie(req, res, token) {
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1e3);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    `Max-Age=${maxAgeSec}`
  ];
  if (isHttpsRequest(req)) {
    parts.push("SameSite=None", "Secure", "Partitioned");
  } else {
    parts.push("SameSite=Lax");
  }
  res.append("Set-Cookie", parts.join("; "));
}
function clearSessionCookie(req, res) {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "Max-Age=0"
  ];
  if (isHttpsRequest(req)) {
    parts.push("SameSite=None", "Secure", "Partitioned");
  } else {
    parts.push("SameSite=Lax");
  }
  res.append("Set-Cookie", parts.join("; "));
}
function isSafeCookieMutationRequest(req) {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return true;
  }
  const xRequestedWith = req.headers["x-requested-with"];
  const originHeader = typeof req.headers.origin === "string" ? req.headers.origin : null;
  const hostHeader = (typeof req.headers["x-forwarded-host"] === "string" ? req.headers["x-forwarded-host"].split(",")[0]?.trim() : null) || req.get("host") || "";
  if (originHeader) {
    try {
      const originHost = new URL(originHeader).host;
      if (hostHeader && originHost.toLowerCase() !== hostHeader.toLowerCase()) {
        return false;
      }
    } catch {
      return false;
    }
  }
  if (xRequestedWith === "fetch" || xRequestedWith === "XMLHttpRequest") {
    return true;
  }
  return Boolean(originHeader && hostHeader);
}
function loadAuthUserById(userId) {
  const db = getDb();
  const row = db.prepare(
    `SELECT u.id, u.email, u.full_name, u.phone, u.role, u.default_area, u.saved_address,
              u.notify_sms, u.notify_email, u.is_suspended, u.is_ussd_guest,
              m.organisation_id, o.name as organisation_name
       FROM users u
       LEFT JOIN organisation_memberships m ON m.user_id = u.id
       LEFT JOIN organisations o ON o.id = m.organisation_id
       WHERE u.id = ?
       LIMIT 1`
  ).get(userId);
  if (!row || row.is_suspended === 1 || row.is_ussd_guest === 1) {
    return null;
  }
  return {
    id: row.id,
    email: row.email || "",
    fullName: row.full_name,
    phone: row.phone,
    role: row.role,
    organisationId: row.organisation_id,
    organisationName: row.organisation_name,
    defaultArea: row.default_area,
    savedAddress: row.saved_address,
    notifySms: row.notify_sms === 1,
    notifyEmail: row.notify_email === 1
  };
}
function attachOptionalAuth(req, _res, next) {
  const header = req.headers.authorization;
  let token = null;
  let viaCookie = false;
  if (header && header.startsWith("Bearer ")) {
    token = header.slice("Bearer ".length).trim();
  } else {
    const cookies = parseCookies(req.headers.cookie);
    if (cookies[SESSION_COOKIE_NAME]) {
      token = cookies[SESSION_COOKIE_NAME];
      viaCookie = true;
    }
  }
  if (!token) {
    req.authUser = null;
    req.authSessionId = null;
    next();
    return;
  }
  if (viaCookie && !isSafeCookieMutationRequest(req)) {
    req.authUser = null;
    req.authSessionId = null;
    next();
    return;
  }
  const payload = verifyAuthToken(token);
  if (!payload) {
    req.authUser = null;
    req.authSessionId = null;
    next();
    return;
  }
  const user = loadAuthUserById(payload.sub);
  if (!user) {
    req.authUser = null;
    req.authSessionId = null;
    next();
    return;
  }
  req.authUser = user;
  req.authSessionId = payload.sid;
  next();
}
function rejectIfAuthenticated(req, actionLabel = "switch accounts") {
  if (!req.authUser) return;
  const roleLabel = req.authUser.role === "ADMIN" ? "an administrator" : req.authUser.role === "MERCHANT_OWNER" || req.authUser.role === "MERCHANT_STAFF" ? "a business account" : "an individual customer";
  throw new ConflictError(
    `You are currently signed in as ${roleLabel} (${req.authUser.email || req.authUser.fullName}). Log out before trying to ${actionLabel}.`
  );
}
function requireAuth(req, _res, next) {
  if (!req.authUser) {
    next(new UnauthorizedError("Please sign in to access this workspace."));
    return;
  }
  next();
}
function requireRole(...roles) {
  return (req, _res, next) => {
    if (!req.authUser) {
      next(new UnauthorizedError("Authentication required."));
      return;
    }
    if (!roles.includes(req.authUser.role)) {
      next(new ForbiddenError("You do not have permission for this action."));
      return;
    }
    next();
  };
}
function requireMerchantTenant(req) {
  if (!req.authUser) {
    throw new UnauthorizedError("Merchant authentication required.");
  }
  if (req.authUser.role !== "MERCHANT_OWNER" && req.authUser.role !== "MERCHANT_STAFF") {
    throw new ForbiddenError("Merchant workspace access only.");
  }
  if (!req.authUser.organisationId) {
    throw new ForbiddenError("No organisation membership linked to this account.");
  }
  return { user: req.authUser, organisationId: req.authUser.organisationId };
}

// src/server/db/seed.ts
function rebuildSearchIndex(db) {
  db.exec("DELETE FROM search_index;");
  const insert = db.prepare(
    "INSERT INTO search_index (entity_id, entity_type, business_id, title, subtitle, area) VALUES (?, ?, ?, ?, ?, ?)"
  );
  const businesses = db.prepare("SELECT id, type, name, category_label, tagline, area FROM businesses WHERE verification_status = 'VERIFIED'").all();
  for (const biz of businesses) {
    insert.run(biz.id, biz.type, biz.id, biz.name, `${biz.category_label} ${biz.tagline}`, biz.area);
  }
  const products = db.prepare(
    `SELECT p.id, p.business_id, p.name, p.brand, p.generic_name, p.category, b.area
       FROM pharmacy_products p
       JOIN businesses b ON b.id = p.business_id
       WHERE b.verification_status = 'VERIFIED'`
  ).all();
  for (const prod of products) {
    insert.run(
      prod.id,
      "PHARMACY_PRODUCT",
      prod.business_id,
      `${prod.name} ${prod.brand} ${prod.generic_name}`,
      prod.category,
      prod.area
    );
  }
  const menus = db.prepare(
    `SELECT m.id, m.business_id, m.name, m.description, m.menu_category, b.area
       FROM menu_items m
       JOIN businesses b ON b.id = m.business_id
       WHERE b.verification_status = 'VERIFIED'`
  ).all();
  for (const item of menus) {
    insert.run(
      item.id,
      "MENU_ITEM",
      item.business_id,
      item.name,
      `${item.menu_category} ${item.description}`,
      item.area
    );
  }
}
function shouldSeedDemoData() {
  const flag = process.env.NITOSI_SEED_DEMO?.trim().toLowerCase();
  if (flag === "true") return true;
  if (flag === "false") return false;
  return process.env.NODE_ENV !== "production";
}
function ensureBaseSystemConfigAndPartners(db) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const insertConfig = db.prepare(
    "INSERT OR IGNORE INTO system_configurations (key, value, description, updated_at) VALUES (?, ?, ?, ?)"
  );
  insertConfig.run("enquiry_expiry_minutes", "120", "Minutes before unanswered pharmacy availability enquiries automatically expire", now);
  insertConfig.run("service_fee_percent", "2.5", "Platform coordination fee percentage on eligible orders (capped at \u20A6450)", now);
  insertConfig.run("active_launch_city", "Osogbo, Osun State", "Primary operational launch market", now);
  insertConfig.run(
    "pharmacy_online_checkout_enabled",
    "true",
    "Regulatory gate (PCN Electronic Pharmacy Regulations 2026): sandbox demo enabled when true; must stay disabled in live production until PCN aggregator registration is confirmed.",
    now
  );
  const existingPartners = db.prepare("SELECT id FROM delivery_partners ORDER BY rowid ASC LIMIT 2").all();
  if (existingPartners.length >= 2) {
    return { partner1Id: existingPartners[0].id, partner2Id: existingPartners[1].id };
  }
  const partner1Id = crypto2.randomUUID();
  const partner2Id = crypto2.randomUUID();
  const insertPartner = db.prepare("INSERT INTO delivery_partners (id, name, phone, zone, is_active) VALUES (?, ?, ?, ?, 1)");
  insertPartner.run(partner1Id, "Osun Swift Dispatch (Central)", "+234 803 412 8890", "Oke-Fia / Olaiya / Oja Oba");
  insertPartner.run(partner2Id, "Aje Express Riders", "+234 805 719 3304", "Alekuwodo / Dada Estate / Lameco");
  return { partner1Id, partner2Id };
}
function seedInitialData(db) {
  const { partner1Id } = ensureBaseSystemConfigAndPartners(db);
  if (!shouldSeedDemoData()) {
    rebuildSearchIndex(db);
    return;
  }
  const existingBiz = db.prepare("SELECT COUNT(*) as count FROM businesses").get();
  if (existingBiz.count > 0) {
    ensureUpgradeDemoRecords(db);
    rebuildSearchIndex(db);
    return;
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const inTwoHours = new Date(Date.now() + 2 * 60 * 60 * 1e3).toISOString();
  const customerId = crypto2.randomUUID();
  const pharmOwner1Id = crypto2.randomUUID();
  const pharmOwner2Id = crypto2.randomUUID();
  const restOwner1Id = crypto2.randomUUID();
  const restOwner2Id = crypto2.randomUUID();
  const insertUser = db.prepare(
    `INSERT INTO users (id, email, password_hash, full_name, phone, role, default_area, saved_address, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  insertUser.run(
    customerId,
    "ada.customer@nitosi.ng",
    hashPassword("CustomerDemo2026!"),
    "Adesewa Ogunleye",
    "+234 806 341 9021",
    "CUSTOMER",
    "Oke-Fia",
    "Plot 14, Gbongan Road, near Oke-Fia Roundabout, Osogbo",
    now,
    now
  );
  insertUser.run(
    pharmOwner1Id,
    "pharmacist@oluyolecare.ng",
    hashPassword("MerchantDemo2026!"),
    "Pharm. Folake Oyekanmi",
    "+234 803 771 2045",
    "MERCHANT_OWNER",
    "Oke-Fia",
    "",
    now,
    now
  );
  insertUser.run(
    pharmOwner2Id,
    "desk@alafiacommunal.ng",
    hashPassword("MerchantDemo2026!"),
    "Pharm. Tunde Adeyemi",
    "+234 802 918 4410",
    "MERCHANT_OWNER",
    "Olaiya",
    "",
    now,
    now
  );
  insertUser.run(
    restOwner1Id,
    "kitchen@oriolokun.ng",
    hashPassword("MerchantDemo2026!"),
    "Chef Biodun Adebisi",
    "+234 809 551 7820",
    "MERCHANT_OWNER",
    "Dada Estate",
    "",
    now,
    now
  );
  insertUser.run(
    restOwner2Id,
    "orders@asawabistro.ng",
    hashPassword("MerchantDemo2026!"),
    "Kemi Afolabi",
    "+234 813 224 6109",
    "MERCHANT_OWNER",
    "Ring Road / Lameco",
    "",
    now,
    now
  );
  const orgPharm1 = crypto2.randomUUID();
  const orgPharm2 = crypto2.randomUUID();
  const orgPharm3 = crypto2.randomUUID();
  const orgRest1 = crypto2.randomUUID();
  const orgRest2 = crypto2.randomUUID();
  const orgLocal1 = crypto2.randomUUID();
  const insertOrg = db.prepare("INSERT INTO organisations (id, name, slug, created_at) VALUES (?, ?, ?, ?)");
  insertOrg.run(orgPharm1, "Oluyole Care Apothecary Ltd", "oluyole-care-org", now);
  insertOrg.run(orgPharm2, "Alafia Communal Pharmacy", "alafia-communal-org", now);
  insertOrg.run(orgPharm3, "Ibukun Oluwa Pharmacy", "ibukun-oluwa-org", now);
  insertOrg.run(orgRest1, "Ori-Olokun Heritage Kitchen", "ori-olokun-org", now);
  insertOrg.run(orgRest2, "Asawa Contemporary Bistro", "asawa-bistro-org", now);
  insertOrg.run(orgLocal1, "Odua Botanical & Home Goods", "odua-botanical-org", now);
  const insertMember = db.prepare(
    "INSERT INTO organisation_memberships (id, organisation_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)"
  );
  insertMember.run(crypto2.randomUUID(), orgPharm1, pharmOwner1Id, "MERCHANT_OWNER", now);
  insertMember.run(crypto2.randomUUID(), orgPharm2, pharmOwner2Id, "MERCHANT_OWNER", now);
  insertMember.run(crypto2.randomUUID(), orgRest1, restOwner1Id, "MERCHANT_OWNER", now);
  insertMember.run(crypto2.randomUUID(), orgRest2, restOwner2Id, "MERCHANT_OWNER", now);
  const bizPharm1 = crypto2.randomUUID();
  const bizPharm2 = crypto2.randomUUID();
  const bizPharm3 = crypto2.randomUUID();
  const bizRest1 = crypto2.randomUUID();
  const bizRest2 = crypto2.randomUUID();
  const bizLocal1 = crypto2.randomUUID();
  const insertBiz = db.prepare(
    `INSERT INTO businesses (
      id, organisation_id, slug, name, type, category_label, tagline, description,
      verification_status, pcn_license_ref, superintendent_pharmacist,
      area, address, landmark, latitude, longitude, phone, email, hero_image_url,
      is_featured, is_demo, hours_verified, average_response_minutes, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`
  );
  insertBiz.run(
    bizPharm1,
    orgPharm1,
    "oluyole-care-pharmacy-oke-fia",
    "Oluyole Care Pharmacy",
    "PHARMACY",
    "Community Pharmacy",
    "Verified prescription guidance, everyday wellness & rapid Osogbo dispatch.",
    "Licensed community pharmacy serving Oke-Fia and Government House axis with dedicated cold-chain storage, chronic care refills, and direct pharmacist availability checks.",
    "VERIFIED",
    "PCN-OS-2024-0184",
    "Pharm. Folake Oyekanmi (FPSN)",
    "Oke-Fia",
    "28 Alekuwodo-Oke Fia Link Road, Osogbo",
    "Opposite State Secretariat Annex Gate",
    7.7758,
    4.5452,
    "+234 803 771 2045",
    "care@oluyolecare.ng",
    "/images/pharm_oluyole_store.jpg",
    0,
    1,
    9,
    now,
    now
  );
  insertBiz.run(
    bizPharm2,
    orgPharm2,
    "alafia-communal-pharmacy-olaiya",
    "Alafia Communal Pharmacy",
    "PHARMACY",
    "Clinical & Paediatric Pharmacy",
    "Direct dispensary ordering and pharmacist checks for paediatric & family care.",
    "Positioned at the heart of Olaiya Junction. Every order or availability check is overseen by an on-duty pharmacist before leaving the counter.",
    "VERIFIED",
    "PCN-OS-2023-0912",
    "Pharm. Tunde Adeyemi",
    "Olaiya",
    "112 Station Road, Olaiya Junction, Osogbo",
    "Beside Olaiya Flyover North Ramp",
    7.7689,
    4.5571,
    "+234 802 918 4410",
    "desk@alafiacommunal.ng",
    "/images/pharm_alafia_counter.jpg",
    0,
    1,
    14,
    now,
    now
  );
  insertBiz.run(
    bizPharm3,
    orgPharm3,
    "ibukun-oluwa-pharmacy-oja-oba",
    "Ibukun Oluwa Pharmacy",
    "PHARMACY",
    "Neighbourhood Dispensary",
    "Evening-hours community dispensary near Oja Oba central axis.",
    "Serving Oja Oba and Isale Osun households. Provider license documentation is currently undergoing annual N\xEDt\xF2s\xED re-verification.",
    "PENDING_REVIEW",
    "PCN-OS-2025-PENDING",
    "Pharm. Segun Babalola",
    "Oja Oba",
    "74 Catholic Mission Road, Oja Oba, Osogbo",
    "Two minutes from Ataoja Palace Square",
    7.7621,
    4.5635,
    "+234 807 402 1955",
    "hello@ibukunpharmacy.ng",
    "/images/pharm_ibukun_dispensary.jpg",
    0,
    0,
    22,
    now,
    now
  );
  insertBiz.run(
    bizRest1,
    orgRest1,
    "ori-olokun-heritage-kitchen-dada-estate",
    "Ori-Olokun Heritage Kitchen",
    "RESTAURANT",
    "Contemporary Yoruba Kitchen",
    "Wood-fired party Jollof, pounded yam & slow-braised goat meat.",
    "Rooted in Osun culinary tradition with disciplined kitchen hygiene, sealed heat-retaining packaging, and direct local rider handoff.",
    "VERIFIED",
    null,
    null,
    "Dada Estate",
    "19 Oba Adesoji Aderemi Way, Dada Estate, Osogbo",
    "Adjacent to Dada Estate Community Hall",
    7.7845,
    4.5712,
    "+234 809 551 7820",
    "kitchen@oriolokun.ng",
    "/images/rest_oriolokun_dining.jpg",
    0,
    1,
    12,
    now,
    now
  );
  insertBiz.run(
    bizRest2,
    orgRest2,
    "asawa-contemporary-bistro-lameco",
    "Asawa Contemporary Bistro",
    "RESTAURANT",
    "Grills, Bowls & Artisanal Drinks",
    "Charred suya platters, herb rice bowls & cold-pressed hibiscus zobo.",
    "An independent Osogbo dining room along Ring Road offering freshly grilled proteins, roasted plantain platters, and house-brewed botanical beverages.",
    "VERIFIED",
    null,
    null,
    "Ring Road / Lameco",
    "42 Ring Road, Lameco Roundabout, Osogbo",
    "Opposite Lameco Fuel Station Plaza",
    7.7892,
    4.5398,
    "+234 813 224 6109",
    "orders@asawabistro.ng",
    "/images/rest_asawa_grill.jpg",
    0,
    1,
    10,
    now,
    now
  );
  insertBiz.run(
    bizLocal1,
    orgLocal1,
    "odua-botanical-home-goods-alekuwodo",
    "Odua Botanical & Home Goods",
    "LOCAL_BUSINESS",
    "Natural Care & Household Pantry",
    "Cold-pressed shea, black soap formulations & locally sourced provisions.",
    "Independent Osogbo maker of small-batch botanical skin care, raw Osun honey, and household essentials.",
    "VERIFIED",
    null,
    null,
    "Alekuwodo",
    "8B Fagbewesa Street, Alekuwodo, Osogbo",
    "Opposite Union Bank Annex",
    7.7724,
    4.5498,
    "+234 806 882 3100",
    "studio@oduabotanical.ng",
    "/images/local_odua_botanical.jpg",
    0,
    1,
    18,
    now,
    now
  );
  const insertHour = db.prepare(
    "INSERT INTO business_hours (id, business_id, day_of_week, open_time, close_time, is_closed) VALUES (?, ?, ?, ?, ?, ?)"
  );
  for (const bizId of [bizPharm1, bizPharm2, bizPharm3, bizRest1, bizRest2, bizLocal1]) {
    for (let day = 0; day < 7; day++) {
      const isSunday = day === 0;
      const isLocalClosed = bizId === bizLocal1 && isSunday;
      insertHour.run(
        crypto2.randomUUID(),
        bizId,
        day,
        isSunday ? "12:00" : "08:00",
        isSunday ? "19:30" : "21:30",
        isLocalClosed ? 1 : 0
      );
    }
  }
  const prod1 = crypto2.randomUUID();
  const prod2 = crypto2.randomUUID();
  const prod3 = crypto2.randomUUID();
  const prod4 = crypto2.randomUUID();
  const prod5 = crypto2.randomUUID();
  const prod6 = crypto2.randomUUID();
  const prod7 = crypto2.randomUUID();
  const prod8 = crypto2.randomUUID();
  const insertProduct = db.prepare(
    `INSERT INTO pharmacy_products (
      id, business_id, name, brand, generic_name, description, image_url,
      strength_or_pack, category, requires_pharmacist_review, requires_prescription,
      regulatory_classification, listing_status, availability_confidence,
      indicative_price_kobo, stock_quantity, last_confirmed_at, notes, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  insertProduct.run(
    prod1,
    bizPharm1,
    "Coartem 80/480mg",
    "Novartis",
    "Artemether / Lumefantrine",
    "Standard adult antimalarial combination blister course checked by dispensary staff before release.",
    "/images/prod_coartem_blister.jpg",
    "6 Tablets (Adult Course)",
    "Antimalarial Therapy",
    1,
    0,
    "REQUIRES_PHARMACIST_REVIEW",
    "ACTIVE",
    "PROVIDER_CONFIRMED",
    38e4,
    18,
    now,
    "Pharmacist confirmation required before dispatch.",
    now,
    now
  );
  insertProduct.run(
    prod2,
    bizPharm1,
    "Emzor Paracetamol 500mg",
    "Emzor",
    "Acetaminophen",
    "Everyday household analgesic & fever relief caplets sealed in tamper-evident foil packs.",
    "/images/prod_paracetamol_pack.jpg",
    "Pack of 24 Caplets",
    "Pain & Fever Relief",
    0,
    0,
    "ELIGIBLE_ORDINARY",
    "ACTIVE",
    "PROVIDER_CONFIRMED",
    95e3,
    45,
    now,
    "Eligible OTC item stocked at Oke-Fia counter.",
    now,
    now
  );
  insertProduct.run(
    prod3,
    bizPharm1,
    "Lantus SoloStar Insulin Pen",
    "Sanofi",
    "Insulin Glargine 100 IU/mL",
    "Cold-chain prefilled insulin pen stored between 2\xB0C and 8\xB0C. Valid prescription required.",
    "/images/prod_insulin_pen.jpg",
    "3mL Prefilled Pen (Cold Chain)",
    "Diabetes & Endocrine Care",
    1,
    1,
    "REQUIRES_PRESCRIPTION",
    "ACTIVE",
    "AWAITING_CONFIRMATION",
    185e4,
    6,
    null,
    "Cold-chain stock check & prescription validation required.",
    now,
    now
  );
  insertProduct.run(
    prod8,
    bizPharm1,
    "Tramadol 50mg Capsules",
    "Restricted Schedule",
    "Tramadol Hydrochloride",
    "Controlled opioid analgesic \u2014 strictly excluded from online commerce under Nigerian regulations.",
    "/images/prod_tramadol_restricted.jpg",
    "Blister of 10 Capsules",
    "Controlled Substances",
    1,
    1,
    "PROHIBITED_CONTROLLED",
    "PAUSED",
    "UNAVAILABLE",
    null,
    0,
    now,
    "Controlled drug: cannot be purchased or delivered online.",
    now,
    now
  );
  insertProduct.run(
    prod4,
    bizPharm2,
    "Augmentin 625mg",
    "GSK",
    "Amoxicillin / Clavulanic Acid",
    "Prescription antibiotic tablets. Must present a verifiable clinician prescription reference at checkout.",
    "/images/prod_augmentin_pack.jpg",
    "14 Film-Coated Tablets",
    "Antibacterial Therapy",
    1,
    1,
    "REQUIRES_PRESCRIPTION",
    "ACTIVE",
    "PROVIDER_CONFIRMED",
    112e4,
    12,
    now,
    "Requires valid clinical prescription verification prior to dispensing.",
    now,
    now
  );
  insertProduct.run(
    prod5,
    bizPharm2,
    "ORS + Zinc Paediatric Kit",
    "Emzor",
    "Oral Rehydration Salts & Zinc 20mg",
    "Co-packaged rehydration sachets and dispersible zinc tablets for family hydration care.",
    "/images/prod_ors_zinc.jpg",
    "5 Sachets + 10 Tablets",
    "Paediatric Care",
    0,
    0,
    "ELIGIBLE_ORDINARY",
    "ACTIVE",
    "PROVIDER_CONFIRMED",
    16e4,
    30,
    now,
    "Readily available at Olaiya dispensing window.",
    now,
    now
  );
  insertProduct.run(
    prod6,
    bizPharm2,
    "Ventolin Evohaler 100mcg",
    "GSK",
    "Salbutamol Sulfate Inhaler",
    "Metered-dose bronchodilator inhaler for clinician-managed respiratory care.",
    "/images/prod_ventolin_inhaler.jpg",
    "200 Metered Doses",
    "Respiratory Care",
    1,
    1,
    "REQUIRES_PRESCRIPTION",
    "ACTIVE",
    "UNAVAILABLE",
    68e4,
    0,
    now,
    "Currently out of stock at Olaiya branch; submit an enquiry for restock ETA.",
    now,
    now
  );
  insertProduct.run(
    prod7,
    bizPharm3,
    "Vitamin C + Zinc Effervescent",
    "Vitabiotics",
    "Ascorbic Acid 1000mg / Zinc",
    "Daily wellness effervescent tablets awaiting N\xEDt\xF2s\xED administrative product review.",
    "/images/prod_vitaminc_effervescent.jpg",
    "Tube of 20 Tablets",
    "Daily Wellness",
    0,
    0,
    "NOT_APPROVED",
    "PENDING_ADMIN_APPROVAL",
    "UNVERIFIED",
    28e4,
    20,
    null,
    "Awaiting N\xEDt\xF2s\xED product approval & pharmacy verification.",
    now,
    now
  );
  const enq1 = crypto2.randomUUID();
  db.prepare(
    `INSERT INTO availability_enquiries (
      id, reference_code, customer_id, business_id, pharmacy_product_id,
      requested_query, quantity_requested, customer_note, fulfilment_preference,
      status, expires_at, responded_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    enq1,
    "ENQ-OSG-1042",
    customerId,
    bizPharm1,
    prod3,
    "Lantus SoloStar Insulin Pen (100 IU/mL)",
    1,
    "Checking cold-chain availability before coming from Oke-Fia.",
    "COLLECTION",
    "PENDING",
    inTwoHours,
    null,
    now,
    now
  );
  const menu1 = crypto2.randomUUID();
  const menu2 = crypto2.randomUUID();
  const menu3 = crypto2.randomUUID();
  const menu4 = crypto2.randomUUID();
  const menu5 = crypto2.randomUUID();
  const menu6 = crypto2.randomUUID();
  const insertMenu = db.prepare(
    `INSERT INTO menu_items (
      id, business_id, menu_category, name, description, price_kobo, prep_time_minutes,
      is_available, dietary_note, image_url, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`
  );
  insertMenu.run(
    menu1,
    bizRest1,
    "Signature Mains",
    "Smoky Firewood Jollof & Peppered Goat",
    "Long-grain party Jollof cooked over seasoned wood, served with slow-braised goat meat and sweet plantain.",
    65e4,
    25,
    "Contains spicy ata rodo glaze",
    "/images/menu_jollof_goat.jpg",
    now,
    now
  );
  insertMenu.run(
    menu2,
    bizRest1,
    "Heritage Swallow",
    "Iyan (Pounded Yam) & Egusi Ijebu",
    "Hand-pounded yam paired with slow-simmered melon seed soup, assorted beef, and fresh ugu greens.",
    58e4,
    30,
    "Traditional family portion",
    "/images/menu_iyan_egusi.jpg",
    now,
    now
  );
  insertMenu.run(
    menu3,
    bizRest1,
    "Sides & Drinks",
    "Chilled Spiced Zobo Carafe (500ml)",
    "House-steeped hibiscus petals with fresh ginger, cloves, and pineapple peel.",
    14e4,
    5,
    "Naturally sweetened",
    "/images/menu_zobo_drink.jpg",
    now,
    now
  );
  insertMenu.run(
    menu4,
    bizRest2,
    "Open Flame Grills",
    "Lameco Charred Beef Suya Platter",
    "250g tender sirloin dusted in toasted yaji peanut spice, red onions, charred tomatoes, and warm masa.",
    52e4,
    20,
    "Contains groundnuts",
    "/images/menu_suya_platter.jpg",
    now,
    now
  );
  insertMenu.run(
    menu5,
    bizRest2,
    "Grain Bowls",
    "Ofada Herb Rice & Ayamase Sauce",
    "Unpolished local Ofada rice with smoky green pepper designer stew, boiled egg, and crispy dodo.",
    61e4,
    22,
    "Gluten-free",
    "/images/menu_ofada_rice.jpg",
    now,
    now
  );
  insertMenu.run(
    menu6,
    bizRest2,
    "Beverages",
    "Fresh Tigernut & Date Milk (400ml)",
    "Cold-pressed kunu aya blended with whole dates and a hint of nutmeg.",
    18e4,
    5,
    "Dairy-free",
    "/images/menu_tigernut_drink.jpg",
    now,
    now
  );
  const ord1 = crypto2.randomUUID();
  db.prepare(
    `INSERT INTO orders (
      id, order_number, order_category, customer_id, business_id, fulfilment_method,
      delivery_area, delivery_address, delivery_instructions,
      requires_pharmacist_confirmation, requires_prescription_validation,
      subtotal_kobo, delivery_fee_kobo, service_fee_kobo, total_kobo,
      status, payment_status, payment_provider, payment_reference,
      created_at, updated_at
    ) VALUES (?, ?, 'RESTAURANT', ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    ord1,
    "ORD-OSG-2081",
    customerId,
    bizRest1,
    "DELIVERY",
    "Oke-Fia",
    "Plot 14, Gbongan Road, near Oke-Fia Roundabout, Osogbo",
    "Call at the cream gate upon arrival",
    79e4,
    7e4,
    19750,
    879750,
    "PREPARING",
    "PAID",
    "FLUTTERWAVE",
    "FLW-NIT-2081-DEMO",
    now,
    now
  );
  db.prepare(
    "INSERT INTO order_items (id, order_id, menu_item_id, pharmacy_product_id, item_name, unit_price_kobo, quantity, line_total_kobo) VALUES (?, ?, ?, NULL, ?, ?, ?, ?)"
  ).run(crypto2.randomUUID(), ord1, menu1, "Smoky Firewood Jollof & Peppered Goat", 65e4, 1, 65e4);
  db.prepare(
    "INSERT INTO order_items (id, order_id, menu_item_id, pharmacy_product_id, item_name, unit_price_kobo, quantity, line_total_kobo) VALUES (?, ?, ?, NULL, ?, ?, ?, ?)"
  ).run(crypto2.randomUUID(), ord1, menu3, "Chilled Spiced Zobo Carafe (500ml)", 14e4, 1, 14e4);
  db.prepare(
    "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(crypto2.randomUUID(), ord1, "PENDING", "Order placed and awaiting verified payment", "Adesewa Ogunleye", now);
  db.prepare(
    "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(crypto2.randomUUID(), ord1, "ACCEPTED", "Payment verified via Flutterwave webhook; kitchen accepted", "Chef Biodun Adebisi", now);
  db.prepare(
    "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(crypto2.randomUUID(), ord1, "PREPARING", "Kitchen is preparing your firewood Jollof", "Chef Biodun Adebisi", now);
  db.prepare(
    `INSERT INTO payments (id, order_id, provider, reference, amount_kobo, currency, status, gateway_transaction_id, created_at, updated_at)
     VALUES (?, ?, 'FLUTTERWAVE', 'FLW-NIT-2081-DEMO', 879750, 'NGN', 'PAID', '99182746', ?, ?)`
  ).run(crypto2.randomUUID(), ord1, now, now);
  db.prepare(
    `INSERT INTO delivery_requests (id, order_id, partner_id, status, estimated_minutes, is_approaching_destination, created_at, updated_at)
     VALUES (?, ?, ?, 'ASSIGNED', 28, 0, ?, ?)`
  ).run(crypto2.randomUUID(), ord1, partner1Id, now, now);
  const ordPharm = crypto2.randomUUID();
  db.prepare(
    `INSERT INTO orders (
      id, order_number, order_category, customer_id, business_id, fulfilment_method,
      delivery_area, delivery_address, delivery_instructions,
      requires_pharmacist_confirmation, requires_prescription_validation,
      subtotal_kobo, delivery_fee_kobo, service_fee_kobo, total_kobo,
      status, payment_status, payment_provider, payment_reference,
      created_at, updated_at
    ) VALUES (?, ?, 'PHARMACY', ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    ordPharm,
    "ORD-OSG-3014",
    customerId,
    bizPharm1,
    "DELIVERY",
    "Oke-Fia",
    "Plot 14, Gbongan Road, near Oke-Fia Roundabout, Osogbo",
    "Hand directly to Adesewa at reception",
    19e4,
    7e4,
    4750,
    264750,
    "OUT_FOR_DELIVERY",
    "PAID",
    "PAYSTACK",
    "PSK-NIT-3014-DEMO",
    now,
    now
  );
  db.prepare(
    "INSERT INTO order_items (id, order_id, menu_item_id, pharmacy_product_id, item_name, unit_price_kobo, quantity, line_total_kobo) VALUES (?, ?, NULL, ?, ?, ?, ?, ?)"
  ).run(crypto2.randomUUID(), ordPharm, prod2, "Emzor Paracetamol 500mg (Pack of 24 Caplets)", 95e3, 2, 19e4);
  db.prepare(
    "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(crypto2.randomUUID(), ordPharm, "PENDING", "Pharmacy order submitted", "Adesewa Ogunleye", now);
  db.prepare(
    "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(crypto2.randomUUID(), ordPharm, "ACCEPTED", "Dispensary team verified eligibility & accepted order", "Pharm. Folake Oyekanmi", now);
  db.prepare(
    "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(crypto2.randomUUID(), ordPharm, "PREPARING", "Sealed in tamper-evident N\xEDt\xF2s\xED pharmacy bag", "Pharm. Folake Oyekanmi", now);
  db.prepare(
    "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(crypto2.randomUUID(), ordPharm, "READY_FOR_DISPATCH", "Ready for Osun Swift Dispatch rider handoff", "Pharm. Folake Oyekanmi", now);
  db.prepare(
    "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(crypto2.randomUUID(), ordPharm, "OUT_FOR_DELIVERY", "Rider collected parcel and is approaching Oke-Fia Roundabout", "Osun Swift Dispatch", now);
  db.prepare(
    `INSERT INTO payments (id, order_id, provider, reference, amount_kobo, currency, status, gateway_transaction_id, created_at, updated_at)
     VALUES (?, ?, 'PAYSTACK', 'PSK-NIT-3014-DEMO', 264750, 'NGN', 'PAID', 'PSK-910283', ?, ?)`
  ).run(crypto2.randomUUID(), ordPharm, now, now);
  db.prepare(
    `INSERT INTO delivery_requests (id, order_id, partner_id, status, estimated_minutes, is_approaching_destination, created_at, updated_at)
     VALUES (?, ?, ?, 'IN_TRANSIT', 4, 1, ?, ?)`
  ).run(crypto2.randomUUID(), ordPharm, partner1Id, now, now);
  db.prepare(
    "INSERT INTO notifications (id, user_id, title, message, category, is_read, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)"
  ).run(
    crypto2.randomUUID(),
    pharmOwner1Id,
    "New availability enquiry ENQ-OSG-1042",
    "Customer requested Lantus SoloStar Insulin Pen (100 IU/mL) for collection.",
    "ENQUIRY",
    now
  );
  rebuildSearchIndex(db);
}
function ensureUpgradeDemoRecords(db) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const oluyole = db.prepare("SELECT id FROM businesses WHERE slug = 'oluyole-care-pharmacy-oke-fia' LIMIT 1").get();
  if (!oluyole) return;
  const hasTramadol = db.prepare("SELECT id FROM pharmacy_products WHERE business_id = ? AND name LIKE 'Tramadol%' LIMIT 1").get(oluyole.id);
  if (!hasTramadol) {
    db.prepare(
      `INSERT INTO pharmacy_products (
        id, business_id, name, brand, generic_name, description, image_url,
        strength_or_pack, category, requires_pharmacist_review, requires_prescription,
        regulatory_classification, listing_status, availability_confidence,
        indicative_price_kobo, stock_quantity, last_confirmed_at, notes, created_at, updated_at
      ) VALUES (?, ?, 'Tramadol 50mg Capsules', 'Restricted Schedule', 'Tramadol Hydrochloride',
        'Controlled opioid analgesic \u2014 strictly excluded from online commerce under Nigerian regulations.',
        '/images/prod_tramadol_restricted.jpg',
        'Blister of 10 Capsules', 'Controlled Substances', 1, 1,
        'PROHIBITED_CONTROLLED', 'PAUSED', 'UNAVAILABLE', NULL, 0, ?,
        'Controlled drug: cannot be purchased or delivered online.', ?, ?)`
    ).run(crypto2.randomUUID(), oluyole.id, now, now, now);
    rebuildSearchIndex(db);
  }
}

// src/server/app.ts
import express3 from "express";
import path4 from "node:path";

// src/server/services/verificationService.ts
import crypto5 from "node:crypto";
import path3 from "node:path";

// src/server/services/storageService.ts
import crypto3 from "node:crypto";
import fs2 from "node:fs";
import os2 from "node:os";
import path2 from "node:path";
var MAX_VERIFICATION_IMAGE_BYTES = 5 * 1024 * 1024;
var ALLOWED_MIME_TYPES = /* @__PURE__ */ new Set(["image/jpeg", "image/png", "image/webp"]);
var EXT_BY_MIME = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp"
};
function getVerificationStorageDir() {
  const envDir = process.env.NITOSI_UPLOAD_DIR?.trim();
  const baseDir = envDir ? path2.resolve(envDir) : process.env.VERCEL || process.env.VERCEL_ENV ? path2.join(os2.tmpdir(), "nitosi-verification-uploads") : path2.resolve(process.cwd(), ".data", "verification-uploads");
  if (!fs2.existsSync(baseDir)) {
    fs2.mkdirSync(baseDir, { recursive: true });
  }
  return baseDir;
}
function detectImageMimeFromMagicBytes(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 255 && buf[1] === 216 && buf[2] === 255) {
    return "image/jpeg";
  }
  if (buf[0] === 137 && buf[1] === 80 && buf[2] === 78 && buf[3] === 71 && buf[4] === 13 && buf[5] === 10 && buf[6] === 26 && buf[7] === 10) {
    return "image/png";
  }
  if (buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") {
    return "image/webp";
  }
  return null;
}
function resolveContainedStoragePath(storageKey) {
  const safeKey = path2.basename(storageKey);
  if (!safeKey || safeKey !== storageKey || !/^[a-zA-Z0-9._-]+$/.test(safeKey)) {
    throw new AppError(400, "INVALID_STORAGE_KEY", "Invalid verification image key.");
  }
  const baseDir = getVerificationStorageDir();
  const resolved = path2.resolve(baseDir, safeKey);
  if (!resolved.startsWith(baseDir + path2.sep)) {
    throw new AppError(400, "INVALID_STORAGE_PATH", "Invalid verification image path.");
  }
  return resolved;
}
function saveVerificationImage(params) {
  if (!Buffer.isBuffer(params.buffer) || params.buffer.length === 0) {
    throw new AppError(400, "EMPTY_FILE", "Uploaded photograph file is empty.");
  }
  if (params.buffer.length > MAX_VERIFICATION_IMAGE_BYTES) {
    throw new AppError(
      413,
      "FILE_TOO_LARGE",
      "Photograph exceeds the 5 MB maximum upload limit. Please compress or choose a smaller image."
    );
  }
  const detectedMime = detectImageMimeFromMagicBytes(params.buffer);
  if (!detectedMime) {
    throw new AppError(
      400,
      "UNSUPPORTED_IMAGE_FORMAT",
      "Unsupported file format. Please upload a valid JPEG, PNG, or WebP photograph."
    );
  }
  const normalizedDeclared = params.declaredMimeType?.split(";")[0]?.trim().toLowerCase();
  if (normalizedDeclared && normalizedDeclared !== "application/octet-stream" && (!ALLOWED_MIME_TYPES.has(normalizedDeclared) || normalizedDeclared !== detectedMime)) {
    throw new AppError(
      400,
      "MIME_MISMATCH",
      "Image content does not match declared file format. Upload a genuine JPEG, PNG, or WebP photo."
    );
  }
  const ext = EXT_BY_MIME[detectedMime];
  const storageKey = `${crypto3.randomUUID()}.${ext}`;
  const fullPath = resolveContainedStoragePath(storageKey);
  fs2.writeFileSync(fullPath, params.buffer);
  return {
    storageKey,
    mimeType: detectedMime,
    sizeBytes: params.buffer.length
  };
}
function readVerificationImage(storageKey) {
  try {
    const fullPath = resolveContainedStoragePath(storageKey);
    if (!fs2.existsSync(fullPath)) return null;
    return fs2.readFileSync(fullPath);
  } catch {
    return null;
  }
}
function deleteVerificationImage(storageKey) {
  try {
    const fullPath = resolveContainedStoragePath(storageKey);
    if (fs2.existsSync(fullPath)) {
      fs2.unlinkSync(fullPath);
    }
  } catch {
  }
}

// src/server/services/jobScheduler.ts
import crypto4 from "node:crypto";
function createNotificationSafe(params) {
  try {
    const db = getDb();
    db.prepare(
      "INSERT INTO notifications (id, user_id, title, message, category, is_read, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)"
    ).run(crypto4.randomUUID(), params.userId, params.title, params.message, params.category, (/* @__PURE__ */ new Date()).toISOString());
  } catch (err) {
    logObservedError("notification_dispatch", err);
  }
}
function expireOverdueEnquiries() {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  return withTransaction((db) => {
    const overdue = db.prepare(
      `SELECT e.id, e.reference_code, e.customer_id, b.name as business_name
         FROM availability_enquiries e
         JOIN businesses b ON b.id = e.business_id
         WHERE e.status IN ('PENDING', 'RESPONDED') AND e.expires_at <= ?`
    ).all(nowIso);
    if (overdue.length === 0) return 0;
    const updateStmt = db.prepare(
      "UPDATE availability_enquiries SET status = 'EXPIRED', updated_at = ? WHERE id = ?"
    );
    for (const row of overdue) {
      updateStmt.run(nowIso, row.id);
      createNotificationSafe({
        userId: row.customer_id,
        title: `Enquiry ${row.reference_code} expired`,
        message: `${row.business_name} did not confirm within the response window. You may submit a fresh enquiry to another verified pharmacy.`,
        category: "ENQUIRY"
      });
    }
    return overdue.length;
  });
}
function runPendingBackgroundJobs() {
  const expiredCount = expireOverdueEnquiries();
  const db = getDb();
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const jobs = db.prepare(
    `SELECT id, job_type, payload_json, attempts
       FROM background_jobs
       WHERE status = 'PENDING' AND run_at <= ?
       ORDER BY run_at ASC
       LIMIT 25`
  ).all(nowIso);
  let processed = 0;
  for (const job of jobs) {
    try {
      db.prepare("UPDATE background_jobs SET status = 'RUNNING', attempts = attempts + 1, updated_at = ? WHERE id = ?").run(
        nowIso,
        job.id
      );
      const payload = JSON.parse(job.payload_json);
      if (job.job_type === "DISPATCH_NOTIFICATION" && typeof payload.userId === "string") {
        createNotificationSafe({
          userId: payload.userId,
          title: String(payload.title || "N\xEDt\xF2s\xED Update"),
          message: String(payload.message || ""),
          category: payload.category || "SYSTEM"
        });
      }
      db.prepare("UPDATE background_jobs SET status = 'COMPLETED', updated_at = ? WHERE id = ?").run(nowIso, job.id);
      processed += 1;
    } catch (err) {
      const nextStatus = job.attempts + 1 >= 3 ? "FAILED" : "PENDING";
      db.prepare("UPDATE background_jobs SET status = ?, last_error = ?, updated_at = ? WHERE id = ?").run(
        nextStatus,
        err instanceof Error ? err.message : String(err),
        nowIso,
        job.id
      );
      logObservedError(`background_job:${job.job_type}`, err);
    }
  }
  return { processed, expiredCount };
}

// src/server/services/verificationService.ts
var CATEGORY_MAP = {
  PHARMACY: { businessType: "PHARMACY", categoryLabel: "Community Pharmacy" },
  RESTAURANT: { businessType: "RESTAURANT", categoryLabel: "Independent Kitchen" },
  RETAIL: { businessType: "LOCAL_BUSINESS", categoryLabel: "Retail Store" },
  OTHER_LOCAL_BUSINESS: { businessType: "LOCAL_BUSINESS", categoryLabel: "Other Local Business" }
};
function sanitizeFilename(raw) {
  const base = path3.basename(raw || "premises.jpg").replace(/[^\w.-]+/g, "_");
  return base.slice(0, 120) || "premises.jpg";
}
function mapPhotoRow(r) {
  return {
    id: String(r.id),
    businessId: String(r.business_id),
    verificationId: r.verification_id ? String(r.verification_id) : null,
    originalFilename: String(r.original_filename),
    mimeType: String(r.mime_type),
    sizeBytes: Number(r.size_bytes),
    createdAt: String(r.created_at)
  };
}
function getLatestVerificationForBusiness(businessId) {
  const db = getDb();
  const row = db.prepare(
    `SELECT bv.*, u.email as reviewer_email
       FROM business_verifications bv
       LEFT JOIN users u ON u.id = bv.reviewer_id
       WHERE bv.business_id = ?
       ORDER BY COALESCE(bv.reviewed_at, bv.submitted_at, '') DESC, bv.rowid DESC
       LIMIT 1`
  ).get(businessId);
  if (!row) return null;
  const photoRows = db.prepare(
    `SELECT id, business_id, verification_id, original_filename, mime_type, size_bytes, created_at
       FROM business_verification_photos
       WHERE business_id = ? AND verification_id = ?
       ORDER BY created_at ASC`
  ).all(businessId, String(row.id));
  return {
    id: String(row.id),
    businessId: String(row.business_id),
    submittedBusinessName: String(row.submitted_business_name || ""),
    submittedCategory: String(row.submitted_category || ""),
    submittedAddress: String(row.submitted_address || ""),
    submittedArea: String(row.submitted_area || ""),
    submittedPhone: String(row.submitted_phone || ""),
    submittedLicenseRef: String(row.submitted_license_ref || ""),
    submittedPharmacistName: String(row.submitted_pharmacist_name || ""),
    decisionStatus: row.decision_status,
    reviewNote: String(row.review_note || ""),
    reviewerId: row.reviewer_id ? String(row.reviewer_id) : null,
    reviewerEmail: row.reviewer_email ? String(row.reviewer_email) : null,
    submittedAt: row.submitted_at ? String(row.submitted_at) : null,
    reviewedAt: row.reviewed_at ? String(row.reviewed_at) : null,
    photos: photoRows.map(mapPhotoRow)
  };
}
function getMerchantVerificationWorkspace(organisationId) {
  const db = getDb();
  const biz = db.prepare("SELECT id, verification_status FROM businesses WHERE organisation_id = ? LIMIT 1").get(organisationId);
  if (!biz) throw new NotFoundError("Business not found for organisation.");
  const latestVerification = getLatestVerificationForBusiness(biz.id);
  const draftRows = db.prepare(
    `SELECT id, business_id, verification_id, original_filename, mime_type, size_bytes, created_at
       FROM business_verification_photos
       WHERE business_id = ? AND verification_id IS NULL
       ORDER BY created_at ASC`
  ).all(biz.id);
  return {
    verificationStatus: biz.verification_status,
    latestVerification,
    draftPhotos: draftRows.map(mapPhotoRow)
  };
}
function uploadBusinessVerificationPhoto(params) {
  const db = getDb();
  const biz = db.prepare("SELECT id, verification_status FROM businesses WHERE organisation_id = ? LIMIT 1").get(params.organisationId);
  if (!biz) throw new NotFoundError("Business not found.");
  if (biz.verification_status === "PENDING" || biz.verification_status === "PENDING_REVIEW") {
    throw new ConflictError("Verification is currently under review. Modifications are locked until review finishes.");
  }
  const countRow = db.prepare(
    "SELECT COUNT(*) as c FROM business_verification_photos WHERE business_id = ? AND verification_id IS NULL"
  ).get(biz.id);
  if (countRow.c >= 8) {
    throw new AppError(400, "TOO_MANY_DRAFT_PHOTOS", "Remove an unused draft photo before uploading another.");
  }
  const saved = saveVerificationImage({
    buffer: params.buffer,
    declaredMimeType: params.declaredMimeType
  });
  const id = crypto5.randomUUID();
  const createdAt = (/* @__PURE__ */ new Date()).toISOString();
  const cleanName = sanitizeFilename(params.originalFilename);
  try {
    db.prepare(
      `INSERT INTO business_verification_photos (
        id, business_id, verification_id, original_filename, mime_type, size_bytes, storage_key, uploaded_by, created_at
      ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?)`
    ).run(id, biz.id, cleanName, saved.mimeType, saved.sizeBytes, saved.storageKey, params.userId, createdAt);
  } catch (err) {
    deleteVerificationImage(saved.storageKey);
    throw err;
  }
  return {
    id,
    businessId: biz.id,
    verificationId: null,
    originalFilename: cleanName,
    mimeType: saved.mimeType,
    sizeBytes: saved.sizeBytes,
    createdAt
  };
}
function removeBusinessVerificationPhoto(organisationId, photoId) {
  const row = withTransaction((db) => {
    const found = db.prepare(
      `SELECT p.id, p.storage_key, p.verification_id, b.organisation_id, b.verification_status
         FROM business_verification_photos p
         JOIN businesses b ON b.id = p.business_id
         WHERE p.id = ?
         LIMIT 1`
    ).get(photoId);
    if (!found) throw new NotFoundError("Photograph not found.");
    if (found.organisation_id !== organisationId) {
      throw new ForbiddenError("You can only manage photographs for your own business.");
    }
    if (found.verification_status === "PENDING" || found.verification_status === "PENDING_REVIEW") {
      throw new ConflictError("Cannot delete photographs while verification is under administrative review.");
    }
    db.prepare("DELETE FROM business_verification_photos WHERE id = ?").run(photoId);
    return found;
  });
  if (!row.verification_id) {
    deleteVerificationImage(row.storage_key);
  }
}
function submitBusinessVerification(params) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const uniquePhotoIds = Array.from(new Set(params.input.photoIds));
  const categoryInfo = CATEGORY_MAP[params.input.businessCategory];
  const businessId = withTransaction((db) => {
    const biz = db.prepare("SELECT id, verification_status, pcn_license_ref, superintendent_pharmacist FROM businesses WHERE organisation_id = ? LIMIT 1").get(params.organisationId);
    if (!biz) throw new NotFoundError("Business profile not found.");
    if (biz.verification_status === "PENDING" || biz.verification_status === "PENDING_REVIEW") {
      throw new ConflictError("Verification details are already pending administrative review.");
    }
    if (biz.verification_status === "VERIFIED") {
      throw new ConflictError("Your business is already verified.");
    }
    const placeholders = uniquePhotoIds.map(() => "?").join(",");
    const ownedPhotos = db.prepare(
      `SELECT id, business_id, verification_id, original_filename, mime_type, size_bytes, storage_key, created_at
         FROM business_verification_photos
         WHERE id IN (${placeholders}) AND business_id = ?`
    ).all(...uniquePhotoIds, biz.id);
    if (ownedPhotos.length !== uniquePhotoIds.length) {
      throw new AppError(
        400,
        "INVALID_VERIFICATION_PHOTOS",
        "One or more uploaded premises photographs could not be verified for your business."
      );
    }
    const verificationId = crypto5.randomUUID();
    const cleanPcn = params.input.pcnLicenseRef?.trim() || biz.pcn_license_ref || "";
    const cleanPharm = params.input.superintendentPharmacist?.trim() || biz.superintendent_pharmacist || "";
    db.prepare(
      `INSERT INTO business_verifications (
        id, business_id, submitted_business_name, submitted_category, submitted_address, submitted_area,
        submitted_phone, submitted_license_ref, submitted_pharmacist_name, submitted_by, submitted_at,
        reviewer_id, decision_status, review_note, reviewed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'PENDING', '', NULL)`
    ).run(
      verificationId,
      biz.id,
      params.input.businessName,
      params.input.businessCategory,
      params.input.address,
      params.input.area,
      params.input.phone,
      cleanPcn,
      cleanPharm,
      params.userId,
      nowIso
    );
    for (const pRow of ownedPhotos) {
      if (pRow.verification_id === null) {
        db.prepare("UPDATE business_verification_photos SET verification_id = ? WHERE id = ?").run(
          verificationId,
          String(pRow.id)
        );
      } else {
        const baseStorageKey = String(pRow.storage_key).includes("-ref-") ? String(pRow.storage_key).slice(String(pRow.storage_key).lastIndexOf("-ref-") + 5) : String(pRow.storage_key);
        db.prepare(
          `INSERT INTO business_verification_photos (
            id, business_id, verification_id, original_filename, mime_type, size_bytes, storage_key, uploaded_by, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          crypto5.randomUUID(),
          biz.id,
          verificationId,
          String(pRow.original_filename),
          String(pRow.mime_type),
          Number(pRow.size_bytes),
          `${crypto5.randomUUID()}-ref-${baseStorageKey}`,
          params.userId,
          nowIso
        );
      }
    }
    db.prepare(
      `UPDATE businesses
       SET name = ?,
           type = ?,
           category_label = ?,
           address = ?,
           area = ?,
           phone = ?,
           pcn_license_ref = NULLIF(?, ''),
           superintendent_pharmacist = NULLIF(?, ''),
           verification_status = 'PENDING',
           updated_at = ?
       WHERE id = ?`
    ).run(
      params.input.businessName,
      categoryInfo.businessType,
      categoryInfo.categoryLabel,
      params.input.address,
      params.input.area,
      params.input.phone,
      cleanPcn,
      cleanPharm,
      nowIso,
      biz.id
    );
    rebuildSearchIndex(db);
    return biz.id;
  });
  createNotificationSafe({
    userId: params.userId,
    title: "Verification submitted",
    message: `${params.input.businessName} is now pending review by N\xEDt\xF2s\xED Operations.`,
    category: "SYSTEM"
  });
  return getLatestVerificationForBusiness(businessId);
}
function getAuthorizedVerificationPhoto(actor, photoId) {
  const db = getDb();
  const row = db.prepare(
    `SELECT p.id, p.original_filename, p.mime_type, p.storage_key, b.organisation_id
       FROM business_verification_photos p
       JOIN businesses b ON b.id = p.business_id
       WHERE p.id = ?
       LIMIT 1`
  ).get(photoId);
  if (!row) {
    throw new NotFoundError("Verification photograph not found.");
  }
  const isAdmin = actor.role === "ADMIN";
  const isOwner = Boolean(actor.organisationId && actor.organisationId === row.organisation_id);
  if (!isAdmin && !isOwner) {
    throw new ForbiddenError("Access to private verification photographs is restricted.");
  }
  const actualKey = row.storage_key.includes("-ref-") ? row.storage_key.slice(row.storage_key.lastIndexOf("-ref-") + 5) : row.storage_key;
  const buffer = readVerificationImage(actualKey);
  if (!buffer) {
    throw new NotFoundError("Photograph file is no longer present in storage.");
  }
  return {
    buffer,
    mimeType: row.mime_type,
    filename: row.original_filename
  };
}

// src/server/routes/authRoutes.ts
import crypto8 from "node:crypto";
import { Router } from "express";
import { z as z2 } from "zod";

// src/server/middleware/rateLimit.ts
var buckets = /* @__PURE__ */ new Map();
function rateLimit(options) {
  return (req, res, next) => {
    const ip = req.ip || req.socket.remoteAddress || "unknown";
    const actor = req.authUser?.id ? `user:${req.authUser.id}` : ip;
    const key = `${options.keyPrefix}:${actor}`;
    const now = Date.now();
    const existing = buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }
    if (existing.count >= options.maxRequests) {
      const retryAfterSec = Math.ceil((existing.resetAt - now) / 1e3);
      res.setHeader("Retry-After", String(retryAfterSec));
      next(new AppError(429, "RATE_LIMITED", "Too many requests. Please pause briefly and try again."));
      return;
    }
    existing.count += 1;
    next();
  };
}

// src/shared/validation.ts
import { z } from "zod";
var OSOGBO_AREAS = [
  "All Osogbo",
  "Oke-Fia",
  "Olaiya",
  "Oja Oba",
  "Alekuwodo",
  "Dada Estate",
  "Ring Road / Lameco",
  "Osunjela"
];
var registerCustomerSchema = z.object({
  fullName: z.string().trim().min(2, "Enter your full name").max(100),
  email: z.string().trim().email("Enter a valid email address"),
  phone: z.string().trim().min(10, "Enter a valid Nigerian phone number").max(20),
  password: z.string().min(8, "Password must be at least 8 characters").max(128),
  defaultArea: z.string().trim().min(2).max(60).default("Oke-Fia"),
  savedAddress: z.string().trim().max(240).optional().default("")
});
var registerMerchantSchema = z.object({
  fullName: z.string().trim().min(2).max(100),
  email: z.string().trim().email(),
  phone: z.string().trim().min(10).max(20),
  password: z.string().min(8).max(128),
  businessName: z.string().trim().min(2, "Enter business name").max(120),
  businessType: z.enum(["PHARMACY", "RESTAURANT", "LOCAL_BUSINESS"]).default("RESTAURANT"),
  area: z.string().trim().min(2).max(60).optional().default("Oke-Fia"),
  address: z.string().trim().min(3).max(240).optional().default("Osogbo"),
  landmark: z.string().trim().max(160).optional().default(""),
  pcnLicenseRef: z.string().trim().max(80).optional().default(""),
  superintendentPharmacist: z.string().trim().max(100).optional().default("")
});
var loginSchema = z.object({
  email: z.string().trim().email("Enter a valid email address"),
  password: z.string().min(1, "Password is required")
});
var updateProfileSchema = z.object({
  fullName: z.string().trim().min(2).max(100),
  phone: z.union([z.literal(""), z.string().trim().min(10, "Enter a valid Nigerian phone number").max(20)]),
  defaultArea: z.string().trim().min(2).max(60),
  savedAddress: z.string().trim().max(240),
  notifySms: z.boolean(),
  notifyEmail: z.boolean()
});
var createEnquirySchema = z.object({
  businessId: z.string().uuid(),
  pharmacyProductId: z.string().uuid().nullable().optional(),
  requestedQuery: z.string().trim().min(2, "Specify the product name or formulation").max(160),
  quantityRequested: z.number().int().min(1).max(20),
  customerNote: z.string().trim().max(320).optional().default(""),
  fulfilmentPreference: z.enum(["COLLECTION", "DELIVERY"])
});
var respondEnquirySchema = z.object({
  status: z.enum(["CONFIRMED_AVAILABLE", "UNAVAILABLE", "RESPONDED"]),
  quotedPriceNaira: z.number().min(0).max(2e6).nullable().optional(),
  collectionReadyText: z.string().trim().max(120).optional().default("Ready within 15 minutes at counter"),
  eligibleForLocalDelivery: z.boolean().default(false),
  pharmacistNote: z.string().trim().min(2, "Add a short confirmation note").max(400)
});
var createOrderSchema = z.object({
  businessId: z.string().uuid(),
  orderCategory: z.enum(["PHARMACY", "RESTAURANT"]).optional(),
  fulfilmentMethod: z.enum(["DELIVERY", "COLLECTION"]),
  deliveryArea: z.string().trim().min(2).max(60),
  deliveryAddress: z.string().trim().min(4, "Enter your delivery address or collection note").max(240),
  deliveryInstructions: z.string().trim().max(240).optional().default(""),
  prescriptionReference: z.string().trim().max(160).optional().default(""),
  customerPhone: z.string().trim().min(10, "Enter a valid Nigerian phone number").max(20).optional(),
  idempotencyKey: z.string().trim().min(8).max(100).optional(),
  intentId: z.string().uuid().optional(),
  paymentProvider: z.enum(["FLUTTERWAVE", "PAYSTACK"]).default("FLUTTERWAVE"),
  items: z.array(
    z.object({
      menuItemId: z.string().uuid().optional(),
      pharmacyProductId: z.string().uuid().optional(),
      quantity: z.number().int().min(1).max(25)
    }).refine((item) => Boolean(item.menuItemId || item.pharmacyProductId), {
      message: "Each order item must reference a menu item or pharmacy product"
    })
  ).min(1, "Add at least one item to your order")
});
var updateOrderStatusSchema = z.object({
  nextStatus: z.enum([
    "AWAITING_PHARMACY_CONFIRMATION",
    "AWAITING_PRESCRIPTION_VERIFICATION",
    "ACCEPTED",
    "PREPARING",
    "READY",
    "READY_FOR_COLLECTION",
    "READY_FOR_DISPATCH",
    "OUT_FOR_DELIVERY",
    "DELIVERED",
    "REJECTED",
    "CANCELLED",
    "REFUND_PENDING",
    "REFUNDED"
  ]),
  note: z.string().trim().max(240).optional().default(""),
  verifyPrescription: z.boolean().optional()
});
var createPharmacyProductSchema = z.object({
  name: z.string().trim().min(2).max(140),
  brand: z.string().trim().max(100).optional().default(""),
  genericName: z.string().trim().max(140).optional().default(""),
  description: z.string().trim().max(400).optional().default(""),
  strengthOrPack: z.string().trim().min(1).max(80),
  category: z.string().trim().min(2).max(80),
  requiresPharmacistReview: z.boolean().default(false),
  availabilityConfidence: z.enum([
    "PROVIDER_CONFIRMED",
    "AWAITING_CONFIRMATION",
    "UNVERIFIED",
    "UNAVAILABLE"
  ]),
  indicativePriceNaira: z.number().min(50).max(2e6).nullable().optional(),
  stockQuantity: z.number().int().min(0).max(5e3).default(10),
  notes: z.string().trim().max(240).optional().default("")
});
var adminClassifyProductSchema = z.object({
  regulatoryClassification: z.enum([
    "ELIGIBLE_ORDINARY",
    "REQUIRES_PHARMACIST_REVIEW",
    "REQUIRES_PRESCRIPTION",
    "PROHIBITED_CONTROLLED",
    "NOT_APPROVED"
  ]),
  listingStatus: z.enum(["ACTIVE", "PAUSED", "PENDING_ADMIN_APPROVAL"]),
  reason: z.string().trim().min(3).max(240)
});
var createMenuItemSchema = z.object({
  menuCategory: z.string().trim().min(2).max(60),
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().min(4).max(280),
  priceNaira: z.number().min(100).max(5e5),
  prepTimeMinutes: z.number().int().min(5).max(180).default(20),
  isAvailable: z.boolean().default(true),
  dietaryNote: z.string().trim().max(80).optional().default("")
});
var updateBusinessProfileSchema = z.object({
  tagline: z.string().trim().min(4).max(160),
  description: z.string().trim().min(10).max(600),
  phone: z.string().trim().min(10).max(20),
  address: z.string().trim().min(5).max(240),
  landmark: z.string().trim().max(160),
  area: z.string().trim().min(2).max(60)
});
var updateBusinessHoursSchema = z.object({
  hours: z.array(
    z.object({
      dayOfWeek: z.number().int().min(0).max(6),
      openTime: z.string().regex(/^\d{2}:\d{2}$/),
      closeTime: z.string().regex(/^\d{2}:\d{2}$/),
      isClosed: z.boolean()
    })
  ).length(7)
});
var createSupportTicketSchema = z.object({
  subject: z.string().trim().min(4).max(140),
  category: z.enum(["ENQUIRY_ISSUE", "ORDER_DELIVERY", "VERIFICATION", "PAYMENT", "GENERAL"]),
  description: z.string().trim().min(10).max(800)
});
var submitBusinessVerificationSchema = z.object({
  businessName: z.string().trim().min(2, "Enter your business name").max(120),
  businessCategory: z.enum(["PHARMACY", "RESTAURANT", "RETAIL", "OTHER_LOCAL_BUSINESS"]),
  address: z.string().trim().min(5, "Enter your street address or operating location").max(240),
  area: z.string().trim().min(2, "Select your Osogbo operating area").max(60).default("Oke-Fia"),
  phone: z.string().trim().min(10, "Enter a valid business phone number").max(20),
  photoIds: z.array(z.string().uuid("Invalid photograph reference")).min(1, "Upload at least one photograph of your physical business premises").max(5, "Attach up to 5 photographs"),
  pcnLicenseRef: z.string().trim().max(80).optional().default(""),
  superintendentPharmacist: z.string().trim().max(100).optional().default("")
});
var adminVerifyBusinessSchema = z.object({
  verificationStatus: z.enum([
    "VERIFIED",
    "PENDING",
    "PENDING_REVIEW",
    "UNVERIFIED",
    "REJECTED",
    "RESUBMISSION_REQUIRED",
    "SUSPENDED"
  ]),
  hoursVerified: z.boolean().default(true),
  reviewNote: z.string().trim().min(3, "Enter a review note for audit history").max(300)
});
var createPurchaseIntentSchema = z.object({
  intentType: z.enum(["DIRECT_CHECKOUT", "CART_CHECKOUT", "PHARMACY_ENQUIRY"]),
  returnRoute: z.enum(["home", "search", "pharmacies", "restaurants", "business-detail", "account"]).default("business-detail"),
  businessId: z.string().uuid(),
  businessSlug: z.string().trim().min(2).max(160),
  fulfilmentMethod: z.enum(["DELIVERY", "COLLECTION"]).default("DELIVERY"),
  deliveryArea: z.string().trim().max(60).optional(),
  deliveryAddress: z.string().trim().max(240).optional(),
  deliveryInstructions: z.string().trim().max(240).optional(),
  prescriptionReference: z.string().trim().max(160).optional(),
  paymentProvider: z.enum(["FLUTTERWAVE", "PAYSTACK"]).optional(),
  items: z.array(
    z.object({
      kind: z.enum(["MENU_ITEM", "PHARMACY_PRODUCT"]),
      id: z.string().uuid(),
      name: z.string().trim().min(1).max(160),
      subtitle: z.string().trim().max(160).optional(),
      unitPriceKobo: z.number().int().min(0),
      quantity: z.number().int().min(1).max(25),
      imageUrl: z.string().trim().max(400).nullable().optional()
    })
  ).optional(),
  enquiry: z.object({
    pharmacyProductId: z.string().uuid().nullable().optional(),
    requestedQuery: z.string().trim().min(2).max(160),
    quantityRequested: z.number().int().min(1).max(20),
    customerNote: z.string().trim().max(320).default(""),
    fulfilmentPreference: z.enum(["COLLECTION", "DELIVERY"])
  }).optional()
});

// src/server/services/googleAuthService.ts
import crypto7 from "node:crypto";

// src/server/services/analyticsService.ts
import crypto6 from "node:crypto";
var FORBIDDEN_HEALTH_KEYS = /* @__PURE__ */ new Set([
  "requestedQuery",
  "medicineName",
  "diagnosis",
  "prescription",
  "pharmacistNote",
  "customerNote",
  "productName"
]);
function trackAnalyticsEvent(eventName, actorRole, metadata = {}) {
  try {
    const sanitized = {};
    for (const [key, val] of Object.entries(metadata)) {
      if (!FORBIDDEN_HEALTH_KEYS.has(key)) {
        sanitized[key] = val;
      }
    }
    const db = getDb();
    db.prepare(
      "INSERT INTO analytics_events (id, event_name, actor_role, metadata_json, created_at) VALUES (?, ?, ?, ?, ?)"
    ).run(crypto6.randomUUID(), eventName, actorRole, JSON.stringify(sanitized), (/* @__PURE__ */ new Date()).toISOString());
  } catch {
  }
}
function getAnalyticsSummary() {
  const db = getDb();
  const searches = db.prepare("SELECT COUNT(*) as c FROM analytics_events WHERE event_name = 'universal_search'").get();
  const enquiries = db.prepare("SELECT COUNT(*) as c FROM availability_enquiries").get();
  const confirmed = db.prepare("SELECT COUNT(*) as c FROM availability_enquiries WHERE status = 'CONFIRMED_AVAILABLE'").get();
  const orders = db.prepare("SELECT COUNT(*) as c FROM orders").get();
  const paid = db.prepare("SELECT COUNT(*) as c FROM orders WHERE payment_status = 'PAID'").get();
  return {
    totalSearches: searches.c,
    enquiriesSubmitted: enquiries.c,
    enquiriesConfirmed: confirmed.c,
    ordersPlaced: orders.c,
    ordersPaid: paid.c
  };
}

// src/server/services/googleAuthService.ts
var ALLOWED_RETURN_ROUTES = /* @__PURE__ */ new Set([
  "home",
  "search",
  "pharmacies",
  "restaurants",
  "business-detail",
  "account"
]);
function normalizeSafeReturnRoute(raw) {
  if (raw && ALLOWED_RETURN_ROUTES.has(raw)) {
    return raw;
  }
  return "home";
}
function getGoogleOAuthDiagnostics() {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim() || "";
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim() || "";
  const missing = [];
  const warnings = [];
  if (!clientId || clientId === "MY_GOOGLE_CLIENT_ID") {
    missing.push("GOOGLE_CLIENT_ID");
  } else if (!clientId.endsWith(".apps.googleusercontent.com")) {
    warnings.push("GOOGLE_CLIENT_ID does not end with .apps.googleusercontent.com \u2014 verify Web application client ID.");
  }
  if (!clientSecret || clientSecret === "MY_GOOGLE_CLIENT_SECRET") {
    missing.push("GOOGLE_CLIENT_SECRET");
  }
  if (process.env.VITE_GOOGLE_CLIENT_SECRET) {
    warnings.push("Remove VITE_GOOGLE_CLIENT_SECRET immediately \u2014 OAuth secrets must remain strictly server-side.");
  }
  return {
    configured: missing.length === 0,
    missing,
    warnings
  };
}
function getGoogleOAuthCredentials() {
  const diag = getGoogleOAuthDiagnostics();
  if (!diag.configured) return null;
  return {
    clientId: process.env.GOOGLE_CLIENT_ID.trim(),
    clientSecret: process.env.GOOGLE_CLIENT_SECRET.trim()
  };
}
function isTrustedRequestHost(host) {
  const hostname = host.split(":")[0]?.toLowerCase() || "";
  if (!hostname || hostname === "0.0.0.0") return false;
  if (hostname === "localhost" || hostname === "127.0.0.1" || hostname.endsWith(".run.app") || hostname.endsWith(".vercel.app")) {
    return true;
  }
  const vercelHosts = [
    process.env.VERCEL_URL?.trim(),
    process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim()
  ].filter(Boolean);
  for (const vh of vercelHosts) {
    if (vh.toLowerCase() === hostname) {
      return true;
    }
  }
  const envAppUrl = process.env.APP_URL?.trim();
  if (envAppUrl && envAppUrl !== "MY_APP_URL") {
    try {
      if (new URL(envAppUrl).hostname.toLowerCase() === hostname) {
        return true;
      }
    } catch {
    }
  }
  return false;
}
function getGoogleRedirectUri(req) {
  const explicitRedirect = process.env.GOOGLE_REDIRECT_URI?.trim();
  if (explicitRedirect) {
    try {
      const parsed = new URL(explicitRedirect);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        if (!parsed.pathname || parsed.pathname === "/") {
          return `${parsed.origin}/api/auth/google/callback`;
        }
        return parsed.toString();
      }
    } catch {
    }
  }
  const forwardedProto = req.headers["x-forwarded-proto"]?.split(",")[0]?.trim();
  const forwardedHost = req.headers["x-forwarded-host"]?.split(",")[0]?.trim();
  const host = forwardedHost || req.get("host") || "";
  if (host && isTrustedRequestHost(host)) {
    const isLocal = host.startsWith("127.0.0.1") || host.startsWith("localhost");
    const proto = forwardedProto || (isLocal ? req.protocol || "http" : "https");
    return `${proto}://${host}/api/auth/google/callback`;
  }
  const envAppUrl = process.env.APP_URL?.trim();
  if (envAppUrl && envAppUrl !== "MY_APP_URL") {
    try {
      const parsed = new URL(envAppUrl);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return `${parsed.origin}/api/auth/google/callback`;
      }
    } catch {
    }
  }
  return "http://127.0.0.1:3000/api/auth/google/callback";
}
var GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
var cachedGoogleJwks = null;
async function fetchGoogleJwks(fetchFn, forceRefresh = false) {
  if (!forceRefresh && cachedGoogleJwks && Date.now() < cachedGoogleJwks.expiresAt) {
    return cachedGoogleJwks.keys;
  }
  const res = await fetchFn(GOOGLE_JWKS_URL, { method: "GET" });
  if (!res.ok) {
    throw new UnauthorizedError("Unable to retrieve Google public signing keys for token verification.");
  }
  const body = await res.json();
  if (!Array.isArray(body.keys) || body.keys.length === 0) {
    throw new UnauthorizedError("Google returned an empty JWKS keyset.");
  }
  let ttlMs = 60 * 60 * 1e3;
  const cc = res.headers.get("cache-control") || "";
  const maxAgeMatch = cc.match(/max-age=(\d+)/i);
  if (maxAgeMatch) {
    const secs = Number(maxAgeMatch[1]);
    if (Number.isFinite(secs) && secs > 0) {
      ttlMs = Math.min(secs * 1e3, 6 * 60 * 60 * 1e3);
    }
  }
  cachedGoogleJwks = { keys: body.keys, expiresAt: Date.now() + ttlMs };
  return body.keys;
}
function decodeJwtSegment(segment, label) {
  try {
    return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
  } catch {
    throw new UnauthorizedError(`Unable to parse Google identity token ${label}.`);
  }
}
async function verifyGoogleIdTokenWithJwks(idToken, expectedNonce, expectedClientId, fetchFn = fetch) {
  const parts = idToken.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new UnauthorizedError("Invalid Google identity token format received.");
  }
  const [headerB64, payloadB64, signatureB64] = parts;
  const header = decodeJwtSegment(headerB64, "header");
  if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid) {
    throw new UnauthorizedError("Unsupported Google identity token signing algorithm or missing key ID.");
  }
  let keys = await fetchGoogleJwks(fetchFn, false);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    keys = await fetchGoogleJwks(fetchFn, true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) {
    throw new UnauthorizedError("Google signing key for identity token could not be found.");
  }
  let signatureValid = false;
  try {
    const publicKey = crypto7.createPublicKey({ key: jwk, format: "jwk" });
    const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "utf8");
    const signature = Buffer.from(signatureB64, "base64url");
    signatureValid = crypto7.verify("RSA-SHA256", signingInput, publicKey, signature);
  } catch {
    signatureValid = false;
  }
  if (!signatureValid) {
    throw new UnauthorizedError("Google identity token signature verification failed.");
  }
  const claims = decodeJwtSegment(payloadB64, "claims");
  const iss = String(claims.iss || "");
  if (iss !== "https://accounts.google.com" && iss !== "accounts.google.com") {
    throw new UnauthorizedError("Untrusted Google token issuer.");
  }
  const aud = String(claims.aud || "");
  if (aud !== expectedClientId) {
    throw new UnauthorizedError("Google token audience mismatch.");
  }
  const exp = Number(claims.exp || 0);
  if (!Number.isFinite(exp) || exp * 1e3 <= Date.now()) {
    throw new UnauthorizedError("Google identity token has expired.");
  }
  const nonce = String(claims.nonce || "");
  if (!nonce || nonce !== expectedNonce) {
    throw new UnauthorizedError("Google authentication nonce check failed.");
  }
  const sub = String(claims.sub || "").trim();
  const email = String(claims.email || "").trim().toLowerCase();
  const emailVerified = claims.email_verified === true || claims.email_verified === "true";
  if (!sub || !email) {
    throw new UnauthorizedError("Google account did not return a valid email identity.");
  }
  return {
    sub,
    email,
    emailVerified,
    name: String(claims.name || email.split("@")[0] || "N\xEDt\xF2s\xED Customer").trim(),
    picture: claims.picture ? String(claims.picture) : void 0
  };
}
function createGoogleAuthUrl(params) {
  const diag = getGoogleOAuthDiagnostics();
  const creds = getGoogleOAuthCredentials();
  if (!creds) {
    throw new AppError(
      503,
      "GOOGLE_AUTH_UNCONFIGURED",
      `Google Sign-In is not configured (${diag.missing.join(", ")} missing on the server). Use email sign-in or configure server OAuth credentials.`
    );
  }
  const db = getDb();
  const state = crypto7.randomBytes(24).toString("base64url");
  const nonce = crypto7.randomBytes(24).toString("base64url");
  const codeVerifier = crypto7.randomBytes(32).toString("base64url");
  const codeChallenge = crypto7.createHash("sha256").update(codeVerifier).digest("base64url");
  const now = /* @__PURE__ */ new Date();
  const nowIso = now.toISOString();
  const expiresAtIso = new Date(now.getTime() + 10 * 60 * 1e3).toISOString();
  const safeRoute = normalizeSafeReturnRoute(params.returnRoute);
  let validIntentId = null;
  if (params.intentId) {
    const intentRow = db.prepare("SELECT id FROM purchase_intents WHERE id = ? LIMIT 1").get(params.intentId);
    if (intentRow) validIntentId = intentRow.id;
  }
  db.prepare(
    `INSERT INTO oauth_states (
      state, nonce, code_verifier, redirect_uri, return_route, intent_id, flow_mode, expires_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    state,
    nonce,
    codeVerifier,
    params.redirectUri,
    safeRoute,
    validIntentId,
    params.flowMode === "redirect" ? "redirect" : "popup",
    expiresAtIso,
    nowIso
  );
  const authParams = new URLSearchParams({
    client_id: creds.clientId,
    redirect_uri: params.redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state,
    nonce,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    prompt: "select_account"
  });
  return {
    url: `https://accounts.google.com/o/oauth2/v2/auth?${authParams.toString()}`,
    state
  };
}
async function handleGoogleCallback(query, deps = {}) {
  const db = getDb();
  const stateParam = typeof query.state === "string" ? query.state.trim() : "";
  if (!stateParam) {
    return {
      status: "ERROR",
      intentId: null,
      returnRoute: "home",
      flowMode: "popup",
      message: "Missing OAuth state parameter. Please try signing in with Google again."
    };
  }
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const stateRow = withTransaction((txDb) => {
    const row = txDb.prepare("SELECT * FROM oauth_states WHERE state = ? LIMIT 1").get(stateParam);
    if (!row || row.consumed_at) {
      return null;
    }
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      txDb.prepare("UPDATE oauth_states SET consumed_at = ? WHERE state = ?").run(nowIso, row.state);
      return "EXPIRED";
    }
    txDb.prepare("UPDATE oauth_states SET consumed_at = ? WHERE state = ?").run(nowIso, row.state);
    return row;
  });
  if (!stateRow) {
    return {
      status: "ERROR",
      intentId: null,
      returnRoute: "home",
      flowMode: "popup",
      message: "This Google sign-in link has already been used or is invalid. Please try again."
    };
  }
  if (stateRow === "EXPIRED") {
    return {
      status: "ERROR",
      intentId: null,
      returnRoute: "home",
      flowMode: "popup",
      message: "Google sign-in timed out. Please try again."
    };
  }
  const safeRoute = normalizeSafeReturnRoute(stateRow.return_route);
  const flowMode = stateRow.flow_mode === "redirect" ? "redirect" : "popup";
  if (query.error) {
    if (query.error === "access_denied") {
      return {
        status: "CANCELLED",
        intentId: stateRow.intent_id,
        returnRoute: safeRoute,
        flowMode,
        message: "Google sign-in was cancelled. Your selection is still right here."
      };
    }
    return {
      status: "ERROR",
      intentId: stateRow.intent_id,
      returnRoute: safeRoute,
      flowMode,
      message: `Google sign-in could not complete (${query.error}).`
    };
  }
  const codeParam = typeof query.code === "string" ? query.code.trim() : "";
  if (!codeParam) {
    return {
      status: "ERROR",
      intentId: stateRow.intent_id,
      returnRoute: safeRoute,
      flowMode,
      message: "Google authorization code missing."
    };
  }
  const creds = getGoogleOAuthCredentials();
  if (!creds) {
    return {
      status: "ERROR",
      intentId: stateRow.intent_id,
      returnRoute: safeRoute,
      flowMode,
      message: "Google Sign-In credentials are not configured on the server."
    };
  }
  try {
    const fetchFn = deps.fetchFn || fetch;
    const tokenRes = await fetchFn("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code: codeParam,
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        redirect_uri: stateRow.redirect_uri,
        grant_type: "authorization_code",
        code_verifier: stateRow.code_verifier
      }).toString()
    });
    const tokenJson = await tokenRes.json();
    if (!tokenRes.ok || !tokenJson.id_token) {
      if (tokenJson.error === "redirect_uri_mismatch") {
        throw new UnauthorizedError(
          `Google redirect URI mismatch (${stateRow.redirect_uri}). Add this exact callback URI to Google Cloud Console.`
        );
      }
      if (tokenJson.error === "invalid_client") {
        throw new UnauthorizedError(
          "Google OAuth client credentials were rejected. Verify GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET on the server."
        );
      }
      throw new UnauthorizedError(tokenJson.error_description || "Google rejected the authorization exchange.");
    }
    const identity = deps.verifyIdTokenFn ? await deps.verifyIdTokenFn(tokenJson.id_token, stateRow.nonce, creds.clientId) : await verifyGoogleIdTokenWithJwks(tokenJson.id_token, stateRow.nonce, creds.clientId, fetchFn);
    if (!identity.emailVerified) {
      throw new ForbiddenError("Please verify your Google email address before signing in to N\xEDt\xF2s\xED.");
    }
    const result = withTransaction((txDb) => {
      const txNow = (/* @__PURE__ */ new Date()).toISOString();
      let userId = null;
      let isNewAccount = false;
      let linkedExistingAccount = false;
      const existingOauth = txDb.prepare("SELECT id, user_id FROM oauth_accounts WHERE provider = 'GOOGLE' AND provider_subject = ? LIMIT 1").get(identity.sub);
      if (existingOauth) {
        const userRow = txDb.prepare("SELECT id, is_suspended FROM users WHERE id = ? LIMIT 1").get(existingOauth.user_id);
        if (!userRow || userRow.is_suspended === 1) {
          throw new ForbiddenError("This account has been suspended by N\xEDt\xF2s\xED Operations.");
        }
        userId = userRow.id;
        txDb.prepare("UPDATE oauth_accounts SET email = ?, avatar_url = ?, updated_at = ? WHERE id = ?").run(identity.email, identity.picture || null, txNow, existingOauth.id);
      } else {
        const existingUser = txDb.prepare("SELECT id, role, is_suspended FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1").get(identity.email);
        if (existingUser) {
          if (existingUser.is_suspended === 1) {
            throw new ForbiddenError("This account has been suspended by N\xEDt\xF2s\xED Operations.");
          }
          const boundGoogle = txDb.prepare("SELECT provider_subject FROM oauth_accounts WHERE user_id = ? AND provider = 'GOOGLE' LIMIT 1").get(existingUser.id);
          if (boundGoogle && boundGoogle.provider_subject !== identity.sub) {
            throw new ForbiddenError(
              "This account is already linked to a different Google identity. Sign in with that Google account or email password."
            );
          }
          userId = existingUser.id;
          linkedExistingAccount = true;
          if (!boundGoogle) {
            txDb.prepare(
              `INSERT INTO oauth_accounts (id, user_id, provider, provider_subject, email, email_verified, avatar_url, created_at, updated_at)
                 VALUES (?, ?, 'GOOGLE', ?, ?, 1, ?, ?, ?)`
            ).run(
              crypto7.randomUUID(),
              existingUser.id,
              identity.sub,
              identity.email,
              identity.picture || null,
              txNow,
              txNow
            );
          }
        } else {
          userId = crypto7.randomUUID();
          isNewAccount = true;
          txDb.prepare(
            `INSERT INTO users (
                id, email, password_hash, full_name, phone, role, default_area, saved_address, created_at, updated_at
              ) VALUES (?, ?, '!OAUTH_GOOGLE_ONLY!', ?, '', 'CUSTOMER', 'Oke-Fia', '', ?, ?)`
          ).run(userId, identity.email, identity.name, txNow, txNow);
          txDb.prepare(
            `INSERT INTO oauth_accounts (id, user_id, provider, provider_subject, email, email_verified, avatar_url, created_at, updated_at)
               VALUES (?, ?, 'GOOGLE', ?, ?, 1, ?, ?, ?)`
          ).run(
            crypto7.randomUUID(),
            userId,
            identity.sub,
            identity.email,
            identity.picture || null,
            txNow,
            txNow
          );
          createNotificationSafe({
            userId,
            title: "Welcome to N\xEDt\xF2s\xED Osogbo",
            message: "Your Google account is ready. Add a phone number at checkout so riders and pharmacists can reach you.",
            category: "SYSTEM"
          });
        }
      }
      if (stateRow.intent_id) {
        txDb.prepare("UPDATE purchase_intents SET user_id = COALESCE(user_id, ?), updated_at = ? WHERE id = ?").run(userId, txNow, stateRow.intent_id);
      }
      const handoffCode = crypto7.randomBytes(24).toString("base64url");
      const handoffExpires = new Date(Date.now() + 2 * 60 * 1e3).toISOString();
      txDb.prepare(
        `INSERT INTO oauth_handoffs (
            code, user_id, intent_id, return_route, is_new_account, linked_existing_account, expires_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        handoffCode,
        userId,
        stateRow.intent_id,
        safeRoute,
        isNewAccount ? 1 : 0,
        linkedExistingAccount ? 1 : 0,
        handoffExpires,
        txNow
      );
      return { handoffCode, userId, isNewAccount, linkedExistingAccount };
    });
    trackAnalyticsEvent("google_auth_completed", "CUSTOMER", {
      isNewAccount: result.isNewAccount,
      linkedExistingAccount: result.linkedExistingAccount
    });
    return {
      status: "SUCCESS",
      handoffCode: result.handoffCode,
      intentId: stateRow.intent_id,
      returnRoute: safeRoute,
      flowMode
    };
  } catch (err) {
    const msg = err instanceof AppError ? err.message : "Unable to complete Google sign-in right now.";
    return {
      status: "ERROR",
      intentId: stateRow.intent_id,
      returnRoute: safeRoute,
      flowMode,
      message: msg
    };
  }
}
function exchangeGoogleHandoff(code) {
  const trimmed = code.trim();
  if (!trimmed) {
    throw new UnauthorizedError("Missing sign-in exchange code.");
  }
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const handoff = withTransaction((db) => {
    const row = db.prepare("SELECT * FROM oauth_handoffs WHERE code = ? LIMIT 1").get(trimmed);
    if (!row || row.consumed_at) {
      throw new UnauthorizedError("This sign-in code is invalid or has already been used.");
    }
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      throw new ConflictError("Sign-in session expired. Please sign in with Google again.");
    }
    db.prepare("UPDATE oauth_handoffs SET consumed_at = ? WHERE code = ?").run(nowIso, row.code);
    return row;
  });
  const user = loadAuthUserById(handoff.user_id);
  if (!user) {
    throw new ForbiddenError("Unable to sign in: account is unavailable or suspended.");
  }
  const token = signAuthToken(user.id, user.role);
  return {
    token,
    user,
    intentId: handoff.intent_id,
    returnRoute: normalizeSafeReturnRoute(handoff.return_route),
    isNewAccount: handoff.is_new_account === 1,
    linkedExistingAccount: handoff.linked_existing_account === 1
  };
}

// src/server/routes/authRoutes.ts
var authRouter = Router();
var authLimiter = rateLimit({ keyPrefix: "auth", windowMs: 6e4, maxRequests: 30 });
authRouter.post("/register", authLimiter, (req, res, next) => {
  try {
    rejectIfAuthenticated(req, "register a new customer account");
    const input = registerCustomerSchema.parse(req.body);
    const db = getDb();
    const existing = db.prepare("SELECT id FROM users WHERE email = ? LIMIT 1").get(input.email);
    if (existing) {
      throw new ConflictError("An account with this email already exists.");
    }
    const id = crypto8.randomUUID();
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    db.prepare(
      `INSERT INTO users (
        id, email, password_hash, full_name, phone, role, default_area, saved_address, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'CUSTOMER', ?, ?, ?, ?)`
    ).run(
      id,
      input.email.toLowerCase(),
      hashPassword(input.password),
      input.fullName,
      input.phone,
      input.defaultArea,
      input.savedAddress,
      nowIso,
      nowIso
    );
    createNotificationSafe({
      userId: id,
      title: "Welcome to N\xEDt\xF2s\xED Osogbo",
      message: "You can now track pharmacy orders, availability enquiries, and neighbourhood kitchen deliveries.",
      category: "SYSTEM"
    });
    const user = loadAuthUserById(id);
    const token = signAuthToken(user.id, user.role);
    setSessionCookie(req, res, token);
    res.status(201).json({ token, user });
  } catch (err) {
    next(err);
  }
});
authRouter.post("/register-merchant", authLimiter, (req, res, next) => {
  try {
    rejectIfAuthenticated(req, "register a new business account");
    const input = registerMerchantSchema.parse(req.body);
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const result = withTransaction((db) => {
      const existing = db.prepare("SELECT id FROM users WHERE email = ? LIMIT 1").get(input.email);
      if (existing) {
        throw new ConflictError("An account with this email already exists.");
      }
      const userId = crypto8.randomUUID();
      const orgId = crypto8.randomUUID();
      const bizId = crypto8.randomUUID();
      const baseSlug = input.businessName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
      const slug = `${baseSlug || "business"}-${crypto8.randomInt(100, 999)}`;
      db.prepare(
        `INSERT INTO users (id, email, password_hash, full_name, phone, role, default_area, saved_address, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'MERCHANT_OWNER', ?, '', ?, ?)`
      ).run(userId, input.email.toLowerCase(), hashPassword(input.password), input.fullName, input.phone, input.area, nowIso, nowIso);
      db.prepare("INSERT INTO organisations (id, name, slug, created_at) VALUES (?, ?, ?, ?)").run(
        orgId,
        input.businessName,
        `${slug}-org`,
        nowIso
      );
      db.prepare(
        "INSERT INTO organisation_memberships (id, organisation_id, user_id, role, created_at) VALUES (?, ?, ?, 'MERCHANT_OWNER', ?)"
      ).run(crypto8.randomUUID(), orgId, userId, nowIso);
      const defaultHero = input.businessType === "PHARMACY" ? "/images/pharm_oluyole_store.jpg" : input.businessType === "RESTAURANT" ? "/images/rest_oriolokun_dining.jpg" : "/images/local_odua_botanical.jpg";
      db.prepare(
        `INSERT INTO businesses (
          id, organisation_id, slug, name, type, category_label, tagline, description,
          verification_status, pcn_license_ref, superintendent_pharmacist,
          area, address, landmark, latitude, longitude, phone, email, hero_image_url,
          is_featured, hours_verified, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'UNVERIFIED', ?, ?, ?, ?, ?, 7.7710, 4.5560, ?, ?, ?, 0, 0, ?, ?)`
      ).run(
        bizId,
        orgId,
        slug,
        input.businessName,
        input.businessType,
        input.businessType === "PHARMACY" ? "Community Pharmacy" : input.businessType === "RESTAURANT" ? "Independent Kitchen" : "Local Business",
        "Newly registered Osogbo business awaiting verification.",
        "Complete business verification from your dashboard to go live in public discovery.",
        input.pcnLicenseRef || null,
        input.superintendentPharmacist || null,
        input.area,
        input.address,
        input.landmark,
        input.phone,
        input.email.toLowerCase(),
        defaultHero,
        nowIso,
        nowIso
      );
      for (let day = 0; day < 7; day++) {
        db.prepare(
          "INSERT INTO business_hours (id, business_id, day_of_week, open_time, close_time, is_closed) VALUES (?, ?, ?, ?, ?, 0)"
        ).run(crypto8.randomUUID(), bizId, day, "08:30", "20:30");
      }
      rebuildSearchIndex(db);
      return userId;
    });
    const user = loadAuthUserById(result);
    const token = signAuthToken(user.id, user.role);
    setSessionCookie(req, res, token);
    res.status(201).json({ token, user });
  } catch (err) {
    next(err);
  }
});
authRouter.post("/login", authLimiter, (req, res, next) => {
  try {
    rejectIfAuthenticated(req, "sign into a different account");
    const input = loginSchema.parse(req.body);
    const db = getDb();
    const row = db.prepare("SELECT id, password_hash, is_suspended FROM users WHERE email = ? LIMIT 1").get(input.email.toLowerCase());
    if (!row || !row.password_hash || !verifyPassword(input.password, row.password_hash)) {
      throw new UnauthorizedError("Invalid email or password.");
    }
    if (row.is_suspended === 1) {
      throw new ForbiddenError("This account has been suspended by N\xEDt\xF2s\xED Operations.");
    }
    const user = loadAuthUserById(row.id);
    if (!user) throw new UnauthorizedError("Unable to load account.");
    const token = signAuthToken(user.id, user.role);
    setSessionCookie(req, res, token);
    res.json({ token, user });
  } catch (err) {
    next(err);
  }
});
authRouter.get("/admin/status", (_req, res) => {
  const db = getDb();
  const countRow = db.prepare("SELECT COUNT(*) as c FROM users WHERE role = 'ADMIN'").get();
  const passcodeConfigured = Boolean(process.env.NITOSI_ADMIN_PASSCODE?.trim());
  res.json({
    hasClaimedAdmin: countRow.c > 0,
    passcodeConfigured
  });
});
var adminClaimOrLoginSchema = z2.object({
  email: z2.string().trim().email(),
  fullName: z2.string().trim().min(2).max(100).optional(),
  password: z2.string().min(8).max(128)
});
authRouter.post("/admin/claim", authLimiter, (req, res, next) => {
  try {
    rejectIfAuthenticated(req, "sign into operations admin");
    const input = adminClaimOrLoginSchema.parse(req.body);
    const envPasscode = process.env.NITOSI_ADMIN_PASSCODE?.trim();
    const db = getDb();
    if (envPasscode) {
      const passBuf = Buffer.from(input.password, "utf8");
      const envBuf = Buffer.from(envPasscode, "utf8");
      if (passBuf.length !== envBuf.length || !crypto8.timingSafeEqual(passBuf, envBuf)) {
        throw new UnauthorizedError("Invalid operations passcode.");
      }
      let adminRow = db.prepare("SELECT id FROM users WHERE role = 'ADMIN' AND email = ? LIMIT 1").get(input.email.toLowerCase());
      if (!adminRow) {
        const id = crypto8.randomUUID();
        const nowIso = (/* @__PURE__ */ new Date()).toISOString();
        db.prepare(
          `INSERT INTO users (id, email, password_hash, full_name, phone, role, default_area, saved_address, created_at, updated_at)
           VALUES (?, ?, ?, ?, '+234 800 000 0000', 'ADMIN', 'Oke-Fia', '', ?, ?)`
        ).run(id, input.email.toLowerCase(), hashPassword(input.password), input.fullName || "N\xEDt\xF2s\xED Operations Lead", nowIso, nowIso);
        adminRow = { id };
      }
      const user2 = loadAuthUserById(adminRow.id);
      const token2 = signAuthToken(user2.id, user2.role);
      setSessionCookie(req, res, token2);
      res.json({ token: token2, user: user2 });
      return;
    }
    const userId = withTransaction((txDb) => {
      const existingAdmin = txDb.prepare("SELECT id, email, password_hash FROM users WHERE role = 'ADMIN' LIMIT 1").get();
      if (existingAdmin) {
        if (existingAdmin.email.toLowerCase() !== input.email.toLowerCase() || !existingAdmin.password_hash || !verifyPassword(input.password, existingAdmin.password_hash)) {
          throw new UnauthorizedError("Operations console already claimed. Sign in with the claimed administrator credentials.");
        }
        return existingAdmin.id;
      }
      const emailConflict = txDb.prepare("SELECT id FROM users WHERE email = ? LIMIT 1").get(input.email.toLowerCase());
      if (emailConflict) {
        throw new ConflictError("Use a dedicated operations email not already registered as a customer or merchant.");
      }
      const id = crypto8.randomUUID();
      const nowIso = (/* @__PURE__ */ new Date()).toISOString();
      txDb.prepare(
        `INSERT INTO users (id, email, password_hash, full_name, phone, role, default_area, saved_address, created_at, updated_at)
         VALUES (?, ?, ?, ?, '+234 800 000 0000', 'ADMIN', 'Oke-Fia', '', ?, ?)`
      ).run(
        id,
        input.email.toLowerCase(),
        hashPassword(input.password),
        input.fullName || "N\xEDt\xF2s\xED Operations Administrator",
        nowIso,
        nowIso
      );
      return id;
    });
    const user = loadAuthUserById(userId);
    const token = signAuthToken(user.id, user.role);
    setSessionCookie(req, res, token);
    res.json({ token, user });
  } catch (err) {
    next(err);
  }
});
authRouter.get("/session", (req, res) => {
  res.json({
    authenticated: Boolean(req.authUser),
    user: req.authUser ?? null
  });
});
authRouter.post("/logout", (req, res) => {
  revokeAuthSession(req.authSessionId);
  clearSessionCookie(req, res);
  res.json({ ok: true });
});
authRouter.get("/me", requireAuth, (req, res) => {
  res.json({ user: req.authUser });
});
authRouter.patch("/me", requireAuth, (req, res, next) => {
  try {
    const input = updateProfileSchema.parse(req.body);
    const db = getDb();
    db.prepare(
      `UPDATE users
       SET full_name = ?, phone = ?, default_area = ?, saved_address = ?, notify_sms = ?, notify_email = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      input.fullName,
      input.phone,
      input.defaultArea,
      input.savedAddress,
      input.notifySms ? 1 : 0,
      input.notifyEmail ? 1 : 0,
      (/* @__PURE__ */ new Date()).toISOString(),
      req.authUser.id
    );
    res.json({ user: loadAuthUserById(req.authUser.id) });
  } catch (err) {
    next(err);
  }
});
authRouter.get("/notifications", requireAuth, (req, res) => {
  const db = getDb();
  const rows = db.prepare("SELECT id, title, message, category, is_read, created_at FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 30").all(req.authUser.id);
  res.json({
    notifications: rows.map((r) => ({
      id: r.id,
      title: r.title,
      message: r.message,
      category: r.category,
      isRead: r.is_read === 1,
      createdAt: r.created_at
    }))
  });
});
authRouter.post("/notifications/read-all", requireAuth, (req, res) => {
  const db = getDb();
  db.prepare("UPDATE notifications SET is_read = 1 WHERE user_id = ?").run(req.authUser.id);
  res.json({ ok: true });
});
authRouter.get("/support-tickets", requireAuth, (req, res) => {
  const db = getDb();
  const rows = db.prepare("SELECT * FROM support_tickets WHERE user_id = ? ORDER BY created_at DESC").all(req.authUser.id);
  res.json({ tickets: rows });
});
authRouter.post("/support-tickets", requireAuth, (req, res, next) => {
  try {
    const input = createSupportTicketSchema.parse(req.body);
    const db = getDb();
    const id = crypto8.randomUUID();
    const ref = `TKT-OSG-${crypto8.randomInt(1e3, 9999)}`;
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    db.prepare(
      `INSERT INTO support_tickets (id, reference_code, user_id, subject, category, description, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'OPEN', ?, ?)`
    ).run(id, ref, req.authUser.id, input.subject, input.category, input.description, nowIso, nowIso);
    res.status(201).json({
      ticket: {
        id,
        referenceCode: ref,
        subject: input.subject,
        category: input.category,
        description: input.description,
        status: "OPEN",
        createdAt: nowIso
      }
    });
  } catch (err) {
    next(err);
  }
});
authRouter.get("/google/status", (req, res) => {
  const diag = getGoogleOAuthDiagnostics();
  res.json({
    configured: diag.configured,
    callbackPath: "/api/auth/google/callback",
    redirectUri: getGoogleRedirectUri(req),
    missing: diag.missing,
    warnings: diag.warnings
  });
});
authRouter.get("/google/url", authLimiter, (req, res, next) => {
  try {
    rejectIfAuthenticated(req, "sign in with Google");
    const returnRoute = typeof req.query.returnRoute === "string" ? req.query.returnRoute : "home";
    const intentId = typeof req.query.intentId === "string" ? req.query.intentId : null;
    const flowMode = req.query.flowMode === "redirect" ? "redirect" : "popup";
    const redirectUri = getGoogleRedirectUri(req);
    const data = createGoogleAuthUrl({
      redirectUri,
      returnRoute,
      intentId,
      flowMode
    });
    res.json(data);
  } catch (err) {
    next(err);
  }
});
function renderGoogleCallbackHtml(payload, fallbackRelativeUrl) {
  const safePayload = JSON.stringify(payload).replace(/</g, "\\u003c");
  const safeFallback = JSON.stringify(fallbackRelativeUrl).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Signing in to N\xEDt\xF2s\xED...</title>
    <style>
      body { font-family: system-ui, -apple-system, sans-serif; background: #EDE9DF; color: #22221F; display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 24px; text-align: center; }
      .card { max-width: 380px; border: 1px solid rgba(34,34,31,.2); background: #F5F2EA; padding: 24px; }
    </style>
  </head>
  <body>
    <div class="card">
      <p>Completing Google sign-in for N\xEDt\xF2s\xED...</p>
    </div>
    <script>
      (function () {
        var data = ${safePayload};
        var fallbackUrl = ${safeFallback};
        if (window.opener && !window.opener.closed) {
          try {
            window.opener.postMessage(data, '*');
            window.close();
            return;
          } catch (e) {}
        }
        window.location.replace(fallbackUrl);
      })();
    </script>
  </body>
</html>`;
}
authRouter.get(["/google/callback", "/google/callback/"], async (req, res) => {
  const outcome = await handleGoogleCallback({
    code: typeof req.query.code === "string" ? req.query.code : void 0,
    state: typeof req.query.state === "string" ? req.query.state : void 0,
    error: typeof req.query.error === "string" ? req.query.error : void 0
  });
  if (outcome.status === "SUCCESS") {
    const qs2 = new URLSearchParams({
      google_auth_code: outcome.handoffCode,
      view: outcome.returnRoute
    });
    if (outcome.intentId) qs2.set("intent", outcome.intentId);
    res.status(200).type("html").send(
      renderGoogleCallbackHtml(
        {
          type: "NITOSI_GOOGLE_AUTH_SUCCESS",
          code: outcome.handoffCode,
          intentId: outcome.intentId,
          returnRoute: outcome.returnRoute
        },
        `/?${qs2.toString()}`
      )
    );
    return;
  }
  if (outcome.status === "CANCELLED") {
    const qs2 = new URLSearchParams({
      google_auth_cancelled: "1",
      view: outcome.returnRoute
    });
    if (outcome.intentId) qs2.set("intent", outcome.intentId);
    res.status(200).type("html").send(
      renderGoogleCallbackHtml(
        {
          type: "NITOSI_GOOGLE_AUTH_CANCELLED",
          intentId: outcome.intentId,
          returnRoute: outcome.returnRoute,
          message: outcome.message
        },
        `/?${qs2.toString()}`
      )
    );
    return;
  }
  const qs = new URLSearchParams({
    google_auth_error: outcome.message,
    view: outcome.returnRoute
  });
  if (outcome.intentId) qs.set("intent", outcome.intentId);
  res.status(200).type("html").send(
    renderGoogleCallbackHtml(
      {
        type: "NITOSI_GOOGLE_AUTH_ERROR",
        intentId: outcome.intentId,
        returnRoute: outcome.returnRoute,
        message: outcome.message
      },
      `/?${qs.toString()}`
    )
  );
});
var exchangeSchema = z2.object({
  code: z2.string().trim().min(4).max(256)
});
authRouter.post("/google/exchange", authLimiter, (req, res, next) => {
  try {
    rejectIfAuthenticated(req, "complete another Google sign-in");
    const { code } = exchangeSchema.parse(req.body);
    const result = exchangeGoogleHandoff(code);
    setSessionCookie(req, res, result.token);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// src/server/routes/publicRoutes.ts
import { Router as Router2 } from "express";

// src/server/services/searchService.ts
var DEFAULT_DISCOVERY_LIMIT = 5;
var MAX_DISCOVERY_LIMIT = 20;
function getLagosNowParts() {
  const lagosNow = new Date(Date.now() + 60 * 60 * 1e3);
  const dayOfWeek = lagosNow.getUTCDay();
  const hh = String(lagosNow.getUTCHours()).padStart(2, "0");
  const mm = String(lagosNow.getUTCMinutes()).padStart(2, "0");
  return { dayOfWeek, currentHHMM: `${hh}:${mm}` };
}
function computeIsOpenNow(hours, hoursVerified) {
  if (!hoursVerified || hours.length === 0) return false;
  const { dayOfWeek, currentHHMM } = getLagosNowParts();
  const today = hours.find((h) => h.dayOfWeek === dayOfWeek);
  if (!today || today.isClosed) return false;
  return currentHHMM >= today.openTime && currentHHMM <= today.closeTime;
}
function loadHoursForBusinessIds(businessIds) {
  const result = /* @__PURE__ */ new Map();
  if (businessIds.length === 0) return result;
  const db = getDb();
  const placeholders = businessIds.map(() => "?").join(",");
  const rows = db.prepare(
    `SELECT business_id, day_of_week, open_time, close_time, is_closed
       FROM business_hours
       WHERE business_id IN (${placeholders})
       ORDER BY day_of_week ASC`
  ).all(...businessIds);
  for (const r of rows) {
    const list = result.get(r.business_id) || [];
    list.push({
      dayOfWeek: r.day_of_week,
      openTime: r.open_time,
      closeTime: r.close_time,
      isClosed: r.is_closed === 1
    });
    result.set(r.business_id, list);
  }
  return result;
}
function mapBusinessRow(row, hoursMap) {
  const id = String(row.id);
  const hoursVerified = Number(row.hours_verified) === 1;
  const hours = hoursMap.get(id) || [];
  return {
    id,
    organisationId: String(row.organisation_id),
    slug: String(row.slug),
    name: String(row.name),
    type: row.type,
    categoryLabel: String(row.category_label),
    tagline: String(row.tagline),
    description: String(row.description),
    verificationStatus: row.verification_status,
    pcnLicenseRef: row.pcn_license_ref ? String(row.pcn_license_ref) : null,
    superintendentPharmacist: row.superintendent_pharmacist ? String(row.superintendent_pharmacist) : null,
    area: String(row.area),
    address: String(row.address),
    landmark: String(row.landmark || ""),
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    phone: String(row.phone),
    email: String(row.email),
    heroImageUrl: String(row.hero_image_url),
    isFeatured: Number(row.is_featured) === 1,
    isDemo: Number(row.is_demo ?? 0) === 1,
    hoursVerified,
    isOpenNow: computeIsOpenNow(hours, hoursVerified),
    hours,
    averageResponseMinutes: row.average_response_minutes !== null ? Number(row.average_response_minutes) : null,
    createdAt: String(row.created_at)
  };
}
function isDemoDiscoveryVisible() {
  const showFlag = process.env.NITOSI_SHOW_DEMO?.trim().toLowerCase();
  if (showFlag === "true") return true;
  if (showFlag === "false") return false;
  return process.env.NODE_ENV !== "production";
}
function mapPharmacyProductRow(p, biz) {
  return {
    id: String(p.id),
    businessId: biz.id,
    businessName: biz.name,
    businessSlug: biz.slug,
    businessArea: biz.area,
    businessVerificationStatus: biz.verificationStatus,
    name: String(p.name),
    brand: String(p.brand || ""),
    genericName: String(p.generic_name || ""),
    description: String(p.description || ""),
    imageUrl: p.image_url ? String(p.image_url) : null,
    strengthOrPack: String(p.strength_or_pack),
    category: String(p.category),
    requiresPharmacistReview: Number(p.requires_pharmacist_review) === 1,
    requiresPrescription: Number(p.requires_prescription) === 1,
    regulatoryClassification: p.regulatory_classification || "NOT_APPROVED",
    listingStatus: p.listing_status || "PENDING_ADMIN_APPROVAL",
    availabilityConfidence: p.availability_confidence,
    indicativePriceKobo: p.indicative_price_kobo !== null ? Number(p.indicative_price_kobo) : null,
    stockQuantity: Number(p.stock_quantity ?? 0),
    lastConfirmedAt: p.last_confirmed_at ? String(p.last_confirmed_at) : null,
    notes: p.notes ? String(p.notes) : null
  };
}
function isPharmacyCheckoutEnabled() {
  const db = getDb();
  const row = db.prepare("SELECT value FROM system_configurations WHERE key = 'pharmacy_online_checkout_enabled' LIMIT 1").get();
  return row?.value === "true";
}
function encodeCursor(cursor) {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}
function decodeCursor(raw) {
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (parsed.d !== 0 && parsed.d !== 1 || typeof parsed.c !== "string" || !parsed.c || typeof parsed.i !== "string" || !parsed.i) {
      throw new Error("Malformed cursor fields");
    }
    return { d: parsed.d, c: parsed.c, i: parsed.i };
  } catch {
    throw new AppError(400, "INVALID_CURSOR", "Invalid pagination cursor.");
  }
}
function listBusinessesPaginated(filters) {
  const db = getDb();
  const rawLimit = typeof filters?.limit === "number" && Number.isFinite(filters.limit) ? Math.trunc(filters.limit) : DEFAULT_DISCOVERY_LIMIT;
  const limit = Math.min(MAX_DISCOVERY_LIMIT, Math.max(1, rawLimit));
  const clauses = ["b.verification_status = 'VERIFIED'"];
  const params = [];
  if (!isDemoDiscoveryVisible()) {
    clauses.push("b.is_demo = 0");
  }
  if (filters?.type) {
    clauses.push("b.type = ?");
    params.push(filters.type);
  }
  if (filters?.area && filters.area !== "All Osogbo") {
    clauses.push("b.area = ?");
    params.push(filters.area);
  }
  if (filters?.openNowOnly) {
    const { dayOfWeek, currentHHMM } = getLagosNowParts();
    clauses.push(
      `b.hours_verified = 1 AND EXISTS (
        SELECT 1 FROM business_hours bh
        WHERE bh.business_id = b.id
          AND bh.day_of_week = ?
          AND bh.is_closed = 0
          AND bh.open_time <= ?
          AND bh.close_time >= ?
      )`
    );
    params.push(dayOfWeek, currentHHMM, currentHHMM);
  }
  if (filters?.cursor) {
    const cur = decodeCursor(filters.cursor);
    clauses.push(
      `(b.is_demo > ? OR (b.is_demo = ? AND (b.created_at < ? OR (b.created_at = ? AND b.id < ?))))`
    );
    params.push(cur.d, cur.d, cur.c, cur.c, cur.i);
  }
  const whereSql = `WHERE ${clauses.join(" AND ")}`;
  const rows = db.prepare(
    `SELECT b.id, b.organisation_id, b.slug, b.name, b.type, b.category_label, b.tagline, b.description,
              b.verification_status, b.pcn_license_ref, b.superintendent_pharmacist,
              b.area, b.address, b.landmark, b.latitude, b.longitude, b.phone, b.email, b.hero_image_url,
              b.is_featured, b.is_demo, b.hours_verified, b.average_response_minutes, b.created_at
       FROM businesses b
       ${whereSql}
       ORDER BY b.is_demo ASC, b.created_at DESC, b.id DESC
       LIMIT ?`
  ).all(...params, limit + 1);
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const hoursMap = loadHoursForBusinessIds(pageRows.map((r) => String(r.id)));
  const businesses = pageRows.map((r) => mapBusinessRow(r, hoursMap));
  const lastRow = pageRows[pageRows.length - 1];
  const nextCursor = hasMore && lastRow ? encodeCursor({
    d: Number(lastRow.is_demo ?? 0) === 1 ? 1 : 0,
    c: String(lastRow.created_at),
    i: String(lastRow.id)
  }) : null;
  return {
    businesses,
    nextCursor,
    hasMore
  };
}
function listBusinesses(filters) {
  const db = getDb();
  const clauses = [];
  const params = [];
  if (!filters?.includeUnverified) {
    clauses.push("verification_status = 'VERIFIED'");
  } else if (!filters?.includeSuspended) {
    clauses.push("verification_status != 'SUSPENDED'");
  }
  if (!filters?.includeDemo && !isDemoDiscoveryVisible()) {
    clauses.push("is_demo = 0");
  }
  if (filters?.type) {
    clauses.push("type = ?");
    params.push(filters.type);
  }
  if (filters?.area && filters.area !== "All Osogbo") {
    clauses.push("area = ?");
    params.push(filters.area);
  }
  if (filters?.verifiedOnly) {
    clauses.push("verification_status = 'VERIFIED'");
  }
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = db.prepare(
    `SELECT * FROM businesses ${whereSql}
       ORDER BY is_demo ASC,
                CASE WHEN verification_status = 'VERIFIED' THEN 0 ELSE 1 END,
                created_at DESC,
                id DESC`
  ).all(...params);
  const hoursMap = loadHoursForBusinessIds(rows.map((r) => String(r.id)));
  const mapped = rows.map((r) => mapBusinessRow(r, hoursMap));
  if (filters?.openNowOnly) {
    return mapped.filter((b) => b.hoursVerified && b.isOpenNow);
  }
  return mapped;
}
function getBusinessBySlugOrId(slugOrId, options) {
  const db = getDb();
  const extraClauses = [];
  if (!options?.includeUnverified) {
    extraClauses.push("verification_status = 'VERIFIED'");
    if (!isDemoDiscoveryVisible()) {
      extraClauses.push("is_demo = 0");
    }
  }
  const extraSql = extraClauses.length > 0 ? `AND ${extraClauses.join(" AND ")}` : "";
  const row = db.prepare(`SELECT * FROM businesses WHERE (slug = ? OR id = ?) ${extraSql} LIMIT 1`).get(slugOrId, slugOrId);
  if (!row) return null;
  const hoursMap = loadHoursForBusinessIds([String(row.id)]);
  const business = mapBusinessRow(row, hoursMap);
  const productRows = db.prepare("SELECT * FROM pharmacy_products WHERE business_id = ? ORDER BY availability_confidence ASC, name ASC").all(business.id);
  const pharmacyProducts = productRows.map(
    (p) => mapPharmacyProductRow(p, business)
  );
  const menuRows = db.prepare("SELECT * FROM menu_items WHERE business_id = ? ORDER BY menu_category ASC, name ASC").all(business.id);
  const menuItems = menuRows.map((m) => ({
    id: String(m.id),
    businessId: business.id,
    menuCategory: String(m.menu_category),
    name: String(m.name),
    description: String(m.description),
    priceKobo: Number(m.price_kobo),
    prepTimeMinutes: Number(m.prep_time_minutes),
    isAvailable: Number(m.is_available) === 1,
    dietaryNote: m.dietary_note ? String(m.dietary_note) : null,
    imageUrl: m.image_url ? String(m.image_url) : null
  }));
  return {
    business,
    pharmacyProducts,
    menuItems,
    pharmacyCheckoutEnabled: isPharmacyCheckoutEnabled()
  };
}
function trigramSimilarity(a, b) {
  const clean = (s) => `  ${s.toLowerCase().replace(/[^a-z0-9 ]/g, "")}  `;
  const sa = clean(a);
  const sb = clean(b);
  const trigrams = (s) => {
    const set = /* @__PURE__ */ new Set();
    for (let i = 0; i <= s.length - 3; i++) {
      set.add(s.slice(i, i + 3));
    }
    return set;
  };
  const ta = trigrams(sa);
  const tb = trigrams(sb);
  if (ta.size === 0 || tb.size === 0) return 0;
  let intersection = 0;
  for (const t of ta) {
    if (tb.has(t)) intersection += 1;
  }
  return 2 * intersection / (ta.size + tb.size);
}
function universalSearch(params) {
  const db = getDb();
  const q = params.query.trim();
  trackAnalyticsEvent("universal_search", params.actorRole ?? null, {
    hasQuery: q.length > 0,
    area: params.area || "All Osogbo",
    category: params.category || "ALL"
  });
  const allBusinesses = listBusinesses({
    area: params.area,
    verifiedOnly: true,
    openNowOnly: params.openNowOnly
  });
  const allowedBizIds = new Set(allBusinesses.map((b) => b.id));
  const bizById = new Map(allBusinesses.map((b) => [b.id, b]));
  let matchedBizIds = /* @__PURE__ */ new Set();
  let matchedProductIds = /* @__PURE__ */ new Set();
  let matchedMenuIds = /* @__PURE__ */ new Set();
  if (!q) {
    for (const b of allBusinesses) matchedBizIds.add(b.id);
  } else {
    const ftsQuery = q.split(/\s+/).map((term) => term.replace(/[^a-zA-Z0-9]/g, "")).filter(Boolean).map((term) => `${term}*`).join(" ");
    if (ftsQuery) {
      try {
        const ftsRows = db.prepare("SELECT entity_id, entity_type, business_id FROM search_index WHERE search_index MATCH ? LIMIT 60").all(ftsQuery);
        for (const r of ftsRows) {
          if (!allowedBizIds.has(r.business_id)) continue;
          if (r.entity_type === "PHARMACY_PRODUCT") matchedProductIds.add(r.entity_id);
          else if (r.entity_type === "MENU_ITEM") matchedMenuIds.add(r.entity_id);
          else matchedBizIds.add(r.entity_id);
        }
      } catch {
      }
    }
    const qLower = q.toLowerCase();
    for (const b of allBusinesses) {
      const hay = `${b.name} ${b.categoryLabel} ${b.tagline} ${b.area}`;
      if (hay.toLowerCase().includes(qLower) || trigramSimilarity(q, b.name) >= 0.28) {
        matchedBizIds.add(b.id);
      }
    }
    const allProds = db.prepare("SELECT id, business_id, name, brand, generic_name, category FROM pharmacy_products").all();
    for (const p of allProds) {
      if (!allowedBizIds.has(p.business_id)) continue;
      const hay = `${p.name} ${p.brand} ${p.generic_name} ${p.category}`;
      if (hay.toLowerCase().includes(qLower) || trigramSimilarity(q, p.name) >= 0.28 || trigramSimilarity(q, p.generic_name) >= 0.28) {
        matchedProductIds.add(p.id);
      }
    }
    const allMenus = db.prepare("SELECT id, business_id, name, menu_category, description FROM menu_items").all();
    for (const m of allMenus) {
      if (!allowedBizIds.has(m.business_id)) continue;
      const hay = `${m.name} ${m.menu_category} ${m.description}`;
      if (hay.toLowerCase().includes(qLower) || trigramSimilarity(q, m.name) >= 0.28) {
        matchedMenuIds.add(m.id);
      }
    }
  }
  const pharmacies = params.category && params.category !== "ALL" && params.category !== "PHARMACY" ? [] : allBusinesses.filter((b) => b.type === "PHARMACY" && matchedBizIds.has(b.id));
  const restaurants = params.category && params.category !== "ALL" && params.category !== "RESTAURANT" ? [] : allBusinesses.filter((b) => b.type === "RESTAURANT" && matchedBizIds.has(b.id));
  const localBusinesses = params.category && params.category !== "ALL" && params.category !== "LOCAL_BUSINESS" ? [] : allBusinesses.filter((b) => b.type === "LOCAL_BUSINESS" && matchedBizIds.has(b.id));
  let pharmacyProducts = [];
  if (!params.category || params.category === "ALL" || params.category === "PHARMACY") {
    const prodSql = q ? `SELECT * FROM pharmacy_products WHERE id IN (${Array.from(matchedProductIds).map(() => "?").join(",") || "''"})` : "SELECT * FROM pharmacy_products";
    const prodRows = q && matchedProductIds.size === 0 ? [] : q ? db.prepare(prodSql).all(...Array.from(matchedProductIds)) : db.prepare(prodSql).all();
    pharmacyProducts = prodRows.filter((p) => allowedBizIds.has(String(p.business_id))).map((p) => {
      const b = bizById.get(String(p.business_id));
      return mapPharmacyProductRow(p, b);
    }).sort((a, b) => {
      const bizA = bizById.get(a.businessId);
      const bizB = bizById.get(b.businessId);
      if (bizA && bizB && bizA.isDemo !== bizB.isDemo) return bizA.isDemo ? 1 : -1;
      return a.name.localeCompare(b.name);
    });
  }
  let menuItems = [];
  if (!params.category || params.category === "ALL" || params.category === "RESTAURANT") {
    const menuSql = q ? `SELECT * FROM menu_items WHERE id IN (${Array.from(matchedMenuIds).map(() => "?").join(",") || "''"})` : "SELECT * FROM menu_items";
    const menuRows = q && matchedMenuIds.size === 0 ? [] : q ? db.prepare(menuSql).all(...Array.from(matchedMenuIds)) : db.prepare(menuSql).all();
    menuItems = menuRows.filter((m) => allowedBizIds.has(String(m.business_id))).map((m) => {
      const b = bizById.get(String(m.business_id));
      return {
        id: String(m.id),
        businessId: b.id,
        businessName: b.name,
        businessSlug: b.slug,
        businessArea: b.area,
        businessVerificationStatus: b.verificationStatus,
        menuCategory: String(m.menu_category),
        name: String(m.name),
        description: String(m.description),
        priceKobo: Number(m.price_kobo),
        prepTimeMinutes: Number(m.prep_time_minutes),
        isAvailable: Number(m.is_available) === 1,
        dietaryNote: m.dietary_note ? String(m.dietary_note) : null,
        imageUrl: m.image_url ? String(m.image_url) : null
      };
    }).sort((a, b) => {
      const bizA = bizById.get(a.businessId);
      const bizB = bizById.get(b.businessId);
      if (bizA && bizB && bizA.isDemo !== bizB.isDemo) return bizA.isDemo ? 1 : -1;
      return a.name.localeCompare(b.name);
    });
  }
  return {
    query: q,
    pharmacyCheckoutEnabled: isPharmacyCheckoutEnabled(),
    pharmacies,
    pharmacyProducts,
    restaurants,
    menuItems,
    localBusinesses
  };
}

// src/server/routes/publicRoutes.ts
var publicRouter = Router2();
publicRouter.get("/health", (_req, res) => {
  res.json({ status: "ok", service: "nitosi-monolith", market: "Osogbo, Osun State" });
});
publicRouter.get("/search", (req, res) => {
  const q = typeof req.query.q === "string" ? req.query.q : "";
  const area = typeof req.query.area === "string" ? req.query.area : "All Osogbo";
  const category = typeof req.query.category === "string" ? req.query.category : "ALL";
  const verifiedOnly = req.query.verifiedOnly === "true";
  const openNowOnly = req.query.openNowOnly === "true";
  const results = universalSearch({
    query: q,
    area,
    category,
    verifiedOnly,
    openNowOnly,
    actorRole: req.authUser?.role ?? null
  });
  res.json(results);
});
var VALID_BUSINESS_TYPES = /* @__PURE__ */ new Set(["PHARMACY", "RESTAURANT", "LOCAL_BUSINESS"]);
publicRouter.get("/businesses", (req, res, next) => {
  try {
    const rawType = typeof req.query.type === "string" ? req.query.type : void 0;
    const type = rawType && VALID_BUSINESS_TYPES.has(rawType) ? rawType : void 0;
    const area = typeof req.query.area === "string" ? req.query.area : void 0;
    const verifiedOnly = req.query.verifiedOnly === "true";
    const openNowOnly = req.query.openNowOnly === "true";
    const cursor = typeof req.query.cursor === "string" && req.query.cursor.trim() ? req.query.cursor.trim() : null;
    const parsedLimit = typeof req.query.limit === "string" && req.query.limit.trim() !== "" ? Number.parseInt(req.query.limit, 10) : DEFAULT_DISCOVERY_LIMIT;
    const result = listBusinessesPaginated({
      type,
      area,
      verifiedOnly,
      openNowOnly,
      limit: Number.isFinite(parsedLimit) ? parsedLimit : DEFAULT_DISCOVERY_LIMIT,
      cursor
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});
publicRouter.get("/businesses/:slugOrId", (req, res, next) => {
  const details = getBusinessBySlugOrId(req.params.slugOrId);
  if (!details) {
    next(new NotFoundError("Business profile not found."));
    return;
  }
  res.json(details);
});

// src/server/routes/enquiryRoutes.ts
import { Router as Router3 } from "express";

// src/server/services/pharmacyService.ts
import crypto9 from "node:crypto";

// src/shared/stateMachines.ts
var ENQUIRY_TRANSITIONS = {
  PENDING: ["RESPONDED", "CONFIRMED_AVAILABLE", "UNAVAILABLE", "EXPIRED", "CANCELLED"],
  RESPONDED: ["CONFIRMED_AVAILABLE", "UNAVAILABLE", "EXPIRED", "CANCELLED"],
  CONFIRMED_AVAILABLE: ["CANCELLED"],
  UNAVAILABLE: [],
  EXPIRED: [],
  CANCELLED: []
};
var ORDER_TRANSITIONS = {
  PENDING: [
    "AWAITING_PHARMACY_CONFIRMATION",
    "AWAITING_PRESCRIPTION_VERIFICATION",
    "ACCEPTED",
    "REJECTED",
    "CANCELLED",
    "PAYMENT_FAILED"
  ],
  AWAITING_PHARMACY_CONFIRMATION: [
    "AWAITING_PRESCRIPTION_VERIFICATION",
    "ACCEPTED",
    "REJECTED",
    "CANCELLED",
    "REFUND_PENDING"
  ],
  AWAITING_PRESCRIPTION_VERIFICATION: [
    "ACCEPTED",
    "REJECTED",
    "CANCELLED",
    "REFUND_PENDING"
  ],
  PAYMENT_FAILED: [
    "PENDING",
    "AWAITING_PHARMACY_CONFIRMATION",
    "AWAITING_PRESCRIPTION_VERIFICATION",
    "CANCELLED"
  ],
  ACCEPTED: ["PREPARING", "CANCELLED", "REFUND_PENDING"],
  PREPARING: ["READY", "READY_FOR_COLLECTION", "READY_FOR_DISPATCH", "CANCELLED", "REFUND_PENDING"],
  READY: ["OUT_FOR_DELIVERY", "DELIVERED", "REFUND_PENDING"],
  READY_FOR_COLLECTION: ["DELIVERED", "CANCELLED", "REFUND_PENDING"],
  READY_FOR_DISPATCH: ["OUT_FOR_DELIVERY", "DELIVERED", "REFUND_PENDING"],
  OUT_FOR_DELIVERY: ["DELIVERED", "REFUND_PENDING"],
  DELIVERED: ["REFUND_PENDING"],
  REJECTED: ["REFUND_PENDING", "REFUNDED"],
  CANCELLED: ["REFUND_PENDING", "REFUNDED"],
  REFUND_PENDING: ["REFUNDED"],
  REFUNDED: []
};
function canTransitionEnquiry(from, to) {
  return ENQUIRY_TRANSITIONS[from]?.includes(to) ?? false;
}
function canTransitionOrder(from, to) {
  return ORDER_TRANSITIONS[from]?.includes(to) ?? false;
}
var AREA_DELIVERY_FEE_KOBO = {
  "Oke-Fia": 7e4,
  Olaiya: 7e4,
  "Oja Oba": 8e4,
  Alekuwodo: 75e3,
  "Dada Estate": 85e3,
  "Ring Road / Lameco": 95e3,
  Osunjela: 11e4
};
function calculateOrderTotalsKobo(params) {
  const subtotalKobo = params.lineItems.reduce(
    (sum, item) => sum + item.unitPriceKobo * item.quantity,
    0
  );
  const deliveryFeeKobo = params.fulfilmentMethod === "DELIVERY" ? AREA_DELIVERY_FEE_KOBO[params.deliveryArea] ?? 9e4 : 0;
  const serviceFeeKobo = Math.min(45e3, Math.round(subtotalKobo * 0.025));
  const totalKobo = subtotalKobo + deliveryFeeKobo + serviceFeeKobo;
  return {
    subtotalKobo,
    deliveryFeeKobo,
    serviceFeeKobo,
    totalKobo
  };
}

// src/server/services/pharmacyService.ts
function getConfiguredExpiryMinutes() {
  const db = getDb();
  const row = db.prepare("SELECT value FROM system_configurations WHERE key = 'enquiry_expiry_minutes' LIMIT 1").get();
  const parsed = row ? Number(row.value) : 120;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 120;
}
function hydrateEnquiries(rows) {
  const db = getDb();
  const respStmt = db.prepare("SELECT * FROM enquiry_responses WHERE enquiry_id = ? LIMIT 1");
  return rows.map((r) => {
    const respRow = respStmt.get(String(r.id));
    const response = respRow ? {
      id: String(respRow.id),
      enquiryId: String(respRow.enquiry_id),
      responderName: String(respRow.responder_name),
      statusSet: respRow.status_set,
      availabilityConfidence: respRow.availability_confidence,
      quotedPriceKobo: respRow.quoted_price_kobo !== null ? Number(respRow.quoted_price_kobo) : null,
      collectionReadyText: respRow.collection_ready_text ? String(respRow.collection_ready_text) : null,
      eligibleForLocalDelivery: Number(respRow.eligible_for_local_delivery) === 1,
      pharmacistNote: String(respRow.pharmacist_note),
      createdAt: String(respRow.created_at)
    } : null;
    return {
      id: String(r.id),
      referenceCode: String(r.reference_code),
      customerId: String(r.customer_id),
      customerName: String(r.customer_name),
      customerPhone: String(r.customer_phone),
      businessId: String(r.business_id),
      businessName: String(r.business_name),
      businessSlug: String(r.business_slug),
      businessPhone: String(r.business_phone),
      businessArea: String(r.business_area),
      pharmacyProductId: r.pharmacy_product_id ? String(r.pharmacy_product_id) : null,
      requestedQuery: String(r.requested_query),
      quantityRequested: Number(r.quantity_requested),
      customerNote: String(r.customer_note || ""),
      fulfilmentPreference: r.fulfilment_preference,
      status: r.status,
      expiresAt: String(r.expires_at),
      respondedAt: r.responded_at ? String(r.responded_at) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
      response
    };
  });
}
function createAvailabilityEnquiry(customer, input) {
  const expiryMins = getConfiguredExpiryMinutes();
  const now = /* @__PURE__ */ new Date();
  const nowIso = now.toISOString();
  const expiresAtIso = new Date(now.getTime() + expiryMins * 60 * 1e3).toISOString();
  const id = crypto9.randomUUID();
  const referenceCode = `ENQ-OSG-${crypto9.randomInt(1e3, 9999)}`;
  const created = withTransaction((db) => {
    const biz = db.prepare("SELECT id, name, organisation_id, type, verification_status FROM businesses WHERE id = ? AND type = 'PHARMACY' LIMIT 1").get(input.businessId);
    if (!biz) {
      throw new NotFoundError("Participating pharmacy not found.");
    }
    if (biz.verification_status === "SUSPENDED") {
      throw new ConflictError("This pharmacy listing is currently suspended.");
    }
    if (input.pharmacyProductId) {
      const prod = db.prepare("SELECT id FROM pharmacy_products WHERE id = ? AND business_id = ? LIMIT 1").get(input.pharmacyProductId, biz.id);
      if (!prod) {
        throw new NotFoundError("Referenced pharmacy product does not belong to this pharmacy.");
      }
    }
    db.prepare(
      `INSERT INTO availability_enquiries (
        id, reference_code, customer_id, business_id, pharmacy_product_id,
        requested_query, quantity_requested, customer_note, fulfilment_preference,
        status, expires_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?)`
    ).run(
      id,
      referenceCode,
      customer.id,
      biz.id,
      input.pharmacyProductId ?? null,
      input.requestedQuery,
      input.quantityRequested,
      input.customerNote,
      input.fulfilmentPreference,
      expiresAtIso,
      nowIso,
      nowIso
    );
    const row = db.prepare(
      `SELECT e.*, u.full_name as customer_name, u.phone as customer_phone,
                b.name as business_name, b.slug as business_slug, b.phone as business_phone, b.area as business_area
         FROM availability_enquiries e
         JOIN users u ON u.id = e.customer_id
         JOIN businesses b ON b.id = e.business_id
         WHERE e.id = ?`
    ).get(id);
    const staff = db.prepare("SELECT user_id FROM organisation_memberships WHERE organisation_id = ?").all(biz.organisation_id);
    for (const member of staff) {
      createNotificationSafe({
        userId: member.user_id,
        title: `New enquiry ${referenceCode}`,
        message: `A customer submitted an availability enquiry (${input.fulfilmentPreference.toLowerCase()}).`,
        category: "ENQUIRY"
      });
    }
    return hydrateEnquiries([row])[0];
  });
  trackAnalyticsEvent("enquiry_submitted", customer.role, {
    fulfilmentPreference: input.fulfilmentPreference,
    businessId: input.businessId
  });
  return created;
}
function listCustomerEnquiries(customerId) {
  expireOverdueEnquiries();
  const db = getDb();
  const rows = db.prepare(
    `SELECT e.*, u.full_name as customer_name, u.phone as customer_phone,
              b.name as business_name, b.slug as business_slug, b.phone as business_phone, b.area as business_area
       FROM availability_enquiries e
       JOIN users u ON u.id = e.customer_id
       JOIN businesses b ON b.id = e.business_id
       WHERE e.customer_id = ?
       ORDER BY e.created_at DESC`
  ).all(customerId);
  return hydrateEnquiries(rows);
}
function listMerchantEnquiries(organisationId) {
  expireOverdueEnquiries();
  const db = getDb();
  const rows = db.prepare(
    `SELECT e.*, u.full_name as customer_name, u.phone as customer_phone,
              b.name as business_name, b.slug as business_slug, b.phone as business_phone, b.area as business_area
       FROM availability_enquiries e
       JOIN users u ON u.id = e.customer_id
       JOIN businesses b ON b.id = e.business_id
       WHERE b.organisation_id = ?
       ORDER BY CASE WHEN e.status = 'PENDING' THEN 0 ELSE 1 END, e.created_at DESC`
  ).all(organisationId);
  return hydrateEnquiries(rows);
}
function respondToEnquiry(merchantUser, organisationId, enquiryId, input) {
  expireOverdueEnquiries();
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const updated = withTransaction((db) => {
    const row = db.prepare(
      `SELECT e.*, b.organisation_id, b.name as business_name
         FROM availability_enquiries e
         JOIN businesses b ON b.id = e.business_id
         WHERE e.id = ? LIMIT 1`
    ).get(enquiryId);
    if (!row) {
      throw new NotFoundError("Availability enquiry not found.");
    }
    if (row.organisation_id !== organisationId) {
      throw new ForbiddenError("Cannot respond to another pharmacy organisation\u2019s enquiry.");
    }
    if (!canTransitionEnquiry(row.status, input.status)) {
      throw new ConflictError(`Cannot transition enquiry from ${row.status} to ${input.status}.`);
    }
    const confidence = input.status === "CONFIRMED_AVAILABLE" ? "PROVIDER_CONFIRMED" : input.status === "UNAVAILABLE" ? "UNAVAILABLE" : "AWAITING_CONFIRMATION";
    const quotedPriceKobo = typeof input.quotedPriceNaira === "number" ? Math.round(input.quotedPriceNaira * 100) : null;
    db.prepare(
      `UPDATE availability_enquiries
       SET status = ?, responded_at = ?, updated_at = ?
       WHERE id = ?`
    ).run(input.status, nowIso, nowIso, enquiryId);
    db.prepare(
      `INSERT INTO enquiry_responses (
        id, enquiry_id, responder_user_id, responder_name, status_set,
        availability_confidence, quoted_price_kobo, collection_ready_text,
        eligible_for_local_delivery, pharmacist_note, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(enquiry_id) DO UPDATE SET
        responder_user_id = excluded.responder_user_id,
        responder_name = excluded.responder_name,
        status_set = excluded.status_set,
        availability_confidence = excluded.availability_confidence,
        quoted_price_kobo = excluded.quoted_price_kobo,
        collection_ready_text = excluded.collection_ready_text,
        eligible_for_local_delivery = excluded.eligible_for_local_delivery,
        pharmacist_note = excluded.pharmacist_note,
        created_at = excluded.created_at`
    ).run(
      crypto9.randomUUID(),
      enquiryId,
      merchantUser.id,
      merchantUser.fullName,
      input.status,
      confidence,
      quotedPriceKobo,
      input.collectionReadyText,
      input.eligibleForLocalDelivery ? 1 : 0,
      input.pharmacistNote,
      nowIso
    );
    if (row.pharmacy_product_id && (input.status === "CONFIRMED_AVAILABLE" || input.status === "UNAVAILABLE")) {
      db.prepare(
        `UPDATE pharmacy_products
         SET availability_confidence = ?, last_confirmed_at = ?, updated_at = ?
         WHERE id = ?`
      ).run(confidence, nowIso, nowIso, row.pharmacy_product_id);
    }
    createNotificationSafe({
      userId: row.customer_id,
      title: `Pharmacy update on ${row.reference_code}`,
      message: `${row.business_name} marked your enquiry as ${input.status.replace("_", " ").toLowerCase()}.`,
      category: "ENQUIRY"
    });
    const fullRow = db.prepare(
      `SELECT e.*, u.full_name as customer_name, u.phone as customer_phone,
                b.name as business_name, b.slug as business_slug, b.phone as business_phone, b.area as business_area
         FROM availability_enquiries e
         JOIN users u ON u.id = e.customer_id
         JOIN businesses b ON b.id = e.business_id
         WHERE e.id = ?`
    ).get(enquiryId);
    return hydrateEnquiries([fullRow])[0];
  });
  trackAnalyticsEvent("enquiry_responded", merchantUser.role, {
    status: input.status
  });
  return updated;
}
function cancelCustomerEnquiry(customerId, enquiryId) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  return withTransaction((db) => {
    const existing = db.prepare("SELECT id, customer_id, status FROM availability_enquiries WHERE id = ? LIMIT 1").get(enquiryId);
    if (!existing) throw new NotFoundError("Enquiry not found.");
    if (existing.customer_id !== customerId) throw new ForbiddenError("Not authorised to cancel this enquiry.");
    if (!canTransitionEnquiry(existing.status, "CANCELLED")) {
      throw new ConflictError(`Cannot cancel enquiry in ${existing.status} state.`);
    }
    db.prepare("UPDATE availability_enquiries SET status = 'CANCELLED', updated_at = ? WHERE id = ?").run(nowIso, enquiryId);
    const fullRow = db.prepare(
      `SELECT e.*, u.full_name as customer_name, u.phone as customer_phone,
                b.name as business_name, b.slug as business_slug, b.phone as business_phone, b.area as business_area
         FROM availability_enquiries e
         JOIN users u ON u.id = e.customer_id
         JOIN businesses b ON b.id = e.business_id
         WHERE e.id = ?`
    ).get(enquiryId);
    return hydrateEnquiries([fullRow])[0];
  });
}

// src/server/routes/enquiryRoutes.ts
var enquiryRouter = Router3();
var enquiryLimiter = rateLimit({ keyPrefix: "enquiry", windowMs: 6e4, maxRequests: 20 });
enquiryRouter.get("/mine", requireRole("CUSTOMER"), (req, res) => {
  const enquiries = listCustomerEnquiries(req.authUser.id);
  res.json({ enquiries });
});
enquiryRouter.post("/", requireRole("CUSTOMER"), enquiryLimiter, (req, res, next) => {
  try {
    const input = createEnquirySchema.parse(req.body);
    const enquiry = createAvailabilityEnquiry(req.authUser, {
      businessId: input.businessId,
      pharmacyProductId: input.pharmacyProductId,
      requestedQuery: input.requestedQuery,
      quantityRequested: input.quantityRequested,
      customerNote: input.customerNote,
      fulfilmentPreference: input.fulfilmentPreference
    });
    res.status(201).json({ enquiry });
  } catch (err) {
    next(err);
  }
});
enquiryRouter.post("/:id/cancel", requireRole("CUSTOMER"), (req, res, next) => {
  try {
    const enquiry = cancelCustomerEnquiry(req.authUser.id, String(req.params.id));
    res.json({ enquiry });
  } catch (err) {
    next(err);
  }
});

// src/server/routes/orderRoutes.ts
import { Router as Router4 } from "express";

// src/server/services/orderService.ts
import crypto11 from "node:crypto";

// src/server/services/deliveryService.ts
import crypto10 from "node:crypto";
function assignPartnerDeliveryForOrder(db, orderId, deliveryArea) {
  const existing = db.prepare("SELECT id FROM delivery_requests WHERE order_id = ? LIMIT 1").get(orderId);
  if (existing) return;
  const partners = db.prepare("SELECT id, zone FROM delivery_partners WHERE is_active = 1").all();
  if (partners.length === 0) return;
  const matched = partners.find((p) => p.zone.toLowerCase().includes(deliveryArea.toLowerCase())) || partners[0];
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  db.prepare(
    `INSERT INTO delivery_requests (id, order_id, partner_id, status, estimated_minutes, is_approaching_destination, created_at, updated_at)
     VALUES (?, ?, ?, 'ASSIGNED', 25, 0, ?, ?)`
  ).run(crypto10.randomUUID(), orderId, matched.id, nowIso, nowIso);
}
function updateDeliveryProgress(actor, orderId, input) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  withTransaction((db) => {
    const reqRow = db.prepare(
      `SELECT d.id, o.customer_id, o.order_number, o.status as order_status, b.organisation_id
         FROM delivery_requests d
         JOIN orders o ON o.id = d.order_id
         JOIN businesses b ON b.id = o.business_id
         WHERE d.order_id = ? LIMIT 1`
    ).get(orderId);
    if (!reqRow) throw new NotFoundError("Delivery request not found for this order.");
    if (actor.role !== "ADMIN" && reqRow.organisation_id !== actor.organisationId) {
      throw new ForbiddenError("Not authorised to update this delivery.");
    }
    if (input.isApproachingDestination && input.status !== "IN_TRANSIT") {
      throw new ConflictError("Approaching destination can only be marked while delivery is in transit.");
    }
    const approachingFlag = input.status === "IN_TRANSIT" && input.isApproachingDestination ? 1 : 0;
    db.prepare(
      `UPDATE delivery_requests
       SET status = ?, is_approaching_destination = ?, estimated_minutes = CASE WHEN ? = 1 THEN 4 ELSE estimated_minutes END,
           proof_note = COALESCE(?, proof_note), issue_report = COALESCE(?, issue_report), updated_at = ?
       WHERE id = ?`
    ).run(
      input.status,
      approachingFlag,
      approachingFlag,
      input.proofNote ?? null,
      input.issueReport ?? null,
      nowIso,
      reqRow.id
    );
    if (input.status === "IN_TRANSIT" && reqRow.order_status !== "OUT_FOR_DELIVERY") {
      db.prepare("UPDATE orders SET status = 'OUT_FOR_DELIVERY', updated_at = ? WHERE id = ?").run(nowIso, orderId);
    }
    if (input.status === "DELIVERED") {
      db.prepare("UPDATE orders SET status = 'DELIVERED', updated_at = ? WHERE id = ?").run(nowIso, orderId);
    }
    createNotificationSafe({
      userId: reqRow.customer_id,
      title: `Delivery update for ${reqRow.order_number}`,
      message: input.issueReport ? `Delivery issue noted: ${input.issueReport}` : approachingFlag === 1 ? `Your order ${reqRow.order_number} w\xE0 n\xEDt\xF2s\xED! Rider is nearly at your drop-off point.` : input.status === "IN_TRANSIT" ? "Your order is on its way!" : `Partner delivery status: ${input.status.replace(/_/g, " ").toLowerCase()}.`,
      category: "ORDER"
    });
  });
}

// src/server/services/orderService.ts
function hydrateOrders(orderRows) {
  const db = getDb();
  const itemsStmt = db.prepare("SELECT * FROM order_items WHERE order_id = ?");
  const historyStmt = db.prepare("SELECT * FROM order_status_history WHERE order_id = ? ORDER BY created_at ASC");
  const deliveryStmt = db.prepare(
    `SELECT d.*, p.name as partner_name, p.phone as partner_phone
     FROM delivery_requests d
     JOIN delivery_partners p ON p.id = d.partner_id
     WHERE d.order_id = ? LIMIT 1`
  );
  return orderRows.map((o) => {
    const orderId = String(o.id);
    const items = itemsStmt.all(orderId).map((i) => ({
      id: String(i.id),
      menuItemId: i.menu_item_id ? String(i.menu_item_id) : null,
      pharmacyProductId: i.pharmacy_product_id ? String(i.pharmacy_product_id) : null,
      itemName: String(i.item_name),
      unitPriceKobo: Number(i.unit_price_kobo),
      quantity: Number(i.quantity),
      lineTotalKobo: Number(i.line_total_kobo)
    }));
    const history = historyStmt.all(orderId).map((h) => ({
      id: String(h.id),
      status: h.status,
      note: String(h.note || ""),
      actorName: String(h.actor_name),
      createdAt: String(h.created_at)
    }));
    const dRow = deliveryStmt.get(orderId);
    const delivery = dRow ? {
      id: String(dRow.id),
      partnerName: String(dRow.partner_name),
      partnerPhone: String(dRow.partner_phone),
      status: dRow.status,
      estimatedMinutes: Number(dRow.estimated_minutes),
      isApproachingDestination: Number(dRow.is_approaching_destination ?? 0) === 1,
      proofNote: dRow.proof_note ? String(dRow.proof_note) : null,
      issueReport: dRow.issue_report ? String(dRow.issue_report) : null,
      updatedAt: String(dRow.updated_at)
    } : null;
    return {
      id: orderId,
      orderNumber: String(o.order_number),
      orderCategory: o.order_category || "RESTAURANT",
      orderChannel: o.order_channel === "USSD" ? "USSD" : "WEB",
      customerId: String(o.customer_id),
      customerName: String(o.customer_name),
      customerPhone: String(o.customer_phone),
      businessId: String(o.business_id),
      businessName: String(o.business_name),
      businessSlug: String(o.business_slug),
      businessPhone: String(o.business_phone || ""),
      businessArea: String(o.business_area || o.delivery_area),
      fulfilmentMethod: o.fulfilment_method,
      deliveryArea: String(o.delivery_area),
      deliveryAddress: String(o.delivery_address),
      deliveryInstructions: String(o.delivery_instructions || ""),
      requiresPharmacistConfirmation: Number(o.requires_pharmacist_confirmation ?? 0) === 1,
      requiresPrescriptionValidation: Number(o.requires_prescription_validation ?? 0) === 1,
      prescriptionReference: o.prescription_reference ? String(o.prescription_reference) : null,
      prescriptionVerified: Number(o.prescription_verified ?? 0) === 1,
      subtotalKobo: Number(o.subtotal_kobo),
      deliveryFeeKobo: Number(o.delivery_fee_kobo),
      serviceFeeKobo: Number(o.service_fee_kobo),
      totalKobo: Number(o.total_kobo),
      status: o.status,
      paymentStatus: o.payment_status,
      paymentProvider: o.payment_provider,
      paymentReference: String(o.payment_reference),
      createdAt: String(o.created_at),
      updatedAt: String(o.updated_at),
      items,
      history,
      delivery
    };
  });
}
function createOrder(customer, input) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const orderId = crypto11.randomUUID();
  const orderNumber = `ORD-OSG-${crypto11.randomInt(1e3, 9999)}`;
  const paymentReference = `${input.paymentProvider === "FLUTTERWAVE" ? "FLW" : "PSK"}-NIT-${crypto11.randomInt(1e5, 999999)}`;
  const idempotencyKey = input.idempotencyKey?.trim() || null;
  const intentId = input.intentId?.trim() || null;
  const orderChannel = input.orderChannel === "USSD" ? "USSD" : "WEB";
  const ussdSessionId = input.ussdSessionId?.trim() || null;
  const order = withTransaction((db) => {
    if (idempotencyKey) {
      const existingByKey = db.prepare(
        `SELECT o.*, u.full_name as customer_name, u.phone as customer_phone,
                  b.name as business_name, b.slug as business_slug, b.phone as business_phone, b.area as business_area
           FROM orders o
           JOIN users u ON u.id = o.customer_id
           JOIN businesses b ON b.id = o.business_id
           WHERE o.customer_id = ? AND o.idempotency_key = ? LIMIT 1`
      ).get(customer.id, idempotencyKey);
      if (existingByKey) {
        return hydrateOrders([existingByKey])[0];
      }
    }
    if (intentId) {
      const intentRow = db.prepare("SELECT id, user_id, consumed_order_id FROM purchase_intents WHERE id = ? LIMIT 1").get(intentId);
      if (intentRow) {
        if (intentRow.user_id && intentRow.user_id !== customer.id) {
          throw new ForbiddenError("Cannot place order using another customer\u2019s saved selection.");
        }
        if (intentRow.consumed_order_id) {
          const consumedOrder = db.prepare(
            `SELECT o.*, u.full_name as customer_name, u.phone as customer_phone,
                      b.name as business_name, b.slug as business_slug, b.phone as business_phone, b.area as business_area
               FROM orders o
               JOIN users u ON u.id = o.customer_id
               JOIN businesses b ON b.id = o.business_id
               WHERE o.id = ? LIMIT 1`
          ).get(intentRow.consumed_order_id);
          if (consumedOrder) {
            return hydrateOrders([consumedOrder])[0];
          }
        }
      }
    }
    if (input.customerPhone && input.customerPhone.trim().length >= 10) {
      db.prepare("UPDATE users SET phone = ?, updated_at = ? WHERE id = ?").run(
        input.customerPhone.trim(),
        nowIso,
        customer.id
      );
    }
    const biz = db.prepare("SELECT id, name, organisation_id, type, verification_status FROM businesses WHERE id = ? LIMIT 1").get(input.businessId);
    if (!biz) throw new NotFoundError("Business not found.");
    if (biz.verification_status === "SUSPENDED") {
      throw new ConflictError("This business is currently suspended.");
    }
    const isPharmacy = biz.type === "PHARMACY";
    const orderCategory = isPharmacy ? "PHARMACY" : "RESTAURANT";
    let requiresPharmacistConfirmation = false;
    let requiresPrescriptionValidation = false;
    let initialStatus = "PENDING";
    const prescriptionRef = input.prescriptionReference?.trim() || null;
    const resolvedItems = [];
    if (isPharmacy) {
      if (!isPharmacyCheckoutEnabled()) {
        throw new ForbiddenError(
          "Online pharmaceutical ordering is currently disabled under N\xEDt\xF2s\xED regulatory configuration. Please submit an availability enquiry to the pharmacy instead."
        );
      }
      if (biz.verification_status !== "VERIFIED") {
        throw new ForbiddenError(
          "Only verified licensed pharmacies may accept online pharmaceutical orders. Submit an availability enquiry instead."
        );
      }
      const prodStmt = db.prepare(
        `SELECT id, name, strength_or_pack, indicative_price_kobo, stock_quantity,
                availability_confidence, requires_pharmacist_review, requires_prescription,
                regulatory_classification, listing_status
         FROM pharmacy_products
         WHERE id = ? AND business_id = ? LIMIT 1`
      );
      const decrementStockStmt = db.prepare(
        "UPDATE pharmacy_products SET stock_quantity = stock_quantity - ?, updated_at = ? WHERE id = ? AND stock_quantity >= ?"
      );
      for (const reqItem of input.items) {
        if (!reqItem.pharmacyProductId) {
          throw new ConflictError("Pharmacy orders must reference valid pharmacy products.");
        }
        const p = prodStmt.get(reqItem.pharmacyProductId, biz.id);
        if (!p) {
          throw new NotFoundError(`Pharmacy product ${reqItem.pharmacyProductId} does not belong to ${biz.name}.`);
        }
        if (p.regulatory_classification === "PROHIBITED_CONTROLLED") {
          throw new ForbiddenError(
            `${p.name} is a controlled substance and is strictly prohibited from online sale or delivery.`
          );
        }
        if (p.regulatory_classification === "NOT_APPROVED" || p.listing_status !== "ACTIVE") {
          throw new ForbiddenError(
            `${p.name} has not received administrative approval for online pharmaceutical ordering.`
          );
        }
        if (p.availability_confidence === "UNAVAILABLE" || p.stock_quantity < reqItem.quantity) {
          throw new ConflictError(
            `${p.name} does not have sufficient confirmed stock (${p.stock_quantity} available).`
          );
        }
        if (p.indicative_price_kobo === null || p.indicative_price_kobo <= 0) {
          throw new ConflictError(`${p.name} requires an availability quote before ordering.`);
        }
        if (p.requires_prescription === 1 || p.regulatory_classification === "REQUIRES_PRESCRIPTION") {
          requiresPrescriptionValidation = true;
        }
        if (p.requires_pharmacist_review === 1 || p.regulatory_classification === "REQUIRES_PHARMACIST_REVIEW" || p.availability_confidence === "AWAITING_CONFIRMATION") {
          requiresPharmacistConfirmation = true;
        }
        const stockUpdate = decrementStockStmt.run(reqItem.quantity, nowIso, p.id, reqItem.quantity);
        if (stockUpdate.changes === 0) {
          throw new ConflictError(`${p.name} just ran out of available stock.`);
        }
        resolvedItems.push({
          menuItemId: null,
          pharmacyProductId: p.id,
          itemName: `${p.name} (${p.strength_or_pack})`,
          unitPriceKobo: p.indicative_price_kobo,
          quantity: reqItem.quantity,
          lineTotalKobo: p.indicative_price_kobo * reqItem.quantity
        });
      }
      if (requiresPrescriptionValidation && (!prescriptionRef || prescriptionRef.length < 4)) {
        throw new ConflictError(
          "A prescription reference from your prescribing clinician is required to order prescription-only medicines."
        );
      }
      if (requiresPrescriptionValidation) {
        initialStatus = "AWAITING_PRESCRIPTION_VERIFICATION";
      } else if (requiresPharmacistConfirmation) {
        initialStatus = "AWAITING_PHARMACY_CONFIRMATION";
      }
    } else {
      const menuStmt = db.prepare(
        "SELECT id, name, price_kobo, is_available FROM menu_items WHERE id = ? AND business_id = ? LIMIT 1"
      );
      for (const reqItem of input.items) {
        if (!reqItem.menuItemId) {
          throw new ConflictError("Menu orders must reference valid menu items.");
        }
        const m = menuStmt.get(reqItem.menuItemId, biz.id);
        if (!m) throw new NotFoundError(`Menu item ${reqItem.menuItemId} does not belong to ${biz.name}.`);
        if (m.is_available !== 1) throw new ConflictError(`${m.name} is currently marked unavailable.`);
        resolvedItems.push({
          menuItemId: m.id,
          pharmacyProductId: null,
          itemName: m.name,
          unitPriceKobo: m.price_kobo,
          quantity: reqItem.quantity,
          lineTotalKobo: m.price_kobo * reqItem.quantity
        });
      }
    }
    const totals = calculateOrderTotalsKobo({
      lineItems: resolvedItems.map((i) => ({ unitPriceKobo: i.unitPriceKobo, quantity: i.quantity })),
      fulfilmentMethod: input.fulfilmentMethod,
      deliveryArea: input.deliveryArea
    });
    db.prepare(
      `INSERT INTO orders (
        id, order_number, order_category, order_channel, ussd_session_id,
        customer_id, business_id, fulfilment_method,
        delivery_area, delivery_address, delivery_instructions,
        requires_pharmacist_confirmation, requires_prescription_validation,
        prescription_reference, prescription_verified,
        subtotal_kobo, delivery_fee_kobo, service_fee_kobo, total_kobo,
        status, payment_status, payment_provider, payment_reference, idempotency_key,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?)`
    ).run(
      orderId,
      orderNumber,
      orderCategory,
      orderChannel,
      ussdSessionId,
      customer.id,
      biz.id,
      input.fulfilmentMethod,
      input.deliveryArea,
      input.deliveryAddress,
      input.deliveryInstructions,
      requiresPharmacistConfirmation ? 1 : 0,
      requiresPrescriptionValidation ? 1 : 0,
      prescriptionRef,
      totals.subtotalKobo,
      totals.deliveryFeeKobo,
      totals.serviceFeeKobo,
      totals.totalKobo,
      initialStatus,
      input.paymentProvider,
      paymentReference,
      idempotencyKey,
      nowIso,
      nowIso
    );
    if (intentId) {
      db.prepare(
        "UPDATE purchase_intents SET user_id = ?, consumed_order_id = ?, consumed_at = ?, updated_at = ? WHERE id = ?"
      ).run(customer.id, orderId, nowIso, nowIso, intentId);
    }
    const itemInsert = db.prepare(
      "INSERT INTO order_items (id, order_id, menu_item_id, pharmacy_product_id, item_name, unit_price_kobo, quantity, line_total_kobo) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    );
    for (const item of resolvedItems) {
      itemInsert.run(
        crypto11.randomUUID(),
        orderId,
        item.menuItemId,
        item.pharmacyProductId,
        item.itemName,
        item.unitPriceKobo,
        item.quantity,
        item.lineTotalKobo
      );
    }
    const initialNote = isPharmacy ? requiresPrescriptionValidation ? "Lovely! Your pharmacy order is in and queued for pharmacist prescription verification." : requiresPharmacistConfirmation ? "Lovely! Your pharmacy order is in and awaiting pharmacist shelf confirmation." : "Lovely! Your pharmacy order is in and awaiting payment confirmation." : "Lovely! Your order is in and awaiting payment verification.";
    db.prepare(
      "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(
      crypto11.randomUUID(),
      orderId,
      initialStatus,
      initialNote,
      customer.fullName,
      nowIso
    );
    db.prepare(
      `INSERT INTO payments (id, order_id, provider, reference, amount_kobo, currency, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'NGN', 'PENDING', ?, ?)`
    ).run(crypto11.randomUUID(), orderId, input.paymentProvider, paymentReference, totals.totalKobo, nowIso, nowIso);
    const fullRow = db.prepare(
      `SELECT o.*, u.full_name as customer_name, u.phone as customer_phone,
                b.name as business_name, b.slug as business_slug, b.phone as business_phone, b.area as business_area
         FROM orders o
         JOIN users u ON u.id = o.customer_id
         JOIN businesses b ON b.id = o.business_id
         WHERE o.id = ?`
    ).get(orderId);
    return hydrateOrders([fullRow])[0];
  });
  trackAnalyticsEvent("order_created", customer.role, {
    orderCategory: order.orderCategory,
    fulfilmentMethod: input.fulfilmentMethod,
    totalKobo: order.totalKobo
  });
  return order;
}
function listCustomerOrders(customerId) {
  const db = getDb();
  const rows = db.prepare(
    `SELECT o.*, u.full_name as customer_name, u.phone as customer_phone,
              b.name as business_name, b.slug as business_slug, b.phone as business_phone, b.area as business_area
       FROM orders o
       JOIN users u ON u.id = o.customer_id
       JOIN businesses b ON b.id = o.business_id
       WHERE o.customer_id = ?
       ORDER BY o.created_at DESC`
  ).all(customerId);
  return hydrateOrders(rows);
}
function listMerchantOrders(organisationId) {
  const db = getDb();
  const rows = db.prepare(
    `SELECT o.*, u.full_name as customer_name, u.phone as customer_phone,
              b.name as business_name, b.slug as business_slug, b.phone as business_phone, b.area as business_area
       FROM orders o
       JOIN users u ON u.id = o.customer_id
       JOIN businesses b ON b.id = o.business_id
       WHERE b.organisation_id = ?
       ORDER BY CASE WHEN o.status IN (
         'PENDING','AWAITING_PHARMACY_CONFIRMATION','AWAITING_PRESCRIPTION_VERIFICATION',
         'ACCEPTED','PREPARING','READY','READY_FOR_COLLECTION','READY_FOR_DISPATCH','OUT_FOR_DELIVERY'
       ) THEN 0 ELSE 1 END, o.created_at DESC`
  ).all(organisationId);
  return hydrateOrders(rows);
}
function transitionMerchantOrderStatus(merchantUser, organisationId, orderId, nextStatus, note, options) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  return withTransaction((db) => {
    const row = db.prepare(
      `SELECT o.id, o.order_number, o.order_category, o.customer_id, o.status, o.payment_status,
                o.fulfilment_method, o.delivery_area, o.requires_prescription_validation, o.prescription_verified,
                b.organisation_id, b.name as business_name
         FROM orders o
         JOIN businesses b ON b.id = o.business_id
         WHERE o.id = ? LIMIT 1`
    ).get(orderId);
    if (!row) throw new NotFoundError("Order not found.");
    if (row.organisation_id !== organisationId) {
      throw new ForbiddenError("Cannot update another business\u2019s order.");
    }
    if (!canTransitionOrder(row.status, nextStatus)) {
      throw new ConflictError(`Order cannot transition from ${row.status} to ${nextStatus}.`);
    }
    if (nextStatus === "ACCEPTED" && row.payment_status !== "PAID") {
      throw new ConflictError("Cannot accept order before payment is verified server-side.");
    }
    if (row.status === "AWAITING_PRESCRIPTION_VERIFICATION" && nextStatus === "ACCEPTED" && !options?.verifyPrescription) {
      throw new ConflictError(
        "A pharmacist must explicitly verify the customer\u2019s prescription before accepting this order."
      );
    }
    if (nextStatus === "REJECTED" && (!note || note.trim().length < 3)) {
      throw new ConflictError("Provide a short reason when declining an order.");
    }
    const markPrescriptionVerified = options?.verifyPrescription || row.prescription_verified === 1 ? 1 : 0;
    db.prepare(
      "UPDATE orders SET status = ?, prescription_verified = ?, updated_at = ? WHERE id = ?"
    ).run(nextStatus, markPrescriptionVerified, nowIso, orderId);
    if (row.order_category === "PHARMACY" && (nextStatus === "REJECTED" || nextStatus === "CANCELLED")) {
      const itemsToRestore = db.prepare("SELECT pharmacy_product_id, quantity FROM order_items WHERE order_id = ? AND pharmacy_product_id IS NOT NULL").all(orderId);
      const restoreStmt = db.prepare(
        "UPDATE pharmacy_products SET stock_quantity = stock_quantity + ?, updated_at = ? WHERE id = ?"
      );
      for (const item of itemsToRestore) {
        restoreStmt.run(item.quantity, nowIso, item.pharmacy_product_id);
      }
    }
    db.prepare(
      "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(
      crypto11.randomUUID(),
      orderId,
      nextStatus,
      note || `Status updated to ${nextStatus.replace(/_/g, " ").toLowerCase()}`,
      merchantUser.fullName,
      nowIso
    );
    if ((nextStatus === "READY" || nextStatus === "READY_FOR_DISPATCH") && row.fulfilment_method === "DELIVERY") {
      assignPartnerDeliveryForOrder(db, orderId, row.delivery_area);
    }
    if (nextStatus === "OUT_FOR_DELIVERY") {
      db.prepare("UPDATE delivery_requests SET status = 'IN_TRANSIT', updated_at = ? WHERE order_id = ?").run(
        nowIso,
        orderId
      );
    }
    if (nextStatus === "DELIVERED") {
      db.prepare(
        "UPDATE delivery_requests SET status = 'DELIVERED', is_approaching_destination = 0, proof_note = COALESCE(proof_note, 'Delivered! Handed to recipient.'), updated_at = ? WHERE order_id = ?"
      ).run(nowIso, orderId);
    }
    const friendlyMsg = nextStatus === "ACCEPTED" ? `Good news! ${row.business_name} accepted your order.` : nextStatus === "READY" || nextStatus === "READY_FOR_COLLECTION" || nextStatus === "READY_FOR_DISPATCH" ? `Almost there. Your order from ${row.business_name} is ready.` : nextStatus === "OUT_FOR_DELIVERY" ? `Your order from ${row.business_name} is on its way!` : nextStatus === "DELIVERED" ? `Delivered! Hope everything from ${row.business_name} helps you well.` : `${row.business_name} updated your order status to ${nextStatus.replace(/_/g, " ").toLowerCase()}.`;
    createNotificationSafe({
      userId: row.customer_id,
      title: `Order ${row.order_number} update`,
      message: friendlyMsg,
      category: "ORDER"
    });
    const fullRow = db.prepare(
      `SELECT o.*, u.full_name as customer_name, u.phone as customer_phone,
                b.name as business_name, b.slug as business_slug, b.phone as business_phone, b.area as business_area
         FROM orders o
         JOIN users u ON u.id = o.customer_id
         JOIN businesses b ON b.id = o.business_id
         WHERE o.id = ?`
    ).get(orderId);
    return hydrateOrders([fullRow])[0];
  });
}

// src/server/routes/orderRoutes.ts
var orderRouter = Router4();
var orderLimiter = rateLimit({ keyPrefix: "order", windowMs: 6e4, maxRequests: 20 });
orderRouter.get("/mine", requireRole("CUSTOMER"), (req, res) => {
  const orders = listCustomerOrders(req.authUser.id);
  res.json({ orders });
});
orderRouter.post("/", requireRole("CUSTOMER"), orderLimiter, (req, res, next) => {
  try {
    const input = createOrderSchema.parse(req.body);
    const order = createOrder(req.authUser, {
      businessId: input.businessId,
      fulfilmentMethod: input.fulfilmentMethod,
      deliveryArea: input.deliveryArea,
      deliveryAddress: input.deliveryAddress,
      deliveryInstructions: input.deliveryInstructions,
      prescriptionReference: input.prescriptionReference,
      customerPhone: input.customerPhone,
      idempotencyKey: input.idempotencyKey,
      intentId: input.intentId,
      paymentProvider: input.paymentProvider,
      items: input.items.map((i) => ({
        menuItemId: i.menuItemId,
        pharmacyProductId: i.pharmacyProductId,
        quantity: i.quantity
      }))
    });
    res.status(201).json({ order });
  } catch (err) {
    next(err);
  }
});

// src/server/routes/paymentRoutes.ts
import { Router as Router5 } from "express";
import { z as z3 } from "zod";

// src/server/services/paymentService.ts
import crypto12 from "node:crypto";
var SANDBOX_WEBHOOK_SECRET = crypto12.randomBytes(24).toString("hex");
function getWebhookSecret(provider) {
  if (provider === "FLUTTERWAVE") {
    return process.env.FLW_WEBHOOK_HASH?.trim() || SANDBOX_WEBHOOK_SECRET;
  }
  return process.env.PAYSTACK_SECRET_KEY?.trim() || SANDBOX_WEBHOOK_SECRET;
}
async function initializeOrderPayment(customer, orderId, overrideProvider) {
  const db = getDb();
  const order = db.prepare(
    `SELECT id, customer_id, order_number, total_kobo, status, payment_status,
              payment_provider, payment_reference, requires_pharmacist_confirmation, requires_prescription_validation
       FROM orders WHERE id = ? LIMIT 1`
  ).get(orderId);
  if (!order) throw new NotFoundError("Order not found.");
  if (order.customer_id !== customer.id) throw new ForbiddenError("Cannot initialize payment for another customer.");
  if (order.payment_status === "PAID") throw new ConflictError("Order is already paid.");
  const provider = overrideProvider || order.payment_provider;
  const isRetryAfterFailure = order.payment_status === "FAILED" || order.status === "PAYMENT_FAILED" || provider !== order.payment_provider;
  const paymentReference = isRetryAfterFailure ? `${provider === "FLUTTERWAVE" ? "FLW" : "PSK"}-NIT-${crypto12.randomInt(1e5, 999999)}` : order.payment_reference;
  const restoredStatus = order.status === "PAYMENT_FAILED" ? order.requires_prescription_validation === 1 ? "AWAITING_PRESCRIPTION_VERIFICATION" : order.requires_pharmacist_confirmation === 1 ? "AWAITING_PHARMACY_CONFIRMATION" : "PENDING" : order.status;
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  db.prepare(
    `UPDATE orders
     SET payment_status = 'INITIALIZED',
         payment_provider = ?,
         payment_reference = ?,
         status = ?,
         updated_at = ?
     WHERE id = ?`
  ).run(provider, paymentReference, restoredStatus, nowIso, orderId);
  db.prepare(
    `UPDATE payments
     SET status = 'INITIALIZED',
         provider = ?,
         reference = ?,
         updated_at = ?
     WHERE order_id = ?`
  ).run(provider, paymentReference, nowIso, orderId);
  const flwKey = process.env.FLW_SECRET_KEY?.trim();
  const paystackKey = process.env.PAYSTACK_SECRET_KEY?.trim();
  if (provider === "FLUTTERWAVE" && flwKey) {
    try {
      const resp = await fetch("https://api.flutterwave.com/v3/payments", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${flwKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          tx_ref: paymentReference,
          amount: Math.round(order.total_kobo / 100),
          currency: "NGN",
          redirect_url: `${process.env.APP_URL || "http://localhost:3000"}/?payment_ref=${paymentReference}`,
          customer: {
            email: customer.email,
            name: customer.fullName,
            phonenumber: customer.phone
          },
          customizations: {
            title: "N\xEDt\xF2s\xED Osogbo Order",
            description: `Order ${order.order_number}`
          }
        })
      });
      const json = await resp.json();
      if (resp.ok && json.status === "success" && json.data?.link) {
        return {
          provider: "FLUTTERWAVE",
          reference: paymentReference,
          amountKobo: order.total_kobo,
          currency: "NGN",
          mode: "LIVE",
          checkoutUrl: json.data.link
        };
      }
    } catch {
    }
  }
  if (provider === "PAYSTACK" && paystackKey) {
    try {
      const resp = await fetch("https://api.paystack.co/transaction/initialize", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${paystackKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          reference: paymentReference,
          amount: order.total_kobo,
          currency: "NGN",
          email: customer.email
        })
      });
      const json = await resp.json();
      if (resp.ok && json.status && json.data?.authorization_url) {
        return {
          provider: "PAYSTACK",
          reference: paymentReference,
          amountKobo: order.total_kobo,
          currency: "NGN",
          mode: "LIVE",
          checkoutUrl: json.data.authorization_url
        };
      }
    } catch {
    }
  }
  const sandboxSig = crypto12.createHmac("sha256", getWebhookSecret(provider)).update(`${paymentReference}:${order.total_kobo}`).digest("hex");
  return {
    provider,
    reference: paymentReference,
    amountKobo: order.total_kobo,
    currency: "NGN",
    mode: "SANDBOX",
    checkoutUrl: null,
    sandboxVerificationToken: sandboxSig
  };
}
var NIGERIAN_USSD_BANKS = [
  { code: "058", label: "GTBank", dialHint: "*737#" },
  { code: "044", label: "Access Bank", dialHint: "*901#" },
  { code: "011", label: "First Bank", dialHint: "*894#" },
  { code: "033", label: "UBA", dialHint: "*919#" },
  { code: "057", label: "Zenith Bank", dialHint: "*966#" },
  { code: "050", label: "Ecobank", dialHint: "*326#" }
];
async function initializeUssdBankCharge(params) {
  const db = getDb();
  const bank = NIGERIAN_USSD_BANKS.find((b) => b.code === params.bankCode);
  if (!bank) {
    throw new ConflictError("Unsupported Nigerian bank USSD code.");
  }
  const order = db.prepare(
    `SELECT id, customer_id, order_number, total_kobo, status, payment_status,
              payment_provider, payment_reference
       FROM orders WHERE id = ? LIMIT 1`
  ).get(params.orderId);
  if (!order) throw new NotFoundError("Order not found.");
  if (order.customer_id !== params.customerId) {
    throw new ForbiddenError("Cannot initialize USSD payment for another customer.");
  }
  if (order.payment_status === "PAID") {
    throw new ConflictError("Order is already paid.");
  }
  const paymentReference = order.payment_provider === "FLUTTERWAVE" && order.payment_status !== "FAILED" ? order.payment_reference : `FLW-NIT-${crypto12.randomInt(1e5, 999999)}`;
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  db.prepare(
    `UPDATE orders
     SET payment_status = 'INITIALIZED',
         payment_provider = 'FLUTTERWAVE',
         payment_reference = ?,
         updated_at = ?
     WHERE id = ?`
  ).run(paymentReference, nowIso, order.id);
  db.prepare(
    `UPDATE payments
     SET status = 'INITIALIZED',
         provider = 'FLUTTERWAVE',
         reference = ?,
         updated_at = ?
     WHERE order_id = ?`
  ).run(paymentReference, nowIso, order.id);
  const flwKey = process.env.FLW_SECRET_KEY?.trim();
  const email = params.customerEmail?.trim() || "";
  const fetchImpl = params.fetchFn || fetch;
  if (flwKey && email.includes("@")) {
    try {
      const resp = await fetchImpl("https://api.flutterwave.com/v3/charges?type=ussd", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${flwKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          tx_ref: paymentReference,
          account_bank: bank.code,
          amount: Math.round(order.total_kobo / 100),
          currency: "NGN",
          email,
          phone_number: params.customerPhone,
          fullname: params.customerName || "Nitosi Customer"
        })
      });
      const json = await resp.json().catch(() => ({}));
      const note = json.meta?.authorization?.note || json.data?.meta?.authorization?.note || json.data?.payment_code || null;
      if (resp.ok && json.status === "success" && note) {
        return {
          provider: "FLUTTERWAVE",
          reference: paymentReference,
          orderNumber: order.order_number,
          amountKobo: order.total_kobo,
          bankCode: bank.code,
          bankLabel: bank.label,
          mode: "LIVE",
          failed: false,
          bankInstruction: note
        };
      }
      db.prepare("UPDATE orders SET payment_status = 'FAILED', updated_at = ? WHERE id = ?").run(
        (/* @__PURE__ */ new Date()).toISOString(),
        order.id
      );
      db.prepare("UPDATE payments SET status = 'FAILED', updated_at = ? WHERE order_id = ?").run(
        (/* @__PURE__ */ new Date()).toISOString(),
        order.id
      );
      return {
        provider: "FLUTTERWAVE",
        reference: paymentReference,
        orderNumber: order.order_number,
        amountKobo: order.total_kobo,
        bankCode: bank.code,
        bankLabel: bank.label,
        mode: "LIVE",
        failed: true,
        bankInstruction: json.message || "Bank USSD prompt failed. Please try another bank."
      };
    } catch {
      db.prepare("UPDATE orders SET payment_status = 'FAILED', updated_at = ? WHERE id = ?").run(
        (/* @__PURE__ */ new Date()).toISOString(),
        order.id
      );
      db.prepare("UPDATE payments SET status = 'FAILED', updated_at = ? WHERE order_id = ?").run(
        (/* @__PURE__ */ new Date()).toISOString(),
        order.id
      );
      return {
        provider: "FLUTTERWAVE",
        reference: paymentReference,
        orderNumber: order.order_number,
        amountKobo: order.total_kobo,
        bankCode: bank.code,
        bankLabel: bank.label,
        mode: "LIVE",
        failed: true,
        bankInstruction: "Bank USSD service unreachable. Your order is saved; retry anytime via Check an order."
      };
    }
  }
  const sandboxSig = crypto12.createHmac("sha256", getWebhookSecret("FLUTTERWAVE")).update(`${paymentReference}:${order.total_kobo}`).digest("hex");
  const nairaTotal = `N${Math.round(order.total_kobo / 100).toLocaleString("en-NG")}`;
  return {
    provider: "FLUTTERWAVE",
    reference: paymentReference,
    orderNumber: order.order_number,
    amountKobo: order.total_kobo,
    bankCode: bank.code,
    bankLabel: bank.label,
    mode: "SANDBOX",
    failed: false,
    bankInstruction: `SANDBOX TEST: Dial ${bank.dialHint} or confirm ${paymentReference} (${nairaTotal})`,
    sandboxVerificationToken: sandboxSig
  };
}
function verifyAndProcessPaymentWebhook(params) {
  const secret = getWebhookSecret(params.provider);
  const expectedSandboxHmac = crypto12.createHmac("sha256", secret).update(`${params.reference}:${params.amountKobo}`).digest("hex");
  const sig = params.signatureHeader?.trim() || "";
  const isLiveFlwMatch = params.provider === "FLUTTERWAVE" && sig === secret;
  const isLivePaystackMatch = params.provider === "PAYSTACK" && Boolean(params.rawBody) && sig === crypto12.createHmac("sha512", secret).update(params.rawBody).digest("hex");
  const isSandboxMatch = sig === expectedSandboxHmac;
  if (!isLiveFlwMatch && !isLivePaystackMatch && !isSandboxMatch) {
    throw new UnauthorizedError("Invalid payment webhook signature.");
  }
  return withTransaction((db) => {
    const duplicate = db.prepare("SELECT id FROM payment_webhook_events WHERE event_id = ? LIMIT 1").get(params.eventId);
    const order = db.prepare(
      `SELECT o.id, o.order_number, o.customer_id, o.total_kobo, o.status, o.payment_status, b.organisation_id, b.name as business_name
         FROM orders o
         JOIN businesses b ON b.id = o.business_id
         WHERE o.payment_reference = ? LIMIT 1`
    ).get(params.reference);
    if (!order) throw new NotFoundError("Referenced order not found.");
    if (duplicate) {
      return {
        idempotentDuplicate: true,
        orderStatus: order.status,
        paymentStatus: order.payment_status
      };
    }
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    db.prepare(
      `INSERT INTO payment_webhook_events (id, provider, event_id, reference, payload_json, verified, processed_at)
       VALUES (?, ?, ?, ?, ?, 1, ?)`
    ).run(
      crypto12.randomUUID(),
      params.provider,
      params.eventId,
      params.reference,
      JSON.stringify({ reference: params.reference, amountKobo: params.amountKobo, status: params.status }),
      nowIso
    );
    if (params.status === "successful" && params.amountKobo < order.total_kobo) {
      throw new ConflictError("Webhook amount does not match server-calculated order total.");
    }
    if (params.status === "successful") {
      db.prepare("UPDATE payments SET status = 'PAID', gateway_transaction_id = ?, updated_at = ? WHERE order_id = ?").run(
        params.gatewayTransactionId,
        nowIso,
        order.id
      );
      db.prepare("UPDATE orders SET payment_status = 'PAID', updated_at = ? WHERE id = ?").run(nowIso, order.id);
      db.prepare(
        "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).run(
        crypto12.randomUUID(),
        order.id,
        order.status,
        `Payment verified by ${params.provider} webhook (${params.gatewayTransactionId}).`,
        "Payment Gateway",
        nowIso
      );
      const staff = db.prepare("SELECT user_id FROM organisation_memberships WHERE organisation_id = ?").all(order.organisation_id);
      for (const m of staff) {
        createNotificationSafe({
          userId: m.user_id,
          title: `Paid order ${order.order_number}`,
          message: `Verified payment received. Ready for team review and acceptance.`,
          category: "ORDER"
        });
      }
      createNotificationSafe({
        userId: order.customer_id,
        title: `Payment confirmed for ${order.order_number}`,
        message: `Lovely! Your order is in \u2014 ${order.business_name} has received it.`,
        category: "ORDER"
      });
      trackAnalyticsEvent("payment_verified", "CUSTOMER", {
        provider: params.provider,
        amountKobo: order.total_kobo
      });
      return { idempotentDuplicate: false, orderStatus: order.status, paymentStatus: "PAID" };
    }
    db.prepare("UPDATE payments SET status = 'FAILED', updated_at = ? WHERE order_id = ?").run(nowIso, order.id);
    db.prepare("UPDATE orders SET payment_status = 'FAILED', status = 'PAYMENT_FAILED', updated_at = ? WHERE id = ?").run(
      nowIso,
      order.id
    );
    return { idempotentDuplicate: false, orderStatus: "PAYMENT_FAILED", paymentStatus: "FAILED" };
  });
}
function refundOrderPayment(actor, orderId, reason) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  return withTransaction((db) => {
    const order = db.prepare("SELECT id, order_number, customer_id, payment_status FROM orders WHERE id = ? LIMIT 1").get(orderId);
    if (!order) throw new NotFoundError("Order not found.");
    if (order.payment_status !== "PAID") {
      throw new ConflictError("Only paid orders can be refunded.");
    }
    db.prepare("UPDATE payments SET status = 'REFUNDED', updated_at = ? WHERE order_id = ?").run(nowIso, orderId);
    db.prepare("UPDATE orders SET payment_status = 'REFUNDED', status = 'CANCELLED', updated_at = ? WHERE id = ?").run(
      nowIso,
      orderId
    );
    db.prepare(
      "INSERT INTO audit_logs (id, actor_id, actor_email, actor_role, action, entity_type, entity_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(
      crypto12.randomUUID(),
      actor.id,
      actor.email,
      actor.role,
      "PAYMENT_REFUNDED",
      "ORDER",
      orderId,
      reason,
      nowIso
    );
    createNotificationSafe({
      userId: order.customer_id,
      title: `Refund processed for ${order.order_number}`,
      message: reason,
      category: "ORDER"
    });
    return { status: "REFUNDED" };
  });
}

// src/server/routes/paymentRoutes.ts
var paymentRouter = Router5();
var paymentLimiter = rateLimit({ keyPrefix: "payment", windowMs: 6e4, maxRequests: 30 });
var initSchema = z3.object({
  orderId: z3.string().uuid(),
  paymentProvider: z3.enum(["FLUTTERWAVE", "PAYSTACK"]).optional()
});
paymentRouter.post("/initialize", requireAuth, paymentLimiter, async (req, res, next) => {
  try {
    const { orderId, paymentProvider } = initSchema.parse(req.body);
    const result = await initializeOrderPayment(req.authUser, orderId, paymentProvider);
    res.json(result);
  } catch (err) {
    next(err);
  }
});
var webhookSchema = z3.object({
  provider: z3.enum(["FLUTTERWAVE", "PAYSTACK"]).default("FLUTTERWAVE"),
  eventId: z3.string().min(3),
  reference: z3.string().min(3),
  amountKobo: z3.number().int().positive(),
  gatewayTransactionId: z3.string().min(2),
  status: z3.enum(["successful", "failed"])
});
paymentRouter.post("/webhook", paymentLimiter, (req, res, next) => {
  try {
    const body = webhookSchema.parse(req.body);
    const signatureHeader = req.headers["verif-hash"] || req.headers["x-paystack-signature"] || req.headers["x-nitosi-sandbox-sig"];
    const rawBody = req.rawBody;
    const result = verifyAndProcessPaymentWebhook({
      provider: body.provider,
      eventId: body.eventId,
      reference: body.reference,
      amountKobo: body.amountKobo,
      gatewayTransactionId: body.gatewayTransactionId,
      status: body.status,
      signatureHeader,
      rawBody
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// src/server/routes/merchantRoutes.ts
import express, { Router as Router6 } from "express";
import { z as z4 } from "zod";

// src/server/services/merchantService.ts
import crypto13 from "node:crypto";
function getMerchantBusiness(organisationId) {
  const db = getDb();
  const row = db.prepare("SELECT id FROM businesses WHERE organisation_id = ? LIMIT 1").get(organisationId);
  if (!row) throw new NotFoundError("No business profile found for your organisation.");
  const details = getBusinessBySlugOrId(row.id, { includeUnverified: true });
  if (!details) throw new NotFoundError("Business profile unavailable.");
  const enqStats = db.prepare(
    `SELECT COUNT(*) as total,
              SUM(CASE WHEN status = 'CONFIRMED_AVAILABLE' THEN 1 ELSE 0 END) as confirmed,
              SUM(CASE WHEN status = 'PENDING' THEN 1 ELSE 0 END) as pending
       FROM availability_enquiries WHERE business_id = ?`
  ).get(row.id);
  const ordStats = db.prepare(
    `SELECT COUNT(*) as total,
              COALESCE(SUM(CASE WHEN payment_status = 'PAID' THEN subtotal_kobo ELSE 0 END), 0) as revenue
       FROM orders WHERE business_id = ?`
  ).get(row.id);
  const verification = getMerchantVerificationWorkspace(organisationId);
  return {
    business: details.business,
    pharmacyProducts: details.pharmacyProducts,
    menuItems: details.menuItems,
    verification,
    analytics: {
      totalEnquiries: enqStats.total,
      confirmedEnquiries: enqStats.confirmed ?? 0,
      pendingEnquiries: enqStats.pending ?? 0,
      totalOrders: ordStats.total,
      revenueKobo: ordStats.revenue
    }
  };
}
function updateMerchantBusinessProfile(organisationId, input) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const bizId = withTransaction((db) => {
    const biz = db.prepare("SELECT id FROM businesses WHERE organisation_id = ? LIMIT 1").get(organisationId);
    if (!biz) throw new NotFoundError("Business not found.");
    db.prepare(
      `UPDATE businesses
       SET tagline = ?, description = ?, phone = ?, address = ?, landmark = ?, area = ?, updated_at = ?
       WHERE id = ?`
    ).run(input.tagline, input.description, input.phone, input.address, input.landmark, input.area, nowIso, biz.id);
    rebuildSearchIndex(db);
    return biz.id;
  });
  return getBusinessBySlugOrId(bizId, { includeUnverified: true }).business;
}
function updateMerchantBusinessHours(organisationId, hours) {
  const bizId = withTransaction((db) => {
    const biz = db.prepare("SELECT id FROM businesses WHERE organisation_id = ? LIMIT 1").get(organisationId);
    if (!biz) throw new NotFoundError("Business not found.");
    const upsert = db.prepare(
      `INSERT INTO business_hours (id, business_id, day_of_week, open_time, close_time, is_closed)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(business_id, day_of_week) DO UPDATE SET
         open_time = excluded.open_time,
         close_time = excluded.close_time,
         is_closed = excluded.is_closed`
    );
    for (const h of hours) {
      upsert.run(crypto13.randomUUID(), biz.id, h.dayOfWeek, h.openTime, h.closeTime, h.isClosed ? 1 : 0);
    }
    db.prepare("UPDATE businesses SET hours_verified = 1, updated_at = ? WHERE id = ?").run(
      (/* @__PURE__ */ new Date()).toISOString(),
      biz.id
    );
    return biz.id;
  });
  return getBusinessBySlugOrId(bizId, { includeUnverified: true }).business;
}
function upsertMerchantPharmacyProduct(organisationId, input) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  return withTransaction((db) => {
    const biz = db.prepare("SELECT id, name, slug, area, type, verification_status FROM businesses WHERE organisation_id = ? LIMIT 1").get(organisationId);
    if (!biz) throw new NotFoundError("Business not found.");
    if (biz.type !== "PHARMACY") {
      throw new ForbiddenError("Only pharmacy accounts may manage pharmaceutical catalogue entries.");
    }
    const id = crypto13.randomUUID();
    const priceKobo = typeof input.indicativePriceNaira === "number" ? Math.round(input.indicativePriceNaira * 100) : null;
    const confirmedAt = input.availabilityConfidence === "PROVIDER_CONFIRMED" || input.availabilityConfidence === "UNAVAILABLE" ? nowIso : null;
    const stockQty = typeof input.stockQuantity === "number" ? Math.max(0, input.stockQuantity) : 10;
    db.prepare(
      `INSERT INTO pharmacy_products (
        id, business_id, name, brand, generic_name, description, image_url,
        strength_or_pack, category, requires_pharmacist_review, requires_prescription,
        regulatory_classification, listing_status, availability_confidence,
        indicative_price_kobo, stock_quantity, last_confirmed_at, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'NOT_APPROVED', 'PENDING_ADMIN_APPROVAL', ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      biz.id,
      input.name,
      input.brand || "",
      input.genericName,
      input.description || input.notes || "",
      "/images/pharm_alafia_counter.jpg",
      input.strengthOrPack,
      input.category,
      input.requiresPharmacistReview ? 1 : 0,
      input.availabilityConfidence,
      priceKobo,
      stockQty,
      confirmedAt,
      input.notes,
      nowIso,
      nowIso
    );
    rebuildSearchIndex(db);
    const row = db.prepare("SELECT * FROM pharmacy_products WHERE id = ?").get(id);
    return mapPharmacyProductRow(row, {
      id: biz.id,
      name: biz.name,
      slug: biz.slug,
      area: biz.area,
      verificationStatus: biz.verification_status
    });
  });
}
function updatePharmacyProductConfidence(organisationId, productId, confidence, stockQuantity) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  withTransaction((db) => {
    const row = db.prepare(
      `SELECT p.id, b.organisation_id
         FROM pharmacy_products p
         JOIN businesses b ON b.id = p.business_id
         WHERE p.id = ? LIMIT 1`
    ).get(productId);
    if (!row) throw new NotFoundError("Product not found.");
    if (row.organisation_id !== organisationId) throw new ForbiddenError("Tenant access denied.");
    const confirmedAt = confidence === "PROVIDER_CONFIRMED" || confidence === "UNAVAILABLE" ? nowIso : null;
    db.prepare(
      `UPDATE pharmacy_products
       SET availability_confidence = ?,
           stock_quantity = COALESCE(?, stock_quantity),
           last_confirmed_at = COALESCE(?, last_confirmed_at),
           updated_at = ?
       WHERE id = ?`
    ).run(confidence, stockQuantity ?? null, confirmedAt, nowIso, productId);
    rebuildSearchIndex(db);
  });
}
function createMerchantMenuItem(organisationId, input) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  return withTransaction((db) => {
    const biz = db.prepare("SELECT id, type FROM businesses WHERE organisation_id = ? LIMIT 1").get(organisationId);
    if (!biz) throw new NotFoundError("Business not found.");
    if (biz.type === "PHARMACY") {
      throw new ForbiddenError("Pharmacies manage items through the pharmaceutical catalogue rather than food menus.");
    }
    const id = crypto13.randomUUID();
    const priceKobo = Math.round(input.priceNaira * 100);
    db.prepare(
      `INSERT INTO menu_items (
        id, business_id, menu_category, name, description, price_kobo, prep_time_minutes,
        is_available, dietary_note, image_url, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      biz.id,
      input.menuCategory,
      input.name,
      input.description,
      priceKobo,
      input.prepTimeMinutes,
      input.isAvailable ? 1 : 0,
      input.dietaryNote || null,
      "/images/menu_jollof_goat.jpg",
      nowIso,
      nowIso
    );
    rebuildSearchIndex(db);
    return {
      id,
      businessId: biz.id,
      menuCategory: input.menuCategory,
      name: input.name,
      description: input.description,
      priceKobo,
      prepTimeMinutes: input.prepTimeMinutes,
      isAvailable: input.isAvailable,
      dietaryNote: input.dietaryNote || null,
      imageUrl: "/images/menu_jollof_goat.jpg"
    };
  });
}
function toggleMenuItemAvailability(organisationId, menuItemId, isAvailable) {
  withTransaction((db) => {
    const row = db.prepare(
      `SELECT m.id, b.organisation_id
         FROM menu_items m
         JOIN businesses b ON b.id = m.business_id
         WHERE m.id = ? LIMIT 1`
    ).get(menuItemId);
    if (!row) throw new NotFoundError("Menu item not found.");
    if (row.organisation_id !== organisationId) throw new ForbiddenError("Tenant access denied.");
    db.prepare("UPDATE menu_items SET is_available = ?, updated_at = ? WHERE id = ?").run(
      isAvailable ? 1 : 0,
      (/* @__PURE__ */ new Date()).toISOString(),
      menuItemId
    );
    rebuildSearchIndex(db);
  });
}

// src/server/routes/merchantRoutes.ts
var merchantRouter = Router6();
var verificationWriteLimiter = rateLimit({
  keyPrefix: "merchant-verify",
  windowMs: 6e4,
  maxRequests: 25
});
merchantRouter.get("/workspace", (req, res, next) => {
  try {
    const { organisationId } = requireMerchantTenant(req);
    const workspace = getMerchantBusiness(organisationId);
    const enquiries = listMerchantEnquiries(organisationId);
    const orders = listMerchantOrders(organisationId);
    res.json({ ...workspace, enquiries, orders });
  } catch (err) {
    next(err);
  }
});
merchantRouter.get("/verification", (req, res, next) => {
  try {
    const { organisationId } = requireMerchantTenant(req);
    res.json(getMerchantVerificationWorkspace(organisationId));
  } catch (err) {
    next(err);
  }
});
merchantRouter.post(
  "/verification/photos",
  verificationWriteLimiter,
  express.raw({
    type: ["image/jpeg", "image/png", "image/webp", "application/octet-stream"],
    limit: MAX_VERIFICATION_IMAGE_BYTES + 1024
  }),
  (req, res, next) => {
    try {
      const { user, organisationId } = requireMerchantTenant(req);
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        throw new AppError(
          400,
          "INVALID_IMAGE_UPLOAD",
          "Upload a valid JPEG, PNG, or WebP photograph (up to 5 MB)."
        );
      }
      const rawName = req.headers["x-filename"];
      const filename = typeof rawName === "string" && rawName.trim() ? decodeURIComponent(rawName.trim()) : "premises.jpg";
      const photo = uploadBusinessVerificationPhoto({
        organisationId,
        userId: user.id,
        buffer: req.body,
        declaredMimeType: typeof req.headers["content-type"] === "string" ? req.headers["content-type"] : void 0,
        originalFilename: filename
      });
      res.status(201).json({ photo });
    } catch (err) {
      next(err);
    }
  }
);
merchantRouter.delete("/verification/photos/:id", verificationWriteLimiter, (req, res, next) => {
  try {
    const { organisationId } = requireMerchantTenant(req);
    removeBusinessVerificationPhoto(organisationId, String(req.params.id));
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
merchantRouter.post("/verification", verificationWriteLimiter, (req, res, next) => {
  try {
    const { user, organisationId } = requireMerchantTenant(req);
    const input = submitBusinessVerificationSchema.parse(req.body);
    const verification = submitBusinessVerification({
      organisationId,
      userId: user.id,
      input
    });
    const workspace = getMerchantBusiness(organisationId);
    res.status(200).json({ verification, business: workspace.business });
  } catch (err) {
    next(err);
  }
});
merchantRouter.patch("/profile", (req, res, next) => {
  try {
    const { organisationId } = requireMerchantTenant(req);
    const input = updateBusinessProfileSchema.parse(req.body);
    const business = updateMerchantBusinessProfile(organisationId, {
      tagline: input.tagline,
      description: input.description,
      phone: input.phone,
      address: input.address,
      landmark: input.landmark,
      area: input.area
    });
    res.json({ business });
  } catch (err) {
    next(err);
  }
});
merchantRouter.put("/hours", (req, res, next) => {
  try {
    const { organisationId } = requireMerchantTenant(req);
    const input = updateBusinessHoursSchema.parse(req.body);
    const business = updateMerchantBusinessHours(organisationId, input.hours);
    res.json({ business });
  } catch (err) {
    next(err);
  }
});
merchantRouter.post("/pharmacy-products", (req, res, next) => {
  try {
    const { organisationId } = requireMerchantTenant(req);
    const input = createPharmacyProductSchema.parse(req.body);
    const product = upsertMerchantPharmacyProduct(organisationId, {
      name: input.name,
      brand: input.brand,
      genericName: input.genericName,
      description: input.description,
      strengthOrPack: input.strengthOrPack,
      category: input.category,
      requiresPharmacistReview: input.requiresPharmacistReview,
      availabilityConfidence: input.availabilityConfidence,
      indicativePriceNaira: input.indicativePriceNaira,
      stockQuantity: input.stockQuantity,
      notes: input.notes
    });
    res.status(201).json({ product });
  } catch (err) {
    next(err);
  }
});
var confidenceSchema = z4.object({
  availabilityConfidence: z4.enum([
    "PROVIDER_CONFIRMED",
    "AWAITING_CONFIRMATION",
    "UNVERIFIED",
    "UNAVAILABLE"
  ]),
  stockQuantity: z4.number().int().min(0).max(5e3).optional()
});
merchantRouter.patch("/pharmacy-products/:id/confidence", (req, res, next) => {
  try {
    const { organisationId } = requireMerchantTenant(req);
    const parsed = confidenceSchema.parse(req.body);
    updatePharmacyProductConfidence(
      organisationId,
      String(req.params.id),
      parsed.availabilityConfidence,
      parsed.stockQuantity
    );
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
merchantRouter.post("/menu-items", (req, res, next) => {
  try {
    const { organisationId } = requireMerchantTenant(req);
    const input = createMenuItemSchema.parse(req.body);
    const item = createMerchantMenuItem(organisationId, {
      menuCategory: input.menuCategory,
      name: input.name,
      description: input.description,
      priceNaira: input.priceNaira,
      prepTimeMinutes: input.prepTimeMinutes,
      isAvailable: input.isAvailable,
      dietaryNote: input.dietaryNote
    });
    res.status(201).json({ item });
  } catch (err) {
    next(err);
  }
});
merchantRouter.patch("/menu-items/:id/availability", (req, res, next) => {
  try {
    const { organisationId } = requireMerchantTenant(req);
    const { isAvailable } = z4.object({ isAvailable: z4.boolean() }).parse(req.body);
    toggleMenuItemAvailability(organisationId, String(req.params.id), isAvailable);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
merchantRouter.post("/enquiries/:id/respond", (req, res, next) => {
  try {
    const { user, organisationId } = requireMerchantTenant(req);
    const input = respondEnquirySchema.parse(req.body);
    const enquiry = respondToEnquiry(user, organisationId, String(req.params.id), {
      status: input.status,
      quotedPriceNaira: input.quotedPriceNaira,
      collectionReadyText: input.collectionReadyText,
      eligibleForLocalDelivery: input.eligibleForLocalDelivery,
      pharmacistNote: input.pharmacistNote
    });
    res.json({ enquiry });
  } catch (err) {
    next(err);
  }
});
merchantRouter.post("/orders/:id/status", (req, res, next) => {
  try {
    const { user, organisationId } = requireMerchantTenant(req);
    const input = updateOrderStatusSchema.parse(req.body);
    const order = transitionMerchantOrderStatus(
      user,
      organisationId,
      String(req.params.id),
      input.nextStatus,
      input.note,
      { verifyPrescription: input.verifyPrescription }
    );
    res.json({ order });
  } catch (err) {
    next(err);
  }
});
var deliveryUpdateSchema = z4.object({
  status: z4.enum(["REQUESTED", "ASSIGNED", "PICKED_UP", "IN_TRANSIT", "DELIVERED", "ISSUE_REPORTED"]),
  isApproachingDestination: z4.boolean().optional(),
  proofNote: z4.string().trim().max(240).optional(),
  issueReport: z4.string().trim().max(240).optional()
});
merchantRouter.post("/orders/:id/delivery", (req, res, next) => {
  try {
    const { user } = requireMerchantTenant(req);
    const input = deliveryUpdateSchema.parse(req.body);
    updateDeliveryProgress(user, String(req.params.id), input);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// src/server/routes/adminRoutes.ts
import { Router as Router7 } from "express";
import { z as z5 } from "zod";

// src/server/services/adminService.ts
import crypto14 from "node:crypto";
function recordAuditLog(params) {
  const db = getDb();
  db.prepare(
    `INSERT INTO audit_logs (id, actor_id, actor_email, actor_role, action, entity_type, entity_id, details, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    crypto14.randomUUID(),
    params.actor.id,
    params.actor.email,
    params.actor.role,
    params.action,
    params.entityType,
    params.entityId,
    params.details,
    (/* @__PURE__ */ new Date()).toISOString()
  );
}
function getAdminDashboardOverview() {
  expireOverdueEnquiries();
  const db = getDb();
  const users = db.prepare(
    `SELECT id, email, full_name, phone, role, default_area, is_suspended, created_at
       FROM users ORDER BY created_at DESC LIMIT 100`
  ).all();
  const businesses = listBusinesses({ includeSuspended: true, includeUnverified: true, includeDemo: true });
  const bizMap = new Map(businesses.map((b) => [b.id, b]));
  const productRows = db.prepare("SELECT * FROM pharmacy_products ORDER BY listing_status = 'PENDING_ADMIN_APPROVAL' DESC, created_at DESC").all();
  const pharmacyProducts = productRows.filter((p) => bizMap.has(String(p.business_id))).map((p) => {
    const b = bizMap.get(String(p.business_id));
    return mapPharmacyProductRow(p, b);
  });
  const enquiries = db.prepare(
    `SELECT e.id, e.reference_code, e.requested_query, e.status, e.fulfilment_preference,
              e.created_at, e.expires_at, b.name as business_name, u.full_name as customer_name
       FROM availability_enquiries e
       JOIN businesses b ON b.id = e.business_id
       JOIN users u ON u.id = e.customer_id
       ORDER BY e.created_at DESC LIMIT 60`
  ).all();
  const orderRows = db.prepare(
    `SELECT o.*, u.full_name as customer_name, u.phone as customer_phone,
              b.name as business_name, b.slug as business_slug, b.phone as business_phone, b.area as business_area
       FROM orders o
       JOIN users u ON u.id = o.customer_id
       JOIN businesses b ON b.id = o.business_id
       ORDER BY o.created_at DESC LIMIT 60`
  ).all();
  const orders = hydrateOrders(orderRows);
  const tickets = db.prepare(
    `SELECT t.*, u.full_name as user_name
       FROM support_tickets t
       JOIN users u ON u.id = t.user_id
       ORDER BY CASE WHEN t.status = 'OPEN' THEN 0 ELSE 1 END, t.created_at DESC`
  ).all();
  const mappedTickets = tickets.map((t) => ({
    id: String(t.id),
    referenceCode: String(t.reference_code),
    userId: String(t.user_id),
    userName: String(t.user_name),
    subject: String(t.subject),
    category: t.category,
    description: String(t.description),
    status: t.status,
    resolutionNote: t.resolution_note ? String(t.resolution_note) : null,
    createdAt: String(t.created_at),
    updatedAt: String(t.updated_at)
  }));
  const auditRows = db.prepare("SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 100").all();
  const auditLogs = auditRows.map((a) => ({
    id: String(a.id),
    actorId: String(a.actor_id),
    actorEmail: String(a.actor_email),
    actorRole: String(a.actor_role),
    action: String(a.action),
    entityType: String(a.entity_type),
    entityId: String(a.entity_id),
    details: String(a.details),
    createdAt: String(a.created_at)
  }));
  const configurations = db.prepare("SELECT * FROM system_configurations ORDER BY key ASC").all();
  const verificationsByBusinessId = {};
  for (const b of businesses) {
    verificationsByBusinessId[b.id] = getLatestVerificationForBusiness(b.id);
  }
  return {
    users,
    businesses,
    verificationsByBusinessId,
    pharmacyProducts,
    enquiries,
    orders,
    tickets: mappedTickets,
    auditLogs,
    configurations,
    analytics: getAnalyticsSummary()
  };
}
function classifyPharmacyProduct(admin, productId, input) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  withTransaction((db) => {
    const existing = db.prepare("SELECT id, name FROM pharmacy_products WHERE id = ? LIMIT 1").get(productId);
    if (!existing) throw new NotFoundError("Pharmacy product not found.");
    const requiresRx = input.regulatoryClassification === "REQUIRES_PRESCRIPTION" ? 1 : 0;
    const requiresReview = input.regulatoryClassification === "REQUIRES_PHARMACIST_REVIEW" || input.regulatoryClassification === "REQUIRES_PRESCRIPTION" ? 1 : 0;
    const effectiveListingStatus = input.regulatoryClassification === "PROHIBITED_CONTROLLED" ? "PAUSED" : input.listingStatus;
    db.prepare(
      `UPDATE pharmacy_products
       SET regulatory_classification = ?, listing_status = ?, requires_prescription = ?, requires_pharmacist_review = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      input.regulatoryClassification,
      effectiveListingStatus,
      requiresRx,
      requiresReview,
      nowIso,
      productId
    );
    rebuildSearchIndex(db);
  });
  recordAuditLog({
    actor: admin,
    action: `PHARMACY_PRODUCT_${input.regulatoryClassification}`,
    entityType: "PHARMACY_PRODUCT",
    entityId: productId,
    details: `${input.listingStatus} \xB7 ${input.reason}`
  });
}
function verifyOrSuspendBusiness(admin, businessId, input) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const outcome = withTransaction((db2) => {
    const biz = db2.prepare(
      `SELECT id, organisation_id, name, type, area, address, phone, verification_status, pcn_license_ref, superintendent_pharmacist
         FROM businesses WHERE id = ? LIMIT 1`
    ).get(businessId);
    if (!biz) throw new NotFoundError("Business not found.");
    if (biz.verification_status === input.verificationStatus && (input.verificationStatus === "VERIFIED" || input.verificationStatus === "REJECTED" || input.verificationStatus === "RESUBMISSION_REQUIRED" || input.verificationStatus === "SUSPENDED")) {
      throw new ConflictError(
        `Business is already marked ${input.verificationStatus.toLowerCase().replace(/_/g, " ")}.`
      );
    }
    db2.prepare(
      "UPDATE businesses SET verification_status = ?, hours_verified = ?, updated_at = ? WHERE id = ?"
    ).run(input.verificationStatus, input.hoursVerified ? 1 : 0, nowIso, businessId);
    const pendingRow = db2.prepare(
      `SELECT id FROM business_verifications
         WHERE business_id = ? AND decision_status IN ('PENDING', 'PENDING_REVIEW')
         ORDER BY submitted_at DESC, rowid DESC
         LIMIT 1`
    ).get(businessId);
    if (pendingRow) {
      db2.prepare(
        `UPDATE business_verifications
         SET reviewer_id = ?, decision_status = ?, review_note = ?, reviewed_at = ?
         WHERE id = ?`
      ).run(admin.id, input.verificationStatus, input.reviewNote, nowIso, pendingRow.id);
    } else {
      db2.prepare(
        `INSERT INTO business_verifications (
          id, business_id, submitted_business_name, submitted_category, submitted_address, submitted_area, submitted_phone,
          submitted_license_ref, submitted_pharmacist_name, submitted_by, submitted_at,
          reviewer_id, decision_status, review_note, reviewed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)`
      ).run(
        crypto14.randomUUID(),
        businessId,
        biz.name,
        biz.type,
        biz.address,
        biz.area,
        biz.phone,
        biz.pcn_license_ref || "",
        biz.superintendent_pharmacist || "",
        admin.id,
        input.verificationStatus,
        input.reviewNote,
        nowIso
      );
    }
    rebuildSearchIndex(db2);
    return biz;
  });
  const db = getDb();
  const members = db.prepare("SELECT user_id FROM organisation_memberships WHERE organisation_id = ?").all(outcome.organisation_id);
  const statusHeadline = input.verificationStatus === "VERIFIED" ? "Business verified & live in discovery" : input.verificationStatus === "RESUBMISSION_REQUIRED" ? "Additional information requested" : input.verificationStatus === "REJECTED" ? "Verification declined" : input.verificationStatus === "SUSPENDED" ? "Business listing suspended" : "Verification status updated";
  for (const m of members) {
    createNotificationSafe({
      userId: m.user_id,
      title: statusHeadline,
      message: `${outcome.name}: ${input.reviewNote}`,
      category: "SYSTEM"
    });
  }
  recordAuditLog({
    actor: admin,
    action: `BUSINESS_${input.verificationStatus}`,
    entityType: "BUSINESS",
    entityId: businessId,
    details: input.reviewNote
  });
}
function toggleUserSuspension(admin, userId, suspended) {
  const db = getDb();
  const res = db.prepare("UPDATE users SET is_suspended = ?, updated_at = ? WHERE id = ?").run(suspended ? 1 : 0, (/* @__PURE__ */ new Date()).toISOString(), userId);
  if (res.changes === 0) throw new NotFoundError("User not found.");
  if (suspended) {
    revokeAllUserSessions(userId);
  }
  recordAuditLog({
    actor: admin,
    action: suspended ? "USER_SUSPENDED" : "USER_RESTORED",
    entityType: "USER",
    entityId: userId,
    details: suspended ? "Account suspended by N\xEDt\xF2s\xED operations administrator" : "Account restored"
  });
}
function resolveSupportTicket(admin, ticketId, status, resolutionNote) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const db = getDb();
  const res = db.prepare("UPDATE support_tickets SET status = ?, resolution_note = ?, updated_at = ? WHERE id = ?").run(status, resolutionNote, nowIso, ticketId);
  if (res.changes === 0) throw new NotFoundError("Support ticket not found.");
  recordAuditLog({
    actor: admin,
    action: `TICKET_${status}`,
    entityType: "SUPPORT_TICKET",
    entityId: ticketId,
    details: resolutionNote
  });
}
function updateSystemConfiguration(admin, key, value) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const db = getDb();
  const res = db.prepare("UPDATE system_configurations SET value = ?, updated_at = ? WHERE key = ?").run(value, nowIso, key);
  if (res.changes === 0) throw new NotFoundError("Configuration key not found.");
  recordAuditLog({
    actor: admin,
    action: "SYSTEM_CONFIG_UPDATED",
    entityType: "CONFIG",
    entityId: key,
    details: `Updated ${key} = ${value}`
  });
}

// src/server/routes/adminRoutes.ts
var adminRouter = Router7();
adminRouter.use(requireRole("ADMIN"));
adminRouter.get("/overview", (_req, res) => {
  res.json(getAdminDashboardOverview());
});
adminRouter.post("/pharmacy-products/:id/classify", (req, res, next) => {
  try {
    const input = adminClassifyProductSchema.parse(req.body);
    classifyPharmacyProduct(req.authUser, String(req.params.id), {
      regulatoryClassification: input.regulatoryClassification,
      listingStatus: input.listingStatus,
      reason: input.reason
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
adminRouter.post("/businesses/:id/verify", (req, res, next) => {
  try {
    const input = adminVerifyBusinessSchema.parse(req.body);
    verifyOrSuspendBusiness(req.authUser, String(req.params.id), {
      verificationStatus: input.verificationStatus,
      hoursVerified: input.hoursVerified,
      reviewNote: input.reviewNote
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
adminRouter.post("/users/:id/suspend", (req, res, next) => {
  try {
    const { suspended } = z5.object({ suspended: z5.boolean() }).parse(req.body);
    toggleUserSuspension(req.authUser, String(req.params.id), suspended);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
adminRouter.post("/tickets/:id/resolve", (req, res, next) => {
  try {
    const input = z5.object({
      status: z5.enum(["IN_PROGRESS", "RESOLVED"]),
      resolutionNote: z5.string().trim().min(3).max(400)
    }).parse(req.body);
    resolveSupportTicket(req.authUser, String(req.params.id), input.status, input.resolutionNote);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
adminRouter.post("/orders/:id/refund", (req, res, next) => {
  try {
    const { reason } = z5.object({ reason: z5.string().trim().min(4).max(240) }).parse(req.body);
    const result = refundOrderPayment(req.authUser, String(req.params.id), reason);
    res.json(result);
  } catch (err) {
    next(err);
  }
});
adminRouter.patch("/config/:key", (req, res, next) => {
  try {
    const { value } = z5.object({ value: z5.string().trim().min(1).max(120) }).parse(req.body);
    updateSystemConfiguration(req.authUser, String(req.params.key), value);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
adminRouter.post("/jobs/run-expiry", (_req, res) => {
  const result = runPendingBackgroundJobs();
  res.json(result);
});

// src/server/routes/seoRoutes.ts
import { Router as Router8 } from "express";
var seoRouter = Router8();
seoRouter.get("/robots.txt", (req, res) => {
  const baseUrl = process.env.APP_URL?.replace(/\/$/, "") || `${req.protocol}://${req.get("host")}`;
  res.type("text/plain").send(
    `User-agent: *
Allow: /
Disallow: /api/
Disallow: /merchant
Disallow: /admin
Sitemap: ${baseUrl}/sitemap.xml
`
  );
});
seoRouter.get("/sitemap.xml", (req, res) => {
  const baseUrl = process.env.APP_URL?.replace(/\/$/, "") || `${req.protocol}://${req.get("host")}`;
  const businesses = listBusinesses({ verifiedOnly: true });
  const urls = [
    `${baseUrl}/`,
    `${baseUrl}/?view=pharmacies`,
    `${baseUrl}/?view=restaurants`,
    ...businesses.map((b) => `${baseUrl}/?business=${encodeURIComponent(b.slug)}`)
  ];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map(
    (u) => `  <url>
    <loc>${u}</loc>
    <changefreq>daily</changefreq>
  </url>`
  ).join("\n")}
</urlset>`;
  res.type("application/xml").send(xml);
});

// src/server/routes/purchaseIntentRoutes.ts
import { Router as Router9 } from "express";

// src/server/services/purchaseIntentService.ts
import crypto15 from "node:crypto";
var INTENT_TTL_MS = 30 * 60 * 1e3;
function createPurchaseIntent(input, authUser) {
  const db = getDb();
  const biz = db.prepare("SELECT id, name, slug, type, verification_status FROM businesses WHERE id = ? LIMIT 1").get(input.businessId);
  if (!biz) {
    throw new NotFoundError("Referenced business not found.");
  }
  if (biz.verification_status === "SUSPENDED") {
    throw new ConflictError("This business is currently suspended.");
  }
  const safeRoute = normalizeSafeReturnRoute(input.returnRoute);
  const payload = {
    businessId: biz.id,
    businessName: biz.name,
    businessSlug: biz.slug,
    businessType: biz.type,
    fulfilmentMethod: input.fulfilmentMethod,
    deliveryArea: input.deliveryArea,
    deliveryAddress: input.deliveryAddress,
    deliveryInstructions: input.deliveryInstructions,
    prescriptionReference: input.prescriptionReference,
    paymentProvider: input.paymentProvider,
    items: input.items,
    enquiry: input.enquiry
  };
  const id = crypto15.randomUUID();
  const now = /* @__PURE__ */ new Date();
  const nowIso = now.toISOString();
  const expiresAtIso = new Date(now.getTime() + INTENT_TTL_MS).toISOString();
  db.prepare(
    `INSERT INTO purchase_intents (
      id, intent_type, user_id, business_id, business_slug, return_route,
      payload_json, expires_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.intentType,
    authUser?.id ?? null,
    biz.id,
    biz.slug,
    safeRoute,
    JSON.stringify(payload),
    expiresAtIso,
    nowIso,
    nowIso
  );
  return {
    id,
    intentType: input.intentType,
    businessId: biz.id,
    businessSlug: biz.slug,
    returnRoute: safeRoute,
    payload,
    expiresAt: expiresAtIso,
    consumedOrderId: null,
    createdAt: nowIso
  };
}
function revalidatePurchaseIntent(intentId, authUser) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  return withTransaction((db) => {
    const row = db.prepare("SELECT * FROM purchase_intents WHERE id = ? LIMIT 1").get(intentId);
    if (!row) {
      throw new NotFoundError("Saved purchase selection not found.");
    }
    if (row.user_id && authUser && row.user_id !== authUser.id) {
      throw new ForbiddenError("This saved selection belongs to another account.");
    }
    if (!row.user_id && authUser) {
      db.prepare("UPDATE purchase_intents SET user_id = ?, updated_at = ? WHERE id = ?").run(
        authUser.id,
        nowIso,
        row.id
      );
    }
    const payload = JSON.parse(row.payload_json);
    const intent = {
      id: row.id,
      intentType: row.intent_type,
      businessId: row.business_id,
      businessSlug: row.business_slug,
      returnRoute: normalizeSafeReturnRoute(row.return_route),
      payload,
      expiresAt: row.expires_at,
      consumedOrderId: row.consumed_order_id,
      createdAt: row.created_at
    };
    if (row.consumed_order_id) {
      const ordRow = db.prepare(
        `SELECT o.*, u.full_name as customer_name, u.phone as customer_phone,
                  b.name as business_name, b.slug as business_slug, b.phone as business_phone, b.area as business_area
           FROM orders o
           JOIN users u ON u.id = o.customer_id
           JOIN businesses b ON b.id = o.business_id
           WHERE o.id = ? LIMIT 1`
      ).get(row.consumed_order_id);
      return {
        intent,
        validForCheckout: false,
        expired: false,
        alreadyCompletedOrder: ordRow ? hydrateOrders([ordRow])[0] : null,
        warnings: ["This saved order has already been submitted."],
        revalidatedItems: [],
        totals: null
      };
    }
    const expired = new Date(row.expires_at).getTime() <= Date.now();
    const warnings = [];
    if (expired) {
      warnings.push("Your saved selection expired after 30 minutes. Please review live prices and availability below.");
    }
    const biz = db.prepare("SELECT id, name, slug, type, area, verification_status FROM businesses WHERE id = ? LIMIT 1").get(row.business_id);
    if (!biz || biz.verification_status === "SUSPENDED") {
      warnings.push("This provider is no longer available for orders.");
      return {
        intent,
        validForCheckout: false,
        expired,
        alreadyCompletedOrder: null,
        warnings,
        revalidatedItems: [],
        totals: null
      };
    }
    if (row.intent_type === "PHARMACY_ENQUIRY") {
      if (payload.enquiry?.pharmacyProductId) {
        const prod = db.prepare("SELECT name, regulatory_classification FROM pharmacy_products WHERE id = ? AND business_id = ? LIMIT 1").get(payload.enquiry.pharmacyProductId, biz.id);
        if (prod && prod.regulatory_classification === "PROHIBITED_CONTROLLED") {
          warnings.push(`${prod.name} is restricted under Nigerian regulations and cannot be requested online.`);
          return {
            intent,
            validForCheckout: false,
            expired,
            alreadyCompletedOrder: null,
            warnings,
            revalidatedItems: [],
            totals: null
          };
        }
      }
      return {
        intent,
        validForCheckout: !expired,
        expired,
        alreadyCompletedOrder: null,
        warnings,
        revalidatedItems: [],
        totals: null
      };
    }
    const pharmacyCheckoutOn = isPharmacyCheckoutEnabled();
    const revalidatedItems = [];
    const inputItems = payload.items ?? [];
    for (const item of inputItems) {
      if (item.kind === "PHARMACY_PRODUCT") {
        const p = db.prepare(
          `SELECT id, name, brand, strength_or_pack, image_url, indicative_price_kobo,
                    stock_quantity, availability_confidence, requires_pharmacist_review,
                    requires_prescription, regulatory_classification, listing_status
             FROM pharmacy_products
             WHERE id = ? AND business_id = ? LIMIT 1`
        ).get(item.id, biz.id);
        if (!p) {
          warnings.push(`${item.name} is no longer listed at ${biz.name}.`);
          revalidatedItems.push({
            kind: "PHARMACY_PRODUCT",
            id: item.id,
            name: item.name,
            subtitle: item.subtitle || "",
            imageUrl: item.imageUrl ?? null,
            requestedQuantity: item.quantity,
            validatedQuantity: 0,
            previousUnitPriceKobo: item.unitPriceKobo,
            liveUnitPriceKobo: item.unitPriceKobo,
            available: false,
            maxStock: 0,
            requiresPharmacistReview: false,
            requiresPrescription: false,
            warning: "Item removed from catalogue"
          });
          continue;
        }
        const isControlled = p.regulatory_classification === "PROHIBITED_CONTROLLED";
        const isNotApproved = p.regulatory_classification === "NOT_APPROVED" || p.listing_status !== "ACTIVE";
        const isPharmacyAllowed = pharmacyCheckoutOn && biz.verification_status === "VERIFIED";
        let itemWarning = null;
        let available = true;
        let validatedQty = item.quantity;
        const livePrice = p.indicative_price_kobo ?? 0;
        if (isControlled) {
          available = false;
          validatedQty = 0;
          itemWarning = `${p.name} is a controlled substance and cannot be purchased online.`;
        } else if (!isPharmacyAllowed || isNotApproved || livePrice <= 0) {
          available = false;
          validatedQty = 0;
          itemWarning = `${p.name} is currently only eligible for a pharmacist availability enquiry.`;
        } else if (p.availability_confidence === "UNAVAILABLE" || p.stock_quantity <= 0) {
          available = false;
          validatedQty = 0;
          itemWarning = `${p.name} just went out of stock at ${biz.name}.`;
        } else if (p.stock_quantity < item.quantity) {
          validatedQty = p.stock_quantity;
          itemWarning = `Stock adjusted for ${p.name}: only ${p.stock_quantity} remaining on shelf.`;
        }
        if (available && livePrice !== item.unitPriceKobo) {
          const priceNote = `Price updated for ${p.name} from \u20A6${(item.unitPriceKobo / 100).toLocaleString()} to \u20A6${(livePrice / 100).toLocaleString()}.`;
          itemWarning = itemWarning ? `${itemWarning} ${priceNote}` : priceNote;
        }
        if (itemWarning) warnings.push(itemWarning);
        revalidatedItems.push({
          kind: "PHARMACY_PRODUCT",
          id: p.id,
          name: p.name,
          subtitle: `${p.strength_or_pack}${p.brand ? ` \xB7 ${p.brand}` : ""}`,
          imageUrl: p.image_url,
          requestedQuantity: item.quantity,
          validatedQuantity: validatedQty,
          previousUnitPriceKobo: item.unitPriceKobo,
          liveUnitPriceKobo: livePrice,
          available,
          maxStock: Math.max(0, p.stock_quantity),
          requiresPharmacistReview: p.requires_pharmacist_review === 1 || p.regulatory_classification === "REQUIRES_PHARMACIST_REVIEW" || p.regulatory_classification === "REQUIRES_PRESCRIPTION",
          requiresPrescription: p.requires_prescription === 1 || p.regulatory_classification === "REQUIRES_PRESCRIPTION",
          warning: itemWarning
        });
      } else {
        const m = db.prepare("SELECT id, name, menu_category, price_kobo, is_available, image_url FROM menu_items WHERE id = ? AND business_id = ? LIMIT 1").get(item.id, biz.id);
        if (!m) {
          warnings.push(`${item.name} is no longer on the menu at ${biz.name}.`);
          revalidatedItems.push({
            kind: "MENU_ITEM",
            id: item.id,
            name: item.name,
            subtitle: item.subtitle || "",
            imageUrl: item.imageUrl ?? null,
            requestedQuantity: item.quantity,
            validatedQuantity: 0,
            previousUnitPriceKobo: item.unitPriceKobo,
            liveUnitPriceKobo: item.unitPriceKobo,
            available: false,
            maxStock: 0,
            requiresPharmacistReview: false,
            requiresPrescription: false,
            warning: "Dish removed from menu"
          });
          continue;
        }
        let itemWarning = null;
        const available = m.is_available === 1;
        const validatedQty = available ? item.quantity : 0;
        if (!available) {
          itemWarning = `${m.name} is currently sold out at ${biz.name}.`;
        } else if (m.price_kobo !== item.unitPriceKobo) {
          itemWarning = `Price updated for ${m.name} from \u20A6${(item.unitPriceKobo / 100).toLocaleString()} to \u20A6${(m.price_kobo / 100).toLocaleString()}.`;
        }
        if (itemWarning) warnings.push(itemWarning);
        revalidatedItems.push({
          kind: "MENU_ITEM",
          id: m.id,
          name: m.name,
          subtitle: m.menu_category,
          imageUrl: m.image_url,
          requestedQuantity: item.quantity,
          validatedQuantity: validatedQty,
          previousUnitPriceKobo: item.unitPriceKobo,
          liveUnitPriceKobo: m.price_kobo,
          available,
          maxStock: available ? 25 : 0,
          requiresPharmacistReview: false,
          requiresPrescription: false,
          warning: itemWarning
        });
      }
    }
    const availableItems = revalidatedItems.filter((i) => i.available && i.validatedQuantity > 0);
    const deliveryArea = payload.deliveryArea || authUser?.defaultArea || biz.area || "Oke-Fia";
    const totals = availableItems.length > 0 ? calculateOrderTotalsKobo({
      lineItems: availableItems.map((i) => ({
        unitPriceKobo: i.liveUnitPriceKobo,
        quantity: i.validatedQuantity
      })),
      fulfilmentMethod: payload.fulfilmentMethod,
      deliveryArea
    }) : null;
    return {
      intent,
      validForCheckout: !expired && availableItems.length > 0,
      expired,
      alreadyCompletedOrder: null,
      warnings,
      revalidatedItems,
      totals
    };
  });
}
function refreshExpiredPurchaseIntent(intentId, authUser) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const newExpires = new Date(Date.now() + INTENT_TTL_MS).toISOString();
  withTransaction((db) => {
    const row = db.prepare("SELECT id, user_id FROM purchase_intents WHERE id = ? LIMIT 1").get(intentId);
    if (!row) throw new NotFoundError("Saved purchase selection not found.");
    if (row.user_id && authUser && row.user_id !== authUser.id) {
      throw new ForbiddenError("This saved selection belongs to another account.");
    }
    db.prepare("UPDATE purchase_intents SET expires_at = ?, updated_at = ? WHERE id = ?").run(
      newExpires,
      nowIso,
      row.id
    );
  });
  return revalidatePurchaseIntent(intentId, authUser);
}

// src/server/routes/purchaseIntentRoutes.ts
var purchaseIntentRouter = Router9();
var intentLimiter = rateLimit({ keyPrefix: "intent", windowMs: 6e4, maxRequests: 60 });
purchaseIntentRouter.post("/", intentLimiter, (req, res, next) => {
  try {
    const input = createPurchaseIntentSchema.parse(req.body);
    const intent = createPurchaseIntent(
      {
        intentType: input.intentType,
        returnRoute: input.returnRoute,
        businessId: input.businessId,
        businessSlug: input.businessSlug,
        fulfilmentMethod: input.fulfilmentMethod,
        deliveryArea: input.deliveryArea,
        deliveryAddress: input.deliveryAddress,
        deliveryInstructions: input.deliveryInstructions,
        prescriptionReference: input.prescriptionReference,
        paymentProvider: input.paymentProvider,
        items: input.items?.map((i) => ({
          kind: i.kind,
          id: i.id,
          name: i.name,
          subtitle: i.subtitle,
          unitPriceKobo: i.unitPriceKobo,
          quantity: i.quantity,
          imageUrl: i.imageUrl
        })),
        enquiry: input.enquiry ? {
          pharmacyProductId: input.enquiry.pharmacyProductId,
          requestedQuery: input.enquiry.requestedQuery,
          quantityRequested: input.enquiry.quantityRequested,
          customerNote: input.enquiry.customerNote,
          fulfilmentPreference: input.enquiry.fulfilmentPreference
        } : void 0
      },
      req.authUser
    );
    res.status(201).json({ intent });
  } catch (err) {
    next(err);
  }
});
purchaseIntentRouter.get("/:id/revalidate", intentLimiter, (req, res, next) => {
  try {
    const result = revalidatePurchaseIntent(String(req.params.id), req.authUser);
    res.json(result);
  } catch (err) {
    next(err);
  }
});
purchaseIntentRouter.post("/:id/refresh", intentLimiter, (req, res, next) => {
  try {
    const result = refreshExpiredPurchaseIntent(String(req.params.id), req.authUser);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// src/server/routes/ussdRoutes.ts
import express2, { Router as Router10 } from "express";

// src/server/services/ussd/africasTalkingAdapter.ts
import crypto16 from "node:crypto";
function normalizeNigerianPhone(raw) {
  const digits = raw.replace(/[^\d]/g, "");
  if (!digits || digits.length < 10 || digits.length > 15) {
    throw new AppError(400, "VALIDATION_ERROR", "Invalid Nigerian phone number format.");
  }
  if (digits.startsWith("234") && digits.length === 13) {
    return `+${digits}`;
  }
  if (digits.startsWith("0") && digits.length === 11) {
    return `+234${digits.slice(1)}`;
  }
  if (digits.length === 10 && /^[789]/.test(digits)) {
    return `+234${digits}`;
  }
  return `+${digits}`;
}
function maskPhoneForLog(normalizedPhone) {
  if (normalizedPhone.length <= 6) return "***";
  return `${normalizedPhone.slice(0, 5)}***${normalizedPhone.slice(-4)}`;
}
function timingSafeMatch(expected, actual) {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  if (a.length !== b.length) return false;
  return crypto16.timingSafeEqual(a, b);
}
function verifyAfricasTalkingRequest(req, serviceCode) {
  const allowedServiceCode = process.env.USSD_SERVICE_CODE?.trim();
  if (allowedServiceCode && serviceCode.trim() !== allowedServiceCode) {
    throw new ForbiddenError("Unrecognized USSD service code.");
  }
  const configuredSecret = process.env.USSD_CALLBACK_SECRET?.trim();
  const configuredAtApiKey = process.env.AT_API_KEY?.trim();
  const headerSecret = req.headers["x-ussd-callback-secret"]?.trim() || req.headers["x-callback-secret"]?.trim() || (req.headers.authorization?.startsWith("Bearer ") ? req.headers.authorization.slice(7).trim() : "");
  const atApiKeyHeader = req.headers["apikey"]?.trim() || req.headers["x-at-apikey"]?.trim() || "";
  if (configuredSecret) {
    if (!headerSecret || !timingSafeMatch(configuredSecret, headerSecret)) {
      throw new UnauthorizedError("Invalid or missing USSD callback secret.");
    }
    return;
  }
  if (process.env.NODE_ENV === "production") {
    if (!configuredAtApiKey || !atApiKeyHeader || !timingSafeMatch(configuredAtApiKey, atApiKeyHeader)) {
      throw new UnauthorizedError("Production USSD callbacks require configured callback authentication.");
    }
  }
}
function parseAfricasTalkingCallback(body) {
  const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
  const serviceCode = typeof body.serviceCode === "string" ? body.serviceCode.trim() : "";
  const phoneNumberRaw = typeof body.phoneNumber === "string" ? body.phoneNumber.trim() : "";
  const networkCode = typeof body.networkCode === "string" ? body.networkCode.trim() : "";
  const rawText = typeof body.text === "string" ? body.text : "";
  if (!sessionId || sessionId.length < 2 || sessionId.length > 128) {
    throw new AppError(400, "VALIDATION_ERROR", "Missing or invalid USSD sessionId.");
  }
  if (!serviceCode || !serviceCode.startsWith("*") || !serviceCode.endsWith("#")) {
    throw new AppError(400, "VALIDATION_ERROR", "Missing or invalid USSD serviceCode.");
  }
  if (!phoneNumberRaw) {
    throw new AppError(400, "VALIDATION_ERROR", "Missing USSD phoneNumber.");
  }
  const phoneNumberNormalized = normalizeNigerianPhone(phoneNumberRaw);
  const tokens = rawText === "" ? [] : rawText.split("*").map((t) => t.trim());
  const inputSeq = tokens.length;
  const latestInput = tokens.length > 0 ? tokens[tokens.length - 1] : "";
  return {
    provider: "AFRICAS_TALKING",
    sessionId,
    serviceCode,
    phoneNumberRaw,
    phoneNumberNormalized,
    networkCode,
    rawText,
    tokens,
    inputSeq,
    latestInput
  };
}
function formatAfricasTalkingResponse(action, message) {
  const cleaned = message.trim().slice(0, 480);
  return `${action} ${cleaned}`;
}

// src/server/services/ussd/ussdSessionManager.ts
import crypto17 from "node:crypto";
var USSD_SESSION_TTL_MS = 5 * 60 * 1e3;
function parseSessionContext(rawJson) {
  try {
    const parsed = JSON.parse(rawJson);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}
function getCachedUssdCallbackResponse(db, provider, providerSessionId, inputSeq, rawText) {
  const row = db.prepare(
    `SELECT response_text FROM ussd_callback_events
       WHERE provider = ? AND provider_session_id = ? AND input_seq = ? AND raw_text = ?
       LIMIT 1`
  ).get(provider, providerSessionId, inputSeq, rawText);
  return row ? row.response_text : null;
}
function recordUssdCallbackResponse(db, provider, providerSessionId, inputSeq, rawText, responseText) {
  db.prepare(
    `INSERT OR IGNORE INTO ussd_callback_events (
      id, provider, provider_session_id, input_seq, raw_text, response_text, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    crypto17.randomUUID(),
    provider,
    providerSessionId,
    inputSeq,
    rawText,
    responseText,
    (/* @__PURE__ */ new Date()).toISOString()
  );
}
function getUssdSession(db, provider, providerSessionId) {
  return db.prepare("SELECT * FROM ussd_sessions WHERE provider = ? AND provider_session_id = ? LIMIT 1").get(provider, providerSessionId);
}
function createUssdSession(db, params) {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const expiresAtIso = new Date(now + USSD_SESSION_TTL_MS).toISOString();
  const id = crypto17.randomUUID();
  db.prepare(
    `INSERT INTO ussd_sessions (
      id, provider, provider_session_id, phone_number, service_code,
      menu_state, context_json, last_input_seq, order_id, created_at, updated_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`
  ).run(
    id,
    params.provider,
    params.providerSessionId,
    params.phoneNumber,
    params.serviceCode,
    params.menuState,
    JSON.stringify(params.context),
    params.lastInputSeq,
    nowIso,
    nowIso,
    expiresAtIso
  );
  return getUssdSession(db, params.provider, params.providerSessionId);
}
function updateUssdSession(db, sessionId, params) {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const expiresAtIso = new Date(now + USSD_SESSION_TTL_MS).toISOString();
  if (params.orderId !== void 0) {
    db.prepare(
      `UPDATE ussd_sessions
       SET menu_state = ?, context_json = ?, last_input_seq = ?, order_id = ?, updated_at = ?, expires_at = ?
       WHERE id = ?`
    ).run(
      params.menuState,
      JSON.stringify(params.context),
      params.lastInputSeq,
      params.orderId,
      nowIso,
      expiresAtIso,
      sessionId
    );
  } else {
    db.prepare(
      `UPDATE ussd_sessions
       SET menu_state = ?, context_json = ?, last_input_seq = ?, updated_at = ?, expires_at = ?
       WHERE id = ?`
    ).run(
      params.menuState,
      JSON.stringify(params.context),
      params.lastInputSeq,
      nowIso,
      expiresAtIso,
      sessionId
    );
  }
}
function findCustomerIdsByNormalizedPhone(db, normalizedPhone) {
  const rows = db.prepare("SELECT id, phone, phone_normalized FROM users WHERE role = 'CUSTOMER'").all();
  const matchedIds = [];
  for (const row of rows) {
    const candidate = row.phone_normalized || row.phone;
    if (!candidate) continue;
    try {
      if (normalizeNigerianPhone(candidate) === normalizedPhone) {
        matchedIds.push(row.id);
      }
    } catch {
    }
  }
  return matchedIds;
}
function findOrCreateUssdCustomer(db, normalizedPhone, preferredArea = "Oke-Fia") {
  const existingCustomerIds = findCustomerIdsByNormalizedPhone(db, normalizedPhone);
  if (existingCustomerIds.length > 0) {
    const existing = db.prepare("SELECT * FROM users WHERE id = ? LIMIT 1").get(existingCustomerIds[0]);
    if (!existing.phone_normalized) {
      db.prepare("UPDATE users SET phone_normalized = ?, updated_at = ? WHERE id = ?").run(
        normalizedPhone,
        (/* @__PURE__ */ new Date()).toISOString(),
        String(existing.id)
      );
    }
    return {
      id: String(existing.id),
      email: existing.email ? String(existing.email) : "",
      fullName: String(existing.full_name),
      phone: String(existing.phone || normalizedPhone),
      role: "CUSTOMER",
      organisationId: null,
      organisationName: null,
      defaultArea: String(existing.default_area || preferredArea),
      savedAddress: String(existing.saved_address || ""),
      notifySms: Number(existing.notify_sms ?? 1) === 1,
      notifyEmail: Number(existing.notify_email ?? 0) === 1
    };
  }
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const userId = crypto17.randomUUID();
  const displayName = `USSD Customer ${normalizedPhone.slice(-4)}`;
  db.prepare(
    `INSERT INTO users (
      id, email, password_hash, full_name, phone, phone_normalized, is_ussd_guest,
      role, default_area, saved_address, notify_sms, notify_email, is_suspended,
      created_at, updated_at
    ) VALUES (?, NULL, NULL, ?, ?, ?, 1, 'CUSTOMER', ?, '', 1, 0, 0, ?, ?)`
  ).run(userId, displayName, normalizedPhone, normalizedPhone, preferredArea, nowIso, nowIso);
  return {
    id: userId,
    email: "",
    fullName: displayName,
    phone: normalizedPhone,
    role: "CUSTOMER",
    organisationId: null,
    organisationName: null,
    defaultArea: preferredArea,
    savedAddress: "",
    notifySms: true,
    notifyEmail: false
  };
}

// src/server/services/ussd/ussdCommerceService.ts
var USSD_DELIVERY_AREAS = OSOGBO_AREAS.filter((a) => a !== "All Osogbo");
function formatNairaShort(kobo) {
  if (kobo === null || kobo === void 0) return "Quote";
  return `N${Math.round(kobo / 100).toLocaleString("en-NG")}`;
}
function mainMenuPrompt() {
  return {
    action: "CON",
    menuState: "MAIN_MENU",
    message: "Welcome to Nitosi Osogbo\n1. Order Food\n2. Pharmacy & Medicines\n3. Check an order"
  };
}
function bankSelectionPrompt(orderNumber, totalKobo) {
  const bankLines = NIGERIAN_USSD_BANKS.map((b, i) => `${i + 1}. ${b.label} (${b.dialHint})`).join("\n");
  return `Order ${orderNumber} saved (Total ${formatNairaShort(totalKobo)}).
Choose bank for USSD payment:
${bankLines}
0. Pay later (Main menu)`;
}
function areaSelectionPrompt() {
  const lines = USSD_DELIVERY_AREAS.map((area, idx) => `${idx + 1}. ${area}`).join("\n");
  return `Select Osogbo delivery area:
${lines}`;
}
function listCallerOrders(normalizedPhone) {
  const db = getDb();
  const customerIds = findCustomerIdsByNormalizedPhone(db, normalizedPhone);
  if (customerIds.length === 0) return [];
  const placeholders = customerIds.map(() => "?").join(",");
  const rows = db.prepare(
    `SELECT o.id, o.order_number, o.status, o.payment_status, o.total_kobo,
              o.fulfilment_method, o.delivery_area, o.delivery_address,
              b.name as business_name
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       WHERE o.customer_id IN (${placeholders})
       ORDER BY o.created_at DESC
       LIMIT 5`
  ).all(...customerIds);
  return rows.map((r) => ({
    id: String(r.id),
    orderNumber: String(r.order_number),
    businessName: String(r.business_name),
    status: String(r.status),
    paymentStatus: String(r.payment_status),
    totalKobo: Number(r.total_kobo),
    fulfilmentMethod: String(r.fulfilment_method),
    deliveryArea: String(r.delivery_area),
    deliveryAddress: String(r.delivery_address)
  }));
}
function buildFoodConfirmationMessage(ctx) {
  const item = ctx.selectedFood;
  const qty = ctx.quantity || 1;
  const fulfilment = ctx.fulfilmentMethod || "COLLECTION";
  const area = ctx.deliveryArea || "Oke-Fia";
  const totals = calculateOrderTotalsKobo({
    lineItems: [{ unitPriceKobo: item.priceKobo, quantity: qty }],
    fulfilmentMethod: fulfilment,
    deliveryArea: area
  });
  const placeLine = fulfilment === "COLLECTION" ? `Pickup at ${item.businessName}` : `Deliver to ${ctx.deliveryAddress}, ${area}`;
  return `${qty}x ${item.itemName}
${placeLine}
Subtotal: ${formatNairaShort(totals.subtotalKobo)}
Delivery: ${formatNairaShort(totals.deliveryFeeKobo)} | Fee: ${formatNairaShort(totals.serviceFeeKobo)}
Total: ${formatNairaShort(totals.totalKobo)}
1. Confirm order
2. Cancel`;
}
function buildPharmacyConfirmationMessage(ctx) {
  const item = ctx.selectedPharmacy;
  const qty = ctx.quantity || 1;
  const unitPrice = item.indicativePriceKobo || 0;
  const fulfilment = ctx.fulfilmentMethod || "COLLECTION";
  const area = ctx.deliveryArea || "Oke-Fia";
  const totals = calculateOrderTotalsKobo({
    lineItems: [{ unitPriceKobo: unitPrice, quantity: qty }],
    fulfilmentMethod: fulfilment,
    deliveryArea: area
  });
  const placeLine = fulfilment === "COLLECTION" ? `Pickup at ${item.businessName}` : `Deliver to ${ctx.deliveryAddress}, ${area}`;
  const rxLine = ctx.prescriptionReference ? `
Rx: ${ctx.prescriptionReference}` : "";
  return `${qty}x ${item.name} (${item.strengthOrPack})${rxLine}
${placeLine}
Subtotal: ${formatNairaShort(totals.subtotalKobo)}
Delivery: ${formatNairaShort(totals.deliveryFeeKobo)} | Fee: ${formatNairaShort(totals.serviceFeeKobo)}
Total: ${formatNairaShort(totals.totalKobo)}
1. Confirm order
2. Cancel`;
}
async function handleUssdCallback(reqData, options) {
  const cached = withTransaction(
    (db2) => getCachedUssdCallbackResponse(db2, reqData.provider, reqData.sessionId, reqData.inputSeq, reqData.rawText)
  );
  if (cached) {
    const action = cached.startsWith("CON ") ? "CON" : "END";
    return {
      action,
      message: cached.slice(4),
      formattedBody: cached,
      sessionId: reqData.sessionId,
      orderId: null
    };
  }
  const db = getDb();
  const existingSession = getUssdSession(db, reqData.provider, reqData.sessionId);
  const finalize = (action, message, nextState, nextContext, sessionDbId, orderId) => {
    const formattedBody = formatAfricasTalkingResponse(action, message);
    withTransaction((txDb) => {
      if (sessionDbId) {
        updateUssdSession(txDb, sessionDbId, {
          menuState: nextState,
          context: nextContext,
          lastInputSeq: reqData.inputSeq,
          orderId
        });
      }
      recordUssdCallbackResponse(
        txDb,
        reqData.provider,
        reqData.sessionId,
        reqData.inputSeq,
        reqData.rawText,
        formattedBody
      );
    });
    return {
      action,
      message,
      formattedBody,
      sessionId: reqData.sessionId,
      orderId: orderId ?? null
    };
  };
  if (!existingSession) {
    if (reqData.inputSeq > 1) {
      const msg = "Session could not be resumed. Please dial again to start a fresh Nitosi request.";
      const formattedBody = formatAfricasTalkingResponse("END", msg);
      withTransaction(
        (txDb) => recordUssdCallbackResponse(
          txDb,
          reqData.provider,
          reqData.sessionId,
          reqData.inputSeq,
          reqData.rawText,
          formattedBody
        )
      );
      return { action: "END", message: msg, formattedBody, sessionId: reqData.sessionId };
    }
    const created = withTransaction(
      (txDb) => createUssdSession(txDb, {
        provider: reqData.provider,
        providerSessionId: reqData.sessionId,
        phoneNumber: reqData.phoneNumberNormalized,
        serviceCode: reqData.serviceCode,
        menuState: "MAIN_MENU",
        context: {},
        lastInputSeq: 0
      })
    );
    if (reqData.inputSeq === 0) {
      const menu = mainMenuPrompt();
      return finalize("CON", menu.message, "MAIN_MENU", {}, created.id);
    }
    return processSessionStep(created, reqData, finalize, options);
  }
  if (new Date(existingSession.expires_at).getTime() <= Date.now()) {
    const msg = "Your USSD session has expired. Please dial again to continue.";
    return finalize("END", msg, "COMPLETED_END", parseSessionContext(existingSession.context_json), existingSession.id);
  }
  if (existingSession.menu_state === "COMPLETED_END") {
    const msg = "This Nitosi session has ended. Please dial again to start a new request.";
    return finalize("END", msg, "COMPLETED_END", parseSessionContext(existingSession.context_json), existingSession.id);
  }
  if (reqData.inputSeq < existingSession.last_input_seq) {
    const msg = "Outdated menu step received. Please dial again to continue cleanly.";
    return finalize("END", msg, "COMPLETED_END", parseSessionContext(existingSession.context_json), existingSession.id);
  }
  return processSessionStep(existingSession, reqData, finalize, options);
}
async function processSessionStep(session, reqData, finalize, options) {
  const db = getDb();
  const ctx = parseSessionContext(session.context_json);
  const input = reqData.latestInput;
  const maskedPhone = maskPhoneForLog(reqData.phoneNumberNormalized);
  try {
    switch (session.menu_state) {
      case "MAIN_MENU": {
        if (input === "1") {
          return finalize("CON", "Enter food or kitchen name (e.g. Jollof, Iyan, Suya):\n0. Main menu", "FOOD_SEARCH", {}, session.id);
        }
        if (input === "2") {
          const checkoutOn = isPharmacyCheckoutEnabled();
          const notice = checkoutOn ? "Enter medicine or pharmacy name (e.g. Paracetamol, Coartem):\n0. Main menu" : "Notice: Online medicine checkout is paused. Search to send a free shelf enquiry (0. Back):";
          return finalize("CON", notice, "PHARMACY_SEARCH", {}, session.id);
        }
        if (input === "3") {
          const orders = listCallerOrders(reqData.phoneNumberNormalized);
          if (orders.length === 0) {
            return finalize("END", "No recent Nitosi orders found for your phone number.", "COMPLETED_END", ctx, session.id);
          }
          const lines = orders.map((o, i) => `${i + 1}. ${o.orderNumber} (${o.status.replace(/_/g, " ")}) ${formatNairaShort(o.totalKobo)}`).join("\n");
          return finalize(
            "CON",
            `Your recent orders:
${lines}
Reply 1-${orders.length} for details, 0. Menu`,
            "CHECK_ORDER_LIST",
            { recentOrders: orders },
            session.id
          );
        }
        return finalize(
          "CON",
          "Invalid choice.\nWelcome to Nitosi Osogbo\n1. Order Food\n2. Pharmacy & Medicines\n3. Check an order",
          "MAIN_MENU",
          ctx,
          session.id
        );
      }
      case "FOOD_SEARCH": {
        if (input === "0") {
          const menu = mainMenuPrompt();
          return finalize("CON", menu.message, "MAIN_MENU", {}, session.id);
        }
        if (input.length < 2) {
          return finalize("CON", "Enter at least 2 letters for food or kitchen name (0. Menu):", "FOOD_SEARCH", ctx, session.id);
        }
        const results = universalSearch({
          query: input,
          category: "RESTAURANT",
          verifiedOnly: true,
          actorRole: "CUSTOMER"
        });
        const matches = results.menuItems.filter((m) => m.isAvailable).slice(0, 5).map((m) => ({
          itemId: m.id,
          businessId: m.businessId,
          businessName: m.businessName,
          itemName: m.name,
          priceKobo: m.priceKobo,
          isAvailable: m.isAvailable
        }));
        if (matches.length === 0) {
          return finalize(
            "CON",
            `No available food matches for "${input}".
Try another search (e.g. Jollof, Iyan, Suya) or 0. Menu:`,
            "FOOD_SEARCH",
            ctx,
            session.id
          );
        }
        const lines = matches.map((m, idx) => `${idx + 1}. ${m.itemName} - ${m.businessName} (${formatNairaShort(m.priceKobo)})`).join("\n");
        return finalize(
          "CON",
          `Select dish:
${lines}
0. Search again`,
          "FOOD_RESULTS",
          { searchQuery: input, foodMatches: matches },
          session.id
        );
      }
      case "FOOD_RESULTS": {
        if (input === "0") {
          return finalize("CON", "Enter food or kitchen name (0. Menu):", "FOOD_SEARCH", {}, session.id);
        }
        const idx = Number.parseInt(input, 10) - 1;
        const matches = ctx.foodMatches || [];
        if (!Number.isInteger(idx) || idx < 0 || idx >= matches.length) {
          return finalize(
            "CON",
            `Invalid choice. Pick 1-${matches.length} or 0 to search again:`,
            "FOOD_RESULTS",
            ctx,
            session.id
          );
        }
        const selected = matches[idx];
        return finalize(
          "CON",
          `${selected.itemName} (${formatNairaShort(selected.priceKobo)})
Enter quantity (1-20):`,
          "FOOD_QTY",
          { ...ctx, selectedFood: selected },
          session.id
        );
      }
      case "FOOD_QTY": {
        const qty = Number.parseInt(input, 10);
        if (!/^\d+$/.test(input) || qty < 1 || qty > 20) {
          return finalize("CON", "Please enter a valid quantity between 1 and 20:", "FOOD_QTY", ctx, session.id);
        }
        return finalize(
          "CON",
          `${qty}x ${ctx.selectedFood?.itemName}
1. Deliver in Osogbo
2. Self-pickup at store
0. Cancel`,
          "FOOD_FULFILMENT",
          { ...ctx, quantity: qty },
          session.id
        );
      }
      case "FOOD_FULFILMENT": {
        if (input === "0") {
          const menu = mainMenuPrompt();
          return finalize("CON", menu.message, "MAIN_MENU", {}, session.id);
        }
        if (input === "2") {
          const nextCtx = {
            ...ctx,
            fulfilmentMethod: "COLLECTION",
            deliveryArea: "Oke-Fia",
            deliveryAddress: "In-store pickup"
          };
          return finalize("CON", buildFoodConfirmationMessage(nextCtx), "FOOD_CONFIRM", nextCtx, session.id);
        }
        if (input !== "1") {
          return finalize("CON", "Reply 1 for Delivery, 2 for Self-pickup, or 0 for Menu:", "FOOD_FULFILMENT", ctx, session.id);
        }
        const existingIds = findCustomerIdsByNormalizedPhone(db, reqData.phoneNumberNormalized);
        if (existingIds.length > 0) {
          const userRow = db.prepare("SELECT saved_address, default_area FROM users WHERE id = ? LIMIT 1").get(existingIds[0]);
          if (userRow?.saved_address && userRow.saved_address.trim().length >= 4) {
            const area = userRow.default_area || "Oke-Fia";
            const addr = userRow.saved_address.trim();
            return finalize(
              "CON",
              `Use saved address?
${addr}, ${area}
1. Yes, use saved
2. Enter new address`,
              "FOOD_SAVED_ADDR",
              { ...ctx, fulfilmentMethod: "DELIVERY", deliveryArea: area, deliveryAddress: addr },
              session.id
            );
          }
        }
        return finalize(
          "CON",
          areaSelectionPrompt(),
          "FOOD_AREA",
          { ...ctx, fulfilmentMethod: "DELIVERY" },
          session.id
        );
      }
      case "FOOD_SAVED_ADDR": {
        if (input === "1") {
          return finalize("CON", buildFoodConfirmationMessage(ctx), "FOOD_CONFIRM", ctx, session.id);
        }
        if (input === "2") {
          return finalize("CON", areaSelectionPrompt(), "FOOD_AREA", ctx, session.id);
        }
        return finalize("CON", "Reply 1 to use saved address or 2 to enter a new address:", "FOOD_SAVED_ADDR", ctx, session.id);
      }
      case "FOOD_AREA": {
        const idx = Number.parseInt(input, 10) - 1;
        if (!Number.isInteger(idx) || idx < 0 || idx >= USSD_DELIVERY_AREAS.length) {
          return finalize(
            "CON",
            `Invalid area choice.
${areaSelectionPrompt()}`,
            "FOOD_AREA",
            ctx,
            session.id
          );
        }
        const area = USSD_DELIVERY_AREAS[idx];
        return finalize(
          "CON",
          `Area: ${area}
Enter street & landmark in Osogbo:`,
          "FOOD_STREET",
          { ...ctx, deliveryArea: area },
          session.id
        );
      }
      case "FOOD_STREET": {
        if (input.length < 4) {
          return finalize("CON", "Enter a clear street & landmark (min 4 characters):", "FOOD_STREET", ctx, session.id);
        }
        const nextCtx = { ...ctx, deliveryAddress: input };
        return finalize("CON", buildFoodConfirmationMessage(nextCtx), "FOOD_CONFIRM", nextCtx, session.id);
      }
      case "FOOD_CONFIRM": {
        if (input === "2" || input === "0") {
          return finalize("END", "Order cancelled. Dial again anytime to use Nitosi Osogbo.", "COMPLETED_END", ctx, session.id);
        }
        if (input !== "1") {
          return finalize("CON", `Invalid choice.
${buildFoodConfirmationMessage(ctx)}`, "FOOD_CONFIRM", ctx, session.id);
        }
        const selected = ctx.selectedFood;
        if (!selected) {
          return finalize("END", "Session item missing. Please dial again.", "COMPLETED_END", ctx, session.id);
        }
        try {
          const customer = withTransaction(
            (txDb) => findOrCreateUssdCustomer(txDb, reqData.phoneNumberNormalized, ctx.deliveryArea || "Oke-Fia")
          );
          const order = createOrder(customer, {
            businessId: selected.businessId,
            fulfilmentMethod: ctx.fulfilmentMethod || "COLLECTION",
            deliveryArea: ctx.deliveryArea || "Oke-Fia",
            deliveryAddress: ctx.deliveryAddress || "In-store pickup",
            deliveryInstructions: "Ordered via Nitosi USSD",
            customerPhone: reqData.phoneNumberNormalized,
            idempotencyKey: `ussd:${reqData.sessionId}`,
            orderChannel: "USSD",
            ussdSessionId: session.id,
            paymentProvider: "FLUTTERWAVE",
            items: [{ menuItemId: selected.itemId, quantity: ctx.quantity || 1 }]
          });
          const nextCtx = {
            ...ctx,
            pendingOrderId: order.id,
            pendingOrderNumber: order.orderNumber,
            pendingOrderTotalKobo: order.totalKobo
          };
          return finalize(
            "CON",
            bankSelectionPrompt(order.orderNumber, order.totalKobo),
            "PAYMENT_BANK_SELECT",
            nextCtx,
            session.id,
            order.id
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Unable to place order.";
          return finalize("END", `Sorry (${maskedPhone}), ${msg}`, "COMPLETED_END", ctx, session.id);
        }
      }
      case "PHARMACY_SEARCH": {
        if (input === "0") {
          const menu = mainMenuPrompt();
          return finalize("CON", menu.message, "MAIN_MENU", {}, session.id);
        }
        if (input.length < 2) {
          return finalize("CON", "Enter at least 2 letters for medicine or pharmacy name (0. Menu):", "PHARMACY_SEARCH", ctx, session.id);
        }
        const results = universalSearch({
          query: input,
          category: "PHARMACY",
          verifiedOnly: true,
          actorRole: "CUSTOMER"
        });
        const matches = results.pharmacyProducts.slice(0, 5).map((p) => ({
          productId: p.id,
          businessId: p.businessId,
          businessName: p.businessName,
          name: p.name,
          strengthOrPack: p.strengthOrPack,
          indicativePriceKobo: p.indicativePriceKobo,
          stockQuantity: p.stockQuantity,
          regulatoryClassification: p.regulatoryClassification,
          listingStatus: p.listingStatus,
          availabilityConfidence: p.availabilityConfidence
        }));
        if (matches.length === 0) {
          return finalize(
            "CON",
            `No pharmacy product found for "${input}".
Enter another medicine name or 0. Menu:`,
            "PHARMACY_SEARCH",
            ctx,
            session.id
          );
        }
        const lines = matches.map((p, idx) => {
          const tag = p.regulatoryClassification === "PROHIBITED_CONTROLLED" ? "Controlled" : p.regulatoryClassification === "REQUIRES_PRESCRIPTION" ? `Rx ${formatNairaShort(p.indicativePriceKobo)}` : p.availabilityConfidence === "UNAVAILABLE" || p.stockQuantity < 1 ? "Enquiry" : formatNairaShort(p.indicativePriceKobo);
          return `${idx + 1}. ${p.name} - ${p.businessName} (${tag})`;
        }).join("\n");
        return finalize(
          "CON",
          `Select medicine:
${lines}
0. Search again`,
          "PHARMACY_RESULTS",
          { searchQuery: input, pharmacyMatches: matches },
          session.id
        );
      }
      case "PHARMACY_RESULTS": {
        if (input === "0") {
          return finalize("CON", "Enter medicine or pharmacy name (0. Menu):", "PHARMACY_SEARCH", {}, session.id);
        }
        const idx = Number.parseInt(input, 10) - 1;
        const matches = ctx.pharmacyMatches || [];
        if (!Number.isInteger(idx) || idx < 0 || idx >= matches.length) {
          return finalize(
            "CON",
            `Invalid choice. Pick 1-${matches.length} or 0 to search again:`,
            "PHARMACY_RESULTS",
            ctx,
            session.id
          );
        }
        const p = matches[idx];
        const liveRow = db.prepare("SELECT regulatory_classification, listing_status, availability_confidence, stock_quantity, indicative_price_kobo FROM pharmacy_products WHERE id = ? LIMIT 1").get(p.productId);
        const liveReg = liveRow?.regulatory_classification || p.regulatoryClassification;
        const liveListing = liveRow?.listing_status || p.listingStatus;
        const liveConf = liveRow?.availability_confidence || p.availabilityConfidence;
        const liveStock = liveRow?.stock_quantity ?? p.stockQuantity;
        const livePrice = liveRow ? liveRow.indicative_price_kobo : p.indicativePriceKobo;
        if (liveReg === "PROHIBITED_CONTROLLED") {
          return finalize(
            "CON",
            `Blocked: ${p.name} is a controlled medicine and cannot be ordered via Nitosi.
1. Search another item
0. Main menu`,
            "PHARMACY_SEARCH",
            {},
            session.id
          );
        }
        const updatedProduct = {
          ...p,
          regulatoryClassification: liveReg,
          listingStatus: liveListing,
          availabilityConfidence: liveConf,
          stockQuantity: liveStock,
          indicativePriceKobo: livePrice
        };
        const checkoutEnabled = isPharmacyCheckoutEnabled();
        if (!checkoutEnabled || liveReg === "NOT_APPROVED" || liveListing !== "ACTIVE" || liveConf === "UNAVAILABLE" || liveStock < 1 || livePrice === null || livePrice <= 0) {
          return finalize(
            "CON",
            `${p.name} at ${p.businessName} requires a free pharmacist availability enquiry.
1. Send free enquiry
0. Main menu`,
            "PHARMACY_ENQUIRY_CONFIRM",
            { ...ctx, selectedPharmacy: updatedProduct, quantity: 1 },
            session.id
          );
        }
        if (liveReg === "REQUIRES_PRESCRIPTION") {
          return finalize(
            "CON",
            `${p.name} requires a doctor's prescription ref (min 4 chars).
Enter Rx ref, or 1 for free pharmacist enquiry:`,
            "PHARMACY_RX_REF",
            { ...ctx, selectedPharmacy: updatedProduct },
            session.id
          );
        }
        return finalize(
          "CON",
          `${p.name} (${formatNairaShort(livePrice)} each, ${liveStock} in stock)
Enter quantity (1-20):`,
          "PHARMACY_QTY",
          { ...ctx, selectedPharmacy: updatedProduct },
          session.id
        );
      }
      case "PHARMACY_ENQUIRY_CONFIRM": {
        if (input === "0") {
          const menu = mainMenuPrompt();
          return finalize("CON", menu.message, "MAIN_MENU", {}, session.id);
        }
        if (input !== "1" || !ctx.selectedPharmacy) {
          return finalize("CON", "Reply 1 to send free enquiry or 0 for Main menu:", "PHARMACY_ENQUIRY_CONFIRM", ctx, session.id);
        }
        const customer = withTransaction(
          (txDb) => findOrCreateUssdCustomer(txDb, reqData.phoneNumberNormalized)
        );
        const enq = createAvailabilityEnquiry(customer, {
          businessId: ctx.selectedPharmacy.businessId,
          pharmacyProductId: ctx.selectedPharmacy.productId,
          requestedQuery: `${ctx.selectedPharmacy.name} (${ctx.selectedPharmacy.strengthOrPack})`,
          quantityRequested: ctx.quantity || 1,
          customerNote: "Submitted via Nitosi USSD",
          fulfilmentPreference: "COLLECTION"
        });
        return finalize(
          "END",
          `Enquiry ${enq.referenceCode} sent to ${ctx.selectedPharmacy.businessName}. No payment taken. Pharmacist will respond via SMS.`,
          "COMPLETED_END",
          ctx,
          session.id
        );
      }
      case "PHARMACY_RX_REF": {
        if (input === "0") {
          const menu = mainMenuPrompt();
          return finalize("CON", menu.message, "MAIN_MENU", {}, session.id);
        }
        if (input === "1" && ctx.selectedPharmacy) {
          const customer = withTransaction(
            (txDb) => findOrCreateUssdCustomer(txDb, reqData.phoneNumberNormalized)
          );
          const enq = createAvailabilityEnquiry(customer, {
            businessId: ctx.selectedPharmacy.businessId,
            pharmacyProductId: ctx.selectedPharmacy.productId,
            requestedQuery: `${ctx.selectedPharmacy.name} (Rx enquiry)`,
            quantityRequested: 1,
            customerNote: "Rx enquiry via Nitosi USSD",
            fulfilmentPreference: "COLLECTION"
          });
          return finalize(
            "END",
            `Pharmacist enquiry ${enq.referenceCode} sent to ${ctx.selectedPharmacy.businessName}.`,
            "COMPLETED_END",
            ctx,
            session.id
          );
        }
        if (input.length < 4) {
          return finalize(
            "CON",
            "Rx reference too short (min 4 chars).\nEnter clinician Rx ref, or 1 to send free enquiry:",
            "PHARMACY_RX_REF",
            ctx,
            session.id
          );
        }
        return finalize(
          "CON",
          `Rx ${input} noted for pharmacist check.
Enter quantity (1-20):`,
          "PHARMACY_QTY",
          { ...ctx, prescriptionReference: input },
          session.id
        );
      }
      case "PHARMACY_QTY": {
        const qty = Number.parseInt(input, 10);
        if (!/^\d+$/.test(input) || qty < 1 || qty > 20) {
          return finalize("CON", "Please enter a valid quantity between 1 and 20:", "PHARMACY_QTY", ctx, session.id);
        }
        return finalize(
          "CON",
          `${qty}x ${ctx.selectedPharmacy?.name}
1. Deliver in Osogbo
2. Self-pickup at pharmacy
0. Cancel`,
          "PHARMACY_FULFILMENT",
          { ...ctx, quantity: qty },
          session.id
        );
      }
      case "PHARMACY_FULFILMENT": {
        if (input === "0") {
          const menu = mainMenuPrompt();
          return finalize("CON", menu.message, "MAIN_MENU", {}, session.id);
        }
        if (input === "2") {
          const nextCtx = {
            ...ctx,
            fulfilmentMethod: "COLLECTION",
            deliveryArea: "Oke-Fia",
            deliveryAddress: "Pharmacy counter pickup"
          };
          return finalize("CON", buildPharmacyConfirmationMessage(nextCtx), "PHARMACY_CONFIRM", nextCtx, session.id);
        }
        if (input !== "1") {
          return finalize("CON", "Reply 1 for Delivery, 2 for Pickup, or 0 for Menu:", "PHARMACY_FULFILMENT", ctx, session.id);
        }
        const existingIds = findCustomerIdsByNormalizedPhone(db, reqData.phoneNumberNormalized);
        if (existingIds.length > 0) {
          const userRow = db.prepare("SELECT saved_address, default_area FROM users WHERE id = ? LIMIT 1").get(existingIds[0]);
          if (userRow?.saved_address && userRow.saved_address.trim().length >= 4) {
            const area = userRow.default_area || "Oke-Fia";
            const addr = userRow.saved_address.trim();
            return finalize(
              "CON",
              `Use saved address?
${addr}, ${area}
1. Yes, use saved
2. Enter new address`,
              "PHARMACY_SAVED_ADDR",
              { ...ctx, fulfilmentMethod: "DELIVERY", deliveryArea: area, deliveryAddress: addr },
              session.id
            );
          }
        }
        return finalize(
          "CON",
          areaSelectionPrompt(),
          "PHARMACY_AREA",
          { ...ctx, fulfilmentMethod: "DELIVERY" },
          session.id
        );
      }
      case "PHARMACY_SAVED_ADDR": {
        if (input === "1") {
          return finalize("CON", buildPharmacyConfirmationMessage(ctx), "PHARMACY_CONFIRM", ctx, session.id);
        }
        if (input === "2") {
          return finalize("CON", areaSelectionPrompt(), "PHARMACY_AREA", ctx, session.id);
        }
        return finalize("CON", "Reply 1 for saved address or 2 for new address:", "PHARMACY_SAVED_ADDR", ctx, session.id);
      }
      case "PHARMACY_AREA": {
        const idx = Number.parseInt(input, 10) - 1;
        if (!Number.isInteger(idx) || idx < 0 || idx >= USSD_DELIVERY_AREAS.length) {
          return finalize("CON", `Invalid area.
${areaSelectionPrompt()}`, "PHARMACY_AREA", ctx, session.id);
        }
        const area = USSD_DELIVERY_AREAS[idx];
        return finalize(
          "CON",
          `Area: ${area}
Enter street & landmark in Osogbo:`,
          "PHARMACY_STREET",
          { ...ctx, deliveryArea: area },
          session.id
        );
      }
      case "PHARMACY_STREET": {
        if (input.length < 4) {
          return finalize("CON", "Enter a clear street & landmark (min 4 characters):", "PHARMACY_STREET", ctx, session.id);
        }
        const nextCtx = { ...ctx, deliveryAddress: input };
        return finalize("CON", buildPharmacyConfirmationMessage(nextCtx), "PHARMACY_CONFIRM", nextCtx, session.id);
      }
      case "PHARMACY_CONFIRM": {
        if (input === "2" || input === "0") {
          return finalize("END", "Pharmacy order cancelled. Dial again anytime.", "COMPLETED_END", ctx, session.id);
        }
        if (input !== "1") {
          return finalize("CON", `Invalid choice.
${buildPharmacyConfirmationMessage(ctx)}`, "PHARMACY_CONFIRM", ctx, session.id);
        }
        const selected = ctx.selectedPharmacy;
        if (!selected) {
          return finalize("END", "Session product missing. Please dial again.", "COMPLETED_END", ctx, session.id);
        }
        try {
          const customer = withTransaction(
            (txDb) => findOrCreateUssdCustomer(txDb, reqData.phoneNumberNormalized, ctx.deliveryArea || "Oke-Fia")
          );
          const order = createOrder(customer, {
            businessId: selected.businessId,
            fulfilmentMethod: ctx.fulfilmentMethod || "COLLECTION",
            deliveryArea: ctx.deliveryArea || "Oke-Fia",
            deliveryAddress: ctx.deliveryAddress || "Pharmacy counter pickup",
            deliveryInstructions: "Ordered via Nitosi USSD",
            prescriptionReference: ctx.prescriptionReference,
            customerPhone: reqData.phoneNumberNormalized,
            idempotencyKey: `ussd:${reqData.sessionId}`,
            orderChannel: "USSD",
            ussdSessionId: session.id,
            paymentProvider: "FLUTTERWAVE",
            items: [{ pharmacyProductId: selected.productId, quantity: ctx.quantity || 1 }]
          });
          const nextCtx = {
            ...ctx,
            pendingOrderId: order.id,
            pendingOrderNumber: order.orderNumber,
            pendingOrderTotalKobo: order.totalKobo
          };
          return finalize(
            "CON",
            bankSelectionPrompt(order.orderNumber, order.totalKobo),
            "PAYMENT_BANK_SELECT",
            nextCtx,
            session.id,
            order.id
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Unable to place pharmacy order.";
          return finalize("END", `Order could not be placed: ${msg}`, "COMPLETED_END", ctx, session.id);
        }
      }
      case "PAYMENT_BANK_SELECT": {
        if (input === "0") {
          const menu = mainMenuPrompt();
          return finalize("CON", menu.message, "MAIN_MENU", {}, session.id);
        }
        const idx = Number.parseInt(input, 10) - 1;
        if (!Number.isInteger(idx) || idx < 0 || idx >= NIGERIAN_USSD_BANKS.length || !ctx.pendingOrderId) {
          return finalize(
            "CON",
            `Invalid bank choice.
${bankSelectionPrompt(ctx.pendingOrderNumber || "", ctx.pendingOrderTotalKobo || 0)}`,
            "PAYMENT_BANK_SELECT",
            ctx,
            session.id
          );
        }
        const bank = NIGERIAN_USSD_BANKS[idx];
        const orderRow = db.prepare("SELECT customer_id FROM orders WHERE id = ? LIMIT 1").get(ctx.pendingOrderId);
        if (!orderRow) {
          return finalize("END", "Order not found. Please dial again.", "COMPLETED_END", ctx, session.id);
        }
        const userRow = db.prepare("SELECT email, full_name FROM users WHERE id = ? LIMIT 1").get(orderRow.customer_id);
        const isLiveGateway = Boolean(process.env.FLW_SECRET_KEY?.trim());
        const hasEmail = Boolean(userRow?.email && userRow.email.includes("@"));
        if (isLiveGateway && !hasEmail) {
          return finalize(
            "CON",
            `Enter your email address for ${bank.label} USSD receipt (0. Menu):`,
            "PAYMENT_EMAIL",
            { ...ctx, pendingBankCode: bank.code },
            session.id
          );
        }
        const charge = await initializeUssdBankCharge({
          orderId: ctx.pendingOrderId,
          customerId: orderRow.customer_id,
          bankCode: bank.code,
          customerPhone: reqData.phoneNumberNormalized,
          customerEmail: userRow?.email,
          customerName: userRow?.full_name,
          fetchFn: options?.fetchFn
        });
        if (charge.failed) {
          return finalize(
            "END",
            `Order ${charge.orderNumber} saved (pending payment). Bank prompt failed: ${charge.bankInstruction}`,
            "COMPLETED_END",
            ctx,
            session.id
          );
        }
        return finalize(
          "END",
          `Order ${charge.orderNumber} (${formatNairaShort(charge.amountKobo)})
${charge.bankInstruction}
Ref: ${charge.reference}`,
          "COMPLETED_END",
          ctx,
          session.id
        );
      }
      case "PAYMENT_EMAIL": {
        if (input === "0") {
          const menu = mainMenuPrompt();
          return finalize("CON", menu.message, "MAIN_MENU", {}, session.id);
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input)) {
          return finalize("CON", "Invalid email format. Enter a valid email address (or 0 for Menu):", "PAYMENT_EMAIL", ctx, session.id);
        }
        if (!ctx.pendingOrderId || !ctx.pendingBankCode) {
          return finalize("END", "Session payment data missing. Please dial again.", "COMPLETED_END", ctx, session.id);
        }
        const orderRow = db.prepare("SELECT customer_id FROM orders WHERE id = ? LIMIT 1").get(ctx.pendingOrderId);
        if (!orderRow) {
          return finalize("END", "Order not found.", "COMPLETED_END", ctx, session.id);
        }
        const userRow = db.prepare("SELECT full_name FROM users WHERE id = ? LIMIT 1").get(orderRow.customer_id);
        const charge = await initializeUssdBankCharge({
          orderId: ctx.pendingOrderId,
          customerId: orderRow.customer_id,
          bankCode: ctx.pendingBankCode,
          customerPhone: reqData.phoneNumberNormalized,
          customerEmail: input,
          customerName: userRow?.full_name,
          fetchFn: options?.fetchFn
        });
        if (charge.failed) {
          return finalize(
            "END",
            `Order ${charge.orderNumber} saved (pending payment). ${charge.bankInstruction}`,
            "COMPLETED_END",
            ctx,
            session.id
          );
        }
        return finalize(
          "END",
          `Order ${charge.orderNumber} (${formatNairaShort(charge.amountKobo)})
${charge.bankInstruction}
Ref: ${charge.reference}`,
          "COMPLETED_END",
          ctx,
          session.id
        );
      }
      case "CHECK_ORDER_LIST": {
        if (input === "0") {
          const menu = mainMenuPrompt();
          return finalize("CON", menu.message, "MAIN_MENU", {}, session.id);
        }
        const orders = ctx.recentOrders || [];
        const idx = Number.parseInt(input, 10) - 1;
        if (!Number.isInteger(idx) || idx < 0 || idx >= orders.length) {
          return finalize(
            "CON",
            `Invalid selection. Reply 1-${orders.length} or 0 for Main menu:`,
            "CHECK_ORDER_LIST",
            ctx,
            session.id
          );
        }
        const ord = orders[idx];
        const canPay = ord.paymentStatus !== "PAID" && ord.paymentStatus !== "REFUNDED" && ord.status !== "CANCELLED" && ord.status !== "REJECTED" && ord.status !== "DELIVERED";
        const summary = `${ord.orderNumber} - ${ord.businessName}
Status: ${ord.status.replace(/_/g, " ")}
Payment: ${ord.paymentStatus}
Total: ${formatNairaShort(ord.totalKobo)}`;
        if (canPay) {
          return finalize(
            "CON",
            `${summary}
1. Pay now via Bank USSD
0. Main menu`,
            "CHECK_ORDER_DETAIL",
            {
              ...ctx,
              selectedOrder: ord,
              pendingOrderId: ord.id,
              pendingOrderNumber: ord.orderNumber,
              pendingOrderTotalKobo: ord.totalKobo
            },
            session.id
          );
        }
        return finalize("END", summary, "COMPLETED_END", ctx, session.id);
      }
      case "CHECK_ORDER_DETAIL": {
        if (input === "0") {
          const menu = mainMenuPrompt();
          return finalize("CON", menu.message, "MAIN_MENU", {}, session.id);
        }
        if (input === "1" && ctx.pendingOrderId) {
          return finalize(
            "CON",
            bankSelectionPrompt(ctx.pendingOrderNumber || "", ctx.pendingOrderTotalKobo || 0),
            "PAYMENT_BANK_SELECT",
            ctx,
            session.id,
            ctx.pendingOrderId
          );
        }
        return finalize("CON", "Reply 1 to pay via Bank USSD or 0 for Main menu:", "CHECK_ORDER_DETAIL", ctx, session.id);
      }
      default: {
        return finalize(
          "END",
          "Session reset due to unrecognized menu state. Please dial again to continue.",
          "COMPLETED_END",
          ctx,
          session.id
        );
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unexpected error.";
    return finalize("END", `Nitosi error (${maskedPhone}): ${msg}`, "COMPLETED_END", ctx, session.id);
  }
}

// src/server/routes/ussdRoutes.ts
var ussdRouter = Router10();
var ussdLimiter = rateLimit({ keyPrefix: "ussd", windowMs: 6e4, maxRequests: 120 });
ussdRouter.use(express2.urlencoded({ extended: false, limit: "64kb" }));
ussdRouter.post("/callback", ussdLimiter, async (req, res) => {
  try {
    const body = req.body || {};
    const rawServiceCode = typeof body.serviceCode === "string" ? body.serviceCode.trim() : "";
    verifyAfricasTalkingRequest(req, rawServiceCode);
    const parsed = parseAfricasTalkingCallback(body);
    const result = await handleUssdCallback(parsed);
    res.status(200).type("text/plain; charset=utf-8").send(result.formattedBody);
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      res.status(401).type("text/plain; charset=utf-8").send(formatAfricasTalkingResponse("END", err.message));
      return;
    }
    if (err instanceof ForbiddenError) {
      res.status(403).type("text/plain; charset=utf-8").send(formatAfricasTalkingResponse("END", err.message));
      return;
    }
    const msg = err instanceof Error ? err.message : "Invalid USSD request.";
    res.status(400).type("text/plain; charset=utf-8").send(formatAfricasTalkingResponse("END", msg));
  }
});
if (process.env.NODE_ENV !== "production") {
  ussdRouter.post("/sandbox-simulate", ussdLimiter, async (req, res, next) => {
    try {
      const parsed = parseAfricasTalkingCallback(req.body || {});
      const result = await handleUssdCallback(parsed);
      res.json({
        action: result.action,
        message: result.message,
        formattedBody: result.formattedBody,
        sessionId: result.sessionId,
        orderId: result.orderId || null
      });
    } catch (err) {
      next(err);
    }
  });
}

// src/server/app.ts
function createApiApp() {
  const app = express3();
  app.set("trust proxy", 1);
  app.use(
    express3.json({
      limit: "1mb",
      verify: (req, _res, buf) => {
        req.rawBody = buf.toString("utf8");
      }
    })
  );
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    next();
  });
  app.use(attachOptionalAuth);
  app.use("/", seoRouter);
  app.use("/api/auth", authRouter);
  app.use("/api", publicRouter);
  app.use("/api/enquiries", enquiryRouter);
  app.use("/api/orders", orderRouter);
  app.use("/api/payments", paymentRouter);
  app.use("/api/merchant", merchantRouter);
  app.use("/api/admin", adminRouter);
  app.use("/api/purchase-intents", purchaseIntentRouter);
  app.use("/api/ussd", ussdRouter);
  app.get("/api/verification-photos/:id", requireAuth, (req, res, next) => {
    try {
      const file = getAuthorizedVerificationPhoto(req.authUser, String(req.params.id));
      res.setHeader("Content-Type", file.mimeType);
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("Content-Disposition", `inline; filename="${file.filename.replace(/"/g, "")}"`);
      res.send(file.buffer);
    } catch (err) {
      next(err);
    }
  });
  app.get("/manifest.webmanifest", (_req, res) => {
    res.sendFile(path4.resolve(process.cwd(), "public/manifest.webmanifest"));
  });
  app.use(errorHandler);
  return app;
}

// src/server/vercelHandler.ts
var appPromise = null;
async function getInitializedApp() {
  if (!appPromise) {
    appPromise = Promise.resolve().then(() => {
      const db = getDb();
      runMigrations(db);
      seedInitialData(db);
      return createApiApp();
    }).catch((err) => {
      appPromise = null;
      throw err;
    });
  }
  return appPromise;
}
async function handler(req, res) {
  try {
    const app = await getInitializedApp();
    return app(req, res);
  } catch (err) {
    console.error("[Nitosi Vercel Handler] Initialization error:", err);
    if (!res.headersSent) {
      res.status(500).json({
        error: "INTERNAL_SERVER_ERROR",
        message: "Service temporarily unavailable. Please try again."
      });
    }
  }
}
export {
  handler as default
};
