import crypto from 'node:crypto';
import type { Request } from 'express';
import { getPayVesselConfig, type PayVesselConfig } from '../config/env';
import { AppError, ServiceUnavailableError } from '../middleware/errorHandler';
import { emitStructuredLog } from '../middleware/requestLogger';
import type { BankDirectoryItem } from '../../shared/types';

const DEFAULT_PAYVESSEL_TIMEOUT_MS = 15_000;

export interface PayVesselRequestOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  requestId?: string;
  configOverride?: Partial<PayVesselConfig>;
}

export interface PayVesselVirtualAccountResult {
  bankCode: string;
  bankName: string;
  accountNumber: string;
  accountName: string;
  trackingReference: string;
  expiresAt: string | null;
  businessId: string;
  rawPayload: Record<string, unknown>;
}

export interface PayVesselWalletBalanceResult {
  availableKobo: number;
  ledgerKobo: number;
  currency: string;
  rawPayload: Record<string, unknown>;
}

export interface PayVesselBankValidationResult {
  bankCode: string;
  bankName: string;
  accountNumber: string;
  accountName: string;
}

export interface PayVesselTransferResult {
  reference: string;
  sessionId: string | null;
  status: 'pending' | 'success' | 'failed';
  feeKobo: number;
  message: string;
  rawPayload: Record<string, unknown>;
}

export interface PayVesselKycResult {
  verified: boolean;
  nameMatch: boolean | null;
  firstName: string | null;
  lastName: string | null;
  providerReference: string | null;
  message: string;
  rawSafeMetadata: Record<string, unknown>;
}

export interface NormalizedPayVesselWebhook {
  eventType: string;
  eventId: string;
  reference: string;
  trackingReference: string | null;
  accountNumber: string | null;
  bankCode: string | null;
  amountKobo: number;
  settlementAmountKobo: number;
  feeKobo: number;
  currency: string;
  status: 'successful' | 'failed' | 'pending';
  customerEmail: string | null;
  paidAt: string | null;
  description: string | null;
  metadata: Record<string, unknown>;
}

function resolveEffectiveConfig(override?: Partial<PayVesselConfig>): PayVesselConfig {
  const base = getPayVesselConfig();
  if (!override) return base;
  const merged = { ...base, ...override };
  merged.configured = Boolean(merged.apiKey && merged.apiSecret && merged.businessId);
  merged.webhookConfigured = Boolean(merged.apiSecret);
  return merged;
}

function requireConfiguredPayVessel(config: PayVesselConfig): {
  baseUrl: string;
  apiKey: string;
  apiSecret: string;
  businessId: string;
} {
  if (!config.apiKey || !config.apiSecret || !config.businessId) {
    throw new ServiceUnavailableError(
      'PAYVESSEL_NOT_CONFIGURED',
      'PayVessel virtual account & payout services are not configured. Set PAYVESSEL_API_KEY, PAYVESSEL_API_SECRET, and PAYVESSEL_BUSINESS_ID on the server.',
    );
  }
  return {
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    apiSecret: config.apiSecret,
    businessId: config.businessId,
  };
}

function toKoboFromMajor(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.round(raw * 100);
  }
  if (typeof raw === 'string' && raw.trim()) {
    const cleaned = raw.replace(/,/g, '').trim();
    const num = Number(cleaned);
    if (Number.isFinite(num)) {
      return Math.round(num * 100);
    }
  }
  return 0;
}

export function maskIdentifier(value: string, visibleEnd = 4): string {
  const clean = value.trim();
  if (clean.length <= visibleEnd) return '*'.repeat(clean.length);
  return `${'*'.repeat(clean.length - visibleEnd)}${clean.slice(-visibleEnd)}`;
}

async function callPayVesselApi(
  path: string,
  method: 'GET' | 'POST' | 'PUT',
  body: Record<string, unknown> | undefined,
  options?: PayVesselRequestOptions,
): Promise<{ statusCode: number; json: Record<string, unknown> }> {
  const config = resolveEffectiveConfig(options?.configOverride);
  const creds = requireConfiguredPayVessel(config);
  const fetchImpl = options?.fetchFn || fetch;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_PAYVESSEL_TIMEOUT_MS;
  const url = `${creds.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const resp = await fetchImpl(url, {
      method,
      headers: {
        'api-key': creds.apiKey,
        'api-secret': creds.apiSecret,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });

    const rawText = await resp.text().catch(() => '');
    let parsed: Record<string, unknown> = {};
    try {
      const candidate = rawText ? (JSON.parse(rawText) as unknown) : {};
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        parsed = candidate as Record<string, unknown>;
      }
    } catch {
      emitStructuredLog('error', 'payvessel_invalid_json', {
        requestId: options?.requestId,
        path,
        httpStatus: resp.status,
      });
      throw new AppError(
        502,
        'PAYVESSEL_INVALID_RESPONSE',
        `PayVessel returned a non-JSON response (HTTP ${resp.status}).`,
      );
    }

    if (!resp.ok) {
      const providerMsg =
        (typeof parsed.message === 'string' && parsed.message.trim()) ||
        (typeof parsed.error === 'string' && parsed.error.trim()) ||
        `PayVessel API error (HTTP ${resp.status})`;

      emitStructuredLog('error', 'payvessel_api_error', {
        requestId: options?.requestId,
        path,
        httpStatus: resp.status,
        providerMessage: providerMsg.slice(0, 180),
      });

      if (resp.status === 401 || resp.status === 403) {
        throw new AppError(
          502,
          'PAYVESSEL_AUTH_ERROR',
          `PayVessel rejected API credentials: ${providerMsg}`,
        );
      }
      throw new AppError(resp.status >= 400 && resp.status < 500 ? 400 : 502, 'PAYVESSEL_API_ERROR', providerMsg);
    }

    return { statusCode: resp.status, json: parsed };
  } catch (err) {
    if (err instanceof AppError) throw err;
    if (timedOut) {
      throw new AppError(504, 'PAYVESSEL_TIMEOUT', 'PayVessel request timed out. Please retry shortly.');
    }
    emitStructuredLog('error', 'payvessel_network_error', {
      requestId: options?.requestId,
      path,
      message: err instanceof Error ? err.message : String(err),
    });
    throw new AppError(502, 'PAYVESSEL_NETWORK_ERROR', 'Unable to reach PayVessel service.');
  } finally {
    clearTimeout(timer);
  }
}

function extractVirtualAccountFromResponse(
  json: Record<string, unknown>,
  fallbackBankCode: string,
  businessId: string,
): PayVesselVirtualAccountResult {
  const dataObj =
    json.data && typeof json.data === 'object' && !Array.isArray(json.data)
      ? (json.data as Record<string, unknown>)
      : json;

  const banksCandidate =
    (Array.isArray(json.banks) ? json.banks : null) ||
    (Array.isArray(dataObj.banks) ? dataObj.banks : null);

  const firstBank =
    banksCandidate && banksCandidate.length > 0 && typeof banksCandidate[0] === 'object' && banksCandidate[0] !== null
      ? (banksCandidate[0] as Record<string, unknown>)
      : dataObj;

  const nestedVa =
    firstBank.virtualAccount && typeof firstBank.virtualAccount === 'object'
      ? (firstBank.virtualAccount as Record<string, unknown>)
      : firstBank.virtual_account && typeof firstBank.virtual_account === 'object'
        ? (firstBank.virtual_account as Record<string, unknown>)
        : firstBank;

  const accountNumber = String(
    nestedVa.accountNumber ??
      nestedVa.account_number ??
      nestedVa.virtualAccountNumber ??
      firstBank.accountNumber ??
      firstBank.account_number ??
      '',
  ).trim();

  const bankName = String(
    nestedVa.bankName ??
      nestedVa.bank_name ??
      firstBank.bankName ??
      firstBank.bank_name ??
      (fallbackBankCode === '999991' ? 'PalmPay' : '9Payment Service Bank (9PSB)'),
  ).trim();

  const bankCode = String(
    nestedVa.bankCode ?? nestedVa.bank_code ?? firstBank.bankCode ?? firstBank.bank_code ?? fallbackBankCode,
  ).trim();

  const accountName = String(
    nestedVa.accountName ??
      nestedVa.account_name ??
      firstBank.accountName ??
      firstBank.account_name ??
      'Nitosi Customer Wallet',
  ).trim();

  const trackingReference = String(
    nestedVa.trackingReference ??
      nestedVa.tracking_reference ??
      firstBank.trackingReference ??
      firstBank.tracking_reference ??
      dataObj.trackingReference ??
      dataObj.tracking_reference ??
      json.trackingReference ??
      accountNumber,
  ).trim();

  const rawExpiry =
    nestedVa.expire_date ??
    nestedVa.expireDate ??
    nestedVa.expires_at ??
    firstBank.expire_date ??
    dataObj.expire_date ??
    json.expire_date ??
    null;

  let expiresAt: string | null = null;
  if (typeof rawExpiry === 'string' && rawExpiry.trim()) {
    const parsed = new Date(rawExpiry.trim());
    if (!Number.isNaN(parsed.getTime())) {
      expiresAt = parsed.toISOString();
    }
  }

  if (!accountNumber || !/^\d{8,14}$/.test(accountNumber)) {
    throw new AppError(
      502,
      'PAYVESSEL_INVALID_RESPONSE',
      'PayVessel did not return a valid virtual account number.',
    );
  }

  return {
    bankCode,
    bankName,
    accountNumber,
    accountName,
    trackingReference,
    expiresAt,
    businessId: String(json.business ?? dataObj.business ?? businessId),
    rawPayload: json,
  };
}

export async function createPayVesselVirtualAccount(
  params: {
    email: string;
    name: string;
    phoneNumber: string;
    bankCode: '120001' | '999991';
    accountType: 'STATIC' | 'DYNAMIC';
    bvn?: string;
    nin?: string;
  },
  options?: PayVesselRequestOptions,
): Promise<PayVesselVirtualAccountResult> {
  const config = resolveEffectiveConfig(options?.configOverride);
  const creds = requireConfiguredPayVessel(config);

  const payload: Record<string, unknown> = {
    email: params.email,
    name: params.name,
    phoneNumber: params.phoneNumber,
    bankcode: [params.bankCode],
    account_type: params.accountType,
    businessid: creds.businessId,
  };
  if (params.bvn) payload.bvn = params.bvn;
  if (params.nin) payload.nin = params.nin;

  const { json } = await callPayVesselApi(
    '/pms/api/external/request/customerReservedAccount/',
    'POST',
    payload,
    options,
  );

  if (json.status === false) {
    throw new AppError(
      400,
      'PAYVESSEL_VA_CREATE_FAILED',
      typeof json.message === 'string' ? json.message : 'Unable to provision virtual account with PayVessel.',
    );
  }

  return extractVirtualAccountFromResponse(json, params.bankCode, creds.businessId);
}

export async function getPayVesselVirtualAccount(
  idOrTrackingRef: string,
  options?: PayVesselRequestOptions,
): Promise<Record<string, unknown>> {
  const { json } = await callPayVesselApi(
    `/pms/api/external/request/customerReservedAccount/${encodeURIComponent(idOrTrackingRef)}`,
    'GET',
    undefined,
    options,
  );
  return json;
}

export async function upgradePayVesselVirtualAccountKyc(
  accountNumber: string,
  kyc: { bvn?: string; nin?: string },
  options?: PayVesselRequestOptions,
): Promise<Record<string, unknown>> {
  const body: Record<string, unknown> = {};
  if (kyc.bvn) body.bvn = kyc.bvn;
  if (kyc.nin) body.nin = kyc.nin;

  const { json } = await callPayVesselApi(
    `/pms/api/external/request/customerReservedAccount/${encodeURIComponent(accountNumber)}/`,
    'PUT',
    body,
    options,
  );
  return json;
}

export async function getPayVesselBusinessWallets(
  options?: PayVesselRequestOptions,
): Promise<Record<string, unknown>> {
  const { json } = await callPayVesselApi('/pms/api/external/request/wallet/', 'GET', undefined, options);
  return json;
}

export async function getPayVesselBusinessBalance(
  options?: PayVesselRequestOptions,
): Promise<PayVesselWalletBalanceResult> {
  const { json } = await callPayVesselApi(
    '/pms/api/external/request/wallet/balance/',
    'GET',
    undefined,
    options,
  );
  const data =
    json.data && typeof json.data === 'object' && !Array.isArray(json.data)
      ? (json.data as Record<string, unknown>)
      : json;

  const availableKobo = toKoboFromMajor(data.available_balance ?? data.availableBalance ?? 0);
  const ledgerKobo = toKoboFromMajor(data.ledger_balance ?? data.ledgerBalance ?? data.available_balance ?? 0);
  const currency = String(data.currency ?? 'NGN').toUpperCase();

  return {
    availableKobo,
    ledgerKobo,
    currency,
    rawPayload: json,
  };
}

export async function listPayVesselBanks(
  options?: PayVesselRequestOptions,
): Promise<BankDirectoryItem[]> {
  const { json } = await callPayVesselApi(
    '/pms/api/external/request/wallet/banks/',
    'GET',
    undefined,
    options,
  );
  const rawList = Array.isArray(json.data)
    ? json.data
    : Array.isArray(json.banks)
      ? json.banks
      : [];

  return rawList
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
    .filter((entry) => entry.is_active !== false)
    .map((entry) => ({
      bankCode: String(entry.bank_code ?? entry.bankCode ?? entry.code ?? '').trim(),
      bankName: String(entry.bank_name ?? entry.bankName ?? entry.name ?? '').trim(),
      bankShortName: String(
        entry.bank_short_name ?? entry.bankShortName ?? entry.bank_name ?? entry.bankName ?? '',
      ).trim(),
      bankLogoUrl:
        typeof entry.bank_logo_url === 'string' && entry.bank_logo_url.trim()
          ? entry.bank_logo_url.trim()
          : null,
    }))
    .filter((item) => Boolean(item.bankCode && item.bankName));
}

export async function validatePayVesselBankAccount(
  params: { accountNumber: string; bankCode: string },
  options?: PayVesselRequestOptions,
): Promise<PayVesselBankValidationResult> {
  const { json } = await callPayVesselApi(
    '/pms/api/external/request/wallet/validate-account/',
    'POST',
    {
      account_number: params.accountNumber,
      bank_code: params.bankCode,
    },
    options,
  );

  if (json.status === false) {
    throw new AppError(
      400,
      'PAYVESSEL_ACCOUNT_VALIDATION_FAILED',
      typeof json.message === 'string' ? json.message : 'Unable to verify bank account details.',
    );
  }

  const data =
    json.data && typeof json.data === 'object' && !Array.isArray(json.data)
      ? (json.data as Record<string, unknown>)
      : json;

  const accountName = String(data.account_name ?? data.accountName ?? '').trim();
  if (!accountName) {
    throw new AppError(
      400,
      'PAYVESSEL_ACCOUNT_VALIDATION_FAILED',
      'PayVessel did not return an account holder name for those bank details.',
    );
  }

  return {
    bankCode: String(data.bank_code ?? data.bankCode ?? params.bankCode).trim(),
    bankName: String(data.bank_name ?? data.bankName ?? '').trim(),
    accountNumber: String(data.account_number ?? data.accountNumber ?? params.accountNumber).trim(),
    accountName,
  };
}

export async function transferViaPayVessel(
  params: {
    amountKobo: number;
    accountNumber: string;
    bankCode: string;
    accountName: string;
    narration: string;
    reference: string;
    otp?: string;
  },
  options?: PayVesselRequestOptions,
): Promise<PayVesselTransferResult> {
  const payload: Record<string, unknown> = {
    amount: Number((params.amountKobo / 100).toFixed(2)),
    account_number: params.accountNumber,
    bank_code: params.bankCode,
    account_name: params.accountName,
    narration: params.narration,
    reference: params.reference,
  };
  if (params.otp) {
    payload.otp = params.otp;
  }

  const { json } = await callPayVesselApi(
    '/pms/api/external/request/wallet/transfer/',
    'POST',
    payload,
    options,
  );

  const data =
    json.data && typeof json.data === 'object' && !Array.isArray(json.data)
      ? (json.data as Record<string, unknown>)
      : json;

  const rawStatus = String(data.status ?? json.transfer_status ?? '').trim().toLowerCase();
  const status: 'pending' | 'success' | 'failed' =
    rawStatus === 'success' || rawStatus === 'successful' || rawStatus === 'completed'
      ? 'success'
      : rawStatus === 'failed' || rawStatus === 'reversed' || json.status === false
        ? 'failed'
        : 'pending';

  return {
    reference: String(data.reference ?? params.reference).trim(),
    sessionId:
      typeof data.session_id === 'string' && data.session_id.trim()
        ? data.session_id.trim()
        : typeof data.sessionId === 'string' && data.sessionId.trim()
          ? data.sessionId.trim()
          : null,
    status,
    feeKobo: toKoboFromMajor(data.fee ?? 0),
    message: typeof json.message === 'string' ? json.message : 'Transfer submitted to PayVessel.',
    rawPayload: json,
  };
}

export async function getPayVesselTransferStatus(
  params: { reference?: string; sessionId?: string },
  options?: PayVesselRequestOptions,
): Promise<PayVesselTransferResult> {
  const body: Record<string, unknown> = {};
  if (params.reference) body.reference = params.reference;
  if (params.sessionId) body.session_id = params.sessionId;

  const { json } = await callPayVesselApi(
    '/pms/api/external/request/wallet/transfer-status/',
    'POST',
    body,
    options,
  );

  const data =
    json.data && typeof json.data === 'object' && !Array.isArray(json.data)
      ? (json.data as Record<string, unknown>)
      : json;

  const rawStatus = String(data.status ?? '').trim().toLowerCase();
  const status: 'pending' | 'success' | 'failed' =
    rawStatus === 'success' || rawStatus === 'successful' || rawStatus === 'completed'
      ? 'success'
      : rawStatus === 'failed' || rawStatus === 'reversed'
        ? 'failed'
        : 'pending';

  return {
    reference: String(data.reference ?? params.reference ?? '').trim(),
    sessionId:
      typeof data.session_id === 'string' && data.session_id.trim() ? data.session_id.trim() : null,
    status,
    feeKobo: toKoboFromMajor(data.fee ?? 0),
    message: typeof json.message === 'string' ? json.message : `Transfer status: ${status}`,
    rawPayload: json,
  };
}

export async function verifyPayVesselKyc(
  params: {
    verificationType: 'BVN' | 'NIN';
    identifier: string;
    firstName: string;
    middleName?: string;
    lastName: string;
    gender: 'MALE' | 'FEMALE';
    birthday: string;
    phoneNumber: string;
  },
  options?: PayVesselRequestOptions,
): Promise<PayVesselKycResult> {
  const path =
    params.verificationType === 'BVN' ? '/kyc/api/v1/merchant/bvn/basic' : '/kyc/api/v1/merchant/nin/basic';

  const body: Record<string, unknown> =
    params.verificationType === 'BVN'
      ? {
          bvn: params.identifier,
          first_name: params.firstName,
          middle_name: params.middleName || '',
          last_name: params.lastName,
          gender: params.gender,
          birthday: params.birthday,
          phone_number: params.phoneNumber,
        }
      : {
          nin: params.identifier,
          first_name: params.firstName,
          middle_name: params.middleName || '',
          last_name: params.lastName,
          gender: params.gender,
          birthday: params.birthday,
          phone_number: params.phoneNumber,
        };

  const { json } = await callPayVesselApi(path, 'POST', body, options);

  const data =
    json.data && typeof json.data === 'object' && !Array.isArray(json.data)
      ? (json.data as Record<string, unknown>)
      : json;

  const ok =
    json.status === true ||
    json.status === 'success' ||
    String(data.status ?? '').toLowerCase() === 'verified' ||
    String(data.status ?? '').toLowerCase() === 'success';

  const firstNameMatch =
    typeof data.first_name === 'string'
      ? data.first_name.trim().toLowerCase() === params.firstName.trim().toLowerCase()
      : null;
  const lastNameMatch =
    typeof data.last_name === 'string'
      ? data.last_name.trim().toLowerCase() === params.lastName.trim().toLowerCase()
      : null;

  const explicitMatch =
    typeof data.name_match === 'boolean'
      ? data.name_match
      : firstNameMatch !== null && lastNameMatch !== null
        ? firstNameMatch && lastNameMatch
        : ok;

  return {
    verified: Boolean(ok && explicitMatch !== false),
    nameMatch: explicitMatch,
    firstName:
      typeof data.first_name === 'string' && data.first_name.trim()
        ? data.first_name.trim()
        : params.firstName,
    lastName:
      typeof data.last_name === 'string' && data.last_name.trim()
        ? data.last_name.trim()
        : params.lastName,
    providerReference:
      typeof data.reference === 'string'
        ? data.reference
        : typeof json.reference === 'string'
          ? json.reference
          : null,
    message:
      typeof json.message === 'string' && json.message.trim()
        ? json.message.trim()
        : ok
          ? `${params.verificationType} verified with PayVessel.`
          : `${params.verificationType} verification did not match.`,
    rawSafeMetadata: {
      status: json.status ?? null,
      nameMatch: explicitMatch,
      verificationType: params.verificationType,
      maskedIdentifier: maskIdentifier(params.identifier, 4),
    },
  };
}

export function verifyPayVesselWebhookSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  apiSecretOverride?: string,
): boolean {
  const secret = apiSecretOverride ?? getPayVesselConfig().apiSecret;
  if (!secret || !rawBody || !signatureHeader?.trim()) {
    return false;
  }
  const actual = signatureHeader.trim().toLowerCase();
  const expected = crypto.createHmac('sha512', secret).update(rawBody).digest('hex').toLowerCase();
  const aBuf = Buffer.from(actual, 'utf8');
  const bBuf = Buffer.from(expected, 'utf8');
  if (aBuf.length !== bBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(aBuf, bBuf);
}

export function extractWebhookSourceIp(req: Request): string | null {
  const xff = req.headers['x-forwarded-for'];
  const raw =
    (typeof xff === 'string' && xff.split(',')[0]?.trim()) ||
    (Array.isArray(xff) && xff[0]?.split(',')[0]?.trim()) ||
    (typeof req.headers['x-real-ip'] === 'string' && req.headers['x-real-ip'].trim()) ||
    req.ip ||
    req.socket?.remoteAddress ||
    '';
  const cleaned = raw.replace(/^::ffff:/i, '').trim();
  return cleaned || null;
}

export function isTrustedPayVesselWebhookIp(
  sourceIp: string | null,
  configOverride?: Partial<PayVesselConfig>,
): boolean {
  const config = resolveEffectiveConfig(configOverride);
  if (config.trustedWebhookIps.includes('*')) {
    return true;
  }
  if (!sourceIp) {
    return false;
  }
  return config.trustedWebhookIps.includes(sourceIp);
}

export function normalizePayVesselWebhookPayload(body: unknown): NormalizedPayVesselWebhook {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, 'INVALID_WEBHOOK_PAYLOAD', 'PayVessel webhook body must be a JSON object.');
  }
  const obj = body as Record<string, unknown>;
  const order =
    obj.order && typeof obj.order === 'object' && !Array.isArray(obj.order)
      ? (obj.order as Record<string, unknown>)
      : {};
  const tx =
    obj.transaction && typeof obj.transaction === 'object' && !Array.isArray(obj.transaction)
      ? (obj.transaction as Record<string, unknown>)
      : {};
  const va =
    (obj.virtualAccount && typeof obj.virtualAccount === 'object' ? (obj.virtualAccount as Record<string, unknown>) : null) ||
    (obj.virtual_account && typeof obj.virtual_account === 'object' ? (obj.virtual_account as Record<string, unknown>) : null) ||
    (obj.customer && typeof obj.customer === 'object' ? (obj.customer as Record<string, unknown>) : null) ||
    {};
  const metadata =
    obj.metadata && typeof obj.metadata === 'object' && !Array.isArray(obj.metadata)
      ? (obj.metadata as Record<string, unknown>)
      : {};

  const eventType = String(obj.event ?? obj.message ?? 'transaction.success').trim();
  const reference = String(
    tx.reference ?? obj.reference ?? order.reference ?? metadata.reference ?? '',
  ).trim();
  const trackingReference =
    String(
      va.trackingReference ??
        va.tracking_reference ??
        va.virtualAccountNumber ??
        obj.tracking_reference ??
        obj.trackingReference ??
        tx.tracking_reference ??
        '',
    ).trim() || null;

  const accountNumber =
    String(
      va.virtualAccountNumber ??
        va.account_number ??
        va.accountNumber ??
        obj.virtual_account_number ??
        obj.account_number ??
        '',
    ).trim() || null;

  const bankCode =
    String(va.virtualBankCode ?? va.bank_code ?? va.bankCode ?? obj.bank_code ?? '').trim() || null;

  const amountKobo = toKoboFromMajor(order.amount ?? tx.amount ?? obj.amount ?? 0);
  const feeKobo = toKoboFromMajor(order.fee ?? tx.fee ?? obj.fee ?? 0);
  const explicitSettlement = order.settlement_amount ?? order.settlementAmount ?? obj.settlement_amount;
  const settlementAmountKobo =
    explicitSettlement !== undefined && explicitSettlement !== null
      ? toKoboFromMajor(explicitSettlement)
      : Math.max(0, amountKobo - feeKobo);

  const currency = String(order.currency ?? tx.currency ?? obj.currency ?? 'NGN').trim().toUpperCase();
  const rawStatus = String(tx.status ?? order.status ?? obj.status ?? eventType).trim().toLowerCase();

  const status: 'successful' | 'failed' | 'pending' =
    rawStatus.includes('fail') || rawStatus.includes('revers')
      ? 'failed'
      : rawStatus.includes('pending')
        ? 'pending'
        : 'successful';

  const eventId =
    String(obj.event_id ?? obj.eventId ?? '').trim() ||
    `pv:${eventType}:${reference || accountNumber || 'unknown'}:${amountKobo}`;

  return {
    eventType,
    eventId,
    reference: reference || eventId,
    trackingReference,
    accountNumber,
    bankCode,
    amountKobo,
    settlementAmountKobo,
    feeKobo,
    currency,
    status,
    customerEmail: typeof tx.customer_email === 'string' ? tx.customer_email.trim() : null,
    paidAt: typeof tx.paid_at === 'string' ? tx.paid_at.trim() : null,
    description: typeof order.description === 'string' ? order.description.trim() : null,
    metadata,
  };
}
