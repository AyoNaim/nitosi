import type { DatabaseSync } from 'node:sqlite';

interface Migration {
  id: string;
  disableForeignKeys?: boolean;
  sql: string;
}

const MIGRATIONS: Migration[] = [
  {
    id: '001_initial_schema',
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
    `,
  },
  {
    id: '002_fts5_search',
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
    `,
  },
  {
    id: '003_pharmaceutical_ordering',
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
      SET description = REPLACE(description, 'Nitosi', 'Nítòsí')
      WHERE description LIKE '%Nitosi%';

      UPDATE system_configurations
      SET value = 'true',
          description = 'Regulatory gate (PCN Electronic Pharmacy Regulations 2026): sandbox demo enabled when true; must stay disabled in live production until PCN aggregator registration is confirmed.'
      WHERE key = 'pharmacy_online_checkout_enabled';
    `,
  },
  {
    id: '004_v2_auth_intents_and_real_imagery',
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
    `,
  },
  {
    id: '005_ussd_discovery_and_stock_images',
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
    `,
  },
  {
    id: '006_exclusivity_verification_discovery',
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
    `,
  },
];

export function runMigrations(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = db.prepare('SELECT id FROM schema_migrations').all() as { id: string }[];
  const applied = new Set(appliedRows.map((r) => r.id));

  for (const migration of MIGRATIONS) {
    if (!applied.has(migration.id)) {
      if (migration.disableForeignKeys) {
        db.exec('PRAGMA foreign_keys = OFF;');
      }
      db.exec('BEGIN IMMEDIATE;');
      try {
        db.exec(migration.sql);
        db.prepare('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)').run(
          migration.id,
          new Date().toISOString(),
        );
        db.exec('COMMIT;');
      } catch (err) {
        db.exec('ROLLBACK;');
        throw err;
      } finally {
        if (migration.disableForeignKeys) {
          db.exec('PRAGMA foreign_keys = ON;');
        }
      }
    }
  }
}
