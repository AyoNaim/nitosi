import crypto from 'node:crypto';
import { getPayVesselConfig } from '../config/env';
import { getDb, toBool, toInt, toIso, withTransaction } from '../db/client';
import { ConflictError, ForbiddenError, NotFoundError } from '../middleware/errorHandler';
import type {
  AdminWalletFinancialOverview,
  AuthUser,
  WalletAdjustmentRequestRecord,
  WalletOwnerType,
  WalletReconciliationReport,
  WalletRecord,
} from '../../shared/types';
import {
  ensureSystemLedgerAccountsTx,
  ensureWalletWithLedgerAccountsTx,
  mapWalletRow,
  postBalancedLedgerTransactionTx,
} from './ledgerService';
import { getPayVesselBusinessBalance, type PayVesselRequestOptions } from './payvesselClient';
import { mapWithdrawalRow } from './merchantPayoutService';
import { recordAuditLogSafe } from './adminService';
import { createNotificationSafe } from './jobScheduler';
import { flushRealtimeBroadcasts, publishRealtimeEvent } from './realtimeService';

export async function getAdminWalletFinancialOverview(
  options?: { includeLiveBalance?: boolean } & PayVesselRequestOptions,
): Promise<AdminWalletFinancialOverview> {
  const db = getDb();
  const pvConfig = getPayVesselConfig();

  const [
    walletsRes,
    intentsRes,
    withdrawalsRes,
    webhooksRes,
    adjustmentsRes,
    unbalancedCountRes,
    fundingSumRes,
    withdrawalSumRes,
  ] = await Promise.all([
    db.query(
      `SELECT w.*,
              CASE
                WHEN w.owner_type = 'CUSTOMER' THEN COALESCE(u.full_name, w.owner_id)
                WHEN w.owner_type = 'BUSINESS' THEN COALESCE(b.name, w.owner_id)
                ELSE w.owner_id
              END AS owner_name,
              CASE
                WHEN w.owner_type = 'CUSTOMER' THEN u.email
                WHEN w.owner_type = 'BUSINESS' THEN b.email
                ELSE NULL
              END AS owner_email
       FROM wallets w
       LEFT JOIN users u ON w.owner_type = 'CUSTOMER' AND u.id = w.owner_id
       LEFT JOIN businesses b ON w.owner_type = 'BUSINESS' AND b.id = w.owner_id
       ORDER BY (w.available_balance_kobo + w.pending_balance_kobo + w.reserved_balance_kobo) DESC, w.updated_at DESC
       LIMIT 100`,
    ),
    db.query(
      `SELECT wfi.*, va.bank_code, va.bank_name, va.account_number, va.account_name,
              u.full_name AS customer_name, u.email AS customer_email
       FROM wallet_funding_intents wfi
       LEFT JOIN virtual_accounts va ON va.id = wfi.virtual_account_id
       LEFT JOIN users u ON u.id = wfi.user_id
       ORDER BY wfi.created_at DESC
       LIMIT 60`,
    ),
    db.query(
      `SELECT mw.*, mba.bank_name, mba.bank_code, mba.masked_account_number, mba.account_name,
              b.name AS business_name
       FROM merchant_withdrawals mw
       JOIN merchant_bank_accounts mba ON mba.id = mw.bank_account_id
       JOIN businesses b ON b.id = mw.business_id
       ORDER BY mw.requested_at DESC
       LIMIT 60`,
    ),
    db.query(
      `SELECT *
       FROM payvessel_webhook_events
       ORDER BY processed_at DESC
       LIMIT 60`,
    ),
    db.query(
      `SELECT wa.*, w.owner_type, w.owner_id,
              CASE
                WHEN w.owner_type = 'CUSTOMER' THEN COALESCE(ou.full_name, w.owner_id)
                WHEN w.owner_type = 'BUSINESS' THEN COALESCE(ob.name, w.owner_id)
                ELSE w.owner_id
              END AS owner_label,
              req_u.email AS requested_by_email,
              app_u.email AS approved_by_email
       FROM wallet_adjustments wa
       JOIN wallets w ON w.id = wa.wallet_id
       LEFT JOIN users ou ON w.owner_type = 'CUSTOMER' AND ou.id = w.owner_id
       LEFT JOIN businesses ob ON w.owner_type = 'BUSINESS' AND ob.id = w.owner_id
       LEFT JOIN users req_u ON req_u.id = wa.requested_by
       LEFT JOIN users app_u ON app_u.id = wa.approved_by
       ORDER BY CASE WHEN wa.status = 'PENDING_APPROVAL' THEN 0 ELSE 1 END, wa.created_at DESC
       LIMIT 50`,
    ),
    db.queryOne<{ cnt: string | number }>(
      `SELECT COUNT(*) AS cnt FROM (
         SELECT transaction_id
         FROM ledger_entries
         GROUP BY transaction_id
         HAVING SUM(CASE WHEN entry_type = 'DEBIT' THEN amount_kobo ELSE 0 END)
             <> SUM(CASE WHEN entry_type = 'CREDIT' THEN amount_kobo ELSE 0 END)
       ) bad`,
    ),
    db.queryOne<{ total: string | number }>(
      `SELECT COALESCE(SUM(settlement_amount_kobo), 0) AS total
       FROM wallet_funding_intents
       WHERE status IN ('SETTLED', 'PARTIAL_PAID', 'OVERPAID')`,
    ),
    db.queryOne<{ total: string | number }>(
      `SELECT COALESCE(SUM(amount_kobo), 0) AS total
       FROM merchant_withdrawals
       WHERE status = 'SUCCESS'`,
    ),
  ]);

  let customerAvailableKobo = 0;
  let merchantAvailableKobo = 0;
  let merchantPendingKobo = 0;
  let merchantReservedKobo = 0;

  const wallets = walletsRes.rows.map((r) => {
    const mapped = mapWalletRow(r);
    if (mapped.ownerType === 'CUSTOMER') {
      customerAvailableKobo += mapped.availableBalanceKobo;
    } else if (mapped.ownerType === 'BUSINESS') {
      merchantAvailableKobo += mapped.availableBalanceKobo;
      merchantPendingKobo += mapped.pendingBalanceKobo;
      merchantReservedKobo += mapped.reservedBalanceKobo;
    }
    return {
      ...mapped,
      ownerName: String(r.owner_name || mapped.ownerId),
      ownerEmail: r.owner_email ? String(r.owner_email) : null,
    };
  });

  let liveBalance:
    | {
        availableKobo: number | null;
        ledgerKobo: number | null;
        error: string | null;
      }
    | undefined;

  if (options?.includeLiveBalance) {
    if (!pvConfig.configured) {
      liveBalance = {
        availableKobo: null,
        ledgerKobo: null,
        error: 'PayVessel credentials are not configured on the server.',
      };
    } else {
      try {
        const bal = await getPayVesselBusinessBalance(options);
        liveBalance = {
          availableKobo: bal.availableKobo,
          ledgerKobo: bal.ledgerKobo,
          error: null,
        };
      } catch (err) {
        liveBalance = {
          availableKobo: null,
          ledgerKobo: null,
          error: err instanceof Error ? err.message : 'Unable to fetch PayVessel balance.',
        };
      }
    }
  }

  return {
    payvesselStatus: {
      configured: pvConfig.configured,
      webhookConfigured: pvConfig.webhookConfigured,
      environment: pvConfig.environment,
      baseUrl: pvConfig.baseUrl,
      liveBalance,
    },
    totals: {
      customerAvailableKobo,
      merchantAvailableKobo,
      merchantPendingKobo,
      merchantReservedKobo,
      platformLiabilityKobo:
        customerAvailableKobo + merchantAvailableKobo + merchantPendingKobo + merchantReservedKobo,
      settledFundingVolumeKobo: toInt(fundingSumRes?.total ?? 0),
      completedWithdrawalsKobo: toInt(withdrawalSumRes?.total ?? 0),
      unbalancedTransactionsCount: toInt(unbalancedCountRes?.cnt ?? 0),
    },
    wallets,
    fundingIntents: intentsRes.rows.map((r) => ({
      id: String(r.id),
      walletId: String(r.wallet_id),
      userId: String(r.user_id),
      virtualAccountId: r.virtual_account_id ? String(r.virtual_account_id) : null,
      reference: String(r.reference),
      expectedAmountKobo: toInt(r.expected_amount_kobo),
      receivedAmountKobo: toInt(r.received_amount_kobo),
      settlementAmountKobo: toInt(r.settlement_amount_kobo),
      feeKobo: toInt(r.fee_kobo),
      status: r.status as AdminWalletFinancialOverview['fundingIntents'][number]['status'],
      paymentChannel: String(r.payment_channel || 'PAYVESSEL_DYNAMIC'),
      providerTrackingRef: r.provider_tracking_ref ? String(r.provider_tracking_ref) : null,
      bankCode: r.bank_code ? String(r.bank_code) : null,
      bankName: r.bank_name ? String(r.bank_name) : null,
      accountNumber: r.account_number ? String(r.account_number) : null,
      accountName: r.account_name ? String(r.account_name) : null,
      expiresAt: r.expires_at ? toIso(r.expires_at) : null,
      settledAt: r.settled_at ? toIso(r.settled_at) : null,
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at),
      customerName: String(r.customer_name || r.user_id),
      customerEmail: r.customer_email ? String(r.customer_email) : null,
    })),
    withdrawals: withdrawalsRes.rows.map((r) => ({
      ...mapWithdrawalRow(r),
      businessName: String(r.business_name || r.business_id),
    })),
    webhookEvents: webhooksRes.rows.map((r) => ({
      id: String(r.id),
      eventId: String(r.event_id),
      eventType: String(r.event_type),
      reference: String(r.reference),
      trackingReference: r.tracking_reference ? String(r.tracking_reference) : null,
      amountKobo: toInt(r.amount_kobo),
      verified: toBool(r.verified),
      processingStatus: String(r.processing_status),
      processingNote: r.processing_note ? String(r.processing_note) : null,
      processedAt: toIso(r.processed_at),
    })),
    adjustments: adjustmentsRes.rows.map(
      (r): WalletAdjustmentRequestRecord => ({
        id: String(r.id),
        walletId: String(r.wallet_id),
        ownerType: r.owner_type as WalletOwnerType,
        ownerLabel: String(r.owner_label || r.owner_id),
        direction: r.direction as 'CREDIT' | 'DEBIT',
        amountKobo: toInt(r.amount_kobo),
        reason: String(r.reason),
        reference: String(r.reference),
        status: r.status as WalletAdjustmentRequestRecord['status'],
        requestedBy: String(r.requested_by),
        requestedByEmail: String(r.requested_by_email || r.requested_by),
        approvedBy: r.approved_by ? String(r.approved_by) : null,
        approvedByEmail: r.approved_by_email ? String(r.approved_by_email) : null,
        approvalNote: r.approval_note ? String(r.approval_note) : null,
        createdAt: toIso(r.created_at),
        resolvedAt: r.resolved_at ? toIso(r.resolved_at) : null,
      }),
    ),
  };
}

export async function runWalletAndPayVesselReconciliation(
  actor: AuthUser,
  options?: { persistSnapshot?: boolean } & PayVesselRequestOptions,
): Promise<WalletReconciliationReport> {
  const db = getDb();

  const [unbalancedRes, driftRes, unmatchedRes, stuckWdRes, liabilityRes] = await Promise.all([
    db.query<{
      transaction_id: string;
      reference: string;
      debit_total: string | number;
      credit_total: string | number;
    }>(
      `SELECT wt.id AS transaction_id, wt.reference,
              SUM(CASE WHEN le.entry_type = 'DEBIT' THEN le.amount_kobo ELSE 0 END) AS debit_total,
              SUM(CASE WHEN le.entry_type = 'CREDIT' THEN le.amount_kobo ELSE 0 END) AS credit_total
       FROM wallet_transactions wt
       JOIN ledger_entries le ON le.transaction_id = wt.id
       GROUP BY wt.id, wt.reference
       HAVING SUM(CASE WHEN le.entry_type = 'DEBIT' THEN le.amount_kobo ELSE 0 END)
           <> SUM(CASE WHEN le.entry_type = 'CREDIT' THEN le.amount_kobo ELSE 0 END)`,
    ),
    db.query<{
      wallet_id: string;
      owner_type: string;
      owner_id: string;
      materialized_total: string | number;
      ledger_net: string | number;
    }>(
      `SELECT w.id AS wallet_id, w.owner_type, w.owner_id,
              (w.available_balance_kobo + w.pending_balance_kobo + w.reserved_balance_kobo) AS materialized_total,
              COALESCE(SUM(CASE WHEN le.entry_type = 'CREDIT' THEN le.amount_kobo ELSE -le.amount_kobo END), 0) AS ledger_net
       FROM wallets w
       LEFT JOIN ledger_accounts la ON la.wallet_id = w.id
       LEFT JOIN ledger_entries le ON le.ledger_account_id = la.id
       GROUP BY w.id, w.owner_type, w.owner_id, w.available_balance_kobo, w.pending_balance_kobo, w.reserved_balance_kobo
       HAVING (w.available_balance_kobo + w.pending_balance_kobo + w.reserved_balance_kobo)
           <> COALESCE(SUM(CASE WHEN le.entry_type = 'CREDIT' THEN le.amount_kobo ELSE -le.amount_kobo END), 0)`,
    ),
    db.query<{
      id: string;
      reference: string;
      tracking_reference: string | null;
      amount_kobo: string | number;
      processing_note: string | null;
      processed_at: unknown;
    }>(
      `SELECT id, reference, tracking_reference, amount_kobo, processing_note, processed_at
       FROM payvessel_webhook_events
       WHERE processing_status = 'UNMATCHED'
       ORDER BY processed_at DESC
       LIMIT 50`,
    ),
    db.query<{
      id: string;
      reference: string;
      business_id: string;
      amount_kobo: string | number;
      status: string;
      requested_at: unknown;
    }>(
      `SELECT id, reference, business_id, amount_kobo, status, requested_at
       FROM merchant_withdrawals
       WHERE status IN ('PENDING', 'PROCESSING')
         AND requested_at < NOW() - INTERVAL '10 minutes'
       ORDER BY requested_at ASC
       LIMIT 50`,
    ),
    db.queryOne<{ total_liability: string | number }>(
      `SELECT COALESCE(SUM(available_balance_kobo + pending_balance_kobo + reserved_balance_kobo), 0) AS total_liability
       FROM wallets
       WHERE owner_type IN ('CUSTOMER', 'BUSINESS')`,
    ),
  ]);

  const platformTotalLiabilityKobo = toInt(liabilityRes?.total_liability ?? 0);
  const pvConfig = getPayVesselConfig();

  let payvesselBalanceComparison: WalletReconciliationReport['payvesselBalanceComparison'] = {
    attempted: false,
    availableKobo: null,
    ledgerKobo: null,
    platformTotalLiabilityKobo,
    varianceKobo: null,
    error: pvConfig.configured ? null : 'PayVessel credentials are not configured on the server.',
  };

  if (pvConfig.configured || options?.fetchFn) {
    try {
      const bal = await getPayVesselBusinessBalance(options);
      payvesselBalanceComparison = {
        attempted: true,
        availableKobo: bal.availableKobo,
        ledgerKobo: bal.ledgerKobo,
        platformTotalLiabilityKobo,
        varianceKobo: bal.availableKobo - platformTotalLiabilityKobo,
        error: null,
      };
    } catch (err) {
      payvesselBalanceComparison = {
        attempted: true,
        availableKobo: null,
        ledgerKobo: null,
        platformTotalLiabilityKobo,
        varianceKobo: null,
        error: err instanceof Error ? err.message : 'Unable to query PayVessel wallet balance.',
      };
    }
  }

  const unbalancedJournalTransactions = unbalancedRes.rows.map((r) => ({
    transactionId: String(r.transaction_id),
    reference: String(r.reference),
    debitTotalKobo: toInt(r.debit_total),
    creditTotalKobo: toInt(r.credit_total),
  }));

  const walletLedgerDrifts = driftRes.rows.map((r) => {
    const materializedTotalKobo = toInt(r.materialized_total);
    const ledgerNetKobo = toInt(r.ledger_net);
    return {
      walletId: String(r.wallet_id),
      ownerType: String(r.owner_type),
      ownerId: String(r.owner_id),
      materializedTotalKobo,
      ledgerNetKobo,
      driftKobo: materializedTotalKobo - ledgerNetKobo,
    };
  });

  const unmatchedFundingEvents = unmatchedRes.rows.map((r) => ({
    id: String(r.id),
    reference: String(r.reference),
    trackingReference: r.tracking_reference ? String(r.tracking_reference) : null,
    amountKobo: toInt(r.amount_kobo),
    processingNote: r.processing_note ? String(r.processing_note) : null,
    processedAt: toIso(r.processed_at),
  }));

  const stuckWithdrawals = stuckWdRes.rows.map((r) => ({
    id: String(r.id),
    reference: String(r.reference),
    businessId: String(r.business_id),
    amountKobo: toInt(r.amount_kobo),
    status: String(r.status),
    requestedAt: toIso(r.requested_at),
  }));

  const healthy =
    unbalancedJournalTransactions.length === 0 &&
    walletLedgerDrifts.length === 0 &&
    unmatchedFundingEvents.length === 0;

  const report: WalletReconciliationReport = {
    checkedAt: new Date().toISOString(),
    healthy,
    unbalancedJournalTransactions,
    walletLedgerDrifts,
    unmatchedFundingEvents,
    stuckWithdrawals,
    payvesselBalanceComparison,
  };

  if (options?.persistSnapshot !== false) {
    await db.execute(
      `INSERT INTO payvessel_reconciliation_snapshots (
         id, checked_by, healthy, payvessel_available_kobo, payvessel_ledger_kobo,
         platform_liability_kobo, variance_kobo, summary_json, created_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
      [
        `rec-${crypto.randomUUID()}`,
        actor.id,
        healthy,
        payvesselBalanceComparison.availableKobo,
        payvesselBalanceComparison.ledgerKobo,
        platformTotalLiabilityKobo,
        payvesselBalanceComparison.varianceKobo,
        JSON.stringify(report),
        report.checkedAt,
      ],
    );
  }

  return report;
}

export async function adminToggleWalletFreeze(
  actor: AuthUser,
  walletId: string,
  input: { frozen: boolean; reason: string },
  requestId?: string,
): Promise<WalletRecord> {
  const nowIso = new Date().toISOString();
  const updated = await withTransaction(async (tx) => {
    const existing = await tx.queryOne('SELECT * FROM wallets WHERE id = $1 LIMIT 1 FOR UPDATE', [walletId]);
    if (!existing) throw new NotFoundError('Wallet not found.');

    const nextStatus = input.frozen ? 'FROZEN' : 'ACTIVE';
    await tx.execute(
      `UPDATE wallets
       SET status = $1,
           freeze_reason = $2,
           frozen_by = $3,
           frozen_at = $4,
           updated_at = $5
       WHERE id = $6`,
      [
        nextStatus,
        input.frozen ? input.reason : null,
        input.frozen ? actor.id : null,
        input.frozen ? nowIso : null,
        nowIso,
        walletId,
      ],
    );

    const row = (await tx.queryOne('SELECT * FROM wallets WHERE id = $1 LIMIT 1', [walletId]))!;
    await recordAuditLogSafe(
      {
        actor,
        action: input.frozen ? 'WALLET_FROZEN' : 'WALLET_UNFROZEN',
        entityType: 'WALLET',
        entityId: walletId,
        requestId,
        details: `${input.frozen ? 'Froze' : 'Unfroze'} wallet ${walletId}: ${input.reason}`,
      },
      tx,
    );
    return mapWalletRow(row);
  });

  if (updated.ownerType === 'CUSTOMER') {
    publishRealtimeEvent(`user:${updated.ownerId}`, 'wallet:updated', {
      walletId: updated.id,
      status: updated.status,
    });
  } else if (updated.ownerType === 'BUSINESS') {
    const biz = await getDb().queryOne<{ organisation_id: string }>(
      'SELECT organisation_id FROM businesses WHERE id = $1 LIMIT 1',
      [updated.ownerId],
    );
    if (biz) {
      publishRealtimeEvent(`org:${biz.organisation_id}`, 'merchant_wallet:updated', {
        walletId: updated.id,
        status: updated.status,
      });
    }
  }
  await flushRealtimeBroadcasts();

  return updated;
}

export async function adminCreateWalletAdjustmentRequest(
  actor: AuthUser,
  input: {
    walletId: string;
    direction: 'CREDIT' | 'DEBIT';
    amountNaira: number;
    reason: string;
  },
  requestId?: string,
): Promise<WalletAdjustmentRequestRecord> {
  const amountKobo = Math.round(input.amountNaira * 100);
  if (!Number.isInteger(amountKobo) || amountKobo <= 0) {
    throw new ConflictError('Adjustment amount must be positive.');
  }

  const db = getDb();
  const wallet = await db.queryOne('SELECT * FROM wallets WHERE id = $1 LIMIT 1', [input.walletId]);
  if (!wallet) throw new NotFoundError('Target wallet not found.');

  if (input.direction === 'DEBIT' && toInt(wallet.available_balance_kobo) < amountKobo) {
    throw new ConflictError('Target wallet available balance is less than the requested debit adjustment.');
  }

  const id = `wadj-${crypto.randomUUID()}`;
  const reference = `ADJ-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const nowIso = new Date().toISOString();

  await db.execute(
    `INSERT INTO wallet_adjustments (
       id, wallet_id, direction, amount_kobo, reason, reference, status, requested_by, created_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, 'PENDING_APPROVAL', $7, $8)`,
    [id, input.walletId, input.direction, amountKobo, input.reason, reference, actor.id, nowIso],
  );

  await recordAuditLogSafe({
    actor,
    action: 'WALLET_ADJUSTMENT_REQUESTED',
    entityType: 'WALLET_ADJUSTMENT',
    entityId: id,
    requestId,
    details: `Requested dual-approval ${input.direction} adjustment of ₦${(amountKobo / 100).toFixed(2)} on wallet ${input.walletId}: ${input.reason}`,
  });

  return {
    id,
    walletId: input.walletId,
    ownerType: wallet.owner_type as WalletOwnerType,
    ownerLabel: String(wallet.owner_id),
    direction: input.direction,
    amountKobo,
    reason: input.reason,
    reference,
    status: 'PENDING_APPROVAL',
    requestedBy: actor.id,
    requestedByEmail: actor.email,
    approvedBy: null,
    approvedByEmail: null,
    approvalNote: null,
    createdAt: nowIso,
    resolvedAt: null,
  };
}

export async function adminResolveWalletAdjustmentRequest(
  actor: AuthUser,
  adjustmentId: string,
  input: { decision: 'APPROVE' | 'REJECT'; note: string },
  requestId?: string,
): Promise<WalletAdjustmentRequestRecord> {
  const nowIso = new Date().toISOString();

  const resolved = await withTransaction(async (tx) => {
    const reqRow = await tx.queryOne<{
      id: string;
      wallet_id: string;
      direction: 'CREDIT' | 'DEBIT';
      amount_kobo: number;
      reason: string;
      reference: string;
      status: string;
      requested_by: string;
      created_at: unknown;
    }>('SELECT * FROM wallet_adjustments WHERE id = $1 LIMIT 1 FOR UPDATE', [adjustmentId]);

    if (!reqRow) throw new NotFoundError('Wallet adjustment request not found.');
    if (reqRow.status !== 'PENDING_APPROVAL') {
      throw new ConflictError(`Adjustment request has already been ${reqRow.status.toLowerCase()}.`);
    }
    if (reqRow.requested_by === actor.id) {
      throw new ForbiddenError(
        'Dual-approval control: a second administrator must approve or reject this manual adjustment.',
      );
    }

    let walletTxId: string | null = null;
    const walletRow = (await tx.queryOne('SELECT * FROM wallets WHERE id = $1 LIMIT 1 FOR UPDATE', [
      reqRow.wallet_id,
    ]))!;

    if (input.decision === 'APPROVE') {
      const sysAccounts = await ensureSystemLedgerAccountsTx(tx);
      const ensured = await ensureWalletWithLedgerAccountsTx(
        tx,
        walletRow.owner_type as WalletOwnerType,
        String(walletRow.owner_id),
      );
      const amt = toInt(reqRow.amount_kobo);

      const lines =
        reqRow.direction === 'CREDIT'
          ? [
              {
                ledgerAccountId: sysAccounts.ADMIN_ADJUSTMENT_OFFSET,
                entryType: 'DEBIT' as const,
                amountKobo: amt,
                bucket: 'PLATFORM' as const,
              },
              {
                ledgerAccountId: ensured.ledgerAccounts.availableId,
                entryType: 'CREDIT' as const,
                amountKobo: amt,
                bucket: 'AVAILABLE' as const,
                walletId: ensured.wallet.id,
              },
            ]
          : [
              {
                ledgerAccountId: ensured.ledgerAccounts.availableId,
                entryType: 'DEBIT' as const,
                amountKobo: amt,
                bucket: 'AVAILABLE' as const,
                walletId: ensured.wallet.id,
              },
              {
                ledgerAccountId: sysAccounts.ADMIN_ADJUSTMENT_OFFSET,
                entryType: 'CREDIT' as const,
                amountKobo: amt,
                bucket: 'PLATFORM' as const,
              },
            ];

      const posting = await postBalancedLedgerTransactionTx(tx, {
        primaryWalletId: ensured.wallet.id,
        transactionType:
          reqRow.direction === 'CREDIT' ? 'ADMIN_ADJUSTMENT_CREDIT' : 'ADMIN_ADJUSTMENT_DEBIT',
        reference: reqRow.reference,
        amountKobo: amt,
        feeKobo: 0,
        netAmountKobo: amt,
        direction: reqRow.direction,
        allowFrozenCredit: reqRow.direction === 'CREDIT',
        narration: `Admin dual-approved ${reqRow.direction.toLowerCase()}: ${reqRow.reason}`,
        metadata: {
          adjustmentId,
          requestedBy: reqRow.requested_by,
          approvedBy: actor.id,
          approvalNote: input.note,
        },
        lines,
      });
      walletTxId = posting.transaction.id;
    }

    const nextStatus = input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    await tx.execute(
      `UPDATE wallet_adjustments
       SET status = $1,
           approved_by = $2,
           approval_note = $3,
           wallet_transaction_id = $4,
           resolved_at = $5
       WHERE id = $6`,
      [nextStatus, actor.id, input.note, walletTxId, nowIso, adjustmentId],
    );

    await recordAuditLogSafe(
      {
        actor,
        action:
          input.decision === 'APPROVE'
            ? 'WALLET_ADJUSTMENT_APPROVED'
            : 'WALLET_ADJUSTMENT_REJECTED',
        entityType: 'WALLET_ADJUSTMENT',
        entityId: adjustmentId,
        requestId,
        details: `${nextStatus} adjustment ${reqRow.reference}: ${input.note}`,
      },
      tx,
    );

    return {
      id: reqRow.id,
      walletId: reqRow.wallet_id,
      ownerType: walletRow.owner_type as WalletOwnerType,
      ownerId: String(walletRow.owner_id),
      direction: reqRow.direction,
      amountKobo: toInt(reqRow.amount_kobo),
      reason: reqRow.reason,
      reference: reqRow.reference,
      status: nextStatus as WalletAdjustmentRequestRecord['status'],
      requestedBy: reqRow.requested_by,
      approvedBy: actor.id,
      approvalNote: input.note,
      createdAt: toIso(reqRow.created_at),
      resolvedAt: nowIso,
    };
  });

  if (resolved.status === 'APPROVED' && resolved.ownerType === 'CUSTOMER') {
    await createNotificationSafe({
      userId: resolved.ownerId,
      title: 'Wallet adjustment applied',
      message: `A verified ${resolved.direction.toLowerCase()} adjustment of ₦${(resolved.amountKobo / 100).toFixed(2)} was posted to your wallet.`,
      category: 'SYSTEM',
    });
    publishRealtimeEvent(`user:${resolved.ownerId}`, 'wallet:updated', {
      walletId: resolved.walletId,
      reason: 'admin_adjustment',
    });
    await flushRealtimeBroadcasts();
  }

  return {
    id: resolved.id,
    walletId: resolved.walletId,
    ownerType: resolved.ownerType,
    ownerLabel: resolved.ownerId,
    direction: resolved.direction,
    amountKobo: resolved.amountKobo,
    reason: resolved.reason,
    reference: resolved.reference,
    status: resolved.status,
    requestedBy: resolved.requestedBy,
    requestedByEmail: resolved.requestedBy,
    approvedBy: resolved.approvedBy,
    approvedByEmail: actor.email,
    approvalNote: resolved.approvalNote,
    createdAt: resolved.createdAt,
    resolvedAt: resolved.resolvedAt,
  };
}

export async function adminResolveUnmatchedWebhookEvent(
  actor: AuthUser,
  webhookEventRowId: string,
  input: { targetUserId: string; note: string },
  requestId?: string,
): Promise<{ walletId: string; amountKobo: number }> {
  const nowIso = new Date().toISOString();

  const result = await withTransaction(async (tx) => {
    const wh = await tx.queryOne<{
      id: string;
      event_id: string;
      reference: string;
      settlement_amount_kobo: number;
      amount_kobo: number;
      fee_kobo: number;
      verified: boolean | number;
      processing_status: string;
    }>('SELECT * FROM payvessel_webhook_events WHERE id = $1 LIMIT 1 FOR UPDATE', [webhookEventRowId]);

    if (!wh) throw new NotFoundError('Webhook event not found.');
    if (wh.processing_status !== 'UNMATCHED') {
      throw new ConflictError('Only UNMATCHED PayVessel webhook events can be resolved here.');
    }
    if (!toBool(wh.verified)) {
      throw new ConflictError('Cannot credit funds from an unverified PayVessel webhook event.');
    }

    const userRow = await tx.queryOne<{ id: string }>('SELECT id FROM users WHERE id = $1 LIMIT 1', [
      input.targetUserId,
    ]);
    if (!userRow) throw new NotFoundError('Target customer account not found.');

    const sysAccounts = await ensureSystemLedgerAccountsTx(tx);
    const ensured = await ensureWalletWithLedgerAccountsTx(tx, 'CUSTOMER', input.targetUserId);
    const creditKobo = toInt(wh.settlement_amount_kobo) > 0 ? toInt(wh.settlement_amount_kobo) : toInt(wh.amount_kobo);

    await postBalancedLedgerTransactionTx(tx, {
      primaryWalletId: ensured.wallet.id,
      transactionType: 'FUNDING_CREDIT',
      reference: `FND-RES-${wh.reference}`,
      externalReference: wh.reference,
      amountKobo: creditKobo,
      feeKobo: toInt(wh.fee_kobo),
      netAmountKobo: creditKobo,
      direction: 'CREDIT',
      narration: `Admin-matched PayVessel transfer (${wh.reference}): ${input.note}`,
      metadata: {
        resolvedFromWebhookId: wh.id,
        resolvedBy: actor.id,
        note: input.note,
      },
      lines: [
        {
          ledgerAccountId: sysAccounts.PAYVESSEL_COLLECTION_CLEARING,
          entryType: 'DEBIT',
          amountKobo: creditKobo,
          bucket: 'PLATFORM',
        },
        {
          ledgerAccountId: ensured.ledgerAccounts.availableId,
          entryType: 'CREDIT',
          amountKobo: creditKobo,
          bucket: 'AVAILABLE',
          walletId: ensured.wallet.id,
        },
      ],
    });

    await tx.execute(
      `UPDATE payvessel_webhook_events
       SET processing_status = 'RESOLVED',
           processing_note = $1,
           resolved_by = $2,
           resolved_at = $3
       WHERE id = $4`,
      [input.note, actor.id, nowIso, wh.id],
    );

    await recordAuditLogSafe(
      {
        actor,
        action: 'UNMATCHED_PAYVESSEL_WEBHOOK_RESOLVED',
        entityType: 'PAYVESSEL_WEBHOOK',
        entityId: wh.id,
        requestId,
        details: `Matched PayVessel transfer ${wh.reference} (₦${(creditKobo / 100).toFixed(2)}) to user ${input.targetUserId}`,
      },
      tx,
    );

    return { walletId: ensured.wallet.id, amountKobo: creditKobo };
  });

  publishRealtimeEvent(`user:${input.targetUserId}`, 'wallet:updated', {
    walletId: result.walletId,
    reason: 'unmatched_transfer_resolved',
  });
  await flushRealtimeBroadcasts();

  return result;
}
