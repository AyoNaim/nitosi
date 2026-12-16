import crypto from 'node:crypto';
import type { DbExecutor } from '../db/client';
import { toInt, toIso } from '../db/client';
import { ConflictError } from '../middleware/errorHandler';
import type {
  WalletOwnerType,
  WalletRecord,
  WalletTransactionRecord,
  WalletTransactionType,
} from '../../shared/types';

export const SYSTEM_LEDGER_CODES = {
  PAYVESSEL_COLLECTION_CLEARING: 'SYS:PAYVESSEL_COLLECTION_CLEARING',
  PAYVESSEL_PAYOUT_CLEARING: 'SYS:PAYVESSEL_PAYOUT_CLEARING',
  PLATFORM_REVENUE: 'SYS:PLATFORM_REVENUE',
  EXTERNAL_GATEWAY_ESCROW: 'SYS:EXTERNAL_GATEWAY_ESCROW',
  ADMIN_ADJUSTMENT_OFFSET: 'SYS:ADMIN_ADJUSTMENT_OFFSET',
} as const;

export type LedgerBucket = 'AVAILABLE' | 'PENDING' | 'RESERVED' | 'PLATFORM';

export interface LedgerPostingLineInput {
  ledgerAccountId: string;
  entryType: 'DEBIT' | 'CREDIT';
  amountKobo: number;
  bucket: LedgerBucket;
  walletId?: string;
}

function assertPositiveIntKobo(value: number, label: string): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new ConflictError(`${label} must be a positive integer kobo amount.`);
  }
  return value;
}

export function mapWalletRow(row: Record<string, unknown>): WalletRecord {
  return {
    id: String(row.id),
    ownerType: row.owner_type as WalletOwnerType,
    ownerId: String(row.owner_id),
    currency: 'NGN',
    availableBalanceKobo: toInt(row.available_balance_kobo),
    pendingBalanceKobo: toInt(row.pending_balance_kobo),
    reservedBalanceKobo: toInt(row.reserved_balance_kobo),
    status: (row.status || 'ACTIVE') as WalletRecord['status'],
    freezeReason: row.freeze_reason ? String(row.freeze_reason) : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export function mapWalletTransactionRow(row: Record<string, unknown>): WalletTransactionRecord {
  let parsedMeta: Record<string, unknown> = {};
  if (row.metadata_json && typeof row.metadata_json === 'object') {
    parsedMeta = row.metadata_json as Record<string, unknown>;
  } else if (typeof row.metadata_json === 'string' && row.metadata_json.trim()) {
    try {
      parsedMeta = JSON.parse(row.metadata_json) as Record<string, unknown>;
    } catch {
      parsedMeta = {};
    }
  }
  return {
    id: String(row.id),
    walletId: String(row.wallet_id || ''),
    transactionType: row.transaction_type as WalletTransactionType,
    status: row.status as WalletTransactionRecord['status'],
    reference: String(row.reference),
    externalReference: row.external_reference ? String(row.external_reference) : null,
    amountKobo: toInt(row.amount_kobo),
    feeKobo: toInt(row.fee_kobo),
    netAmountKobo: toInt(row.net_amount_kobo),
    direction: row.direction as WalletTransactionRecord['direction'],
    balanceAfterAvailableKobo: toInt(row.balance_after_available_kobo),
    balanceAfterPendingKobo: toInt(row.balance_after_pending_kobo),
    balanceAfterReservedKobo: toInt(row.balance_after_reserved_kobo),
    orderId: row.order_id ? String(row.order_id) : null,
    orderNumber: row.order_number ? String(row.order_number) : null,
    withdrawalId: row.withdrawal_id ? String(row.withdrawal_id) : null,
    fundingIntentId: row.funding_intent_id ? String(row.funding_intent_id) : null,
    narration: String(row.narration),
    metadata: parsedMeta,
    createdAt: toIso(row.created_at),
  };
}

export async function ensureSystemLedgerAccountsTx(
  tx: DbExecutor,
): Promise<Record<keyof typeof SYSTEM_LEDGER_CODES, string>> {
  const defs: Array<{
    key: keyof typeof SYSTEM_LEDGER_CODES;
    code: string;
    name: string;
    category: 'ASSET' | 'LIABILITY' | 'REVENUE' | 'EXPENSE' | 'CLEARING';
  }> = [
    {
      key: 'PAYVESSEL_COLLECTION_CLEARING',
      code: SYSTEM_LEDGER_CODES.PAYVESSEL_COLLECTION_CLEARING,
      name: 'PayVessel Inbound Collection Clearing',
      category: 'ASSET',
    },
    {
      key: 'PAYVESSEL_PAYOUT_CLEARING',
      code: SYSTEM_LEDGER_CODES.PAYVESSEL_PAYOUT_CLEARING,
      name: 'PayVessel Outbound Payout Clearing',
      category: 'CLEARING',
    },
    {
      key: 'PLATFORM_REVENUE',
      code: SYSTEM_LEDGER_CODES.PLATFORM_REVENUE,
      name: 'Nítòsí Platform Commission & Fee Revenue',
      category: 'REVENUE',
    },
    {
      key: 'EXTERNAL_GATEWAY_ESCROW',
      code: SYSTEM_LEDGER_CODES.EXTERNAL_GATEWAY_ESCROW,
      name: 'External Gateway Settlement Asset',
      category: 'ASSET',
    },
    {
      key: 'ADMIN_ADJUSTMENT_OFFSET',
      code: SYSTEM_LEDGER_CODES.ADMIN_ADJUSTMENT_OFFSET,
      name: 'Platform Manual Adjustment Offset',
      category: 'EXPENSE',
    },
  ];

  const nowIso = new Date().toISOString();
  const result = {} as Record<keyof typeof SYSTEM_LEDGER_CODES, string>;

  for (const def of defs) {
    await tx.execute(
      `INSERT INTO ledger_accounts (id, code, name, account_category, wallet_id, currency, created_at)
       VALUES ($1, $2, $3, $4, NULL, 'NGN', $5)
       ON CONFLICT (code) DO NOTHING`,
      [`acct-${def.key.toLowerCase()}`, def.code, def.name, def.category, nowIso],
    );
    const row = (await tx.queryOne<{ id: string }>(
      'SELECT id FROM ledger_accounts WHERE code = $1 LIMIT 1',
      [def.code],
    ))!;
    result[def.key] = row.id;
  }

  return result;
}

export async function ensureWalletWithLedgerAccountsTx(
  tx: DbExecutor,
  ownerType: WalletOwnerType,
  ownerId: string,
): Promise<{
  wallet: WalletRecord;
  ledgerAccounts: { availableId: string; pendingId: string; reservedId: string };
}> {
  const nowIso = new Date().toISOString();
  const newWalletId = `wal-${crypto.randomUUID()}`;
  await tx.execute(
    `INSERT INTO wallets (
       id, owner_type, owner_id, currency,
       available_balance_kobo, pending_balance_kobo, reserved_balance_kobo,
       status, created_at, updated_at
     )
     VALUES ($1, $2, $3, 'NGN', 0, 0, 0, 'ACTIVE', $4, $4)
     ON CONFLICT (owner_type, owner_id) DO NOTHING`,
    [newWalletId, ownerType, ownerId, nowIso],
  );

  const walletRow = (await tx.queryOne(
    'SELECT * FROM wallets WHERE owner_type = $1 AND owner_id = $2 LIMIT 1',
    [ownerType, ownerId],
  ))!;
  const wallet = mapWalletRow(walletRow);

  const buckets: Array<{ suffix: 'AVAILABLE' | 'PENDING' | 'RESERVED'; label: string }> = [
    { suffix: 'AVAILABLE', label: 'Available Liability' },
    { suffix: 'PENDING', label: 'Pending Escrow Liability' },
    { suffix: 'RESERVED', label: 'Reserved Payout Liability' },
  ];

  const accountIds: Record<'AVAILABLE' | 'PENDING' | 'RESERVED', string> = {
    AVAILABLE: '',
    PENDING: '',
    RESERVED: '',
  };

  for (const b of buckets) {
    const code = `WALLET:${wallet.id}:${b.suffix}`;
    await tx.execute(
      `INSERT INTO ledger_accounts (id, code, name, account_category, wallet_id, currency, created_at)
       VALUES ($1, $2, $3, 'LIABILITY', $4, 'NGN', $5)
       ON CONFLICT (code) DO NOTHING`,
      [
        `acct-${wallet.id}-${b.suffix.toLowerCase()}`,
        code,
        `${ownerType} ${ownerId} ${b.label}`,
        wallet.id,
        nowIso,
      ],
    );
    const row = (await tx.queryOne<{ id: string }>(
      'SELECT id FROM ledger_accounts WHERE code = $1 LIMIT 1',
      [code],
    ))!;
    accountIds[b.suffix] = row.id;
  }

  return {
    wallet,
    ledgerAccounts: {
      availableId: accountIds.AVAILABLE,
      pendingId: accountIds.PENDING,
      reservedId: accountIds.RESERVED,
    },
  };
}

export async function postBalancedLedgerTransactionTx(
  tx: DbExecutor,
  params: {
    primaryWalletId: string;
    transactionType: WalletTransactionType;
    reference: string;
    externalReference?: string | null;
    amountKobo: number;
    feeKobo?: number;
    netAmountKobo?: number;
    direction: 'CREDIT' | 'DEBIT' | 'INTERNAL';
    orderId?: string | null;
    withdrawalId?: string | null;
    fundingIntentId?: string | null;
    narration: string;
    metadata?: Record<string, unknown>;
    lines: LedgerPostingLineInput[];
    allowFrozenCredit?: boolean;
  },
): Promise<{
  idempotentDuplicate: boolean;
  transaction: WalletTransactionRecord;
  updatedWallets: Map<string, WalletRecord>;
}> {
  const existing = await tx.queryOne(
    'SELECT * FROM wallet_transactions WHERE reference = $1 LIMIT 1',
    [params.reference],
  );
  if (existing) {
    const walletRow = await tx.queryOne('SELECT * FROM wallets WHERE id = $1 LIMIT 1', [
      params.primaryWalletId,
    ]);
    const updatedWallets = new Map<string, WalletRecord>();
    if (walletRow) {
      updatedWallets.set(params.primaryWalletId, mapWalletRow(walletRow));
    }
    return {
      idempotentDuplicate: true,
      transaction: mapWalletTransactionRow(existing),
      updatedWallets,
    };
  }

  const amountKobo = assertPositiveIntKobo(params.amountKobo, 'Transaction amount');
  const feeKobo = params.feeKobo ?? 0;
  if (!Number.isInteger(feeKobo) || feeKobo < 0) {
    throw new ConflictError('Fee amount must be a non-negative integer kobo value.');
  }
  const netAmountKobo = params.netAmountKobo ?? amountKobo;
  if (!Number.isInteger(netAmountKobo) || netAmountKobo < 0) {
    throw new ConflictError('Net amount must be a non-negative integer kobo value.');
  }

  if (params.lines.length < 2) {
    throw new ConflictError('Double-entry ledger transaction requires at least two posting lines.');
  }

  let debitTotal = 0;
  let creditTotal = 0;
  for (const line of params.lines) {
    assertPositiveIntKobo(line.amountKobo, 'Ledger entry amount');
    if (line.entryType === 'DEBIT') {
      debitTotal += line.amountKobo;
    } else {
      creditTotal += line.amountKobo;
    }
  }
  if (debitTotal !== creditTotal) {
    throw new ConflictError(
      `Unbalanced double-entry ledger transaction (${params.reference}): DEBIT=${debitTotal} vs CREDIT=${creditTotal}.`,
    );
  }

  // Lock all touched wallets in deterministic sorted ID order to avoid deadlocks
  const touchedWalletIds = Array.from(
    new Set([params.primaryWalletId, ...params.lines.map((l) => l.walletId).filter((id): id is string => Boolean(id))]),
  ).sort();

  const lockedWallets = new Map<
    string,
    {
      row: WalletRecord;
      deltaAvailable: number;
      deltaPending: number;
      deltaReserved: number;
    }
  >();

  for (const walletId of touchedWalletIds) {
    const row = await tx.queryOne('SELECT * FROM wallets WHERE id = $1 LIMIT 1 FOR UPDATE', [walletId]);
    if (!row) {
      throw new ConflictError(`Referenced wallet (${walletId}) does not exist.`);
    }
    lockedWallets.set(walletId, {
      row: mapWalletRow(row),
      deltaAvailable: 0,
      deltaPending: 0,
      deltaReserved: 0,
    });
  }

  for (const line of params.lines) {
    if (!line.walletId || line.bucket === 'PLATFORM') continue;
    const entry = lockedWallets.get(line.walletId);
    if (!entry) continue;

    // Wallet accounts are LIABILITY accounts: CREDIT increases balance, DEBIT decreases balance
    const sign = line.entryType === 'CREDIT' ? 1 : -1;
    const delta = sign * line.amountKobo;

    if (entry.row.status === 'CLOSED') {
      throw new ConflictError('Cannot post ledger transaction to a closed wallet.');
    }
    if (entry.row.status === 'FROZEN') {
      const isAllowedInboundFrozen = Boolean(params.allowFrozenCredit && sign > 0);
      if (!isAllowedInboundFrozen) {
        throw new ConflictError(
          `Wallet is currently frozen${entry.row.freezeReason ? `: ${entry.row.freezeReason}` : '.'}`,
        );
      }
    }

    if (line.bucket === 'AVAILABLE') entry.deltaAvailable += delta;
    else if (line.bucket === 'PENDING') entry.deltaPending += delta;
    else if (line.bucket === 'RESERVED') entry.deltaReserved += delta;
  }

  const nowIso = new Date().toISOString();
  const updatedWallets = new Map<string, WalletRecord>();

  for (const [walletId, item] of lockedWallets.entries()) {
    const nextAvailable = item.row.availableBalanceKobo + item.deltaAvailable;
    const nextPending = item.row.pendingBalanceKobo + item.deltaPending;
    const nextReserved = item.row.reservedBalanceKobo + item.deltaReserved;

    if (nextAvailable < 0 || nextPending < 0 || nextReserved < 0) {
      throw new ConflictError('Insufficient wallet balance for this transaction.');
    }

    if (item.deltaAvailable !== 0 || item.deltaPending !== 0 || item.deltaReserved !== 0) {
      await tx.execute(
        `UPDATE wallets
         SET available_balance_kobo = $1,
             pending_balance_kobo = $2,
             reserved_balance_kobo = $3,
             updated_at = $4
         WHERE id = $5`,
        [nextAvailable, nextPending, nextReserved, nowIso, walletId],
      );
    }

    updatedWallets.set(walletId, {
      ...item.row,
      availableBalanceKobo: nextAvailable,
      pendingBalanceKobo: nextPending,
      reservedBalanceKobo: nextReserved,
      updatedAt: nowIso,
    });
  }

  const primaryUpdated = updatedWallets.get(params.primaryWalletId)!;
  const txId = `wtx-${crypto.randomUUID()}`;

  await tx.execute(
    `INSERT INTO wallet_transactions (
       id, wallet_id, transaction_type, status, reference, external_reference,
       amount_kobo, fee_kobo, net_amount_kobo, direction,
       balance_after_available_kobo, balance_after_pending_kobo, balance_after_reserved_kobo,
       order_id, withdrawal_id, funding_intent_id, narration, metadata_json, created_at
     )
     VALUES ($1, $2, $3, 'POSTED', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17::jsonb, $18)`,
    [
      txId,
      params.primaryWalletId,
      params.transactionType,
      params.reference,
      params.externalReference ?? null,
      amountKobo,
      feeKobo,
      netAmountKobo,
      params.direction,
      primaryUpdated.availableBalanceKobo,
      primaryUpdated.pendingBalanceKobo,
      primaryUpdated.reservedBalanceKobo,
      params.orderId ?? null,
      params.withdrawalId ?? null,
      params.fundingIntentId ?? null,
      params.narration.slice(0, 300),
      JSON.stringify(params.metadata ?? {}),
      nowIso,
    ],
  );

  for (const line of params.lines) {
    await tx.execute(
      `INSERT INTO ledger_entries (id, transaction_id, ledger_account_id, entry_type, amount_kobo, bucket, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        `le-${crypto.randomUUID()}`,
        txId,
        line.ledgerAccountId,
        line.entryType,
        line.amountKobo,
        line.bucket,
        nowIso,
      ],
    );
  }

  const inserted = (await tx.queryOne('SELECT * FROM wallet_transactions WHERE id = $1 LIMIT 1', [txId]))!;
  return {
    idempotentDuplicate: false,
    transaction: mapWalletTransactionRow(inserted),
    updatedWallets,
  };
}
