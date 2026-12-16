import crypto from 'node:crypto';
import { getPayVesselConfig } from '../config/env';
import { getDb, toBool, toInt, toIso, withTransaction } from '../db/client';
import { verifyPassword } from '../middleware/auth';
import { ConflictError, ForbiddenError, NotFoundError, UnauthorizedError } from '../middleware/errorHandler';
import type {
  AuthUser,
  BankDirectoryItem,
  MerchantBankAccountRecord,
  MerchantOrderEarningRecord,
  MerchantWalletOverview,
  MerchantWithdrawalRecord,
  WalletRecord,
} from '../../shared/types';
import {
  ensureSystemLedgerAccountsTx,
  ensureWalletWithLedgerAccountsTx,
  mapWalletTransactionRow,
  postBalancedLedgerTransactionTx,
} from './ledgerService';
import {
  getPayVesselBusinessBalance,
  getPayVesselTransferStatus,
  listPayVesselBanks,
  maskIdentifier,
  transferViaPayVessel,
  validatePayVesselBankAccount,
  type PayVesselRequestOptions,
} from './payvesselClient';
import {
  decryptSensitiveValue,
  encryptSensitiveValue,
  hashSensitiveIdentifier,
} from './walletService';
import { getSettlementPolicy } from './walletCheckoutService';
import { recordAuditLogSafe } from './adminService';
import { createNotificationSafe } from './jobScheduler';
import { flushRealtimeBroadcasts, publishRealtimeEvent } from './realtimeService';

// Lightweight 10-minute in-memory cache for PayVessel Nigerian banks directory
let cachedBanks: { fetchedAt: number; banks: BankDirectoryItem[] } | null = null;

function mapBankAccountRow(row: Record<string, unknown>): MerchantBankAccountRecord {
  return {
    id: String(row.id),
    organisationId: String(row.organisation_id),
    businessId: String(row.business_id),
    bankCode: String(row.bank_code),
    bankName: String(row.bank_name),
    maskedAccountNumber: String(row.masked_account_number),
    accountNumberLast4: String(row.account_number_last4),
    accountName: String(row.account_name),
    verificationStatus: row.verification_status as MerchantBankAccountRecord['verificationStatus'],
    verifiedAt: row.verified_at ? toIso(row.verified_at) : null,
    isDefault: toBool(row.is_default),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapEarningRow(row: Record<string, unknown>): MerchantOrderEarningRecord {
  return {
    id: String(row.id),
    orderId: String(row.order_id),
    orderNumber: String(row.order_number || row.order_id),
    businessId: String(row.business_id),
    organisationId: String(row.organisation_id),
    grossSubtotalKobo: toInt(row.gross_subtotal_kobo),
    platformCommissionKobo: toInt(row.platform_commission_kobo),
    netMerchantKobo: toInt(row.net_merchant_kobo),
    refundedCommissionKobo: toInt(row.refunded_commission_kobo),
    refundedMerchantKobo: toInt(row.refunded_merchant_kobo),
    settlementStatus: row.settlement_status as MerchantOrderEarningRecord['settlementStatus'],
    releasedAt: row.released_at ? toIso(row.released_at) : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export function mapWithdrawalRow(row: Record<string, unknown>): MerchantWithdrawalRecord {
  return {
    id: String(row.id),
    organisationId: String(row.organisation_id),
    businessId: String(row.business_id),
    walletId: String(row.wallet_id),
    bankAccountId: String(row.bank_account_id),
    bankName: String(row.bank_name || ''),
    bankCode: String(row.bank_code || ''),
    maskedAccountNumber: String(row.masked_account_number || '******0000'),
    accountName: String(row.account_name || ''),
    reference: String(row.reference),
    providerSessionId: row.provider_session_id ? String(row.provider_session_id) : null,
    amountKobo: toInt(row.amount_kobo),
    feeKobo: toInt(row.fee_kobo),
    totalDebitedKobo: toInt(row.total_debited_kobo),
    status: row.status as MerchantWithdrawalRecord['status'],
    failureReason: row.failure_reason ? String(row.failure_reason) : null,
    narration: String(row.narration || ''),
    requestedBy: String(row.requested_by),
    requestedAt: toIso(row.requested_at),
    completedAt: row.completed_at ? toIso(row.completed_at) : null,
    updatedAt: toIso(row.updated_at),
  };
}

export async function getMerchantBusinessForOrg(organisationId: string): Promise<{
  id: string;
  name: string;
  organisationId: string;
}> {
  const row = await getDb().queryOne<{ id: string; name: string; organisation_id: string }>(
    'SELECT id, name, organisation_id FROM businesses WHERE organisation_id = $1 LIMIT 1',
    [organisationId],
  );
  if (!row) throw new NotFoundError('No business profile found for this merchant organisation.');
  return { id: row.id, name: row.name, organisationId: row.organisation_id };
}

export async function ensureMerchantWallet(businessId: string): Promise<WalletRecord> {
  return withTransaction(async (tx) => {
    await ensureSystemLedgerAccountsTx(tx);
    const { wallet } = await ensureWalletWithLedgerAccountsTx(tx, 'BUSINESS', businessId);
    return wallet;
  });
}

export async function getSupportedNigerianBanks(
  options?: PayVesselRequestOptions,
): Promise<BankDirectoryItem[]> {
  if (!options?.fetchFn && cachedBanks && Date.now() - cachedBanks.fetchedAt < 10 * 60_000) {
    return cachedBanks.banks;
  }
  const banks = await listPayVesselBanks(options);
  if (!options?.fetchFn && banks.length > 0) {
    cachedBanks = { fetchedAt: Date.now(), banks };
  }
  return banks;
}

export async function getMerchantWalletOverview(
  organisationId: string,
): Promise<MerchantWalletOverview> {
  const biz = await getMerchantBusinessForOrg(organisationId);
  const wallet = await ensureMerchantWallet(biz.id);
  const db = getDb();

  const [policy, bankRes, earnRes, wdRes, txRes] = await Promise.all([
    getSettlementPolicy(db),
    db.query(
      `SELECT * FROM merchant_bank_accounts
       WHERE organisation_id = $1 AND business_id = $2
       ORDER BY is_default DESC, created_at DESC`,
      [organisationId, biz.id],
    ),
    db.query(
      `SELECT moe.*, o.order_number
       FROM merchant_order_earnings moe
       JOIN orders o ON o.id = moe.order_id
       WHERE moe.organisation_id = $1
       ORDER BY moe.created_at DESC
       LIMIT 50`,
      [organisationId],
    ),
    db.query(
      `SELECT mw.*, mba.bank_name, mba.bank_code, mba.masked_account_number, mba.account_name
       FROM merchant_withdrawals mw
       JOIN merchant_bank_accounts mba ON mba.id = mw.bank_account_id
       WHERE mw.organisation_id = $1
       ORDER BY mw.requested_at DESC
       LIMIT 40`,
      [organisationId],
    ),
    db.query(
      `SELECT wt.*, o.order_number
       FROM wallet_transactions wt
       LEFT JOIN orders o ON o.id = wt.order_id
       WHERE wt.wallet_id = $1
       ORDER BY wt.created_at DESC
       LIMIT 50`,
      [wallet.id],
    ),
  ]);

  return {
    wallet,
    settlementPolicy: policy,
    bankAccounts: bankRes.rows.map(mapBankAccountRow),
    earnings: earnRes.rows.map(mapEarningRow),
    withdrawals: wdRes.rows.map(mapWithdrawalRow),
    transactions: txRes.rows.map(mapWalletTransactionRow),
    payvesselConfigured: getPayVesselConfig().configured,
  };
}

export async function validateAndSaveMerchantBankAccount(
  actor: AuthUser,
  organisationId: string,
  input: {
    bankCode: string;
    bankName: string;
    accountNumber: string;
    setAsDefault: boolean;
  },
  options?: PayVesselRequestOptions,
): Promise<MerchantBankAccountRecord> {
  const biz = await getMerchantBusinessForOrg(organisationId);
  const validated = await validatePayVesselBankAccount(
    { bankCode: input.bankCode, accountNumber: input.accountNumber },
    options,
  );

  const accountNumberHash = hashSensitiveIdentifier(`${validated.bankCode}:${input.accountNumber}`);
  const encryptedAccountNumber = encryptSensitiveValue(input.accountNumber);
  const maskedAccountNumber = maskIdentifier(input.accountNumber, 4);
  const last4 = input.accountNumber.slice(-4);
  const nowIso = new Date().toISOString();

  const saved = await withTransaction(async (tx) => {
    if (input.setAsDefault) {
      await tx.execute(
        'UPDATE merchant_bank_accounts SET is_default = FALSE, updated_at = $1 WHERE business_id = $2',
        [nowIso, biz.id],
      );
    }

    const existingCountRow = await tx.queryOne<{ cnt: string | number }>(
      'SELECT COUNT(*) AS cnt FROM merchant_bank_accounts WHERE business_id = $1',
      [biz.id],
    );
    const shouldBeDefault = input.setAsDefault || Number(existingCountRow?.cnt ?? 0) === 0;

    const id = `mba-${crypto.randomUUID()}`;
    await tx.execute(
      `INSERT INTO merchant_bank_accounts (
         id, organisation_id, business_id, bank_code, bank_name,
         encrypted_account_number, account_number_hash, masked_account_number, account_number_last4,
         account_name, verification_status, verified_at, is_default, created_by, created_at, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'VERIFIED', $11, $12, $13, $11, $11)
       ON CONFLICT (business_id, bank_code, account_number_hash)
       DO UPDATE SET
         bank_name = EXCLUDED.bank_name,
         account_name = EXCLUDED.account_name,
         encrypted_account_number = EXCLUDED.encrypted_account_number,
         verification_status = 'VERIFIED',
         verified_at = EXCLUDED.verified_at,
         is_default = CASE WHEN EXCLUDED.is_default THEN TRUE ELSE merchant_bank_accounts.is_default END,
         updated_at = EXCLUDED.updated_at`,
      [
        id,
        organisationId,
        biz.id,
        validated.bankCode,
        validated.bankName || input.bankName,
        encryptedAccountNumber,
        accountNumberHash,
        maskedAccountNumber,
        last4,
        validated.accountName,
        nowIso,
        shouldBeDefault,
        actor.id,
      ],
    );

    const row = (await tx.queryOne(
      `SELECT * FROM merchant_bank_accounts
       WHERE business_id = $1 AND bank_code = $2 AND account_number_hash = $3
       LIMIT 1`,
      [biz.id, validated.bankCode, accountNumberHash],
    ))!;

    await recordAuditLogSafe(
      {
        actor,
        action: 'MERCHANT_BANK_ACCOUNT_SAVED',
        entityType: 'MERCHANT_BANK_ACCOUNT',
        entityId: String(row.id),
        requestId: options?.requestId,
        details: `Verified and saved payout bank account ${validated.bankName || input.bankName} (${maskedAccountNumber})`,
        metadata: { bankCode: validated.bankCode, maskedAccountNumber, accountName: validated.accountName },
      },
      tx,
    );

    return mapBankAccountRow(row);
  });

  publishRealtimeEvent(`org:${organisationId}`, 'merchant_wallet:updated', {
    reason: 'bank_account_saved',
  });
  await flushRealtimeBroadcasts();

  return saved;
}

export async function setDefaultMerchantBankAccount(
  actor: AuthUser,
  organisationId: string,
  bankAccountId: string,
  requestId?: string,
): Promise<void> {
  const biz = await getMerchantBusinessForOrg(organisationId);
  const nowIso = new Date().toISOString();

  await withTransaction(async (tx) => {
    const target = await tx.queryOne<{ id: string }>(
      'SELECT id FROM merchant_bank_accounts WHERE id = $1 AND organisation_id = $2 AND business_id = $3 LIMIT 1',
      [bankAccountId, organisationId, biz.id],
    );
    if (!target) throw new NotFoundError('Bank account not found.');

    await tx.execute(
      'UPDATE merchant_bank_accounts SET is_default = FALSE, updated_at = $1 WHERE business_id = $2',
      [nowIso, biz.id],
    );
    await tx.execute(
      'UPDATE merchant_bank_accounts SET is_default = TRUE, updated_at = $1 WHERE id = $2',
      [nowIso, bankAccountId],
    );

    await recordAuditLogSafe(
      {
        actor,
        action: 'MERCHANT_BANK_ACCOUNT_DEFAULT_SET',
        entityType: 'MERCHANT_BANK_ACCOUNT',
        entityId: bankAccountId,
        requestId,
        details: 'Updated default payout bank account',
      },
      tx,
    );
  });
}

export async function removeMerchantBankAccount(
  actor: AuthUser,
  organisationId: string,
  bankAccountId: string,
  requestId?: string,
): Promise<void> {
  const biz = await getMerchantBusinessForOrg(organisationId);
  const db = getDb();

  const existing = await db.queryOne<{ id: string }>(
    'SELECT id FROM merchant_bank_accounts WHERE id = $1 AND organisation_id = $2 AND business_id = $3 LIMIT 1',
    [bankAccountId, organisationId, biz.id],
  );
  if (!existing) throw new NotFoundError('Bank account not found.');

  const referenced = await db.queryOne<{ id: string }>(
    'SELECT id FROM merchant_withdrawals WHERE bank_account_id = $1 LIMIT 1',
    [bankAccountId],
  );
  if (referenced) {
    throw new ConflictError(
      'Cannot delete a bank account that has existing payout history; add a new default account instead.',
    );
  }

  await db.execute('DELETE FROM merchant_bank_accounts WHERE id = $1', [bankAccountId]);
  await recordAuditLogSafe({
    actor,
    action: 'MERCHANT_BANK_ACCOUNT_REMOVED',
    entityType: 'MERCHANT_BANK_ACCOUNT',
    entityId: bankAccountId,
    requestId,
    details: 'Removed payout bank account',
  });
}

async function verifyMerchantPayoutReauth(actor: AuthUser, password: string): Promise<void> {
  const userRow = await getDb().queryOne<{ password_hash: string | null }>(
    'SELECT password_hash FROM users WHERE id = $1 LIMIT 1',
    [actor.id],
  );
  if (!userRow?.password_hash || userRow.password_hash === '!OAUTH_GOOGLE_ONLY!') {
    throw new ForbiddenError(
      'Set an account password before requesting self-service bank payouts.',
    );
  }
  const ok = await verifyPassword(password, userRow.password_hash);
  if (!ok) {
    throw new UnauthorizedError('Incorrect password confirmation for payout request.');
  }
}

export async function requestMerchantWithdrawal(
  actor: AuthUser,
  organisationId: string,
  input: {
    bankAccountId: string;
    amountNaira: number;
    password: string;
    narration?: string;
    idempotencyKey?: string;
  },
  options?: PayVesselRequestOptions,
): Promise<MerchantWithdrawalRecord> {
  if (actor.role !== 'MERCHANT_OWNER' && actor.role !== 'ADMIN') {
    throw new ForbiddenError('Only the merchant owner can initiate bank withdrawals.');
  }

  await verifyMerchantPayoutReauth(actor, input.password);

  const biz = await getMerchantBusinessForOrg(organisationId);
  const amountKobo = Math.round(input.amountNaira * 100);
  if (!Number.isInteger(amountKobo) || amountKobo < 50_000) {
    throw new ConflictError('Minimum payout withdrawal is ₦500.');
  }

  const db = getDb();
  const idempotencyKey = input.idempotencyKey?.trim() || null;
  if (idempotencyKey) {
    const existing = await db.queryOne(
      `SELECT mw.*, mba.bank_name, mba.bank_code, mba.masked_account_number, mba.account_name
       FROM merchant_withdrawals mw
       JOIN merchant_bank_accounts mba ON mba.id = mw.bank_account_id
       WHERE mw.organisation_id = $1 AND mw.idempotency_key = $2
       LIMIT 1`,
      [organisationId, idempotencyKey],
    );
    if (existing) {
      return mapWithdrawalRow(existing);
    }
  }

  // Phase 1: Atomically lock merchant wallet, check balance + freeze status, and RESERVE funds
  const reservation = await withTransaction(async (tx) => {
    await ensureSystemLedgerAccountsTx(tx);
    const ensured = await ensureWalletWithLedgerAccountsTx(tx, 'BUSINESS', biz.id);
    const policy = await getSettlementPolicy(tx);
    const feeKobo = policy.withdrawalFeeKobo;
    const totalDebitedKobo = amountKobo + feeKobo;

    const bankRow = await tx.queryOne<{
      id: string;
      bank_code: string;
      bank_name: string;
      encrypted_account_number: string;
      masked_account_number: string;
      account_name: string;
      verification_status: string;
    }>(
      `SELECT * FROM merchant_bank_accounts
       WHERE id = $1 AND organisation_id = $2 AND business_id = $3
       LIMIT 1`,
      [input.bankAccountId, organisationId, biz.id],
    );
    if (!bankRow) throw new NotFoundError('Selected payout bank account not found.');
    if (bankRow.verification_status !== 'VERIFIED') {
      throw new ConflictError('Selected bank account must be verified before payouts.');
    }

    const walletRow = (await tx.queryOne<{
      status: string;
      freeze_reason: string | null;
      available_balance_kobo: string | number;
    }>('SELECT status, freeze_reason, available_balance_kobo FROM wallets WHERE id = $1 LIMIT 1 FOR UPDATE', [
      ensured.wallet.id,
    ]))!;

    if (walletRow.status !== 'ACTIVE') {
      throw new ConflictError(
        `Merchant wallet is ${walletRow.status.toLowerCase()}${walletRow.freeze_reason ? `: ${walletRow.freeze_reason}` : '.'}`,
      );
    }

    const avail = toInt(walletRow.available_balance_kobo);
    if (avail < totalDebitedKobo) {
      throw new ConflictError(
        `Insufficient withdrawable balance. Need ₦${(totalDebitedKobo / 100).toFixed(2)} (including ₦${(feeKobo / 100).toFixed(2)} transfer fee); available is ₦${(avail / 100).toFixed(2)}.`,
      );
    }

    const withdrawalId = `wdl-${crypto.randomUUID()}`;
    const reference = `PVW-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const nowIso = new Date().toISOString();
    const narration =
      input.narration?.trim() || `Nítòsí payout to ${biz.name} (${reference})`;

    await tx.execute(
      `INSERT INTO merchant_withdrawals (
         id, organisation_id, business_id, wallet_id, bank_account_id,
         reference, idempotency_key, provider, amount_kobo, fee_kobo, total_debited_kobo,
         status, narration, requested_by, requested_at, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'PAYVESSEL', $8, $9, $10, 'PENDING', $11, $12, $13, $13)`,
      [
        withdrawalId,
        organisationId,
        biz.id,
        ensured.wallet.id,
        bankRow.id,
        reference,
        idempotencyKey,
        amountKobo,
        feeKobo,
        totalDebitedKobo,
        narration,
        actor.id,
        nowIso,
      ],
    );

    await postBalancedLedgerTransactionTx(tx, {
      primaryWalletId: ensured.wallet.id,
      transactionType: 'WITHDRAWAL_RESERVE',
      reference: `WDL-RES-${reference}`,
      externalReference: reference,
      amountKobo: totalDebitedKobo,
      feeKobo,
      netAmountKobo: amountKobo,
      direction: 'INTERNAL',
      withdrawalId,
      narration: `Reserved funds for bank withdrawal ${reference}`,
      metadata: {
        bankCode: bankRow.bank_code,
        maskedAccountNumber: bankRow.masked_account_number,
        accountName: bankRow.account_name,
      },
      lines: [
        {
          ledgerAccountId: ensured.ledgerAccounts.availableId,
          entryType: 'DEBIT',
          amountKobo: totalDebitedKobo,
          bucket: 'AVAILABLE',
          walletId: ensured.wallet.id,
        },
        {
          ledgerAccountId: ensured.ledgerAccounts.reservedId,
          entryType: 'CREDIT',
          amountKobo: totalDebitedKobo,
          bucket: 'RESERVED',
          walletId: ensured.wallet.id,
        },
      ],
    });

    return {
      withdrawalId,
      reference,
      walletId: ensured.wallet.id,
      amountKobo,
      feeKobo,
      totalDebitedKobo,
      narration,
      bankCode: bankRow.bank_code,
      accountNumber: decryptSensitiveValue(bankRow.encrypted_account_number),
      accountName: bankRow.account_name,
      maskedAccountNumber: bankRow.masked_account_number,
    };
  });

  // Phase 2: Check live PayVessel business wallet liquidity before initiating transfer
  try {
    const pvBalance = await getPayVesselBusinessBalance(options);
    if (pvBalance.availableKobo < reservation.amountKobo) {
      await releaseFailedWithdrawal(
        reservation,
        `Insufficient PayVessel settlement liquidity (available: ₦${(pvBalance.availableKobo / 100).toFixed(2)})`,
        actor,
        options?.requestId,
      );
      throw new ConflictError(
        'Platform payout clearing balance is temporarily insufficient. Your reserved wallet balance has been released back to your available balance.',
      );
    }

    const transferRes = await transferViaPayVessel(
      {
        amountKobo: reservation.amountKobo,
        accountNumber: reservation.accountNumber,
        bankCode: reservation.bankCode,
        accountName: reservation.accountName,
        narration: reservation.narration,
        reference: reservation.reference,
      },
      options,
    );

    const nowIso = new Date().toISOString();
    if (transferRes.status === 'success') {
      await finalizeSuccessfulWithdrawal(reservation, transferRes.sessionId, transferRes.rawPayload, nowIso);
    } else if (transferRes.status === 'failed') {
      await releaseFailedWithdrawal(reservation, transferRes.message, actor, options?.requestId);
    } else {
      await db.execute(
        `UPDATE merchant_withdrawals
         SET status = 'PROCESSING',
             provider_session_id = $1,
             provider_response_json = $2::jsonb,
             updated_at = $3
         WHERE id = $4`,
        [
          transferRes.sessionId,
          JSON.stringify({ reference: transferRes.reference, status: transferRes.status }),
          nowIso,
          reservation.withdrawalId,
        ],
      );
    }
  } catch (err) {
    if (err instanceof ConflictError && err.message.includes('clearing balance')) {
      throw err;
    }
    const msg = err instanceof Error ? err.message : 'PayVessel payout request failed.';
    // On ambiguous timeout/5xx, keep PROCESSING for transfer-status requery; on hard 4xx/503 config error, release funds cleanly!
    const errCode = (err as { code?: string })?.code;
    if (errCode === 'PAYVESSEL_TIMEOUT' || errCode === 'PAYVESSEL_NETWORK_ERROR') {
      await db.execute(
        `UPDATE merchant_withdrawals
         SET status = 'PROCESSING',
             failure_reason = $1,
             updated_at = $2
         WHERE id = $3`,
        [`Awaiting transfer-status confirmation: ${msg}`.slice(0, 280), new Date().toISOString(), reservation.withdrawalId],
      );
    } else {
      await releaseFailedWithdrawal(reservation, msg, actor, options?.requestId);
    }
  }

  const finalRow = (await db.queryOne(
    `SELECT mw.*, mba.bank_name, mba.bank_code, mba.masked_account_number, mba.account_name
     FROM merchant_withdrawals mw
     JOIN merchant_bank_accounts mba ON mba.id = mw.bank_account_id
     WHERE mw.id = $1 LIMIT 1`,
    [reservation.withdrawalId],
  ))!;

  publishRealtimeEvent(`org:${organisationId}`, 'merchant_wallet:payout_updated', {
    withdrawalId: reservation.withdrawalId,
    status: String(finalRow.status),
  });
  publishRealtimeEvent(`org:${organisationId}`, 'merchant_wallet:updated', {
    walletId: reservation.walletId,
  });
  await flushRealtimeBroadcasts();

  return mapWithdrawalRow(finalRow);
}

async function finalizeSuccessfulWithdrawal(
  reservation: {
    withdrawalId: string;
    reference: string;
    walletId: string;
    amountKobo: number;
    feeKobo: number;
    totalDebitedKobo: number;
  },
  sessionId: string | null,
  rawPayload: Record<string, unknown>,
  nowIso: string,
): Promise<void> {
  await withTransaction(async (tx) => {
    const wd = await tx.queryOne<{ status: string; business_id: string; organisation_id: string; requested_by: string }>(
      'SELECT status, business_id, organisation_id, requested_by FROM merchant_withdrawals WHERE id = $1 LIMIT 1 FOR UPDATE',
      [reservation.withdrawalId],
    );
    if (!wd || wd.status === 'SUCCESS' || wd.status === 'FAILED') return;

    const sysAccounts = await ensureSystemLedgerAccountsTx(tx);
    const ensured = await ensureWalletWithLedgerAccountsTx(tx, 'BUSINESS', wd.business_id);

    const lines = [
      {
        ledgerAccountId: ensured.ledgerAccounts.reservedId,
        entryType: 'DEBIT' as const,
        amountKobo: reservation.totalDebitedKobo,
        bucket: 'RESERVED' as const,
        walletId: reservation.walletId,
      },
      {
        ledgerAccountId: sysAccounts.PAYVESSEL_PAYOUT_CLEARING,
        entryType: 'CREDIT' as const,
        amountKobo: reservation.amountKobo,
        bucket: 'PLATFORM' as const,
      },
    ];
    if (reservation.feeKobo > 0) {
      lines.push({
        ledgerAccountId: sysAccounts.PLATFORM_REVENUE,
        entryType: 'CREDIT' as const,
        amountKobo: reservation.feeKobo,
        bucket: 'PLATFORM' as const,
      });
    }

    await postBalancedLedgerTransactionTx(tx, {
      primaryWalletId: reservation.walletId,
      transactionType: 'WITHDRAWAL_FINALIZE',
      reference: `WDL-FIN-${reservation.reference}`,
      externalReference: reservation.reference,
      amountKobo: reservation.totalDebitedKobo,
      feeKobo: reservation.feeKobo,
      netAmountKobo: reservation.amountKobo,
      direction: 'DEBIT',
      withdrawalId: reservation.withdrawalId,
      narration: `Bank payout completed (${reservation.reference})`,
      allowFrozenCredit: true,
      lines,
    });

    await tx.execute(
      `UPDATE merchant_withdrawals
       SET status = 'SUCCESS',
           provider_session_id = COALESCE($1, provider_session_id),
           provider_response_json = $2::jsonb,
           completed_at = $3,
           updated_at = $3
       WHERE id = $4`,
      [
        sessionId,
        JSON.stringify({ status: 'SUCCESS', sessionId }),
        nowIso,
        reservation.withdrawalId,
      ],
    );
  });
}

async function releaseFailedWithdrawal(
  reservation: {
    withdrawalId: string;
    reference: string;
    walletId: string;
    totalDebitedKobo: number;
  },
  reason: string,
  actor: AuthUser,
  requestId?: string,
): Promise<void> {
  const nowIso = new Date().toISOString();
  await withTransaction(async (tx) => {
    const wd = await tx.queryOne<{ status: string; business_id: string }>(
      'SELECT status, business_id FROM merchant_withdrawals WHERE id = $1 LIMIT 1 FOR UPDATE',
      [reservation.withdrawalId],
    );
    if (!wd || wd.status === 'SUCCESS' || wd.status === 'FAILED') return;

    const ensured = await ensureWalletWithLedgerAccountsTx(tx, 'BUSINESS', wd.business_id);

    await postBalancedLedgerTransactionTx(tx, {
      primaryWalletId: reservation.walletId,
      transactionType: 'WITHDRAWAL_RELEASE',
      reference: `WDL-REL-${reservation.reference}`,
      externalReference: reservation.reference,
      amountKobo: reservation.totalDebitedKobo,
      feeKobo: 0,
      netAmountKobo: reservation.totalDebitedKobo,
      direction: 'CREDIT',
      withdrawalId: reservation.withdrawalId,
      narration: `Withdrawal failed; reserved funds restored (${reservation.reference})`,
      allowFrozenCredit: true,
      lines: [
        {
          ledgerAccountId: ensured.ledgerAccounts.reservedId,
          entryType: 'DEBIT',
          amountKobo: reservation.totalDebitedKobo,
          bucket: 'RESERVED',
          walletId: reservation.walletId,
        },
        {
          ledgerAccountId: ensured.ledgerAccounts.availableId,
          entryType: 'CREDIT',
          amountKobo: reservation.totalDebitedKobo,
          bucket: 'AVAILABLE',
          walletId: reservation.walletId,
        },
      ],
    });

    await tx.execute(
      `UPDATE merchant_withdrawals
       SET status = 'FAILED',
           failure_reason = $1,
           updated_at = $2
       WHERE id = $3`,
      [reason.slice(0, 280), nowIso, reservation.withdrawalId],
    );

    await recordAuditLogSafe(
      {
        actor,
        action: 'MERCHANT_WITHDRAWAL_FAILED',
        entityType: 'MERCHANT_WITHDRAWAL',
        entityId: reservation.withdrawalId,
        requestId,
        details: `Withdrawal ${reservation.reference} failed and reserved funds returned: ${reason}`,
      },
      tx,
    );
  });
}

export async function refreshMerchantWithdrawalStatus(
  actor: AuthUser,
  withdrawalId: string,
  organisationIdScope?: string,
  options?: PayVesselRequestOptions,
): Promise<MerchantWithdrawalRecord> {
  const db = getDb();
  const row = await db.queryOne<{
    id: string;
    organisation_id: string;
    business_id: string;
    wallet_id: string;
    reference: string;
    provider_session_id: string | null;
    amount_kobo: number;
    fee_kobo: number;
    total_debited_kobo: number;
    status: string;
  }>('SELECT * FROM merchant_withdrawals WHERE id = $1 LIMIT 1', [withdrawalId]);

  if (!row) throw new NotFoundError('Withdrawal record not found.');
  if (actor.role !== 'ADMIN' && (!organisationIdScope || row.organisation_id !== organisationIdScope)) {
    throw new ForbiddenError('Cannot inspect another merchant’s payout.');
  }

  if (row.status === 'PENDING' || row.status === 'PROCESSING') {
    const pvStatus = await getPayVesselTransferStatus(
      { reference: row.reference, sessionId: row.provider_session_id || undefined },
      options,
    );
    const nowIso = new Date().toISOString();

    if (pvStatus.status === 'success') {
      await finalizeSuccessfulWithdrawal(
        {
          withdrawalId: row.id,
          reference: row.reference,
          walletId: row.wallet_id,
          amountKobo: toInt(row.amount_kobo),
          feeKobo: toInt(row.fee_kobo),
          totalDebitedKobo: toInt(row.total_debited_kobo),
        },
        pvStatus.sessionId,
        pvStatus.rawPayload,
        nowIso,
      );
    } else if (pvStatus.status === 'failed') {
      await releaseFailedWithdrawal(
        {
          withdrawalId: row.id,
          reference: row.reference,
          walletId: row.wallet_id,
          totalDebitedKobo: toInt(row.total_debited_kobo),
        },
        pvStatus.message,
        actor,
        options?.requestId,
      );
    }
  }

  const updated = (await db.queryOne(
    `SELECT mw.*, mba.bank_name, mba.bank_code, mba.masked_account_number, mba.account_name
     FROM merchant_withdrawals mw
     JOIN merchant_bank_accounts mba ON mba.id = mw.bank_account_id
     WHERE mw.id = $1 LIMIT 1`,
    [withdrawalId],
  ))!;

  publishRealtimeEvent(`org:${row.organisation_id}`, 'merchant_wallet:payout_updated', {
    withdrawalId: row.id,
    status: String(updated.status),
  });
  await flushRealtimeBroadcasts();

  return mapWithdrawalRow(updated);
}
