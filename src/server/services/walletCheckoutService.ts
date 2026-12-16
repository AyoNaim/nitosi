import crypto from 'node:crypto';
import type { DbExecutor } from '../db/client';
import { getDb, toBool, toInt, withTransaction } from '../db/client';
import { getWalletSettlementDefaults } from '../config/env';
import { ConflictError, ForbiddenError, NotFoundError } from '../middleware/errorHandler';
import type { AuthUser, OrderRecord, PaymentStatus } from '../../shared/types';
import {
  ensureSystemLedgerAccountsTx,
  ensureWalletWithLedgerAccountsTx,
  postBalancedLedgerTransactionTx,
  type LedgerPostingLineInput,
} from './ledgerService';
import { recordAuditLogSafe } from './adminService';
import { createNotificationSafe } from './jobScheduler';
import { emitBusinessNewOrderAlert } from './businessAlertService';
import { dispatchOrderWave, markOrderDispatchFailed } from './dispatchService';
import { flushRealtimeBroadcasts, publishRealtimeEvent } from './realtimeService';

export interface SettlementPolicy {
  commissionBps: number;
  withdrawalFeeKobo: number;
  releaseTrigger: string;
}

export async function getSettlementPolicy(executor?: DbExecutor): Promise<SettlementPolicy> {
  const db = executor ?? getDb();
  const defaults = getWalletSettlementDefaults();
  const rows = await db.query<{ key: string; value: string }>(
    `SELECT key, value FROM system_configurations
     WHERE key IN ('merchant_commission_bps', 'merchant_withdrawal_fee_kobo', 'settlement_release_trigger')`,
  );
  const map = new Map(rows.rows.map((r) => [r.key, r.value]));

  const commissionRaw = Number(map.get('merchant_commission_bps'));
  const feeRaw = Number(map.get('merchant_withdrawal_fee_kobo'));

  return {
    commissionBps:
      Number.isFinite(commissionRaw) && commissionRaw >= 0 && commissionRaw <= 3000
        ? Math.round(commissionRaw)
        : defaults.commissionBps,
    withdrawalFeeKobo:
      Number.isFinite(feeRaw) && feeRaw >= 0 && feeRaw <= 500000
        ? Math.round(feeRaw)
        : defaults.withdrawalFeeKobo,
    releaseTrigger: map.get('settlement_release_trigger')?.trim() || 'DELIVERED',
  };
}

export function calculateMerchantEarningsSplit(
  subtotalKobo: number,
  commissionBps: number,
): {
  grossSubtotalKobo: number;
  platformCommissionKobo: number;
  netMerchantKobo: number;
} {
  const grossSubtotalKobo = Math.max(0, Math.round(subtotalKobo));
  const platformCommissionKobo = Math.round((grossSubtotalKobo * commissionBps) / 10_000);
  const netMerchantKobo = Math.max(0, grossSubtotalKobo - platformCommissionKobo);
  return {
    grossSubtotalKobo,
    platformCommissionKobo,
    netMerchantKobo,
  };
}

/**
 * Settles an existing PENDING / PAYMENT_FAILED order immediately using the customer's Nítòsí Wallet,
 * crediting the merchant's pending settlement wallet & platform revenue in a single atomic DB transaction.
 */
export async function settleOrderWithCustomerWalletTx(
  tx: DbExecutor,
  params: {
    customerId: string;
    orderId: string;
    requestId?: string;
    actorName: string;
  },
): Promise<{
  walletTxId: string;
  customerWalletId: string;
  merchantWalletId: string;
  organisationId: string;
  businessName: string;
  orderNumber: string;
  totalKobo: number;
  shouldAutoDispatch: boolean;
  nextStatus: string;
  staffIds: string[];
}> {
  const order = await tx.queryOne<{
    id: string;
    order_number: string;
    customer_id: string;
    business_id: string;
    subtotal_kobo: number;
    delivery_fee_kobo: number;
    service_fee_kobo: number;
    total_kobo: number;
    status: string;
    payment_status: string;
    payment_provider: string;
    payment_reference: string;
    fulfilment_method: string;
    requires_pharmacist_confirmation: boolean | number;
    requires_prescription_validation: boolean | number;
    organisation_id: string;
    business_name: string;
  }>(
    `SELECT o.*, b.organisation_id, b.name AS business_name
     FROM orders o
     JOIN businesses b ON b.id = o.business_id
     WHERE o.id = $1
     LIMIT 1
     FOR UPDATE OF o`,
    [params.orderId],
  );

  if (!order) {
    throw new NotFoundError('Order not found.');
  }
  if (order.customer_id !== params.customerId) {
    throw new ForbiddenError('Cannot pay for another customer’s order.');
  }
  if (order.payment_status === 'PAID') {
    throw new ConflictError('Order is already paid.');
  }
  if (order.payment_status === 'REFUNDED' || order.status === 'CANCELLED' || order.status === 'REJECTED') {
    throw new ConflictError('This order can no longer be paid.');
  }

  const totalKobo = toInt(order.total_kobo);
  const subtotalKobo = toInt(order.subtotal_kobo);
  const deliveryFeeKobo = toInt(order.delivery_fee_kobo);
  const serviceFeeKobo = toInt(order.service_fee_kobo);
  if (totalKobo <= 0) {
    throw new ConflictError('Order total must be positive to pay from wallet.');
  }

  const sysAccounts = await ensureSystemLedgerAccountsTx(tx);
  const customerEnsured = await ensureWalletWithLedgerAccountsTx(tx, 'CUSTOMER', order.customer_id);
  const merchantEnsured = await ensureWalletWithLedgerAccountsTx(tx, 'BUSINESS', order.business_id);

  // Lock customer wallet and enforce freeze + balance checks cleanly with clear shortfall details
  const lockedCustomerWallet = await tx.queryOne<{
    status: string;
    freeze_reason: string | null;
    available_balance_kobo: string | number;
  }>('SELECT status, freeze_reason, available_balance_kobo FROM wallets WHERE id = $1 LIMIT 1 FOR UPDATE', [
    customerEnsured.wallet.id,
  ]);

  if (lockedCustomerWallet?.status === 'FROZEN') {
    throw new ConflictError(
      `Your Nítòsí Wallet is currently frozen${lockedCustomerWallet.freeze_reason ? `: ${lockedCustomerWallet.freeze_reason}` : '.'}`,
    );
  }
  const availableKobo = toInt(lockedCustomerWallet?.available_balance_kobo ?? 0);
  if (availableKobo < totalKobo) {
    const shortfallNaira = ((totalKobo - availableKobo) / 100).toLocaleString('en-NG', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    const availNaira = (availableKobo / 100).toLocaleString('en-NG', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    throw new ConflictError(
      `Insufficient wallet balance (available: ₦${availNaira}). Fund your wallet with at least ₦${shortfallNaira} to complete this order.`,
    );
  }

  const policy = await getSettlementPolicy(tx);
  const split = calculateMerchantEarningsSplit(subtotalKobo, policy.commissionBps);
  const platformRevenueKobo = split.platformCommissionKobo + deliveryFeeKobo + serviceFeeKobo;

  const paymentRef = order.payment_reference.startsWith('WAL-')
    ? order.payment_reference
    : `WAL-NIT-${Date.now().toString(36).toUpperCase().slice(-5)}${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

  const lines: LedgerPostingLineInput[] = [
    {
      ledgerAccountId: customerEnsured.ledgerAccounts.availableId,
      entryType: 'DEBIT' as const,
      amountKobo: totalKobo,
      bucket: 'AVAILABLE' as const,
      walletId: customerEnsured.wallet.id,
    },
  ];
  if (split.netMerchantKobo > 0) {
    lines.push({
      ledgerAccountId: merchantEnsured.ledgerAccounts.pendingId,
      entryType: 'CREDIT' as const,
      amountKobo: split.netMerchantKobo,
      bucket: 'PENDING' as const,
      walletId: merchantEnsured.wallet.id,
    });
  }
  if (platformRevenueKobo > 0) {
    lines.push({
      ledgerAccountId: sysAccounts.PLATFORM_REVENUE,
      entryType: 'CREDIT' as const,
      amountKobo: platformRevenueKobo,
      bucket: 'PLATFORM' as const,
    });
  }

  const txResult = await postBalancedLedgerTransactionTx(tx, {
    primaryWalletId: customerEnsured.wallet.id,
    transactionType: 'ORDER_DEBIT',
    reference: `ORD-PAY-${order.id}`,
    externalReference: paymentRef,
    amountKobo: totalKobo,
    feeKobo: 0,
    netAmountKobo: totalKobo,
    direction: 'DEBIT',
    orderId: order.id,
    narration: `Wallet checkout for order ${order.order_number} (${order.business_name})`,
    metadata: {
      orderNumber: order.order_number,
      businessId: order.business_id,
      netMerchantKobo: split.netMerchantKobo,
      platformCommissionKobo: split.platformCommissionKobo,
      deliveryFeeKobo,
      serviceFeeKobo,
    },
    lines,
  });

  const nowIso = new Date().toISOString();

  await tx.execute(
    `INSERT INTO merchant_order_earnings (
       id, order_id, business_id, organisation_id, wallet_id,
       gross_subtotal_kobo, platform_commission_kobo, net_merchant_kobo,
       settlement_status, created_at, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PENDING', $9, $9)
     ON CONFLICT (order_id) DO NOTHING`,
    [
      `earn-${crypto.randomUUID()}`,
      order.id,
      order.business_id,
      order.organisation_id,
      merchantEnsured.wallet.id,
      split.grossSubtotalKobo,
      split.platformCommissionKobo,
      split.netMerchantKobo,
      nowIso,
    ],
  );

  await tx.execute(
    `UPDATE payments
     SET provider = 'WALLET',
         reference = $1,
         status = 'PAID',
         gateway_transaction_id = $2,
         paid_at = $3,
         reconciliation_status = 'RECONCILED',
         last_error_code = NULL,
         last_error_message = NULL,
         updated_at = $3
     WHERE order_id = $4`,
    [paymentRef, txResult.transaction.id, nowIso, order.id],
  );

  // Advance order post-payment status cleanly
  const requiresPharm = toBool(order.requires_pharmacist_confirmation);
  const requiresRx = toBool(order.requires_prescription_validation);
  let nextStatus = order.status === 'PAYMENT_FAILED' ? 'PENDING' : order.status;
  let shouldAutoDispatch = false;

  if (nextStatus === 'PENDING') {
    if (requiresRx) {
      nextStatus = 'AWAITING_PRESCRIPTION_VERIFICATION';
    } else if (requiresPharm) {
      nextStatus = 'AWAITING_PHARMACY_CONFIRMATION';
    } else if (order.fulfilment_method === 'DELIVERY') {
      nextStatus = 'ACCEPTED';
      shouldAutoDispatch = true;
    }
  }

  await tx.execute(
    `UPDATE orders
     SET payment_provider = 'WALLET',
         payment_reference = $1,
         payment_status = 'PAID',
         status = $2,
         updated_at = $3
     WHERE id = $4`,
    [paymentRef, nextStatus, nowIso, order.id],
  );

  await tx.execute(
    'INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
    [
      crypto.randomUUID(),
      order.id,
      nextStatus,
      `Paid instantly from Nítòsí Wallet (${txResult.transaction.reference}).`,
      params.actorName,
      nowIso,
    ],
  );

  const staffRes = await tx.query<{ user_id: string }>(
    'SELECT user_id FROM organisation_memberships WHERE organisation_id = $1',
    [order.organisation_id],
  );

  return {
    walletTxId: txResult.transaction.id,
    customerWalletId: customerEnsured.wallet.id,
    merchantWalletId: merchantEnsured.wallet.id,
    organisationId: order.organisation_id,
    businessName: order.business_name,
    orderNumber: order.order_number,
    totalKobo,
    shouldAutoDispatch,
    nextStatus,
    staffIds: staffRes.rows.map((r) => r.user_id),
  };
}

export async function payExistingOrderWithWallet(
  customer: AuthUser,
  orderId: string,
  requestId?: string,
): Promise<OrderRecord> {
  const result = await withTransaction((tx) =>
    settleOrderWithCustomerWalletTx(tx, {
      customerId: customer.id,
      orderId,
      requestId,
      actorName: customer.fullName,
    }),
  );

  await notifyPostWalletOrderPayment({
    orderId,
    customerId: customer.id,
    result,
    requestId,
  });

  // Hydrate via lazy import to avoid circular module init issues
  const { hydrateOrders } = await import('./orderService');
  const row = (await getDb().queryOne(
    `SELECT o.*, u.full_name AS customer_name, u.phone AS customer_phone,
            b.name AS business_name, b.slug AS business_slug, b.phone AS business_phone, b.area AS business_area
     FROM orders o
     JOIN users u ON u.id = o.customer_id
     JOIN businesses b ON b.id = o.business_id
     WHERE o.id = $1`,
    [orderId],
  ))!;

  return (await hydrateOrders([row]))[0];
}

export async function notifyPostWalletOrderPayment(params: {
  orderId: string;
  customerId: string;
  result: Awaited<ReturnType<typeof settleOrderWithCustomerWalletTx>>;
  requestId?: string;
}): Promise<void> {
  const { orderId, customerId, result, requestId } = params;

  for (const userId of result.staffIds) {
    await createNotificationSafe({
      userId,
      title: `Paid order ${result.orderNumber}`,
      message: 'Verified Nítòsí Wallet payment received. Ready for team review and fulfillment.',
      category: 'ORDER',
    });
  }

  await createNotificationSafe({
    userId: customerId,
    title: `Wallet payment confirmed for ${result.orderNumber}`,
    message: `Your order wà nítòsí! ${result.businessName} has received it.`,
    category: 'ORDER',
  });

  await emitBusinessNewOrderAlert(orderId, { requestId });

  publishRealtimeEvent(`order:${orderId}`, 'order:payment_confirmed', {
    orderId,
    orderStatus: result.nextStatus,
    paymentStatus: 'PAID',
  });
  publishRealtimeEvent(`user:${customerId}`, 'wallet:updated', {
    walletId: result.customerWalletId,
    reason: 'order_paid',
  });
  publishRealtimeEvent(`org:${result.organisationId}`, 'merchant_wallet:updated', {
    walletId: result.merchantWalletId,
    reason: 'pending_earning_added',
  });

  if (result.shouldAutoDispatch) {
    try {
      await dispatchOrderWave(orderId, { requestId });
    } catch (err) {
      await markOrderDispatchFailed(
        orderId,
        err instanceof Error ? err.message : 'Auto-dispatch failed after wallet payment',
        requestId,
      );
    }
  }

  await flushRealtimeBroadcasts();

  await recordAuditLogSafe({
    actorId: customerId,
    actorRole: 'CUSTOMER',
    action: 'WALLET_ORDER_PAID',
    entityType: 'ORDER',
    entityId: orderId,
    requestId,
    details: `Order ${result.orderNumber} paid with Nítòsí Wallet (${result.totalKobo} kobo)`,
    metadata: { walletTxId: result.walletTxId, totalKobo: result.totalKobo },
  });
}

/**
 * Records merchant pending earnings & platform revenue when Paystack/Flutterwave verifies payment.
 * Idempotent per order_id.
 */
export async function recordMerchantPendingEarningsForPaidOrderTx(
  tx: DbExecutor,
  orderId: string,
  nowIso: string,
): Promise<void> {
  const existing = await tx.queryOne<{ id: string }>(
    'SELECT id FROM merchant_order_earnings WHERE order_id = $1 LIMIT 1',
    [orderId],
  );
  if (existing) return;

  const order = await tx.queryOne<{
    id: string;
    order_number: string;
    business_id: string;
    organisation_id: string;
    subtotal_kobo: number;
    delivery_fee_kobo: number;
    service_fee_kobo: number;
    total_kobo: number;
    payment_provider: string;
    payment_reference: string;
  }>(
    `SELECT o.id, o.order_number, o.business_id, b.organisation_id,
            o.subtotal_kobo, o.delivery_fee_kobo, o.service_fee_kobo, o.total_kobo,
            o.payment_provider, o.payment_reference
     FROM orders o
     JOIN businesses b ON b.id = o.business_id
     WHERE o.id = $1 LIMIT 1`,
    [orderId],
  );
  if (!order) return;

  const sysAccounts = await ensureSystemLedgerAccountsTx(tx);
  const merchantEnsured = await ensureWalletWithLedgerAccountsTx(tx, 'BUSINESS', order.business_id);
  const policy = await getSettlementPolicy(tx);

  const subtotalKobo = toInt(order.subtotal_kobo);
  const deliveryFeeKobo = toInt(order.delivery_fee_kobo);
  const serviceFeeKobo = toInt(order.service_fee_kobo);
  const totalKobo = toInt(order.total_kobo);
  if (totalKobo <= 0) return;

  const split = calculateMerchantEarningsSplit(subtotalKobo, policy.commissionBps);
  const platformRevenueKobo = totalKobo - split.netMerchantKobo;

  const lines: LedgerPostingLineInput[] = [
    {
      ledgerAccountId: sysAccounts.EXTERNAL_GATEWAY_ESCROW,
      entryType: 'DEBIT' as const,
      amountKobo: totalKobo,
      bucket: 'PLATFORM' as const,
    },
  ];
  if (split.netMerchantKobo > 0) {
    lines.push({
      ledgerAccountId: merchantEnsured.ledgerAccounts.pendingId,
      entryType: 'CREDIT' as const,
      amountKobo: split.netMerchantKobo,
      bucket: 'PENDING' as const,
      walletId: merchantEnsured.wallet.id,
    });
  }
  if (platformRevenueKobo > 0) {
    lines.push({
      ledgerAccountId: sysAccounts.PLATFORM_REVENUE,
      entryType: 'CREDIT' as const,
      amountKobo: platformRevenueKobo,
      bucket: 'PLATFORM' as const,
    });
  }

  await postBalancedLedgerTransactionTx(tx, {
    primaryWalletId: merchantEnsured.wallet.id,
    transactionType: 'MERCHANT_EARNING_PENDING',
    reference: `ERN-PND-${order.id}`,
    externalReference: order.payment_reference,
    amountKobo: Math.max(1, split.netMerchantKobo || totalKobo),
    feeKobo: split.platformCommissionKobo,
    netAmountKobo: split.netMerchantKobo,
    direction: 'CREDIT',
    orderId: order.id,
    narration: `Pending order earnings from ${order.order_number} (${order.payment_provider})`,
    metadata: {
      commissionBps: policy.commissionBps,
      grossSubtotalKobo: split.grossSubtotalKobo,
      platformCommissionKobo: split.platformCommissionKobo,
      netMerchantKobo: split.netMerchantKobo,
    },
    allowFrozenCredit: true,
    lines,
  });

  await tx.execute(
    `INSERT INTO merchant_order_earnings (
       id, order_id, business_id, organisation_id, wallet_id,
       gross_subtotal_kobo, platform_commission_kobo, net_merchant_kobo,
       settlement_status, created_at, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PENDING', $9, $9)
     ON CONFLICT (order_id) DO NOTHING`,
    [
      `earn-${crypto.randomUUID()}`,
      order.id,
      order.business_id,
      order.organisation_id,
      merchantEnsured.wallet.id,
      split.grossSubtotalKobo,
      split.platformCommissionKobo,
      split.netMerchantKobo,
      nowIso,
    ],
  );
}

/**
 * Releases pending merchant order earnings into withdrawable available balance upon DELIVERED.
 * Completely idempotent when called from either merchant status updates or rider delivery completion.
 */
export async function releaseMerchantOrderEarningsTx(
  tx: DbExecutor,
  orderId: string,
  nowIso: string,
): Promise<{ released: boolean; organisationId?: string; netReleasedKobo?: number }> {
  const earning = await tx.queryOne<{
    id: string;
    order_id: string;
    business_id: string;
    organisation_id: string;
    wallet_id: string;
    net_merchant_kobo: number;
    refunded_merchant_kobo: number;
    settlement_status: string;
  }>('SELECT * FROM merchant_order_earnings WHERE order_id = $1 LIMIT 1 FOR UPDATE', [orderId]);

  if (!earning || earning.settlement_status !== 'PENDING') {
    return { released: false };
  }

  const order = await tx.queryOne<{ order_number: string; payment_status: string }>(
    'SELECT order_number, payment_status FROM orders WHERE id = $1 LIMIT 1',
    [orderId],
  );
  if (!order || (order.payment_status !== 'PAID' && order.payment_status !== 'PARTIALLY_REFUNDED')) {
    return { released: false };
  }

  const releasableKobo = Math.max(
    0,
    toInt(earning.net_merchant_kobo) - toInt(earning.refunded_merchant_kobo),
  );

  if (releasableKobo > 0) {
    const ensured = await ensureWalletWithLedgerAccountsTx(tx, 'BUSINESS', earning.business_id);
    await postBalancedLedgerTransactionTx(tx, {
      primaryWalletId: earning.wallet_id,
      transactionType: 'MERCHANT_SETTLEMENT_RELEASE',
      reference: `ERN-REL-${orderId}`,
      amountKobo: releasableKobo,
      feeKobo: 0,
      netAmountKobo: releasableKobo,
      direction: 'INTERNAL',
      orderId,
      narration: `Settlement released for delivered order ${order.order_number}`,
      allowFrozenCredit: true,
      lines: [
        {
          ledgerAccountId: ensured.ledgerAccounts.pendingId,
          entryType: 'DEBIT',
          amountKobo: releasableKobo,
          bucket: 'PENDING',
          walletId: earning.wallet_id,
        },
        {
          ledgerAccountId: ensured.ledgerAccounts.availableId,
          entryType: 'CREDIT',
          amountKobo: releasableKobo,
          bucket: 'AVAILABLE',
          walletId: earning.wallet_id,
        },
      ],
    });
  }

  await tx.execute(
    `UPDATE merchant_order_earnings
     SET settlement_status = 'RELEASED',
         released_at = $1,
         updated_at = $1
     WHERE id = $2`,
    [nowIso, earning.id],
  );

  return {
    released: true,
    organisationId: earning.organisation_id,
    netReleasedKobo: releasableKobo,
  };
}

/**
 * Processes full or partial order refunds with balanced ledger reversal and over-refund protection.
 * Credits the customer's Nítòsí Wallet when paid via WALLET or when refundDestination === 'WALLET'.
 */
export async function processOrderRefundWithLedger(
  actor: AuthUser,
  orderId: string,
  params: {
    reason: string;
    amountKobo?: number;
    refundDestination?: 'ORIGINAL' | 'WALLET';
  },
  requestId?: string,
): Promise<{
  status: PaymentStatus;
  refundedThisCallKobo: number;
  totalRefundedKobo: number;
  creditedToWallet: boolean;
}> {
  const nowIso = new Date().toISOString();

  const outcome = await withTransaction(async (tx) => {
    const order = await tx.queryOne<{
      id: string;
      order_number: string;
      customer_id: string;
      business_id: string;
      total_kobo: number;
      refunded_kobo: number;
      payment_status: string;
      payment_provider: string;
      status: string;
      organisation_id: string;
    }>(
      `SELECT o.id, o.order_number, o.customer_id, o.business_id, o.total_kobo,
              COALESCE(o.refunded_kobo, 0) AS refunded_kobo,
              o.payment_status, o.payment_provider, o.status, b.organisation_id
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       WHERE o.id = $1
       LIMIT 1
       FOR UPDATE OF o`,
      [orderId],
    );
    if (!order) throw new NotFoundError('Order not found.');

    if (order.payment_status !== 'PAID' && order.payment_status !== 'PARTIALLY_REFUNDED') {
      throw new ConflictError('Only paid or partially refunded orders can be refunded.');
    }

    const totalKobo = toInt(order.total_kobo);
    const alreadyRefunded = toInt(order.refunded_kobo);
    const remainingRefundable = totalKobo - alreadyRefunded;
    if (remainingRefundable <= 0) {
      throw new ConflictError('This order has already been fully refunded.');
    }

    const targetRefundKobo =
      params.amountKobo !== undefined ? Math.round(params.amountKobo) : remainingRefundable;

    if (!Number.isInteger(targetRefundKobo) || targetRefundKobo <= 0) {
      throw new ConflictError('Refund amount must be a positive integer kobo value.');
    }
    if (targetRefundKobo > remainingRefundable) {
      throw new ConflictError(
        `Refund amount exceeds remaining refundable balance (₦${(remainingRefundable / 100).toFixed(2)}).`,
      );
    }

    const newTotalRefunded = alreadyRefunded + targetRefundKobo;
    const isFullRefund = newTotalRefunded >= totalKobo;
    const nextPaymentStatus: PaymentStatus = isFullRefund ? 'REFUNDED' : 'PARTIALLY_REFUNDED';

    const creditWallet =
      order.payment_provider === 'WALLET' || params.refundDestination === 'WALLET';

    const sysAccounts = await ensureSystemLedgerAccountsTx(tx);
    const customerEnsured = await ensureWalletWithLedgerAccountsTx(tx, 'CUSTOMER', order.customer_id);
    const merchantEnsured = await ensureWalletWithLedgerAccountsTx(tx, 'BUSINESS', order.business_id);

    // Inspect merchant earnings to split refund fairly across merchant balance & platform revenue
    const earning = await tx.queryOne<{
      id: string;
      net_merchant_kobo: number;
      refunded_merchant_kobo: number;
      settlement_status: string;
    }>('SELECT * FROM merchant_order_earnings WHERE order_id = $1 LIMIT 1 FOR UPDATE', [orderId]);

    let debitFromPendingKobo = 0;
    let debitFromAvailableKobo = 0;
    let merchantClawbackShortfallKobo = 0;
    let merchantTargetReversal = 0;

    if (earning) {
      const remainingMerchantShare = Math.max(
        0,
        toInt(earning.net_merchant_kobo) - toInt(earning.refunded_merchant_kobo),
      );
      if (isFullRefund) {
        merchantTargetReversal = remainingMerchantShare;
      } else {
        merchantTargetReversal = Math.min(
          remainingMerchantShare,
          Math.round((remainingMerchantShare * targetRefundKobo) / remainingRefundable),
        );
      }

      if (merchantTargetReversal > 0) {
        const merchantWalletRow = (await tx.queryOne<{
          available_balance_kobo: string | number;
          pending_balance_kobo: string | number;
        }>(
          'SELECT available_balance_kobo, pending_balance_kobo FROM wallets WHERE id = $1 LIMIT 1 FOR UPDATE',
          [merchantEnsured.wallet.id],
        ))!;

        const avail = toInt(merchantWalletRow.available_balance_kobo);
        const pend = toInt(merchantWalletRow.pending_balance_kobo);

        if (earning.settlement_status === 'PENDING' && pend > 0) {
          debitFromPendingKobo = Math.min(pend, merchantTargetReversal);
        }
        const stillNeeded = merchantTargetReversal - debitFromPendingKobo;
        if (stillNeeded > 0 && avail > 0) {
          debitFromAvailableKobo = Math.min(avail, stillNeeded);
        }
        merchantClawbackShortfallKobo =
          merchantTargetReversal - debitFromPendingKobo - debitFromAvailableKobo;
      }
    }

    const platformReversalKobo =
      targetRefundKobo - debitFromPendingKobo - debitFromAvailableKobo;

    const debitLines: Array<{
      ledgerAccountId: string;
      entryType: 'DEBIT' | 'CREDIT';
      amountKobo: number;
      bucket: 'AVAILABLE' | 'PENDING' | 'RESERVED' | 'PLATFORM';
      walletId?: string;
    }> = [];

    if (debitFromPendingKobo > 0) {
      debitLines.push({
        ledgerAccountId: merchantEnsured.ledgerAccounts.pendingId,
        entryType: 'DEBIT',
        amountKobo: debitFromPendingKobo,
        bucket: 'PENDING',
        walletId: merchantEnsured.wallet.id,
      });
    }
    if (debitFromAvailableKobo > 0) {
      debitLines.push({
        ledgerAccountId: merchantEnsured.ledgerAccounts.availableId,
        entryType: 'DEBIT',
        amountKobo: debitFromAvailableKobo,
        bucket: 'AVAILABLE',
        walletId: merchantEnsured.wallet.id,
      });
    }
    if (platformReversalKobo > 0) {
      debitLines.push({
        ledgerAccountId: sysAccounts.PLATFORM_REVENUE,
        entryType: 'DEBIT',
        amountKobo: platformReversalKobo,
        bucket: 'PLATFORM',
      });
    }

    const refundTxRef = `RFD-${orderId}-${newTotalRefunded}`;

    if (creditWallet) {
      await postBalancedLedgerTransactionTx(tx, {
        primaryWalletId: customerEnsured.wallet.id,
        transactionType: 'REFUND_CREDIT',
        reference: refundTxRef,
        amountKobo: targetRefundKobo,
        feeKobo: 0,
        netAmountKobo: targetRefundKobo,
        direction: 'CREDIT',
        orderId,
        narration: `${isFullRefund ? 'Full' : 'Partial'} refund for order ${order.order_number}: ${params.reason}`,
        allowFrozenCredit: true,
        metadata: {
          reason: params.reason,
          merchantClawbackShortfallKobo,
          refundedBy: actor.id,
        },
        lines: [
          ...debitLines,
          {
            ledgerAccountId: customerEnsured.ledgerAccounts.availableId,
            entryType: 'CREDIT',
            amountKobo: targetRefundKobo,
            bucket: 'AVAILABLE',
            walletId: customerEnsured.wallet.id,
          },
        ],
      });
    } else if (debitFromPendingKobo + debitFromAvailableKobo > 0) {
      // External gateway refund: release merchant share back to external escrow / platform
      const merchantDebitTotal = debitFromPendingKobo + debitFromAvailableKobo;
      await postBalancedLedgerTransactionTx(tx, {
        primaryWalletId: merchantEnsured.wallet.id,
        transactionType: 'MERCHANT_REFUND_REVERSAL',
        reference: `RFD-EXT-${orderId}-${newTotalRefunded}`,
        amountKobo: merchantDebitTotal,
        feeKobo: 0,
        netAmountKobo: merchantDebitTotal,
        direction: 'DEBIT',
        orderId,
        narration: `Merchant share reversed for refunded order ${order.order_number}`,
        allowFrozenCredit: true,
        lines: [
          ...debitLines.filter((l) => Boolean(l.walletId)),
          {
            ledgerAccountId: sysAccounts.EXTERNAL_GATEWAY_ESCROW,
            entryType: 'CREDIT',
            amountKobo: merchantDebitTotal,
            bucket: 'PLATFORM',
          },
        ],
      });
    }

    if (earning) {
      const nextRefundedMerchant =
        toInt(earning.refunded_merchant_kobo) + debitFromPendingKobo + debitFromAvailableKobo;
      const nextEarningStatus =
        isFullRefund || nextRefundedMerchant >= toInt(earning.net_merchant_kobo)
          ? 'REVERSED'
          : 'PARTIALLY_REVERSED';
      await tx.execute(
        `UPDATE merchant_order_earnings
         SET refunded_merchant_kobo = $1,
             settlement_status = $2,
             updated_at = $3
         WHERE id = $4`,
        [nextRefundedMerchant, nextEarningStatus, nowIso, earning.id],
      );
    }

    await tx.execute(
      `UPDATE payments
       SET status = $1, refunded_kobo = $2, updated_at = $3
       WHERE order_id = $4`,
      [nextPaymentStatus, newTotalRefunded, nowIso, orderId],
    );

    const nextOrderStatus = isFullRefund ? 'CANCELLED' : order.status;
    await tx.execute(
      `UPDATE orders
       SET payment_status = $1,
           refunded_kobo = $2,
           status = $3,
           updated_at = $4
       WHERE id = $5`,
      [nextPaymentStatus, newTotalRefunded, nextOrderStatus, nowIso, orderId],
    );

    await tx.execute(
      'INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
      [
        crypto.randomUUID(),
        orderId,
        nextOrderStatus,
        `${isFullRefund ? 'Full' : 'Partial'} refund of ₦${(targetRefundKobo / 100).toFixed(2)} ${creditWallet ? 'credited to wallet' : 'processed'}: ${params.reason}`,
        actor.fullName,
        nowIso,
      ],
    );

    await recordAuditLogSafe(
      {
        actor,
        action: 'PAYMENT_REFUNDED',
        entityType: 'ORDER',
        entityId: orderId,
        requestId,
        details: `${isFullRefund ? 'Full' : 'Partial'} refund ₦${(targetRefundKobo / 100).toFixed(2)} (${creditWallet ? 'WALLET' : order.payment_provider}): ${params.reason}`,
        metadata: {
          refundedThisCallKobo: targetRefundKobo,
          totalRefundedKobo: newTotalRefunded,
          creditedToWallet: creditWallet,
          merchantClawbackShortfallKobo,
        },
      },
      tx,
    );

    return {
      customerId: order.customer_id,
      orderNumber: order.order_number,
      organisationId: order.organisation_id,
      customerWalletId: customerEnsured.wallet.id,
      merchantWalletId: merchantEnsured.wallet.id,
      status: nextPaymentStatus,
      refundedThisCallKobo: targetRefundKobo,
      totalRefundedKobo: newTotalRefunded,
      creditedToWallet: creditWallet,
    };
  });

  await createNotificationSafe({
    userId: outcome.customerId,
    title: `Refund processed for ${outcome.orderNumber}`,
    message: outcome.creditedToWallet
      ? `₦${(outcome.refundedThisCallKobo / 100).toFixed(2)} has been credited to your Nítòsí Wallet. Reason: ${params.reason}`
      : params.reason,
    category: 'ORDER',
  });

  if (outcome.creditedToWallet) {
    publishRealtimeEvent(`user:${outcome.customerId}`, 'wallet:updated', {
      walletId: outcome.customerWalletId,
      reason: 'refund_credited',
    });
  }
  publishRealtimeEvent(`org:${outcome.organisationId}`, 'merchant_wallet:updated', {
    walletId: outcome.merchantWalletId,
    reason: 'order_refunded',
  });
  publishRealtimeEvent(`order:${orderId}`, 'order:status_updated', {
    orderId,
    paymentStatus: outcome.status,
  });
  await flushRealtimeBroadcasts();

  return {
    status: outcome.status,
    refundedThisCallKobo: outcome.refundedThisCallKobo,
    totalRefundedKobo: outcome.totalRefundedKobo,
    creditedToWallet: outcome.creditedToWallet,
  };
}
