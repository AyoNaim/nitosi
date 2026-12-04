import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { hashPassword } from '../middleware/auth';

export function rebuildSearchIndex(db: DatabaseSync): void {
  db.exec('DELETE FROM search_index;');

  const insert = db.prepare(
    'INSERT INTO search_index (entity_id, entity_type, business_id, title, subtitle, area) VALUES (?, ?, ?, ?, ?, ?)',
  );

  const businesses = db
    .prepare("SELECT id, type, name, category_label, tagline, area FROM businesses WHERE verification_status = 'VERIFIED'")
    .all() as { id: string; type: string; name: string; category_label: string; tagline: string; area: string }[];

  for (const biz of businesses) {
    insert.run(biz.id, biz.type, biz.id, biz.name, `${biz.category_label} ${biz.tagline}`, biz.area);
  }

  const products = db
    .prepare(
      `SELECT p.id, p.business_id, p.name, p.brand, p.generic_name, p.category, b.area
       FROM pharmacy_products p
       JOIN businesses b ON b.id = p.business_id
       WHERE b.verification_status = 'VERIFIED'`,
    )
    .all() as {
    id: string;
    business_id: string;
    name: string;
    brand: string;
    generic_name: string;
    category: string;
    area: string;
  }[];

  for (const prod of products) {
    insert.run(
      prod.id,
      'PHARMACY_PRODUCT',
      prod.business_id,
      `${prod.name} ${prod.brand} ${prod.generic_name}`,
      prod.category,
      prod.area,
    );
  }

  const menus = db
    .prepare(
      `SELECT m.id, m.business_id, m.name, m.description, m.menu_category, b.area
       FROM menu_items m
       JOIN businesses b ON b.id = m.business_id
       WHERE b.verification_status = 'VERIFIED'`,
    )
    .all() as {
    id: string;
    business_id: string;
    name: string;
    description: string;
    menu_category: string;
    area: string;
  }[];

  for (const item of menus) {
    insert.run(
      item.id,
      'MENU_ITEM',
      item.business_id,
      item.name,
      `${item.menu_category} ${item.description}`,
      item.area,
    );
  }
}

export function shouldSeedDemoData(): boolean {
  const flag = process.env.NITOSI_SEED_DEMO?.trim().toLowerCase();
  if (flag === 'true') return true;
  if (flag === 'false') return false;
  return process.env.NODE_ENV !== 'production';
}

function ensureBaseSystemConfigAndPartners(db: DatabaseSync): { partner1Id: string; partner2Id: string } {
  const now = new Date().toISOString();
  const insertConfig = db.prepare(
    'INSERT OR IGNORE INTO system_configurations (key, value, description, updated_at) VALUES (?, ?, ?, ?)',
  );
  insertConfig.run('enquiry_expiry_minutes', '120', 'Minutes before unanswered pharmacy availability enquiries automatically expire', now);
  insertConfig.run('service_fee_percent', '2.5', 'Platform coordination fee percentage on eligible orders (capped at ₦450)', now);
  insertConfig.run('active_launch_city', 'Osogbo, Osun State', 'Primary operational launch market', now);
  insertConfig.run(
    'pharmacy_online_checkout_enabled',
    'true',
    'Regulatory gate (PCN Electronic Pharmacy Regulations 2026): sandbox demo enabled when true; must stay disabled in live production until PCN aggregator registration is confirmed.',
    now,
  );

  const existingPartners = db.prepare('SELECT id FROM delivery_partners ORDER BY rowid ASC LIMIT 2').all() as { id: string }[];
  if (existingPartners.length >= 2) {
    return { partner1Id: existingPartners[0].id, partner2Id: existingPartners[1].id };
  }

  const partner1Id = crypto.randomUUID();
  const partner2Id = crypto.randomUUID();
  const insertPartner = db.prepare('INSERT INTO delivery_partners (id, name, phone, zone, is_active) VALUES (?, ?, ?, ?, 1)');
  insertPartner.run(partner1Id, 'Osun Swift Dispatch (Central)', '+234 803 412 8890', 'Oke-Fia / Olaiya / Oja Oba');
  insertPartner.run(partner2Id, 'Aje Express Riders', '+234 805 719 3304', 'Alekuwodo / Dada Estate / Lameco');
  return { partner1Id, partner2Id };
}

export function seedInitialData(db: DatabaseSync): void {
  const { partner1Id } = ensureBaseSystemConfigAndPartners(db);

  if (!shouldSeedDemoData()) {
    rebuildSearchIndex(db);
    return;
  }

  const existingBiz = db.prepare('SELECT COUNT(*) as count FROM businesses').get() as { count: number };
  if (existingBiz.count > 0) {
    ensureUpgradeDemoRecords(db);
    rebuildSearchIndex(db);
    return;
  }

  const now = new Date().toISOString();
  const inTwoHours = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();

  const customerId = crypto.randomUUID();
  const pharmOwner1Id = crypto.randomUUID();
  const pharmOwner2Id = crypto.randomUUID();
  const restOwner1Id = crypto.randomUUID();
  const restOwner2Id = crypto.randomUUID();

  const insertUser = db.prepare(
    `INSERT INTO users (id, email, password_hash, full_name, phone, role, default_area, saved_address, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  insertUser.run(
    customerId,
    'ada.customer@nitosi.ng',
    hashPassword('CustomerDemo2026!'),
    'Adesewa Ogunleye',
    '+234 806 341 9021',
    'CUSTOMER',
    'Oke-Fia',
    'Plot 14, Gbongan Road, near Oke-Fia Roundabout, Osogbo',
    now,
    now,
  );

  insertUser.run(
    pharmOwner1Id,
    'pharmacist@oluyolecare.ng',
    hashPassword('MerchantDemo2026!'),
    'Pharm. Folake Oyekanmi',
    '+234 803 771 2045',
    'MERCHANT_OWNER',
    'Oke-Fia',
    '',
    now,
    now,
  );

  insertUser.run(
    pharmOwner2Id,
    'desk@alafiacommunal.ng',
    hashPassword('MerchantDemo2026!'),
    'Pharm. Tunde Adeyemi',
    '+234 802 918 4410',
    'MERCHANT_OWNER',
    'Olaiya',
    '',
    now,
    now,
  );

  insertUser.run(
    restOwner1Id,
    'kitchen@oriolokun.ng',
    hashPassword('MerchantDemo2026!'),
    'Chef Biodun Adebisi',
    '+234 809 551 7820',
    'MERCHANT_OWNER',
    'Dada Estate',
    '',
    now,
    now,
  );

  insertUser.run(
    restOwner2Id,
    'orders@asawabistro.ng',
    hashPassword('MerchantDemo2026!'),
    'Kemi Afolabi',
    '+234 813 224 6109',
    'MERCHANT_OWNER',
    'Ring Road / Lameco',
    '',
    now,
    now,
  );

  const orgPharm1 = crypto.randomUUID();
  const orgPharm2 = crypto.randomUUID();
  const orgPharm3 = crypto.randomUUID();
  const orgRest1 = crypto.randomUUID();
  const orgRest2 = crypto.randomUUID();
  const orgLocal1 = crypto.randomUUID();

  const insertOrg = db.prepare('INSERT INTO organisations (id, name, slug, created_at) VALUES (?, ?, ?, ?)');
  insertOrg.run(orgPharm1, 'Oluyole Care Apothecary Ltd', 'oluyole-care-org', now);
  insertOrg.run(orgPharm2, 'Alafia Communal Pharmacy', 'alafia-communal-org', now);
  insertOrg.run(orgPharm3, 'Ibukun Oluwa Pharmacy', 'ibukun-oluwa-org', now);
  insertOrg.run(orgRest1, 'Ori-Olokun Heritage Kitchen', 'ori-olokun-org', now);
  insertOrg.run(orgRest2, 'Asawa Contemporary Bistro', 'asawa-bistro-org', now);
  insertOrg.run(orgLocal1, 'Odua Botanical & Home Goods', 'odua-botanical-org', now);

  const insertMember = db.prepare(
    'INSERT INTO organisation_memberships (id, organisation_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)',
  );
  insertMember.run(crypto.randomUUID(), orgPharm1, pharmOwner1Id, 'MERCHANT_OWNER', now);
  insertMember.run(crypto.randomUUID(), orgPharm2, pharmOwner2Id, 'MERCHANT_OWNER', now);
  insertMember.run(crypto.randomUUID(), orgRest1, restOwner1Id, 'MERCHANT_OWNER', now);
  insertMember.run(crypto.randomUUID(), orgRest2, restOwner2Id, 'MERCHANT_OWNER', now);

  const bizPharm1 = crypto.randomUUID();
  const bizPharm2 = crypto.randomUUID();
  const bizPharm3 = crypto.randomUUID();
  const bizRest1 = crypto.randomUUID();
  const bizRest2 = crypto.randomUUID();
  const bizLocal1 = crypto.randomUUID();

  const insertBiz = db.prepare(
    `INSERT INTO businesses (
      id, organisation_id, slug, name, type, category_label, tagline, description,
      verification_status, pcn_license_ref, superintendent_pharmacist,
      area, address, landmark, latitude, longitude, phone, email, hero_image_url,
      is_featured, is_demo, hours_verified, average_response_minutes, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
  );

  insertBiz.run(
    bizPharm1,
    orgPharm1,
    'oluyole-care-pharmacy-oke-fia',
    'Oluyole Care Pharmacy',
    'PHARMACY',
    'Community Pharmacy',
    'Verified prescription guidance, everyday wellness & rapid Osogbo dispatch.',
    'Licensed community pharmacy serving Oke-Fia and Government House axis with dedicated cold-chain storage, chronic care refills, and direct pharmacist availability checks.',
    'VERIFIED',
    'PCN-OS-2024-0184',
    'Pharm. Folake Oyekanmi (FPSN)',
    'Oke-Fia',
    '28 Alekuwodo-Oke Fia Link Road, Osogbo',
    'Opposite State Secretariat Annex Gate',
    7.7758,
    4.5452,
    '+234 803 771 2045',
    'care@oluyolecare.ng',
    '/images/pharm_oluyole_store.jpg',
    0,
    1,
    9,
    now,
    now,
  );

  insertBiz.run(
    bizPharm2,
    orgPharm2,
    'alafia-communal-pharmacy-olaiya',
    'Alafia Communal Pharmacy',
    'PHARMACY',
    'Clinical & Paediatric Pharmacy',
    'Direct dispensary ordering and pharmacist checks for paediatric & family care.',
    'Positioned at the heart of Olaiya Junction. Every order or availability check is overseen by an on-duty pharmacist before leaving the counter.',
    'VERIFIED',
    'PCN-OS-2023-0912',
    'Pharm. Tunde Adeyemi',
    'Olaiya',
    '112 Station Road, Olaiya Junction, Osogbo',
    'Beside Olaiya Flyover North Ramp',
    7.7689,
    4.5571,
    '+234 802 918 4410',
    'desk@alafiacommunal.ng',
    '/images/pharm_alafia_counter.jpg',
    0,
    1,
    14,
    now,
    now,
  );

  insertBiz.run(
    bizPharm3,
    orgPharm3,
    'ibukun-oluwa-pharmacy-oja-oba',
    'Ibukun Oluwa Pharmacy',
    'PHARMACY',
    'Neighbourhood Dispensary',
    'Evening-hours community dispensary near Oja Oba central axis.',
    'Serving Oja Oba and Isale Osun households. Provider license documentation is currently undergoing annual Nítòsí re-verification.',
    'PENDING_REVIEW',
    'PCN-OS-2025-PENDING',
    'Pharm. Segun Babalola',
    'Oja Oba',
    '74 Catholic Mission Road, Oja Oba, Osogbo',
    'Two minutes from Ataoja Palace Square',
    7.7621,
    4.5635,
    '+234 807 402 1955',
    'hello@ibukunpharmacy.ng',
    '/images/pharm_ibukun_dispensary.jpg',
    0,
    0,
    22,
    now,
    now,
  );

  insertBiz.run(
    bizRest1,
    orgRest1,
    'ori-olokun-heritage-kitchen-dada-estate',
    'Ori-Olokun Heritage Kitchen',
    'RESTAURANT',
    'Contemporary Yoruba Kitchen',
    'Wood-fired party Jollof, pounded yam & slow-braised goat meat.',
    'Rooted in Osun culinary tradition with disciplined kitchen hygiene, sealed heat-retaining packaging, and direct local rider handoff.',
    'VERIFIED',
    null,
    null,
    'Dada Estate',
    '19 Oba Adesoji Aderemi Way, Dada Estate, Osogbo',
    'Adjacent to Dada Estate Community Hall',
    7.7845,
    4.5712,
    '+234 809 551 7820',
    'kitchen@oriolokun.ng',
    '/images/rest_oriolokun_dining.jpg',
    0,
    1,
    12,
    now,
    now,
  );

  insertBiz.run(
    bizRest2,
    orgRest2,
    'asawa-contemporary-bistro-lameco',
    'Asawa Contemporary Bistro',
    'RESTAURANT',
    'Grills, Bowls & Artisanal Drinks',
    'Charred suya platters, herb rice bowls & cold-pressed hibiscus zobo.',
    'An independent Osogbo dining room along Ring Road offering freshly grilled proteins, roasted plantain platters, and house-brewed botanical beverages.',
    'VERIFIED',
    null,
    null,
    'Ring Road / Lameco',
    '42 Ring Road, Lameco Roundabout, Osogbo',
    'Opposite Lameco Fuel Station Plaza',
    7.7892,
    4.5398,
    '+234 813 224 6109',
    'orders@asawabistro.ng',
    '/images/rest_asawa_grill.jpg',
    0,
    1,
    10,
    now,
    now,
  );

  insertBiz.run(
    bizLocal1,
    orgLocal1,
    'odua-botanical-home-goods-alekuwodo',
    'Odua Botanical & Home Goods',
    'LOCAL_BUSINESS',
    'Natural Care & Household Pantry',
    'Cold-pressed shea, black soap formulations & locally sourced provisions.',
    'Independent Osogbo maker of small-batch botanical skin care, raw Osun honey, and household essentials.',
    'VERIFIED',
    null,
    null,
    'Alekuwodo',
    '8B Fagbewesa Street, Alekuwodo, Osogbo',
    'Opposite Union Bank Annex',
    7.7724,
    4.5498,
    '+234 806 882 3100',
    'studio@oduabotanical.ng',
    '/images/local_odua_botanical.jpg',
    0,
    1,
    18,
    now,
    now,
  );

  const insertHour = db.prepare(
    'INSERT INTO business_hours (id, business_id, day_of_week, open_time, close_time, is_closed) VALUES (?, ?, ?, ?, ?, ?)',
  );
  for (const bizId of [bizPharm1, bizPharm2, bizPharm3, bizRest1, bizRest2, bizLocal1]) {
    for (let day = 0; day < 7; day++) {
      const isSunday = day === 0;
      const isLocalClosed = bizId === bizLocal1 && isSunday;
      insertHour.run(
        crypto.randomUUID(),
        bizId,
        day,
        isSunday ? '12:00' : '08:00',
        isSunday ? '19:30' : '21:30',
        isLocalClosed ? 1 : 0,
      );
    }
  }

  const prod1 = crypto.randomUUID();
  const prod2 = crypto.randomUUID();
  const prod3 = crypto.randomUUID();
  const prod4 = crypto.randomUUID();
  const prod5 = crypto.randomUUID();
  const prod6 = crypto.randomUUID();
  const prod7 = crypto.randomUUID();
  const prod8 = crypto.randomUUID();

  const insertProduct = db.prepare(
    `INSERT INTO pharmacy_products (
      id, business_id, name, brand, generic_name, description, image_url,
      strength_or_pack, category, requires_pharmacist_review, requires_prescription,
      regulatory_classification, listing_status, availability_confidence,
      indicative_price_kobo, stock_quantity, last_confirmed_at, notes, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  insertProduct.run(
    prod1,
    bizPharm1,
    'Coartem 80/480mg',
    'Novartis',
    'Artemether / Lumefantrine',
    'Standard adult antimalarial combination blister course checked by dispensary staff before release.',
    '/images/prod_coartem_blister.jpg',
    '6 Tablets (Adult Course)',
    'Antimalarial Therapy',
    1,
    0,
    'REQUIRES_PHARMACIST_REVIEW',
    'ACTIVE',
    'PROVIDER_CONFIRMED',
    380000,
    18,
    now,
    'Pharmacist confirmation required before dispatch.',
    now,
    now,
  );

  insertProduct.run(
    prod2,
    bizPharm1,
    'Emzor Paracetamol 500mg',
    'Emzor',
    'Acetaminophen',
    'Everyday household analgesic & fever relief caplets sealed in tamper-evident foil packs.',
    '/images/prod_paracetamol_pack.jpg',
    'Pack of 24 Caplets',
    'Pain & Fever Relief',
    0,
    0,
    'ELIGIBLE_ORDINARY',
    'ACTIVE',
    'PROVIDER_CONFIRMED',
    95000,
    45,
    now,
    'Eligible OTC item stocked at Oke-Fia counter.',
    now,
    now,
  );

  insertProduct.run(
    prod3,
    bizPharm1,
    'Lantus SoloStar Insulin Pen',
    'Sanofi',
    'Insulin Glargine 100 IU/mL',
    'Cold-chain prefilled insulin pen stored between 2°C and 8°C. Valid prescription required.',
    '/images/prod_insulin_pen.jpg',
    '3mL Prefilled Pen (Cold Chain)',
    'Diabetes & Endocrine Care',
    1,
    1,
    'REQUIRES_PRESCRIPTION',
    'ACTIVE',
    'AWAITING_CONFIRMATION',
    1850000,
    6,
    null,
    'Cold-chain stock check & prescription validation required.',
    now,
    now,
  );

  insertProduct.run(
    prod8,
    bizPharm1,
    'Tramadol 50mg Capsules',
    'Restricted Schedule',
    'Tramadol Hydrochloride',
    'Controlled opioid analgesic — strictly excluded from online commerce under Nigerian regulations.',
    '/images/prod_tramadol_restricted.jpg',
    'Blister of 10 Capsules',
    'Controlled Substances',
    1,
    1,
    'PROHIBITED_CONTROLLED',
    'PAUSED',
    'UNAVAILABLE',
    null,
    0,
    now,
    'Controlled drug: cannot be purchased or delivered online.',
    now,
    now,
  );

  insertProduct.run(
    prod4,
    bizPharm2,
    'Augmentin 625mg',
    'GSK',
    'Amoxicillin / Clavulanic Acid',
    'Prescription antibiotic tablets. Must present a verifiable clinician prescription reference at checkout.',
    '/images/prod_augmentin_pack.jpg',
    '14 Film-Coated Tablets',
    'Antibacterial Therapy',
    1,
    1,
    'REQUIRES_PRESCRIPTION',
    'ACTIVE',
    'PROVIDER_CONFIRMED',
    1120000,
    12,
    now,
    'Requires valid clinical prescription verification prior to dispensing.',
    now,
    now,
  );

  insertProduct.run(
    prod5,
    bizPharm2,
    'ORS + Zinc Paediatric Kit',
    'Emzor',
    'Oral Rehydration Salts & Zinc 20mg',
    'Co-packaged rehydration sachets and dispersible zinc tablets for family hydration care.',
    '/images/prod_ors_zinc.jpg',
    '5 Sachets + 10 Tablets',
    'Paediatric Care',
    0,
    0,
    'ELIGIBLE_ORDINARY',
    'ACTIVE',
    'PROVIDER_CONFIRMED',
    160000,
    30,
    now,
    'Readily available at Olaiya dispensing window.',
    now,
    now,
  );

  insertProduct.run(
    prod6,
    bizPharm2,
    'Ventolin Evohaler 100mcg',
    'GSK',
    'Salbutamol Sulfate Inhaler',
    'Metered-dose bronchodilator inhaler for clinician-managed respiratory care.',
    '/images/prod_ventolin_inhaler.jpg',
    '200 Metered Doses',
    'Respiratory Care',
    1,
    1,
    'REQUIRES_PRESCRIPTION',
    'ACTIVE',
    'UNAVAILABLE',
    680000,
    0,
    now,
    'Currently out of stock at Olaiya branch; submit an enquiry for restock ETA.',
    now,
    now,
  );

  insertProduct.run(
    prod7,
    bizPharm3,
    'Vitamin C + Zinc Effervescent',
    'Vitabiotics',
    'Ascorbic Acid 1000mg / Zinc',
    'Daily wellness effervescent tablets awaiting Nítòsí administrative product review.',
    '/images/prod_vitaminc_effervescent.jpg',
    'Tube of 20 Tablets',
    'Daily Wellness',
    0,
    0,
    'NOT_APPROVED',
    'PENDING_ADMIN_APPROVAL',
    'UNVERIFIED',
    280000,
    20,
    null,
    'Awaiting Nítòsí product approval & pharmacy verification.',
    now,
    now,
  );

  const enq1 = crypto.randomUUID();
  db.prepare(
    `INSERT INTO availability_enquiries (
      id, reference_code, customer_id, business_id, pharmacy_product_id,
      requested_query, quantity_requested, customer_note, fulfilment_preference,
      status, expires_at, responded_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    enq1,
    'ENQ-OSG-1042',
    customerId,
    bizPharm1,
    prod3,
    'Lantus SoloStar Insulin Pen (100 IU/mL)',
    1,
    'Checking cold-chain availability before coming from Oke-Fia.',
    'COLLECTION',
    'PENDING',
    inTwoHours,
    null,
    now,
    now,
  );

  const menu1 = crypto.randomUUID();
  const menu2 = crypto.randomUUID();
  const menu3 = crypto.randomUUID();
  const menu4 = crypto.randomUUID();
  const menu5 = crypto.randomUUID();
  const menu6 = crypto.randomUUID();

  const insertMenu = db.prepare(
    `INSERT INTO menu_items (
      id, business_id, menu_category, name, description, price_kobo, prep_time_minutes,
      is_available, dietary_note, image_url, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
  );

  insertMenu.run(
    menu1,
    bizRest1,
    'Signature Mains',
    'Smoky Firewood Jollof & Peppered Goat',
    'Long-grain party Jollof cooked over seasoned wood, served with slow-braised goat meat and sweet plantain.',
    650000,
    25,
    'Contains spicy ata rodo glaze',
    '/images/menu_jollof_goat.jpg',
    now,
    now,
  );

  insertMenu.run(
    menu2,
    bizRest1,
    'Heritage Swallow',
    'Iyan (Pounded Yam) & Egusi Ijebu',
    'Hand-pounded yam paired with slow-simmered melon seed soup, assorted beef, and fresh ugu greens.',
    580000,
    30,
    'Traditional family portion',
    '/images/menu_iyan_egusi.jpg',
    now,
    now,
  );

  insertMenu.run(
    menu3,
    bizRest1,
    'Sides & Drinks',
    'Chilled Spiced Zobo Carafe (500ml)',
    'House-steeped hibiscus petals with fresh ginger, cloves, and pineapple peel.',
    140000,
    5,
    'Naturally sweetened',
    '/images/menu_zobo_drink.jpg',
    now,
    now,
  );

  insertMenu.run(
    menu4,
    bizRest2,
    'Open Flame Grills',
    'Lameco Charred Beef Suya Platter',
    '250g tender sirloin dusted in toasted yaji peanut spice, red onions, charred tomatoes, and warm masa.',
    520000,
    20,
    'Contains groundnuts',
    '/images/menu_suya_platter.jpg',
    now,
    now,
  );

  insertMenu.run(
    menu5,
    bizRest2,
    'Grain Bowls',
    'Ofada Herb Rice & Ayamase Sauce',
    'Unpolished local Ofada rice with smoky green pepper designer stew, boiled egg, and crispy dodo.',
    610000,
    22,
    'Gluten-free',
    '/images/menu_ofada_rice.jpg',
    now,
    now,
  );

  insertMenu.run(
    menu6,
    bizRest2,
    'Beverages',
    'Fresh Tigernut & Date Milk (400ml)',
    'Cold-pressed kunu aya blended with whole dates and a hint of nutmeg.',
    180000,
    5,
    'Dairy-free',
    '/images/menu_tigernut_drink.jpg',
    now,
    now,
  );

  // Sample Restaurant Order (Preparing)
  const ord1 = crypto.randomUUID();
  db.prepare(
    `INSERT INTO orders (
      id, order_number, order_category, customer_id, business_id, fulfilment_method,
      delivery_area, delivery_address, delivery_instructions,
      requires_pharmacist_confirmation, requires_prescription_validation,
      subtotal_kobo, delivery_fee_kobo, service_fee_kobo, total_kobo,
      status, payment_status, payment_provider, payment_reference,
      created_at, updated_at
    ) VALUES (?, ?, 'RESTAURANT', ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    ord1,
    'ORD-OSG-2081',
    customerId,
    bizRest1,
    'DELIVERY',
    'Oke-Fia',
    'Plot 14, Gbongan Road, near Oke-Fia Roundabout, Osogbo',
    'Call at the cream gate upon arrival',
    790000,
    70000,
    19750,
    879750,
    'PREPARING',
    'PAID',
    'FLUTTERWAVE',
    'FLW-NIT-2081-DEMO',
    now,
    now,
  );

  db.prepare(
    'INSERT INTO order_items (id, order_id, menu_item_id, pharmacy_product_id, item_name, unit_price_kobo, quantity, line_total_kobo) VALUES (?, ?, ?, NULL, ?, ?, ?, ?)',
  ).run(crypto.randomUUID(), ord1, menu1, 'Smoky Firewood Jollof & Peppered Goat', 650000, 1, 650000);
  db.prepare(
    'INSERT INTO order_items (id, order_id, menu_item_id, pharmacy_product_id, item_name, unit_price_kobo, quantity, line_total_kobo) VALUES (?, ?, ?, NULL, ?, ?, ?, ?)',
  ).run(crypto.randomUUID(), ord1, menu3, 'Chilled Spiced Zobo Carafe (500ml)', 140000, 1, 140000);

  db.prepare(
    'INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(crypto.randomUUID(), ord1, 'PENDING', 'Order placed and awaiting verified payment', 'Adesewa Ogunleye', now);
  db.prepare(
    'INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(crypto.randomUUID(), ord1, 'ACCEPTED', 'Payment verified via Flutterwave webhook; kitchen accepted', 'Chef Biodun Adebisi', now);
  db.prepare(
    'INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(crypto.randomUUID(), ord1, 'PREPARING', 'Kitchen is preparing your firewood Jollof', 'Chef Biodun Adebisi', now);

  db.prepare(
    `INSERT INTO payments (id, order_id, provider, reference, amount_kobo, currency, status, gateway_transaction_id, created_at, updated_at)
     VALUES (?, ?, 'FLUTTERWAVE', 'FLW-NIT-2081-DEMO', 879750, 'NGN', 'PAID', '99182746', ?, ?)`,
  ).run(crypto.randomUUID(), ord1, now, now);

  db.prepare(
    `INSERT INTO delivery_requests (id, order_id, partner_id, status, estimated_minutes, is_approaching_destination, created_at, updated_at)
     VALUES (?, ?, ?, 'ASSIGNED', 28, 0, ?, ?)`,
  ).run(crypto.randomUUID(), ord1, partner1Id, now, now);

  // Sample Pharmacy Order (Out for delivery, rider approaching destination so tracking demonstrates genuine "wà nítòsí" state)
  const ordPharm = crypto.randomUUID();
  db.prepare(
    `INSERT INTO orders (
      id, order_number, order_category, customer_id, business_id, fulfilment_method,
      delivery_area, delivery_address, delivery_instructions,
      requires_pharmacist_confirmation, requires_prescription_validation,
      subtotal_kobo, delivery_fee_kobo, service_fee_kobo, total_kobo,
      status, payment_status, payment_provider, payment_reference,
      created_at, updated_at
    ) VALUES (?, ?, 'PHARMACY', ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    ordPharm,
    'ORD-OSG-3014',
    customerId,
    bizPharm1,
    'DELIVERY',
    'Oke-Fia',
    'Plot 14, Gbongan Road, near Oke-Fia Roundabout, Osogbo',
    'Hand directly to Adesewa at reception',
    190000,
    70000,
    4750,
    264750,
    'OUT_FOR_DELIVERY',
    'PAID',
    'PAYSTACK',
    'PSK-NIT-3014-DEMO',
    now,
    now,
  );

  db.prepare(
    'INSERT INTO order_items (id, order_id, menu_item_id, pharmacy_product_id, item_name, unit_price_kobo, quantity, line_total_kobo) VALUES (?, ?, NULL, ?, ?, ?, ?, ?)',
  ).run(crypto.randomUUID(), ordPharm, prod2, 'Emzor Paracetamol 500mg (Pack of 24 Caplets)', 95000, 2, 190000);

  db.prepare(
    'INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(crypto.randomUUID(), ordPharm, 'PENDING', 'Pharmacy order submitted', 'Adesewa Ogunleye', now);
  db.prepare(
    'INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(crypto.randomUUID(), ordPharm, 'ACCEPTED', 'Dispensary team verified eligibility & accepted order', 'Pharm. Folake Oyekanmi', now);
  db.prepare(
    'INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(crypto.randomUUID(), ordPharm, 'PREPARING', 'Sealed in tamper-evident Nítòsí pharmacy bag', 'Pharm. Folake Oyekanmi', now);
  db.prepare(
    'INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(crypto.randomUUID(), ordPharm, 'READY_FOR_DISPATCH', 'Ready for Osun Swift Dispatch rider handoff', 'Pharm. Folake Oyekanmi', now);
  db.prepare(
    'INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(crypto.randomUUID(), ordPharm, 'OUT_FOR_DELIVERY', 'Rider collected parcel and is approaching Oke-Fia Roundabout', 'Osun Swift Dispatch', now);

  db.prepare(
    `INSERT INTO payments (id, order_id, provider, reference, amount_kobo, currency, status, gateway_transaction_id, created_at, updated_at)
     VALUES (?, ?, 'PAYSTACK', 'PSK-NIT-3014-DEMO', 264750, 'NGN', 'PAID', 'PSK-910283', ?, ?)`,
  ).run(crypto.randomUUID(), ordPharm, now, now);

  db.prepare(
    `INSERT INTO delivery_requests (id, order_id, partner_id, status, estimated_minutes, is_approaching_destination, created_at, updated_at)
     VALUES (?, ?, ?, 'IN_TRANSIT', 4, 1, ?, ?)`,
  ).run(crypto.randomUUID(), ordPharm, partner1Id, now, now);

  db.prepare(
    'INSERT INTO notifications (id, user_id, title, message, category, is_read, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)',
  ).run(
    crypto.randomUUID(),
    pharmOwner1Id,
    'New availability enquiry ENQ-OSG-1042',
    'Customer requested Lantus SoloStar Insulin Pen (100 IU/mL) for collection.',
    'ENQUIRY',
    now,
  );

  rebuildSearchIndex(db);
}

function ensureUpgradeDemoRecords(db: DatabaseSync): void {
  const now = new Date().toISOString();
  const oluyole = db
    .prepare("SELECT id FROM businesses WHERE slug = 'oluyole-care-pharmacy-oke-fia' LIMIT 1")
    .get() as { id: string } | undefined;
  if (!oluyole) return;

  const hasTramadol = db
    .prepare("SELECT id FROM pharmacy_products WHERE business_id = ? AND name LIKE 'Tramadol%' LIMIT 1")
    .get(oluyole.id);

  if (!hasTramadol) {
    db.prepare(
      `INSERT INTO pharmacy_products (
        id, business_id, name, brand, generic_name, description, image_url,
        strength_or_pack, category, requires_pharmacist_review, requires_prescription,
        regulatory_classification, listing_status, availability_confidence,
        indicative_price_kobo, stock_quantity, last_confirmed_at, notes, created_at, updated_at
      ) VALUES (?, ?, 'Tramadol 50mg Capsules', 'Restricted Schedule', 'Tramadol Hydrochloride',
        'Controlled opioid analgesic — strictly excluded from online commerce under Nigerian regulations.',
        '/images/prod_tramadol_restricted.jpg',
        'Blister of 10 Capsules', 'Controlled Substances', 1, 1,
        'PROHIBITED_CONTROLLED', 'PAUSED', 'UNAVAILABLE', NULL, 0, ?,
        'Controlled drug: cannot be purchased or delivered online.', ?, ?)`,
    ).run(crypto.randomUUID(), oluyole.id, now, now, now);
    rebuildSearchIndex(db);
  }
}
