import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import crypto from 'node:crypto';
import { setTestDb, closeDb, getDb, type DbExecutor } from '../src/server/db/client';
import { createTestPgDb } from './helpers/pgTestDb';
import { runMigrations } from '../src/server/db/migrations';
import { seedInitialData } from '../src/server/db/seed';
import { createApiApp } from '../src/server/app';
import { createOrder, transitionMerchantOrderStatus } from '../src/server/services/orderService';
import {
  hashPassword,
  SESSION_COOKIE_NAME,
  signAuthToken,
} from '../src/server/middleware/auth';
import {
  createDisposableWalletFundingIntent,
  ensureCustomerWallet,
  getCustomerWalletOverview,
  getWalletFundingIntentStatus,
  processPayVesselWebhookEvent,
  provisionCustomerPermanentVirtualAccount,
  submitCustomerKycVerification,
} from '../src/server/services/walletService';
import {
  processOrderRefundWithLedger,
  releaseMerchantOrderEarningsTx,
} from '../src/server/services/walletCheckoutService';
import {
  ensureMerchantWallet,
  getMerchantWalletOverview,
  requestMerchantWithdrawal,
  validateAndSaveMerchantBankAccount,
} from '../src/server/services/merchantPayoutService';
import {
  adminCreateWalletAdjustmentRequest,
  adminResolveUnmatchedWebhookEvent,
  adminResolveWalletAdjustmentRequest,
  adminToggleWalletFreeze,
  runWalletAndPayVesselReconciliation,
} from '../src/server/services/reconciliationService';
import { verifyAndProcessPaymentWebhook, getSandboxWebhookSecret } from '../src/server/services/paymentService';
import {
  ensureSystemLedgerAccountsTx,
  ensureWalletWithLedgerAccountsTx,
  postBalancedLedgerTransactionTx,
} from '../src/server/services/ledgerService';
import type { AuthUser } from '../src/shared/types';

let pgDb: DbExecutor;
let server: http.Server;
let baseUrl: string;
let customerUser: AuthUser;
let secondCustomer: AuthUser;
let merchantOwner: AuthUser;
let adminUserA: AuthUser;
let adminUserB: AuthUser;
let restaurantId: string;
let menuItemId: string;
let menuItemPriceKobo: number;

const envBackup: Record<string, string | undefined> = {};
const TRACKED_ENV_KEYS = [
  'PAYVESSEL_ENV',
  'PAYVESSEL_BASE_URL',
  'PAYVESSEL_API_KEY',
  'PAYVESSEL_API_SECRET',
  'PAYVESSEL_BUSINESS_ID',
  'PAYVESSEL_TRUSTED_IPS',
  'WALLET_ENCRYPTION_KEY',
  'MERCHANT_COMMISSION_BPS',
  'MERCHANT_WITHDRAWAL_FEE_KOBO',
  'PAYSTACK_SECRET_KEY',
];

function snapshotEnv() {
  for (const key of TRACKED_ENV_KEYS) {
    envBackup[key] = process.env[key];
  }
}

function restoreEnv() {
  for (const key of TRACKED_ENV_KEYS) {
    if (envBackup[key] === undefined) delete process.env[key];
    else process.env[key] = envBackup[key];
  }
}

function configurePayVesselTestEnv() {
  process.env.PAYVESSEL_ENV = 'sandbox';
  process.env.PAYVESSEL_BASE_URL = 'https://sandbox.api.payvessel.com';
  process.env.PAYVESSEL_API_KEY = 'pv_test_api_key';
  process.env.PAYVESSEL_API_SECRET = 'pv_test_webhook_secret_key_12345';
  process.env.PAYVESSEL_BUSINESS_ID = 'PV-BIZ-TEST-001';
  process.env.PAYVESSEL_TRUSTED_IPS = '162.246.254.36,127.0.0.1';
  process.env.WALLET_ENCRYPTION_KEY =
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  process.env.MERCHANT_COMMISSION_BPS = '1000';
  process.env.MERCHANT_WITHDRAWAL_FEE_KOBO = '5000';
  process.env.PAYSTACK_SECRET_KEY = 'sk_test_paystack_wallet_suite_12345';
}

function signPayVesselWebhook(
  payload: Record<string, unknown>,
  secret = 'pv_test_webhook_secret_key_12345',
) {
  const rawBody = JSON.stringify(payload);
  const signature = crypto.createHmac('sha512', secret).update(rawBody).digest('hex');
  return { rawBody, signature };
}

let globalMockAccountSeq = 1000;

function makeMockPayVesselFetch(opts?: {
  availableBalanceNaira?: number;
  dynamicExpireDate?: string | null;
  transferStatus?: 'success' | 'pending' | 'failed';
  failTransfer?: boolean;
}) {
  return async (input: string | URL | Request, _init?: RequestInit): Promise<Response> => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (url.includes('/customerReservedAccount')) {
      if (_init?.method === 'PUT') {
        return new Response(JSON.stringify({ status: true, message: 'Upgraded' }), { status: 200 });
      }
      globalMockAccountSeq += 1;
      return new Response(
        JSON.stringify({
          status: true,
          banks: [
            {
              bankCode: '120001',
              bankName: '9Payment Service Bank (9PSB)',
              accountNumber: `90000${globalMockAccountSeq}`,
              accountName: 'Nitosi Test Account',
              trackingReference: `PV-TRK-${globalMockAccountSeq}`,
              expire_date: opts?.dynamicExpireDate ?? null,
            },
          ],
        }),
        { status: 200 },
      );
    }

    if (url.includes('/bvn/basic') || url.includes('/nin/basic')) {
      return new Response(
        JSON.stringify({
          status: true,
          message: 'Verification successful',
          data: {
            first_name: 'Adaeze',
            last_name: 'Ogunleye',
            name_match: true,
          },
        }),
        { status: 200 },
      );
    }

    if (url.includes('/wallet/balance')) {
      return new Response(
        JSON.stringify({
          status: true,
          data: {
            available_balance: opts?.availableBalanceNaira ?? 500000,
            ledger_balance: opts?.availableBalanceNaira ?? 500000,
          },
        }),
        { status: 200 },
      );
    }

    if (url.includes('/wallet/banks')) {
      return new Response(
        JSON.stringify({
          status: true,
          data: [
            { bank_code: '000014', bank_name: 'Access Bank', bank_short_name: 'Access' },
            { bank_code: '000013', bank_name: 'GTBank', bank_short_name: 'GTB' },
          ],
        }),
        { status: 200 },
      );
    }

    if (url.includes('/wallet/validate-account')) {
      return new Response(
        JSON.stringify({
          status: true,
          data: {
            account_name: 'ORI OLOKUN KITCHEN LTD',
            account_number: '0123456789',
            bank_code: '000014',
          },
        }),
        { status: 200 },
      );
    }

    if (url.includes('/wallet/transfer-status')) {
      return new Response(
        JSON.stringify({
          status: true,
          data: {
            status: opts?.transferStatus ?? 'success',
            session_id: 'PV-SESS-999',
          },
        }),
        { status: 200 },
      );
    }

    if (url.includes('/wallet/transfer')) {
      if (opts?.failTransfer) {
        return new Response(JSON.stringify({ status: false, message: 'Switch timeout' }), {
          status: 502,
        });
      }
      return new Response(
        JSON.stringify({
          status: true,
          data: {
            status: opts?.transferStatus ?? 'pending',
            reference: 'PV-TXF-MOCK',
            session_id: 'PV-SESS-101',
          },
        }),
        { status: 200 },
      );
    }

    return new Response(JSON.stringify({ status: true, data: {} }), { status: 200 });
  };
}

async function creditWalletForTest(walletId: string, amountKobo: number, ref: string) {
  await pgDb.withTransaction(async (tx) => {
    const sys = await ensureSystemLedgerAccountsTx(tx);
    const acct = (await tx.queryOne<{ id: string }>(
      'SELECT id FROM ledger_accounts WHERE wallet_id = $1 AND code = $2 LIMIT 1',
      [walletId, `WALLET:${walletId}:AVAILABLE`],
    ))!;
    await postBalancedLedgerTransactionTx(tx, {
      primaryWalletId: walletId,
      transactionType: 'ADMIN_ADJUSTMENT_CREDIT',
      reference: ref,
      amountKobo,
      direction: 'CREDIT',
      narration: 'Test balance calibration',
      lines: [
        {
          ledgerAccountId: sys.PLATFORM_REVENUE,
          entryType: 'DEBIT',
          bucket: 'PLATFORM',
          amountKobo,
        },
        {
          ledgerAccountId: acct.id,
          entryType: 'CREDIT',
          bucket: 'AVAILABLE',
          amountKobo,
          walletId,
        },
      ],
    });
  });
}

async function debitWalletForTest(walletId: string, amountKobo: number, ref: string) {
  await pgDb.withTransaction(async (tx) => {
    const sys = await ensureSystemLedgerAccountsTx(tx);
    const acct = (await tx.queryOne<{ id: string }>(
      'SELECT id FROM ledger_accounts WHERE wallet_id = $1 AND code = $2 LIMIT 1',
      [walletId, `WALLET:${walletId}:AVAILABLE`],
    ))!;
    await postBalancedLedgerTransactionTx(tx, {
      primaryWalletId: walletId,
      transactionType: 'ADMIN_ADJUSTMENT_DEBIT',
      reference: ref,
      amountKobo,
      direction: 'DEBIT',
      narration: 'Test balance calibration down',
      lines: [
        {
          ledgerAccountId: acct.id,
          entryType: 'DEBIT',
          bucket: 'AVAILABLE',
          amountKobo,
          walletId,
        },
        {
          ledgerAccountId: sys.PLATFORM_REVENUE,
          entryType: 'CREDIT',
          bucket: 'PLATFORM',
          amountKobo,
        },
      ],
    });
  });
}

beforeAll(async () => {
  pgDb = await createTestPgDb();
  setTestDb(pgDb);
  await runMigrations(pgDb);
  await seedInitialData(pgDb);

  const ada = (await pgDb.queryOne<Record<string, unknown>>(
    "SELECT * FROM users WHERE LOWER(email) = 'ada.customer@nitosi.ng' LIMIT 1",
  ))!;
  customerUser = {
    id: String(ada.id),
    email: String(ada.email),
    fullName: String(ada.full_name),
    phone: String(ada.phone || '+2348030000001'),
    role: 'CUSTOMER',
    organisationId: null,
    organisationName: null,
    defaultArea: String(ada.default_area || 'Oke-Fia'),
    savedAddress: String(ada.saved_address || 'Plot 12'),
    notifySms: true,
    notifyEmail: true,
  };

  secondCustomer = {
    id: crypto.randomUUID(),
    email: 'bisi.wallet@nitosi.ng',
    fullName: 'Bisi Adewale',
    phone: '+2348031112233',
    role: 'CUSTOMER',
    organisationId: null,
    organisationName: null,
    defaultArea: 'Olaiya',
    savedAddress: '10 Station Road',
    notifySms: true,
    notifyEmail: true,
  };
  await pgDb.execute(
    `INSERT INTO users (id, email, full_name, phone, role, default_area, saved_address, created_at, updated_at)
     VALUES ($1, $2, $3, $4, 'CUSTOMER', 'Olaiya', '10 Station Road', NOW(), NOW())`,
    [secondCustomer.id, secondCustomer.email, secondCustomer.fullName, secondCustomer.phone],
  );

  const biz = (await pgDb.queryOne<Record<string, unknown>>(
    "SELECT id, organisation_id FROM businesses WHERE slug = 'ori-olokun-heritage-kitchen-dada-estate' LIMIT 1",
  ))!;
  restaurantId = String(biz.id);
  const orgId = String(biz.organisation_id);

  const menu = (await pgDb.queryOne<{ id: string; price_kobo: number }>(
    'SELECT id, price_kobo FROM menu_items WHERE business_id = $1 LIMIT 1',
    [restaurantId],
  ))!;
  menuItemId = menu.id;
  menuItemPriceKobo = Number(menu.price_kobo);

  const merchRow = (await pgDb.queryOne<Record<string, unknown>>(
    `SELECT u.*
     FROM users u
     JOIN organisation_memberships om ON om.user_id = u.id
     WHERE om.organisation_id = $1 AND u.role = 'MERCHANT_OWNER'
     LIMIT 1`,
    [orgId],
  ))!;
  merchantOwner = {
    id: String(merchRow.id),
    email: String(merchRow.email),
    fullName: String(merchRow.full_name),
    phone: String(merchRow.phone || '+2348030000010'),
    role: 'MERCHANT_OWNER',
    organisationId: orgId,
    organisationName: 'Ori Olokun',
    defaultArea: 'Dada Estate',
    savedAddress: 'Dada Estate',
    notifySms: true,
    notifyEmail: true,
  };

  adminUserA = {
    id: crypto.randomUUID(),
    email: 'admin.one@nitosi.ng',
    fullName: 'Ops Admin One',
    phone: '+2348030000101',
    role: 'ADMIN',
    organisationId: null,
    organisationName: null,
    defaultArea: 'Oke-Fia',
    savedAddress: 'Ops Hub',
    notifySms: false,
    notifyEmail: true,
  };
  adminUserB = {
    id: crypto.randomUUID(),
    email: 'admin.two@nitosi.ng',
    fullName: 'Ops Admin Two',
    phone: '+2348030000102',
    role: 'ADMIN',
    organisationId: null,
    organisationName: null,
    defaultArea: 'Oke-Fia',
    savedAddress: 'Ops Hub',
    notifySms: false,
    notifyEmail: true,
  };
  for (const adm of [adminUserA, adminUserB]) {
    await pgDb.execute(
      `INSERT INTO users (id, email, full_name, phone, role, default_area, saved_address, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 'ADMIN', 'Oke-Fia', 'Ops Hub', NOW(), NOW())`,
      [adm.id, adm.email, adm.fullName, adm.phone],
    );
  }

  const app = createApiApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

beforeEach(() => {
  snapshotEnv();
  configurePayVesselTestEnv();
});

afterEach(() => {
  setTestDb(pgDb);
  restoreEnv();
});

afterAll(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  await closeDb();
});

describe('Nítòsí Wallets, Double-Entry Ledger, PayVessel, Payouts & Reconciliation Suite', () => {
  it('1. Provisions idempotent wallets and enforces DB check constraints and balanced double-entry ledger', async () => {
    const w1 = await ensureCustomerWallet(customerUser.id);
    const w2 = await ensureCustomerWallet(customerUser.id);
    expect(w1.id).toBe(w2.id);
    expect(w1.availableBalanceKobo).toBe(0);

    await expect(
      pgDb.execute('UPDATE wallets SET available_balance_kobo = -100 WHERE id = $1', [w1.id]),
    ).rejects.toThrow();

    await expect(
      pgDb.withTransaction(async (tx) => {
        const sys = await ensureSystemLedgerAccountsTx(tx);
        const ensured = await ensureWalletWithLedgerAccountsTx(tx, 'CUSTOMER', customerUser.id);
        return postBalancedLedgerTransactionTx(tx, {
          primaryWalletId: w1.id,
          transactionType: 'FUNDING_CREDIT',
          reference: `UNBAL-${Date.now()}`,
          amountKobo: 5000,
          direction: 'CREDIT',
          narration: 'Invalid unbalanced test entry',
          lines: [
            {
              ledgerAccountId: sys.PAYVESSEL_COLLECTION_CLEARING,
              entryType: 'DEBIT',
              bucket: 'PLATFORM',
              amountKobo: 5000,
            },
            {
              ledgerAccountId: ensured.ledgerAccounts.availableId,
              entryType: 'CREDIT',
              bucket: 'AVAILABLE',
              amountKobo: 4900,
              walletId: w1.id,
            },
          ],
        });
      }),
    ).rejects.toThrow(/Double-entry/i);
  });

  it('2. Permanent 9PSB VA works without KYC, PalmPay requires KYC, and BVN verification encrypts/masks without storing plaintext', async () => {
    const fetchFn = makeMockPayVesselFetch();

    // PalmPay rejected without BVN/NIN
    await expect(
      provisionCustomerPermanentVirtualAccount(customerUser, '999991', { fetchFn }),
    ).rejects.toMatchObject({ statusCode: 409 });

    // 9PSB allowed without KYC (Basic ₦30,000 limit)
    const va9psb = await provisionCustomerPermanentVirtualAccount(customerUser, '120001', {
      fetchFn,
    });
    expect(va9psb.bankCode).toBe('120001');
    expect(va9psb.kycLevel).toBe('BASIC_9PSB');
    expect(va9psb.dailyLimitKobo).toBe(3_000_000);

    // Submit BVN KYC
    const bvnNumber = '22233344455';
    const kycRes = await submitCustomerKycVerification(
      customerUser,
      {
        verificationType: 'BVN',
        identifier: bvnNumber,
        firstName: 'Adaeze',
        middleName: '',
        lastName: 'Ogunleye',
        gender: 'FEMALE',
        birthday: '1994-05-12',
        phoneNumber: '+2348030000001',
        consentAccepted: true,
      },
      { fetchFn },
    );

    expect(kycRes.verification.status).toBe('VERIFIED');
    expect(kycRes.verification.maskedIdentifier).toBe('*******4455');
    expect(JSON.stringify(kycRes)).not.toContain(bvnNumber);

    // Ensure DB has ZERO plaintext BVN
    const rawVerif = await pgDb.queryOne<Record<string, unknown>>(
      'SELECT * FROM identity_verifications WHERE user_id = $1 LIMIT 1',
      [customerUser.id],
    );
    expect(rawVerif).toBeTruthy();
    expect(JSON.stringify(rawVerif)).not.toContain(bvnNumber);

    // Confirm 9PSB VA upgraded cleanly
    const overviewAfter = await getCustomerWalletOverview(customerUser);
    expect(overviewAfter.kyc.bvnVerified).toBe(true);
    expect(overviewAfter.permanentAccount?.kycLevel).toBe('VERIFIED_BVN');
  });

  it('3. PayVessel webhook verifies HMAC-SHA512 & trusted IP, rejects tampering/untrusted IP, credits once on replay, and supports dynamic partial/over/expired edge cases', async () => {
    const fetchFn = makeMockPayVesselFetch({ dynamicExpireDate: null });
    const overview = await getCustomerWalletOverview(customerUser);
    const permAcct = overview.permanentAccount!;

    const payload = {
      order: {
        amount: 20000,
        settlement_amount: 20000,
        fee: 0,
        currency: 'NGN',
      },
      transaction: {
        reference: 'PV-REF-PERM-001',
        sessionid: 'SESS-PERM-001',
      },
      virtualAccount: {
        virtualAccountNumber: permAcct.accountNumber,
        trackingReference: permAcct.trackingReference,
      },
    };
    const { rawBody, signature } = signPayVesselWebhook(payload);

    // Bad signature over HTTP
    const badSigResp = await fetch(`${baseUrl}/api/payments/payvessel/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        HTTP_PAYVESSEL_HTTP_SIGNATURE: '0'.repeat(128),
        'x-forwarded-for': '162.246.254.36',
      },
      body: rawBody,
    });
    expect(badSigResp.status).toBe(409);

    // Untrusted IP rejected
    await expect(
      processPayVesselWebhookEvent({
        rawBody,
        signatureHeader: signature,
        sourceIp: '203.0.113.99',
        payload,
      }),
    ).rejects.toMatchObject({ statusCode: 403 });

    // Valid webhook processed over HTTP -> credits ₦20,000 (2,000,000 kobo)
    const okResp = await fetch(`${baseUrl}/api/payments/payvessel/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        HTTP_PAYVESSEL_HTTP_SIGNATURE: signature,
        'x-forwarded-for': '162.246.254.36',
      },
      body: rawBody,
    });
    expect(okResp.status).toBe(200);
    const okBody = (await okResp.json()) as {
      ok: boolean;
      status: string;
      idempotentDuplicate: boolean;
    };
    expect(okBody.ok).toBe(true);
    expect(okBody.status).toBe('PROCESSED');
    expect(okBody.idempotentDuplicate).toBe(false);

    // Replay same webhook -> idempotentDuplicate = true, NO double credit
    const replayResp = await fetch(`${baseUrl}/api/payments/payvessel/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        HTTP_PAYVESSEL_HTTP_SIGNATURE: signature,
        'x-forwarded-for': '162.246.254.36',
      },
      body: rawBody,
    });
    expect(replayResp.status).toBe(200);
    const replayBody = (await replayResp.json()) as { idempotentDuplicate: boolean; status: string };
    expect(replayBody.idempotentDuplicate).toBe(true);

    const wAfter = await ensureCustomerWallet(customerUser.id);
    expect(wAfter.availableBalanceKobo).toBe(2_000_000);

    // Dynamic VA without expire_date -> stays null (never fabricated)
    const dynIntent = await createDisposableWalletFundingIntent(
      secondCustomer,
      { amountNaira: 10000 },
      { fetchFn },
    );
    expect(dynIntent.expiresAt).toBeNull();
    expect(dynIntent.expectedAmountKobo).toBe(1_000_000);

    // Partial payment (₦4,000 of ₦10,000) -> PARTIAL_PAID
    const partialPayload = {
      order: { amount: 4000, settlement_amount: 4000, fee: 0, currency: 'NGN' },
      transaction: { reference: 'PV-REF-DYN-PART-1' },
      virtualAccount: {
        virtualAccountNumber: dynIntent.accountNumber,
        trackingReference: dynIntent.providerTrackingRef,
      },
    };
    const partialSigned = signPayVesselWebhook(partialPayload);
    await processPayVesselWebhookEvent({
      rawBody: partialSigned.rawBody,
      signatureHeader: partialSigned.signature,
      sourceIp: '162.246.254.36',
      payload: partialPayload,
    });
    const statusAfterPartial = await getWalletFundingIntentStatus(secondCustomer, dynIntent.id);
    expect(statusAfterPartial.intent.status).toBe('PARTIAL_PAID');
    expect(statusAfterPartial.wallet.availableBalanceKobo).toBe(400_000);

    // Overpayment completion (another ₦7,500 -> total ₦11,500 > ₦10,000) -> OVERPAID & VA marks USED
    const overPayload = {
      order: { amount: 7500, settlement_amount: 7500, fee: 0, currency: 'NGN' },
      transaction: { reference: 'PV-REF-DYN-OVER-2' },
      virtualAccount: {
        virtualAccountNumber: dynIntent.accountNumber,
        trackingReference: dynIntent.providerTrackingRef,
      },
    };
    const overSigned = signPayVesselWebhook(overPayload);
    await processPayVesselWebhookEvent({
      rawBody: overSigned.rawBody,
      signatureHeader: overSigned.signature,
      sourceIp: '162.246.254.36',
      payload: overPayload,
    });
    const statusAfterOver = await getWalletFundingIntentStatus(secondCustomer, dynIntent.id);
    expect(statusAfterOver.intent.status).toBe('OVERPAID');
    expect(statusAfterOver.wallet.availableBalanceKobo).toBe(1_150_000);

    // Subsequent transfer to already USED dynamic VA -> rejected into UNMATCHED queue
    const usedVaPayload = {
      order: { amount: 3000, settlement_amount: 3000, fee: 0, currency: 'NGN' },
      transaction: { reference: 'PV-REF-DYN-USED-3' },
      virtualAccount: {
        virtualAccountNumber: dynIntent.accountNumber,
        trackingReference: dynIntent.providerTrackingRef,
      },
    };
    const usedSigned = signPayVesselWebhook(usedVaPayload);
    const unmatchedOutcome = await processPayVesselWebhookEvent({
      rawBody: usedSigned.rawBody,
      signatureHeader: usedSigned.signature,
      sourceIp: '162.246.254.36',
      payload: usedVaPayload,
    });
    expect(unmatchedOutcome.status).toBe('UNMATCHED');
    const secCustomerWalletAfterUsed = await ensureCustomerWallet(secondCustomer.id);
    expect(secCustomerWalletAfterUsed.availableBalanceKobo).toBe(1_150_000);

    // Expired dynamic VA -> rejected into UNMATCHED queue without crediting wallet
    const expiredIso = new Date(Date.now() - 120_000).toISOString();
    const expiredDynIntent = await createDisposableWalletFundingIntent(
      secondCustomer,
      { amountNaira: 5000 },
      { fetchFn: makeMockPayVesselFetch({ dynamicExpireDate: expiredIso }) },
    );
    expect(expiredDynIntent.expiresAt).toBe(expiredIso);
    const expiredPayload = {
      order: { amount: 5000, settlement_amount: 5000, fee: 0, currency: 'NGN' },
      transaction: { reference: 'PV-REF-DYN-EXPIRED-4' },
      virtualAccount: {
        virtualAccountNumber: expiredDynIntent.accountNumber,
        trackingReference: expiredDynIntent.providerTrackingRef,
      },
    };
    const expiredSigned = signPayVesselWebhook(expiredPayload);
    const expiredOutcome = await processPayVesselWebhookEvent({
      rawBody: expiredSigned.rawBody,
      signatureHeader: expiredSigned.signature,
      sourceIp: '162.246.254.36',
      payload: expiredPayload,
    });
    expect(expiredOutcome.status).toBe('UNMATCHED');
    const secCustomerWalletAfterExpired = await ensureCustomerWallet(secondCustomer.id);
    expect(secCustomerWalletAfterExpired.availableBalanceKobo).toBe(1_150_000);
  });

  it('4. Concurrent wallet checkouts never go negative, settle merchant pending -> DELIVERED available idempotently, and handle full/partial refunds', async () => {
    const buyer = secondCustomer;
    const probeOrder = await createOrder(buyer, {
      businessId: restaurantId,
      fulfilmentMethod: 'COLLECTION',
      deliveryArea: 'Dada Estate',
      deliveryAddress: 'Collection Counter',
      deliveryInstructions: '',
      paymentProvider: 'PAYSTACK',
      items: [{ menuItemId, quantity: 1 }],
    });
    const orderTotal = probeOrder.totalKobo;

    // Calibrate buyer wallet exact balance to orderTotal + 10_000 (strictly less than 2 * orderTotal)
    const buyerWallet = await ensureCustomerWallet(buyer.id);
    const targetBalance = orderTotal + 10_000;
    const delta = targetBalance - buyerWallet.availableBalanceKobo;
    if (delta > 0) {
      await creditWalletForTest(buyerWallet.id, delta, `TEST-CALIB-UP-${Date.now()}`);
    } else if (delta < 0) {
      await debitWalletForTest(buyerWallet.id, Math.abs(delta), `TEST-CALIB-DN-${Date.now()}`);
    }

    // Launch two concurrent wallet checkouts racing against tight balance
    const [res1, res2] = await Promise.allSettled([
      createOrder(buyer, {
        businessId: restaurantId,
        fulfilmentMethod: 'COLLECTION',
        deliveryArea: 'Dada Estate',
        deliveryAddress: 'Collection Counter',
        deliveryInstructions: '',
        paymentProvider: 'WALLET',
        items: [{ menuItemId, quantity: 1 }],
      }),
      createOrder(buyer, {
        businessId: restaurantId,
        fulfilmentMethod: 'COLLECTION',
        deliveryArea: 'Dada Estate',
        deliveryAddress: 'Collection Counter',
        deliveryInstructions: '',
        paymentProvider: 'WALLET',
        items: [{ menuItemId, quantity: 1 }],
      }),
    ]);

    const fulfilled = [res1, res2].filter((r) => r.status === 'fulfilled');
    const rejected = [res1, res2].filter((r) => r.status === 'rejected');
    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(1);

    const paidOrder = (
      fulfilled[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof createOrder>>>
    ).value;
    expect(paidOrder.paymentStatus).toBe('PAID');

    const walletAfterRace = await ensureCustomerWallet(buyer.id);
    expect(walletAfterRace.availableBalanceKobo).toBe(10_000);

    // Merchant wallet has pending earnings (10% platform commission deducted)
    const merchWalletBeforeDeliver = await ensureMerchantWallet(restaurantId);
    const expectedCommission = Math.round((menuItemPriceKobo * 1000) / 10_000);
    const expectedNet = menuItemPriceKobo - expectedCommission;
    expect(merchWalletBeforeDeliver.pendingBalanceKobo).toBe(expectedNet);
    expect(merchWalletBeforeDeliver.availableBalanceKobo).toBe(0);

    // Deliver order -> releases pending to available idempotently
    await transitionMerchantOrderStatus(
      merchantOwner,
      merchantOwner.organisationId!,
      paidOrder.id,
      'ACCEPTED',
      'Accepted in test',
    );
    await transitionMerchantOrderStatus(
      merchantOwner,
      merchantOwner.organisationId!,
      paidOrder.id,
      'PREPARING',
      'Preparing in test',
    );
    await transitionMerchantOrderStatus(
      merchantOwner,
      merchantOwner.organisationId!,
      paidOrder.id,
      'READY_FOR_COLLECTION',
      'Ready for pickup in test',
    );
    await transitionMerchantOrderStatus(
      merchantOwner,
      merchantOwner.organisationId!,
      paidOrder.id,
      'DELIVERED',
      'Collected in test',
    );

    // Calling releaseMerchantOrderEarningsTx a second time must be strictly idempotent
    await pgDb.withTransaction((tx) =>
      releaseMerchantOrderEarningsTx(tx, paidOrder.id, new Date().toISOString()),
    );

    const merchWalletAfterDeliver = await ensureMerchantWallet(restaurantId);
    expect(merchWalletAfterDeliver.pendingBalanceKobo).toBe(0);
    expect(merchWalletAfterDeliver.availableBalanceKobo).toBe(expectedNet);

    // Partial refund of ₦500 (50,000 kobo) to customer wallet
    const partialRefundAmount = Math.min(50_000, Math.floor(paidOrder.totalKobo / 2));
    const partialRefundRes = await processOrderRefundWithLedger(adminUserA, paidOrder.id, {
      amountKobo: partialRefundAmount,
      refundDestination: 'WALLET',
      reason: 'Missing side dish compensation',
    });
    expect(partialRefundRes.status).toBe('PARTIALLY_REFUNDED');

    // Over-refund attempt beyond remaining paid amount must be blocked
    await expect(
      processOrderRefundWithLedger(adminUserA, paidOrder.id, {
        amountKobo: paidOrder.totalKobo,
        refundDestination: 'WALLET',
        reason: 'Over-refund blocked test',
      }),
    ).rejects.toMatchObject({ statusCode: 409 });

    // Remaining balance full refund closes out order refund
    const remainingKobo = paidOrder.totalKobo - partialRefundAmount;
    const finalRefundRes = await processOrderRefundWithLedger(adminUserA, paidOrder.id, {
      amountKobo: remainingKobo,
      refundDestination: 'WALLET',
      reason: 'Remaining refund issued',
    });
    expect(finalRefundRes.status).toBe('REFUNDED');

    const buyerAfterRefund = await ensureCustomerWallet(buyer.id);
    expect(buyerAfterRefund.availableBalanceKobo).toBe(10_000 + paidOrder.totalKobo);

    // Existing Paystack verified payment also records merchant pending earnings
    const paystackRawBody = JSON.stringify({
      event: 'charge.success',
      data: {
        reference: probeOrder.paymentReference,
        amount: probeOrder.totalKobo,
      },
    });
    const paystackSig = crypto
      .createHmac('sha512', process.env.PAYSTACK_SECRET_KEY!)
      .update(paystackRawBody)
      .digest('hex');
    await verifyAndProcessPaymentWebhook({
      provider: 'PAYSTACK',
      eventId: `evt-ps-${Date.now()}`,
      reference: probeOrder.paymentReference,
      amountKobo: probeOrder.totalKobo,
      currency: 'NGN',
      gatewayTransactionId: `PS-TXN-${Date.now()}`,
      status: 'successful',
      rawBody: paystackRawBody,
      signatureHeader: paystackSig,
    });
    const merchWalletAfterPaystack = await ensureMerchantWallet(restaurantId);
    expect(merchWalletAfterPaystack.pendingBalanceKobo).toBe(expectedNet);
  });

  it('5. Merchant bank verification masks NUBAN, requires password re-auth, enforces concurrent withdrawal lock, and auto-releases failed transfers', async () => {
    const fetchFn = makeMockPayVesselFetch({ availableBalanceNaira: 100000, transferStatus: 'pending' });
    const merchWallet = await ensureMerchantWallet(restaurantId);

    // Credit merchant available balance with ₦20,000 (2,000,000 kobo)
    await creditWalletForTest(merchWallet.id, 2_000_000, `M-TOPUP-${Date.now()}`);

    const savedBank = await validateAndSaveMerchantBankAccount(
      merchantOwner,
      merchantOwner.organisationId!,
      {
        bankCode: '000014',
        bankName: 'Access Bank',
        accountNumber: '0123456789',
        setAsDefault: true,
      },
      { fetchFn },
    );
    expect(savedBank.maskedAccountNumber).toBe('******6789');
    expect(JSON.stringify(savedBank)).not.toContain('0123456789');

    // Set known password hash for merchantOwner so password verification can run
    const passHash = hashPassword('MerchantPass#2026');
    await pgDb.execute('UPDATE users SET password_hash = $1 WHERE id = $2', [
      passHash,
      merchantOwner.id,
    ]);

    // Wrong password rejected
    await expect(
      requestMerchantWithdrawal(
        merchantOwner,
        merchantOwner.organisationId!,
        {
          bankAccountId: savedBank.id,
          amountNaira: 1000,
          password: 'WrongPassword',
          narration: 'Bad auth attempt',
        },
        { fetchFn },
      ),
    ).rejects.toMatchObject({ statusCode: 401 });

    // Failed PayVessel transfer records FAILED status and automatically releases reserved balance back to available
    const beforeFailWallet = await ensureMerchantWallet(restaurantId);
    const failFetch = makeMockPayVesselFetch({ failTransfer: true, availableBalanceNaira: 100000 });
    const failedWithdrawal = await requestMerchantWithdrawal(
      merchantOwner,
      merchantOwner.organisationId!,
      {
        bankAccountId: savedBank.id,
        amountNaira: 12000,
        password: 'MerchantPass#2026',
        narration: 'Should auto-release on failure',
      },
      { fetchFn: failFetch },
    );
    expect(failedWithdrawal.status).toBe('FAILED');
    expect(failedWithdrawal.failureReason).toMatch(/Switch timeout/i);

    const afterFailWallet = await ensureMerchantWallet(restaurantId);
    expect(afterFailWallet.availableBalanceKobo).toBe(beforeFailWallet.availableBalanceKobo);
    expect(afterFailWallet.reservedBalanceKobo).toBe(beforeFailWallet.reservedBalanceKobo);

    // Concurrent withdrawals racing against ₦20,000+ available balance (two ₦15,000 requests -> only 1 can succeed)
    const [wd1, wd2] = await Promise.allSettled([
      requestMerchantWithdrawal(
        merchantOwner,
        merchantOwner.organisationId!,
        {
          bankAccountId: savedBank.id,
          amountNaira: 15000,
          password: 'MerchantPass#2026',
          narration: 'Concurrent payout A',
        },
        { fetchFn },
      ),
      requestMerchantWithdrawal(
        merchantOwner,
        merchantOwner.organisationId!,
        {
          bankAccountId: savedBank.id,
          amountNaira: 15000,
          password: 'MerchantPass#2026',
          narration: 'Concurrent payout B',
        },
        { fetchFn },
      ),
    ]);

    const okWds = [wd1, wd2].filter((r) => r.status === 'fulfilled');
    const errWds = [wd1, wd2].filter((r) => r.status === 'rejected');
    expect(okWds.length).toBe(1);
    expect(errWds.length).toBe(1);

    const merchOverview = await getMerchantWalletOverview(merchantOwner.organisationId!);
    expect(merchOverview.wallet.reservedBalanceKobo).toBeGreaterThanOrEqual(1_505_000);
  });

  it('6. Frozen wallet blocks spending while logging inbound funds, dual-approval blocks self-approval, and full reconciliation reports healthy ledger', async () => {
    const custWallet = await ensureCustomerWallet(customerUser.id);
    const frozenWallet = await adminToggleWalletFreeze(adminUserA, custWallet.id, {
      frozen: true,
      reason: 'Suspected account takeover verification',
    });
    expect(frozenWallet.status).toBe('FROZEN');

    // Wallet checkout blocked while frozen
    await expect(
      createOrder(customerUser, {
        businessId: restaurantId,
        fulfilmentMethod: 'COLLECTION',
        deliveryArea: 'Oke-Fia',
        deliveryAddress: 'Pickup',
        deliveryInstructions: '',
        paymentProvider: 'WALLET',
        items: [{ menuItemId, quantity: 1 }],
      }),
    ).rejects.toMatchObject({ statusCode: 409 });

    // Dual-approval adjustment: self-approval rejected (403)
    const adjReq = await adminCreateWalletAdjustmentRequest(adminUserA, {
      walletId: custWallet.id,
      direction: 'CREDIT',
      amountNaira: 250,
      reason: 'Customer goodwill credit adjustment',
    });
    await expect(
      adminResolveWalletAdjustmentRequest(adminUserA, adjReq.id, {
        decision: 'APPROVE',
        note: 'Trying self approval',
      }),
    ).rejects.toMatchObject({ statusCode: 403 });

    // Second admin approves cleanly
    const resolvedAdj = await adminResolveWalletAdjustmentRequest(adminUserB, adjReq.id, {
      decision: 'APPROVE',
      note: 'Dual admin review confirmed',
    });
    expect(resolvedAdj.status).toBe('APPROVED');

    // Unfreeze customer wallet
    const unfrozen = await adminToggleWalletFreeze(adminUserB, custWallet.id, {
      frozen: false,
      reason: 'Customer identity verified cleanly',
    });
    expect(unfrozen.status).toBe('ACTIVE');

    // Also resolve the unmatched webhook events recorded earlier in test 3
    const unmatchedRows = await pgDb.query<{ id: string }>(
      "SELECT id FROM payvessel_webhook_events WHERE processing_status = 'UNMATCHED'",
    );
    for (const row of unmatchedRows.rows) {
      const resolvedWebhook = await adminResolveUnmatchedWebhookEvent(
        adminUserA,
        row.id,
        {
          targetUserId: customerUser.id,
          note: 'Matched to customer via bank session trace',
        },
      );
      expect(resolvedWebhook.walletId).toBe(custWallet.id);
      expect(resolvedWebhook.amountKobo).toBeGreaterThan(0);
    }

    // Run full reconciliation check across entire database
    const report = await runWalletAndPayVesselReconciliation(adminUserA, {
      fetchFn: makeMockPayVesselFetch({ availableBalanceNaira: 500000 }),
    });
    expect(report.unbalancedJournalTransactions.length).toBe(0);
    if (report.walletLedgerDrifts.length > 0) {
      const driftIds = report.walletLedgerDrifts.map((d) => d.walletId);
      const txs = await pgDb.query(
        'SELECT wallet_id, transaction_type, reference, amount_kobo, balance_after_available_kobo, balance_after_pending_kobo, balance_after_reserved_kobo FROM wallet_transactions WHERE wallet_id = ANY($1) ORDER BY created_at ASC',
        [driftIds],
      );
      const les = await pgDb.query(
        'SELECT la.wallet_id, wt.transaction_type, wt.reference, le.entry_type, le.bucket, le.amount_kobo FROM ledger_entries le JOIN wallet_transactions wt ON wt.id = le.transaction_id JOIN ledger_accounts la ON la.id = le.ledger_account_id WHERE la.wallet_id = ANY($1) ORDER BY le.created_at ASC',
        [driftIds],
      );
      console.error('DRIFTS:', JSON.stringify(report.walletLedgerDrifts));
      console.error('DRIFT_TXS:', JSON.stringify(txs.rows));
      console.error('DRIFT_LES:', JSON.stringify(les.rows));
    }
    expect(report.walletLedgerDrifts.length).toBe(0);
    expect(report.unmatchedFundingEvents.length).toBe(0);
    expect(report.healthy).toBe(true);

    // Check auth route works with signed session cookie for /api/wallet
    const token = await signAuthToken(customerUser.id, customerUser.role);
    const httpWalletRes = await fetch(`${baseUrl}/api/wallet`, {
      headers: {
        Cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
      },
    });
    expect(httpWalletRes.status).toBe(200);
    const httpWalletJson = (await httpWalletRes.json()) as { wallet: { id: string } };
    expect(httpWalletJson.wallet.id).toBe(custWallet.id);
  });
});
