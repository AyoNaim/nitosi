import crypto from 'node:crypto';
import {
  getPayVesselConfig,
  getWalletEncryptionKey,
  getWalletIdentityHmacKey,
  getWalletSettlementDefaults,
} from '../config/env';
import { getDb, toBool, toInt, toIso, withTransaction } from '../db/client';
import { ConflictError, ForbiddenError, NotFoundError } from '../middleware/errorHandler';
import { emitStructuredLog } from '../middleware/requestLogger';
import type {
  AuthUser,
  CustomerWalletOverview,
  IdentityVerificationSummary,
  KycTier,
  VirtualAccountRecord,
  WalletFundingIntentRecord,
  WalletRecord,
  WalletTransactionRecord,
} from '../../shared/types';
import {
  ensureSystemLedgerAccountsTx,
  ensureWalletWithLedgerAccountsTx,
  mapWalletRow,
  mapWalletTransactionRow,
  postBalancedLedgerTransactionTx,
} from './ledgerService';
import {
  createPayVesselVirtualAccount,
  getPayVesselVirtualAccount,
  isTrustedPayVesselWebhookIp,
  maskIdentifier,
  normalizePayVesselWebhookPayload,
  upgradePayVesselVirtualAccountKyc,
  verifyPayVesselKyc,
  verifyPayVesselWebhookSignature,
  type PayVesselRequestOptions,
} from './payvesselClient';
import { createNotificationSafe } from './jobScheduler';
import { recordAuditLogSafe } from './adminService';
import { flushRealtimeBroadcasts, publishRealtimeEvent } from './realtimeService';

export function encryptSensitiveValue(plaintext: string): string {
  const key = getWalletEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptSensitiveValue(ciphertext: string): string {
  const parts = ciphertext.split('.');
  if (parts.length !== 3) {
    throw new ConflictError('Stored encrypted credential format is invalid.');
  }
  const [ivB64, tagB64, dataB64] = parts;
  const key = getWalletEncryptionKey();
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(ivB64, 'base64url'),
  );
  decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64url')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export function hashSensitiveIdentifier(value: string): string {
  return crypto
    .createHmac('sha256', getWalletIdentityHmacKey())
    .update(value.trim())
    .digest('hex');
}

function mapVirtualAccountRow(row: Record<string, unknown>): VirtualAccountRecord {
  return {
    id: String(row.id),
    walletId: String(row.wallet_id),
    userId: row.user_id ? String(row.user_id) : null,
    provider: 'PAYVESSEL',
    accountType: row.account_type as VirtualAccountRecord['accountType'],
    bankCode: String(row.bank_code),
    bankName: String(row.bank_name),
    accountNumber: String(row.account_number),
    accountName: String(row.account_name),
    trackingReference: String(row.tracking_reference),
    status: row.status as VirtualAccountRecord['status'],
    kycLevel: String(row.kyc_level || 'UNVERIFIED'),
    dailyLimitKobo:
      row.daily_limit_kobo !== null && row.daily_limit_kobo !== undefined
        ? toInt(row.daily_limit_kobo)
        : null,
    expectedAmountKobo:
      row.expected_amount_kobo !== null && row.expected_amount_kobo !== undefined
        ? toInt(row.expected_amount_kobo)
        : null,
    expiresAt: row.expires_at ? toIso(row.expires_at) : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapFundingIntentRow(row: Record<string, unknown>): WalletFundingIntentRecord {
  return {
    id: String(row.id),
    walletId: String(row.wallet_id),
    userId: String(row.user_id),
    virtualAccountId: row.virtual_account_id ? String(row.virtual_account_id) : null,
    reference: String(row.reference),
    expectedAmountKobo: toInt(row.expected_amount_kobo),
    receivedAmountKobo: toInt(row.received_amount_kobo),
    settlementAmountKobo: toInt(row.settlement_amount_kobo),
    feeKobo: toInt(row.fee_kobo),
    status: row.status as WalletFundingIntentRecord['status'],
    paymentChannel: String(row.payment_channel || 'PAYVESSEL_DYNAMIC'),
    providerTrackingRef: row.provider_tracking_ref ? String(row.provider_tracking_ref) : null,
    bankCode: row.bank_code ? String(row.bank_code) : null,
    bankName: row.bank_name ? String(row.bank_name) : null,
    accountNumber: row.account_number ? String(row.account_number) : null,
    accountName: row.account_name ? String(row.account_name) : null,
    expiresAt: row.expires_at ? toIso(row.expires_at) : null,
    settledAt: row.settled_at ? toIso(row.settled_at) : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapIdentityVerificationRow(row: Record<string, unknown>): IdentityVerificationSummary {
  return {
    id: String(row.id),
    verificationType: row.verification_type as IdentityVerificationSummary['verificationType'],
    maskedIdentifier: String(row.masked_identifier),
    status: row.status as IdentityVerificationSummary['status'],
    providerNameMatch:
      row.provider_name_match === null || row.provider_name_match === undefined
        ? null
        : toBool(row.provider_name_match),
    verifiedFirstName: row.verified_first_name ? String(row.verified_first_name) : null,
    verifiedLastName: row.verified_last_name ? String(row.verified_last_name) : null,
    verifiedAt: row.verified_at ? toIso(row.verified_at) : null,
    createdAt: toIso(row.created_at),
  };
}

function computeKycTier(
  verifications: IdentityVerificationSummary[],
  permanentAccount: VirtualAccountRecord | null,
): {
  tier: KycTier;
  bvnVerified: boolean;
  ninVerified: boolean;
} {
  const bvnVerified = verifications.some((v) => v.verificationType === 'BVN' && v.status === 'VERIFIED');
  const ninVerified = verifications.some((v) => v.verificationType === 'NIN' && v.status === 'VERIFIED');

  let tier: KycTier = 'UNVERIFIED';
  if (bvnVerified && ninVerified) tier = 'VERIFIED_BOTH';
  else if (bvnVerified) tier = 'VERIFIED_BVN';
  else if (ninVerified) tier = 'VERIFIED_NIN';
  else if (permanentAccount?.bankCode === '120001') tier = 'BASIC_9PSB';

  return { tier, bvnVerified, ninVerified };
}

export async function ensureCustomerWallet(userId: string): Promise<WalletRecord> {
  return withTransaction(async (tx) => {
    await ensureSystemLedgerAccountsTx(tx);
    const { wallet } = await ensureWalletWithLedgerAccountsTx(tx, 'CUSTOMER', userId);
    return wallet;
  });
}

export async function listCustomerWalletTransactions(
  userId: string,
  limit = 40,
): Promise<WalletTransactionRecord[]> {
  const wallet = await ensureCustomerWallet(userId);
  const db = getDb();
  const safeLimit = Math.max(1, Math.min(limit, 100));
  const res = await db.query(
    `SELECT wt.*, o.order_number
     FROM wallet_transactions wt
     LEFT JOIN orders o ON o.id = wt.order_id
     WHERE wt.wallet_id = $1
     ORDER BY wt.created_at DESC
     LIMIT $2`,
    [wallet.id, safeLimit],
  );
  return res.rows.map(mapWalletTransactionRow);
}

export async function getCustomerWalletOverview(user: AuthUser): Promise<CustomerWalletOverview> {
  const wallet = await ensureCustomerWallet(user.id);
  const db = getDb();

  const [kycRes, vaRes, activeIntentRes, txRes] = await Promise.all([
    db.query(
      `SELECT id, verification_type, masked_identifier, status, provider_name_match,
              verified_first_name, verified_last_name, verified_at, created_at
       FROM identity_verifications
       WHERE user_id = $1
       ORDER BY created_at DESC`,
      [user.id],
    ),
    db.query(
      `SELECT *
       FROM virtual_accounts
       WHERE wallet_id = $1 AND account_type = 'STATIC' AND status = 'ACTIVE'
       ORDER BY created_at DESC
       LIMIT 1`,
      [wallet.id],
    ),
    db.query(
      `SELECT wfi.*, va.bank_code, va.bank_name, va.account_number, va.account_name
       FROM wallet_funding_intents wfi
       LEFT JOIN virtual_accounts va ON va.id = wfi.virtual_account_id
       WHERE wfi.wallet_id = $1
         AND wfi.payment_channel = 'PAYVESSEL_DYNAMIC'
         AND wfi.status = 'PENDING'
         AND (wfi.expires_at IS NULL OR wfi.expires_at > NOW())
       ORDER BY wfi.created_at DESC
       LIMIT 1`,
      [wallet.id],
    ),
    db.query(
      `SELECT wt.*, o.order_number
       FROM wallet_transactions wt
       LEFT JOIN orders o ON o.id = wt.order_id
       WHERE wt.wallet_id = $1
       ORDER BY wt.created_at DESC
       LIMIT 35`,
      [wallet.id],
    ),
  ]);

  const verifications = kycRes.rows.map(mapIdentityVerificationRow);
  const permanentAccount = vaRes.rows[0] ? mapVirtualAccountRow(vaRes.rows[0]) : null;
  const activeDynamicIntent = activeIntentRes.rows[0]
    ? mapFundingIntentRow(activeIntentRes.rows[0])
    : null;
  const kyc = computeKycTier(verifications, permanentAccount);
  const pvConfig = getPayVesselConfig();

  return {
    wallet,
    kyc: {
      ...kyc,
      verifications,
    },
    permanentAccount,
    activeDynamicIntent,
    payvesselConfigured: pvConfig.configured,
    payvesselEnvironment: pvConfig.environment,
    recentTransactions: txRes.rows.map(mapWalletTransactionRow),
  };
}

export async function submitCustomerKycVerification(
  user: AuthUser,
  input: {
    verificationType: 'BVN' | 'NIN';
    identifier: string;
    firstName: string;
    middleName?: string;
    lastName: string;
    gender: 'MALE' | 'FEMALE';
    birthday: string;
    phoneNumber: string;
    consentAccepted: boolean;
  },
  options?: PayVesselRequestOptions,
): Promise<{
  verification: IdentityVerificationSummary;
  upgradedStaticAccount: VirtualAccountRecord | null;
}> {
  if (!input.consentAccepted) {
    throw new ConflictError('Explicit customer consent is required before verifying BVN or NIN.');
  }

  const pvResult = await verifyPayVesselKyc(
    {
      verificationType: input.verificationType,
      identifier: input.identifier,
      firstName: input.firstName,
      middleName: input.middleName,
      lastName: input.lastName,
      gender: input.gender,
      birthday: input.birthday,
      phoneNumber: input.phoneNumber,
    },
    options,
  );

  const nowIso = new Date().toISOString();
  const identifierHash = hashSensitiveIdentifier(`${input.verificationType}:${input.identifier}`);
  const maskedIdentifier = maskIdentifier(input.identifier, 4);
  const encryptedToken = pvResult.verified ? encryptSensitiveValue(input.identifier) : null;
  const status = pvResult.verified ? 'VERIFIED' : 'FAILED';

  const verification = await withTransaction(async (tx) => {
    const id = `kyc-${crypto.randomUUID()}`;
    await tx.execute(
      `INSERT INTO identity_verifications (
         id, user_id, verification_type, identifier_hash, masked_identifier, encrypted_token,
         status, provider, provider_reference, provider_name_match,
         verified_first_name, verified_last_name, consent_accepted, consent_recorded_at,
         raw_metadata_json, verified_at, created_at, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'PAYVESSEL', $8, $9, $10, $11, TRUE, $12, $13::jsonb, $14, $12, $12)
       ON CONFLICT (user_id, verification_type)
       DO UPDATE SET
         identifier_hash = EXCLUDED.identifier_hash,
         masked_identifier = EXCLUDED.masked_identifier,
         encrypted_token = COALESCE(EXCLUDED.encrypted_token, identity_verifications.encrypted_token),
         status = EXCLUDED.status,
         provider_reference = EXCLUDED.provider_reference,
         provider_name_match = EXCLUDED.provider_name_match,
         verified_first_name = EXCLUDED.verified_first_name,
         verified_last_name = EXCLUDED.verified_last_name,
         consent_accepted = TRUE,
         consent_recorded_at = EXCLUDED.consent_recorded_at,
         raw_metadata_json = EXCLUDED.raw_metadata_json,
         verified_at = EXCLUDED.verified_at,
         updated_at = EXCLUDED.updated_at`,
      [
        id,
        user.id,
        input.verificationType,
        identifierHash,
        maskedIdentifier,
        encryptedToken,
        status,
        pvResult.providerReference,
        pvResult.nameMatch,
        pvResult.firstName,
        pvResult.lastName,
        nowIso,
        JSON.stringify(pvResult.rawSafeMetadata),
        pvResult.verified ? nowIso : null,
      ],
    );

    const row = (await tx.queryOne(
      `SELECT id, verification_type, masked_identifier, status, provider_name_match,
              verified_first_name, verified_last_name, verified_at, created_at
       FROM identity_verifications
       WHERE user_id = $1 AND verification_type = $2
       LIMIT 1`,
      [user.id, input.verificationType],
    ))!;

    await recordAuditLogSafe(
      {
        actor: user,
        action: pvResult.verified ? 'CUSTOMER_KYC_VERIFIED' : 'CUSTOMER_KYC_FAILED',
        entityType: 'IDENTITY_VERIFICATION',
        entityId: String(row.id),
        requestId: options?.requestId,
        details: `${input.verificationType} (${maskedIdentifier}) ${status} for ${user.email}`,
        metadata: {
          verificationType: input.verificationType,
          maskedIdentifier,
          status,
        },
      },
      tx,
    );

    return mapIdentityVerificationRow(row);
  });

  if (!pvResult.verified) {
    throw new ConflictError(pvResult.message || 'Identity details could not be verified.');
  }

  // Automatically upgrade any existing unverified 9PSB static virtual account for this user
  let upgradedStaticAccount: VirtualAccountRecord | null = null;
  const db = getDb();
  const static9psb = await db.queryOne(
    `SELECT * FROM virtual_accounts
     WHERE user_id = $1 AND account_type = 'STATIC' AND status = 'ACTIVE' AND bank_code = '120001'
       AND kyc_level = 'BASIC_9PSB'
     LIMIT 1`,
    [user.id],
  );
  if (static9psb) {
    try {
      await upgradePayVesselVirtualAccountKyc(
        String(static9psb.account_number),
        input.verificationType === 'BVN' ? { bvn: input.identifier } : { nin: input.identifier },
        options,
      );
      const nextTier = input.verificationType === 'BVN' ? 'VERIFIED_BVN' : 'VERIFIED_NIN';
      await db.execute(
        `UPDATE virtual_accounts
         SET kyc_level = $1, daily_limit_kobo = NULL, updated_at = $2
         WHERE id = $3`,
        [nextTier, new Date().toISOString(), String(static9psb.id)],
      );
      const refreshed = await db.queryOne('SELECT * FROM virtual_accounts WHERE id = $1 LIMIT 1', [
        String(static9psb.id),
      ]);
      if (refreshed) upgradedStaticAccount = mapVirtualAccountRow(refreshed);
    } catch (err) {
      emitStructuredLog('warn', 'payvessel_static_va_upgrade_failed', {
        requestId: options?.requestId,
        userId: user.id,
        accountNumberMask: maskIdentifier(String(static9psb.account_number), 4),
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  publishRealtimeEvent(`user:${user.id}`, 'wallet:updated', { reason: 'kyc_verified' });
  await flushRealtimeBroadcasts();

  return { verification, upgradedStaticAccount };
}

export async function provisionCustomerPermanentVirtualAccount(
  user: AuthUser,
  bankCode: '120001' | '999991' = '120001',
  options?: PayVesselRequestOptions,
): Promise<VirtualAccountRecord> {
  const wallet = await ensureCustomerWallet(user.id);
  if (wallet.status !== 'ACTIVE') {
    throw new ConflictError('Cannot provision a virtual account while wallet is frozen or closed.');
  }

  const db = getDb();
  const existing = await db.queryOne(
    `SELECT * FROM virtual_accounts
     WHERE wallet_id = $1 AND account_type = 'STATIC' AND status = 'ACTIVE'
     ORDER BY CASE WHEN bank_code = $2 THEN 0 ELSE 1 END, created_at DESC
     LIMIT 1`,
    [wallet.id, bankCode],
  );
  if (existing && String(existing.bank_code) === bankCode) {
    return mapVirtualAccountRow(existing);
  }

  const kycRows = await db.query<{
    verification_type: 'BVN' | 'NIN';
    status: string;
    encrypted_token: string | null;
  }>(
    `SELECT verification_type, status, encrypted_token
     FROM identity_verifications
     WHERE user_id = $1 AND status = 'VERIFIED'`,
    [user.id],
  );

  const bvnRow = kycRows.rows.find((r) => r.verification_type === 'BVN' && r.encrypted_token);
  const ninRow = kycRows.rows.find((r) => r.verification_type === 'NIN' && r.encrypted_token);

  if (bankCode === '999991' && !bvnRow && !ninRow) {
    throw new ConflictError(
      'PalmPay permanent virtual accounts require verified BVN or NIN. Complete BVN/NIN verification or choose 9PSB (basic tier up to ₦30,000 daily).',
    );
  }

  const bvn = bvnRow?.encrypted_token ? decryptSensitiveValue(bvnRow.encrypted_token) : undefined;
  const nin = ninRow?.encrypted_token ? decryptSensitiveValue(ninRow.encrypted_token) : undefined;

  const phone = user.phone?.trim() || '08000000000';
  const email = user.email?.trim() || `wallet-${user.id.slice(0, 8)}@nitosi.ng`;

  const pvVa = await createPayVesselVirtualAccount(
    {
      email,
      name: user.fullName || 'Nitosi Customer',
      phoneNumber: phone,
      bankCode,
      accountType: 'STATIC',
      bvn,
      nin,
    },
    options,
  );

  const kycLevel =
    bvn && nin
      ? 'VERIFIED_BOTH'
      : bvn
        ? 'VERIFIED_BVN'
        : nin
          ? 'VERIFIED_NIN'
          : 'BASIC_9PSB';
  const dailyLimitKobo = kycLevel === 'BASIC_9PSB' ? 3_000_000 : null; // ₦30,000 daily cap until BVN/NIN upgrade per PayVessel docs

  const nowIso = new Date().toISOString();
  const vaId = `va-${crypto.randomUUID()}`;

  await db.execute(
    `INSERT INTO virtual_accounts (
       id, wallet_id, user_id, provider, account_type,
       bank_code, bank_name, account_number, account_name, tracking_reference, business_id,
       status, kyc_level, daily_limit_kobo, expected_amount_kobo, expires_at,
       provider_response_json, created_at, updated_at
     )
     VALUES ($1, $2, $3, 'PAYVESSEL', 'STATIC', $4, $5, $6, $7, $8, $9, 'ACTIVE', $10, $11, NULL, NULL, $12::jsonb, $13, $13)
     ON CONFLICT (account_number) DO UPDATE SET
       updated_at = EXCLUDED.updated_at,
       kyc_level = EXCLUDED.kyc_level`,
    [
      vaId,
      wallet.id,
      user.id,
      pvVa.bankCode,
      pvVa.bankName,
      pvVa.accountNumber,
      pvVa.accountName,
      pvVa.trackingReference,
      pvVa.businessId,
      kycLevel,
      dailyLimitKobo,
      JSON.stringify({
        bankCode: pvVa.bankCode,
        bankName: pvVa.bankName,
        trackingReference: pvVa.trackingReference,
      }),
      nowIso,
    ],
  );

  const saved = (await db.queryOne('SELECT * FROM virtual_accounts WHERE account_number = $1 LIMIT 1', [
    pvVa.accountNumber,
  ]))!;

  await recordAuditLogSafe({
    actor: user,
    action: 'VIRTUAL_ACCOUNT_PROVISIONED',
    entityType: 'VIRTUAL_ACCOUNT',
    entityId: String(saved.id),
    requestId: options?.requestId,
    details: `Provisioned permanent PayVessel ${pvVa.bankName} virtual account (${maskIdentifier(pvVa.accountNumber, 4)})`,
    metadata: { bankCode: pvVa.bankCode, accountType: 'STATIC', kycLevel },
  });

  publishRealtimeEvent(`user:${user.id}`, 'wallet:updated', { reason: 'permanent_va_created' });
  await flushRealtimeBroadcasts();

  return mapVirtualAccountRow(saved);
}

export async function createDisposableWalletFundingIntent(
  user: AuthUser,
  input: {
    amountNaira: number;
    bankCode?: '120001' | '999991';
    idempotencyKey?: string;
  },
  options?: PayVesselRequestOptions,
): Promise<WalletFundingIntentRecord> {
  const wallet = await ensureCustomerWallet(user.id);
  if (wallet.status !== 'ACTIVE') {
    throw new ConflictError(
      `Your wallet is currently ${wallet.status.toLowerCase()}${wallet.freezeReason ? `: ${wallet.freezeReason}` : '.'}`,
    );
  }

  const amountKobo = Math.round(input.amountNaira * 100);
  if (!Number.isInteger(amountKobo) || amountKobo < 10_000) {
    throw new ConflictError('Minimum disposable funding amount is ₦100.');
  }

  const db = getDb();
  const idempotencyKey = input.idempotencyKey?.trim() || null;
  if (idempotencyKey) {
    const existing = await db.queryOne(
      `SELECT wfi.*, va.bank_code, va.bank_name, va.account_number, va.account_name
       FROM wallet_funding_intents wfi
       LEFT JOIN virtual_accounts va ON va.id = wfi.virtual_account_id
       WHERE wfi.user_id = $1 AND wfi.idempotency_key = $2
       LIMIT 1`,
      [user.id, idempotencyKey],
    );
    if (existing) {
      return mapFundingIntentRow(existing);
    }
  }

  const bankCode = input.bankCode || '120001';
  const pvVa = await createPayVesselVirtualAccount(
    {
      email: user.email?.trim() || `wallet-${user.id.slice(0, 8)}@nitosi.ng`,
      name: user.fullName || 'Nitosi Customer',
      phoneNumber: user.phone?.trim() || '08000000000',
      bankCode,
      accountType: 'DYNAMIC',
    },
    options,
  );

  const nowIso = new Date().toISOString();
  const vaId = `va-${crypto.randomUUID()}`;
  const intentId = `wfi-${crypto.randomUUID()}`;
  const reference = `PVF-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

  await withTransaction(async (tx) => {
    await tx.execute(
      `INSERT INTO virtual_accounts (
         id, wallet_id, user_id, provider, account_type,
         bank_code, bank_name, account_number, account_name, tracking_reference, business_id,
         status, kyc_level, daily_limit_kobo, expected_amount_kobo, expires_at,
         provider_response_json, created_at, updated_at
       )
       VALUES ($1, $2, $3, 'PAYVESSEL', 'DYNAMIC', $4, $5, $6, $7, $8, $9, 'ACTIVE', 'DYNAMIC_SINGLE_USE', NULL, $10, $11, $12::jsonb, $13, $13)`,
      [
        vaId,
        wallet.id,
        user.id,
        pvVa.bankCode,
        pvVa.bankName,
        pvVa.accountNumber,
        pvVa.accountName,
        pvVa.trackingReference,
        pvVa.businessId,
        amountKobo,
        pvVa.expiresAt, // Only stored if PayVessel actually returns expire_date
        JSON.stringify({
          bankCode: pvVa.bankCode,
          bankName: pvVa.bankName,
          trackingReference: pvVa.trackingReference,
          expiresAt: pvVa.expiresAt,
        }),
        nowIso,
      ],
    );

    await tx.execute(
      `INSERT INTO wallet_funding_intents (
         id, wallet_id, user_id, virtual_account_id, reference, idempotency_key,
         expected_amount_kobo, received_amount_kobo, settlement_amount_kobo, fee_kobo,
         status, payment_channel, provider_tracking_ref, expires_at, created_at, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, 0, 0, 0, 'PENDING', 'PAYVESSEL_DYNAMIC', $8, $9, $10, $10)`,
      [
        intentId,
        wallet.id,
        user.id,
        vaId,
        reference,
        idempotencyKey,
        amountKobo,
        pvVa.trackingReference,
        pvVa.expiresAt,
        nowIso,
      ],
    );
  });

  const created = (await db.queryOne(
    `SELECT wfi.*, va.bank_code, va.bank_name, va.account_number, va.account_name
     FROM wallet_funding_intents wfi
     LEFT JOIN virtual_accounts va ON va.id = wfi.virtual_account_id
     WHERE wfi.id = $1 LIMIT 1`,
    [intentId],
  ))!;

  await recordAuditLogSafe({
    actor: user,
    action: 'DISPOSABLE_FUNDING_CREATED',
    entityType: 'WALLET_FUNDING_INTENT',
    entityId: intentId,
    requestId: options?.requestId,
    details: `Created single-use PayVessel dynamic transfer account (${pvVa.bankName}) for ₦${(amountKobo / 100).toFixed(2)}`,
    metadata: { expectedAmountKobo: amountKobo, bankCode: pvVa.bankCode },
  });

  return mapFundingIntentRow(created);
}

export async function getWalletFundingIntentStatus(
  user: AuthUser,
  intentId: string,
  options?: PayVesselRequestOptions,
): Promise<{
  intent: WalletFundingIntentRecord;
  wallet: WalletRecord;
  providerSnapshot: Record<string, unknown> | null;
}> {
  const db = getDb();
  const row = await db.queryOne(
    `SELECT wfi.*, va.bank_code, va.bank_name, va.account_number, va.account_name
     FROM wallet_funding_intents wfi
     LEFT JOIN virtual_accounts va ON va.id = wfi.virtual_account_id
     WHERE wfi.id = $1 LIMIT 1`,
    [intentId],
  );
  if (!row) throw new NotFoundError('Funding request not found.');
  if (user.role !== 'ADMIN' && String(row.user_id) !== user.id) {
    throw new ForbiddenError('Cannot inspect another customer’s funding request.');
  }

  let intent = mapFundingIntentRow(row);
  if (
    intent.status === 'PENDING' &&
    intent.expiresAt &&
    new Date(intent.expiresAt).getTime() <= Date.now()
  ) {
    const nowIso = new Date().toISOString();
    await withTransaction(async (tx) => {
      await tx.execute(
        "UPDATE wallet_funding_intents SET status = 'EXPIRED', updated_at = $1 WHERE id = $2 AND status = 'PENDING'",
        [nowIso, intent.id],
      );
      if (intent.virtualAccountId) {
        await tx.execute(
          "UPDATE virtual_accounts SET status = 'EXPIRED', updated_at = $1 WHERE id = $2 AND status = 'ACTIVE'",
          [nowIso, intent.virtualAccountId],
        );
      }
    });
    const refreshed = await db.queryOne(
      `SELECT wfi.*, va.bank_code, va.bank_name, va.account_number, va.account_name
       FROM wallet_funding_intents wfi
       LEFT JOIN virtual_accounts va ON va.id = wfi.virtual_account_id
       WHERE wfi.id = $1 LIMIT 1`,
      [intent.id],
    );
    if (refreshed) intent = mapFundingIntentRow(refreshed);
  }

  let providerSnapshot: Record<string, unknown> | null = null;
  if (intent.status === 'PENDING' && intent.providerTrackingRef && getPayVesselConfig().configured) {
    try {
      providerSnapshot = await getPayVesselVirtualAccount(intent.providerTrackingRef, options);
    } catch {
      providerSnapshot = null;
    }
  }

  const wallet = await ensureCustomerWallet(String(row.user_id));
  return { intent, wallet, providerSnapshot };
}

export async function processPayVesselWebhookEvent(params: {
  rawBody: string;
  signatureHeader: string | undefined;
  sourceIp: string | null;
  payload: unknown;
  requestId?: string;
}): Promise<{
  ok: boolean;
  idempotentDuplicate: boolean;
  status: 'PROCESSED' | 'DUPLICATE' | 'UNMATCHED';
  walletId?: string;
  fundingIntentId?: string;
}> {
  const pvConfig = getPayVesselConfig();
  const trustedIp = isTrustedPayVesselWebhookIp(params.sourceIp, pvConfig);
  const validSig = verifyPayVesselWebhookSignature(
    params.rawBody,
    params.signatureHeader,
    pvConfig.apiSecret ?? undefined,
  );

  let normalizedPreview: ReturnType<typeof normalizePayVesselWebhookPayload> | null = null;
  try {
    normalizedPreview = normalizePayVesselWebhookPayload(params.payload);
  } catch {
    normalizedPreview = null;
  }

  if (!trustedIp || !validSig) {
    const rejectReason = !validSig
      ? 'Invalid or missing PayVessel HMAC-SHA512 signature'
      : `Untrusted webhook source IP (${params.sourceIp || 'unknown'})`;
    try {
      await getDb().execute(
        `INSERT INTO payvessel_webhook_events (
           id, event_id, event_type, reference, tracking_reference, account_number,
           amount_kobo, settlement_amount_kobo, fee_kobo, verified, source_ip,
           processing_status, processing_note, payload_json, processed_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, FALSE, $10, 'REJECTED', $11, $12::jsonb, $13)
         ON CONFLICT (event_id) DO NOTHING`,
        [
          `pvwh-${crypto.randomUUID()}`,
          `rejected:${crypto.randomUUID()}`,
          normalizedPreview?.eventType || 'unknown',
          normalizedPreview?.reference || 'unknown',
          normalizedPreview?.trackingReference || null,
          normalizedPreview?.accountNumber || null,
          normalizedPreview?.amountKobo || 0,
          normalizedPreview?.settlementAmountKobo || 0,
          normalizedPreview?.feeKobo || 0,
          params.sourceIp,
          rejectReason,
          JSON.stringify(
            params.payload && typeof params.payload === 'object' ? params.payload : { raw: 'invalid' },
          ),
          new Date().toISOString(),
        ],
      );
    } catch {
      // Best-effort security audit insert
    }

    if (!trustedIp) {
      throw new ForbiddenError('Untrusted webhook source IP address.');
    }
    throw new ConflictError('Invalid PayVessel webhook signature.');
  }

  const normalized = normalizedPreview ?? normalizePayVesselWebhookPayload(params.payload);
  if (normalized.currency !== 'NGN') {
    throw new ConflictError(`Unsupported PayVessel currency (${normalized.currency}); expected NGN.`);
  }
  if (normalized.amountKobo <= 0 || normalized.settlementAmountKobo <= 0) {
    throw new ConflictError('PayVessel webhook transfer amount must be greater than zero.');
  }

  // Handle payout status webhook notifications cleanly if sent on transfer reference
  const payoutOutcome = await withTransaction(async (tx) => {
    const existingEvent = await tx.queryOne<{ id: string; processing_status: string }>(
      'SELECT id, processing_status FROM payvessel_webhook_events WHERE event_id = $1 LIMIT 1',
      [normalized.eventId],
    );
    if (existingEvent) {
      return {
        kind: 'DUPLICATE' as const,
      };
    }

    const existingRefWalletTx = await tx.queryOne<{ id: string; wallet_id: string }>(
      'SELECT id, wallet_id FROM wallet_transactions WHERE external_reference = $1 LIMIT 1',
      [normalized.reference],
    );
    if (existingRefWalletTx) {
      await tx.execute(
        `INSERT INTO payvessel_webhook_events (
           id, event_id, event_type, reference, tracking_reference, account_number,
           amount_kobo, settlement_amount_kobo, fee_kobo, verified, source_ip,
           processing_status, processing_note, payload_json, processed_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE, $10, 'DUPLICATE', 'Duplicate transaction reference already credited', $11::jsonb, $12)`,
        [
          `pvwh-${crypto.randomUUID()}`,
          normalized.eventId,
          normalized.eventType,
          normalized.reference,
          normalized.trackingReference,
          normalized.accountNumber,
          normalized.amountKobo,
          normalized.settlementAmountKobo,
          normalized.feeKobo,
          params.sourceIp,
          JSON.stringify(params.payload),
          new Date().toISOString(),
        ],
      );
      return {
        kind: 'DUPLICATE' as const,
      };
    }

    // Check if this webhook matches an in-flight merchant withdrawal reference
    const withdrawalRow = await tx.queryOne<{
      id: string;
      status: string;
      wallet_id: string;
      organisation_id: string;
      amount_kobo: number;
      fee_kobo: number;
      total_debited_kobo: number;
      requested_by: string;
      reference: string;
    }>(
      'SELECT * FROM merchant_withdrawals WHERE reference = $1 LIMIT 1 FOR UPDATE',
      [normalized.reference],
    );

    if (withdrawalRow) {
      const nowIso = new Date().toISOString();
      if (withdrawalRow.status === 'PENDING' || withdrawalRow.status === 'PROCESSING') {
        const sysAccounts = await ensureSystemLedgerAccountsTx(tx);
        const walletRow = (await tx.queryOne('SELECT * FROM wallets WHERE id = $1 LIMIT 1', [
          withdrawalRow.wallet_id,
        ]))!;
        const ensured = await ensureWalletWithLedgerAccountsTx(
          tx,
          walletRow.owner_type as WalletRecord['ownerType'],
          String(walletRow.owner_id),
        );

        if (normalized.status === 'successful') {
          const lines = [
            {
              ledgerAccountId: ensured.ledgerAccounts.reservedId,
              entryType: 'DEBIT' as const,
              amountKobo: toInt(withdrawalRow.total_debited_kobo),
              bucket: 'RESERVED' as const,
              walletId: withdrawalRow.wallet_id,
            },
            {
              ledgerAccountId: sysAccounts.PAYVESSEL_PAYOUT_CLEARING,
              entryType: 'CREDIT' as const,
              amountKobo: toInt(withdrawalRow.amount_kobo),
              bucket: 'PLATFORM' as const,
            },
          ];
          if (toInt(withdrawalRow.fee_kobo) > 0) {
            lines.push({
              ledgerAccountId: sysAccounts.PLATFORM_REVENUE,
              entryType: 'CREDIT' as const,
              amountKobo: toInt(withdrawalRow.fee_kobo),
              bucket: 'PLATFORM' as const,
            });
          }

          await postBalancedLedgerTransactionTx(tx, {
            primaryWalletId: withdrawalRow.wallet_id,
            transactionType: 'WITHDRAWAL_FINALIZE',
            reference: `WDL-FIN-${withdrawalRow.reference}`,
            externalReference: normalized.reference,
            amountKobo: toInt(withdrawalRow.total_debited_kobo),
            feeKobo: toInt(withdrawalRow.fee_kobo),
            netAmountKobo: toInt(withdrawalRow.amount_kobo),
            direction: 'DEBIT',
            withdrawalId: withdrawalRow.id,
            narration: `Bank payout completed (${withdrawalRow.reference})`,
            lines,
            allowFrozenCredit: true,
          });
          await tx.execute(
            "UPDATE merchant_withdrawals SET status = 'SUCCESS', completed_at = $1, updated_at = $1 WHERE id = $2",
            [nowIso, withdrawalRow.id],
          );
        } else if (normalized.status === 'failed') {
          await postBalancedLedgerTransactionTx(tx, {
            primaryWalletId: withdrawalRow.wallet_id,
            transactionType: 'WITHDRAWAL_RELEASE',
            reference: `WDL-REL-${withdrawalRow.reference}`,
            externalReference: normalized.reference,
            amountKobo: toInt(withdrawalRow.total_debited_kobo),
            feeKobo: 0,
            netAmountKobo: toInt(withdrawalRow.total_debited_kobo),
            direction: 'CREDIT',
            withdrawalId: withdrawalRow.id,
            narration: `Bank payout failed and funds returned (${withdrawalRow.reference})`,
            lines: [
              {
                ledgerAccountId: ensured.ledgerAccounts.reservedId,
                entryType: 'DEBIT',
                amountKobo: toInt(withdrawalRow.total_debited_kobo),
                bucket: 'RESERVED',
                walletId: withdrawalRow.wallet_id,
              },
              {
                ledgerAccountId: ensured.ledgerAccounts.availableId,
                entryType: 'CREDIT',
                amountKobo: toInt(withdrawalRow.total_debited_kobo),
                bucket: 'AVAILABLE',
                walletId: withdrawalRow.wallet_id,
              },
            ],
            allowFrozenCredit: true,
          });
          await tx.execute(
            "UPDATE merchant_withdrawals SET status = 'FAILED', failure_reason = 'PayVessel transfer failed via webhook', updated_at = $1 WHERE id = $2",
            [nowIso, withdrawalRow.id],
          );
        }
      }

      await tx.execute(
        `INSERT INTO payvessel_webhook_events (
           id, event_id, event_type, reference, tracking_reference, account_number,
           amount_kobo, settlement_amount_kobo, fee_kobo, verified, source_ip,
           processing_status, processing_note, payload_json, processed_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE, $10, 'PROCESSED', 'Merchant withdrawal webhook processed', $11::jsonb, $12)`,
        [
          `pvwh-${crypto.randomUUID()}`,
          normalized.eventId,
          normalized.eventType,
          normalized.reference,
          normalized.trackingReference,
          normalized.accountNumber,
          normalized.amountKobo,
          normalized.settlementAmountKobo,
          normalized.feeKobo,
          params.sourceIp,
          JSON.stringify(params.payload),
          nowIso,
        ],
      );

      return {
        kind: 'WITHDRAWAL' as const,
        organisationId: withdrawalRow.organisation_id,
      };
    }

    // Match customer virtual account by tracking reference or account number
    let vaRow: Record<string, unknown> | null = null;
    if (normalized.trackingReference) {
      vaRow =
        (await tx.queryOne(
          'SELECT * FROM virtual_accounts WHERE tracking_reference = $1 LIMIT 1 FOR UPDATE',
          [normalized.trackingReference],
        )) ?? null;
    }
    if (!vaRow && normalized.accountNumber) {
      vaRow =
        (await tx.queryOne(
          'SELECT * FROM virtual_accounts WHERE account_number = $1 LIMIT 1 FOR UPDATE',
          [normalized.accountNumber],
        )) ?? null;
    }

    const nowIso = new Date().toISOString();

    if (!vaRow) {
      await tx.execute(
        `INSERT INTO payvessel_webhook_events (
           id, event_id, event_type, reference, tracking_reference, account_number,
           amount_kobo, settlement_amount_kobo, fee_kobo, verified, source_ip,
           processing_status, processing_note, payload_json, processed_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE, $10, 'UNMATCHED', 'No matching virtual account found; flagged for admin reconciliation', $11::jsonb, $12)`,
        [
          `pvwh-${crypto.randomUUID()}`,
          normalized.eventId,
          normalized.eventType,
          normalized.reference,
          normalized.trackingReference,
          normalized.accountNumber,
          normalized.amountKobo,
          normalized.settlementAmountKobo,
          normalized.feeKobo,
          params.sourceIp,
          JSON.stringify(params.payload),
          nowIso,
        ],
      );
      return { kind: 'UNMATCHED' as const };
    }

    const va = mapVirtualAccountRow(vaRow);
    const ownerUserId = va.userId;

    // Single-use DYNAMIC virtual account validations
    if (va.accountType === 'DYNAMIC') {
      if (va.status === 'USED') {
        await tx.execute(
          `INSERT INTO payvessel_webhook_events (
             id, event_id, event_type, reference, tracking_reference, account_number,
             amount_kobo, settlement_amount_kobo, fee_kobo, verified, source_ip,
             processing_status, processing_note, payload_json, processed_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE, $10, 'UNMATCHED', 'Late/repeat transfer on already-used single-use dynamic virtual account', $11::jsonb, $12)`,
          [
            `pvwh-${crypto.randomUUID()}`,
            normalized.eventId,
            normalized.eventType,
            normalized.reference,
            normalized.trackingReference,
            normalized.accountNumber,
            normalized.amountKobo,
            normalized.settlementAmountKobo,
            normalized.feeKobo,
            params.sourceIp,
            JSON.stringify(params.payload),
            nowIso,
          ],
        );
        return { kind: 'UNMATCHED' as const };
      }

      if (va.expiresAt && new Date(va.expiresAt).getTime() <= Date.now()) {
        await tx.execute(
          "UPDATE virtual_accounts SET status = 'EXPIRED', updated_at = $1 WHERE id = $2",
          [nowIso, va.id],
        );
        await tx.execute(
          "UPDATE wallet_funding_intents SET status = 'EXPIRED', updated_at = $1 WHERE virtual_account_id = $2 AND status = 'PENDING'",
          [nowIso, va.id],
        );
        await tx.execute(
          `INSERT INTO payvessel_webhook_events (
             id, event_id, event_type, reference, tracking_reference, account_number,
             amount_kobo, settlement_amount_kobo, fee_kobo, verified, source_ip,
             processing_status, processing_note, payload_json, processed_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE, $10, 'UNMATCHED', 'Transfer arrived after dynamic virtual account expired; queued for refund/admin review', $11::jsonb, $12)`,
          [
            `pvwh-${crypto.randomUUID()}`,
            normalized.eventId,
            normalized.eventType,
            normalized.reference,
            normalized.trackingReference,
            normalized.accountNumber,
            normalized.amountKobo,
            normalized.settlementAmountKobo,
            normalized.feeKobo,
            params.sourceIp,
            JSON.stringify(params.payload),
            nowIso,
          ],
        );
        return { kind: 'UNMATCHED' as const };
      }
    }

    const sysAccounts = await ensureSystemLedgerAccountsTx(tx);
    const walletRow = (await tx.queryOne('SELECT * FROM wallets WHERE id = $1 LIMIT 1 FOR UPDATE', [
      va.walletId,
    ]))!;
    const ensured = await ensureWalletWithLedgerAccountsTx(
      tx,
      walletRow.owner_type as WalletRecord['ownerType'],
      String(walletRow.owner_id),
    );
    const wasFrozen = ensured.wallet.status === 'FROZEN';

    let fundingIntentId: string;
    let finalFundingStatus: 'SETTLED' | 'PARTIAL_PAID' | 'OVERPAID' = 'SETTLED';

    if (va.accountType === 'DYNAMIC') {
      const pendingIntent = await tx.queryOne<{
        id: string;
        expected_amount_kobo: number;
        received_amount_kobo: number;
        settlement_amount_kobo: number;
        fee_kobo: number;
      }>(
        `SELECT id, expected_amount_kobo, received_amount_kobo, settlement_amount_kobo, fee_kobo
         FROM wallet_funding_intents
         WHERE virtual_account_id = $1 AND status IN ('PENDING', 'PARTIAL_PAID')
         LIMIT 1
         FOR UPDATE`,
        [va.id],
      );

      if (pendingIntent) {
        fundingIntentId = pendingIntent.id;
        const expected = toInt(pendingIntent.expected_amount_kobo);
        const totalReceived = toInt(pendingIntent.received_amount_kobo) + normalized.amountKobo;
        const totalSettlement =
          toInt(pendingIntent.settlement_amount_kobo) + normalized.settlementAmountKobo;
        const totalFee = toInt(pendingIntent.fee_kobo) + normalized.feeKobo;

        if (totalReceived < expected) finalFundingStatus = 'PARTIAL_PAID';
        else if (totalReceived > expected) finalFundingStatus = 'OVERPAID';
        else finalFundingStatus = 'SETTLED';

        await tx.execute(
          `UPDATE wallet_funding_intents
           SET received_amount_kobo = $1,
               settlement_amount_kobo = $2,
               fee_kobo = $3,
               status = $4,
               settled_at = CASE WHEN $4 = 'PARTIAL_PAID' THEN settled_at ELSE $5 END,
               updated_at = $5
           WHERE id = $6`,
          [
            totalReceived,
            totalSettlement,
            totalFee,
            finalFundingStatus,
            nowIso,
            fundingIntentId,
          ],
        );
      } else {
        fundingIntentId = `wfi-${crypto.randomUUID()}`;
        await tx.execute(
          `INSERT INTO wallet_funding_intents (
             id, wallet_id, user_id, virtual_account_id, reference,
             expected_amount_kobo, received_amount_kobo, settlement_amount_kobo, fee_kobo,
             status, payment_channel, provider_tracking_ref, settled_at, created_at, updated_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $8, 'SETTLED', 'PAYVESSEL_DYNAMIC', $9, $10, $10, $10)`,
          [
            fundingIntentId,
            va.walletId,
            ownerUserId || String(walletRow.owner_id),
            va.id,
            `PVF-${normalized.reference}`,
            normalized.amountKobo,
            normalized.settlementAmountKobo,
            normalized.feeKobo,
            va.trackingReference,
            nowIso,
          ],
        );
      }

      if (finalFundingStatus !== 'PARTIAL_PAID') {
        await tx.execute(
          "UPDATE virtual_accounts SET status = 'USED', updated_at = $1 WHERE id = $2",
          [nowIso, va.id],
        );
      }
    } else {
      fundingIntentId = `wfi-${crypto.randomUUID()}`;
      await tx.execute(
        `INSERT INTO wallet_funding_intents (
           id, wallet_id, user_id, virtual_account_id, reference,
           expected_amount_kobo, received_amount_kobo, settlement_amount_kobo, fee_kobo,
           status, payment_channel, provider_tracking_ref, settled_at, created_at, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $8, 'SETTLED', 'PAYVESSEL_STATIC', $9, $10, $10, $10)`,
        [
          fundingIntentId,
          va.walletId,
          ownerUserId || String(walletRow.owner_id),
          va.id,
          `PVS-${normalized.reference}`,
          normalized.amountKobo,
          normalized.settlementAmountKobo,
          normalized.feeKobo,
          va.trackingReference,
          nowIso,
        ],
      );
    }

    const creditAmountKobo = normalized.settlementAmountKobo;
    const posting = await postBalancedLedgerTransactionTx(tx, {
      primaryWalletId: va.walletId,
      transactionType: 'FUNDING_CREDIT',
      reference: `FND-${normalized.reference}`,
      externalReference: normalized.reference,
      amountKobo: creditAmountKobo,
      feeKobo: normalized.feeKobo,
      netAmountKobo: creditAmountKobo,
      direction: 'CREDIT',
      fundingIntentId,
      narration:
        va.accountType === 'DYNAMIC'
          ? `Bank transfer funding via ${va.bankName} (${finalFundingStatus.toLowerCase()})`
          : `Permanent virtual account credit (${va.bankName})`,
      metadata: {
        provider: 'PAYVESSEL',
        grossAmountKobo: normalized.amountKobo,
        settlementAmountKobo: creditAmountKobo,
        feeKobo: normalized.feeKobo,
        accountType: va.accountType,
        fundingStatus: finalFundingStatus,
        receivedWhileFrozen: wasFrozen,
      },
      allowFrozenCredit: true,
      lines: [
        {
          ledgerAccountId: sysAccounts.PAYVESSEL_COLLECTION_CLEARING,
          entryType: 'DEBIT',
          amountKobo: creditAmountKobo,
          bucket: 'PLATFORM',
        },
        {
          ledgerAccountId: ensured.ledgerAccounts.availableId,
          entryType: 'CREDIT',
          amountKobo: creditAmountKobo,
          bucket: 'AVAILABLE',
          walletId: va.walletId,
        },
      ],
    });

    // Check daily top-up limit compliance; flag audit alert if breached
    const limitCfg = await tx.queryOne<{ value: string }>(
      "SELECT value FROM system_configurations WHERE key = 'customer_daily_wallet_topup_limit_kobo' LIMIT 1",
    );
    const dailyLimit =
      limitCfg && Number(limitCfg.value) > 0
        ? Number(limitCfg.value)
        : getWalletSettlementDefaults().dailyTopupLimitKobo;
    const todaySumRow = await tx.queryOne<{ total_kobo: string | number }>(
      `SELECT COALESCE(SUM(net_amount_kobo), 0) AS total_kobo
       FROM wallet_transactions
       WHERE wallet_id = $1
         AND transaction_type = 'FUNDING_CREDIT'
         AND created_at >= NOW() - INTERVAL '24 hours'`,
      [va.walletId],
    );
    const dailyVolume = Number(todaySumRow?.total_kobo ?? 0);

    await tx.execute(
      `INSERT INTO payvessel_webhook_events (
         id, event_id, event_type, reference, tracking_reference, account_number,
         amount_kobo, settlement_amount_kobo, fee_kobo, verified, source_ip,
         processing_status, processing_note, payload_json, processed_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE, $10, 'PROCESSED', $11, $12::jsonb, $13)`,
      [
        `pvwh-${crypto.randomUUID()}`,
        normalized.eventId,
        normalized.eventType,
        normalized.reference,
        normalized.trackingReference,
        normalized.accountNumber,
        normalized.amountKobo,
        normalized.settlementAmountKobo,
        normalized.feeKobo,
        params.sourceIp,
        wasFrozen
          ? 'Credited to frozen wallet (remains locked from spending until admin unfreezes)'
          : dailyVolume > dailyLimit
            ? `Credited; daily top-up limit exceeded (${dailyVolume} > ${dailyLimit})`
            : 'Wallet credited cleanly via double-entry ledger',
        JSON.stringify(params.payload),
        nowIso,
      ],
    );

    return {
      kind: 'FUNDED' as const,
      walletId: va.walletId,
      userId: ownerUserId || String(walletRow.owner_id),
      fundingIntentId,
      creditAmountKobo,
      finalFundingStatus,
      wasFrozen,
      dailyLimitBreached: dailyVolume > dailyLimit,
      updatedWallet: posting.updatedWallets.get(va.walletId),
    };
  });

  if (payoutOutcome.kind === 'DUPLICATE') {
    return { ok: true, idempotentDuplicate: true, status: 'DUPLICATE' };
  }

  if (payoutOutcome.kind === 'UNMATCHED') {
    return { ok: true, idempotentDuplicate: false, status: 'UNMATCHED' };
  }

  if (payoutOutcome.kind === 'WITHDRAWAL') {
    publishRealtimeEvent(`org:${payoutOutcome.organisationId}`, 'merchant_wallet:payout_updated', {
      reference: normalized.reference,
    });
    publishRealtimeEvent(`org:${payoutOutcome.organisationId}`, 'merchant_wallet:updated', {
      reason: 'withdrawal_webhook',
    });
    await flushRealtimeBroadcasts();
    return { ok: true, idempotentDuplicate: false, status: 'PROCESSED' };
  }

  // Customer wallet funded
  const nairaFormatted = `₦${(payoutOutcome.creditAmountKobo / 100).toLocaleString('en-NG', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

  await createNotificationSafe({
    userId: payoutOutcome.userId,
    title: 'Nítòsí Wallet funded',
    message:
      payoutOutcome.finalFundingStatus === 'PARTIAL_PAID'
        ? `Partial transfer received: ${nairaFormatted} has been credited to your Nítòsí Wallet.`
        : payoutOutcome.finalFundingStatus === 'OVERPAID'
          ? `Transfer received (overpayment credited): ${nairaFormatted} added to your Nítòsí Wallet.`
          : `${nairaFormatted} has been credited to your Nítòsí Wallet.`,
    category: 'SYSTEM',
  });

  await recordAuditLogSafe({
    actorId: payoutOutcome.userId,
    actorRole: 'SYSTEM',
    action: payoutOutcome.wasFrozen
      ? 'WALLET_FROZEN_CREDIT_RECEIVED'
      : payoutOutcome.dailyLimitBreached
        ? 'WALLET_DAILY_LIMIT_EXCEEDED'
        : 'WALLET_FUNDING_CREDITED',
    entityType: 'WALLET',
    entityId: payoutOutcome.walletId,
    requestId: params.requestId,
    details: `Credited ${nairaFormatted} via PayVessel webhook (${normalized.reference})`,
    metadata: {
      fundingIntentId: payoutOutcome.fundingIntentId,
      amountKobo: payoutOutcome.creditAmountKobo,
      status: payoutOutcome.finalFundingStatus,
    },
  });

  publishRealtimeEvent(`user:${payoutOutcome.userId}`, 'wallet:funding_confirmed', {
    walletId: payoutOutcome.walletId,
    fundingIntentId: payoutOutcome.fundingIntentId,
    amountKobo: payoutOutcome.creditAmountKobo,
    status: payoutOutcome.finalFundingStatus,
    availableBalanceKobo: payoutOutcome.updatedWallet?.availableBalanceKobo ?? null,
  });
  publishRealtimeEvent(`user:${payoutOutcome.userId}`, 'wallet:updated', {
    walletId: payoutOutcome.walletId,
    availableBalanceKobo: payoutOutcome.updatedWallet?.availableBalanceKobo ?? null,
  });
  await flushRealtimeBroadcasts();

  return {
    ok: true,
    idempotentDuplicate: false,
    status: 'PROCESSED',
    walletId: payoutOutcome.walletId,
    fundingIntentId: payoutOutcome.fundingIntentId,
  };
}
