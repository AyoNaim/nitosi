import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AuthUser } from '../../../shared/types';
import { normalizeNigerianPhone } from './africasTalkingAdapter';
import type { UssdMenuState, UssdProviderName, UssdSessionContext } from './types';

export const USSD_SESSION_TTL_MS = 5 * 60 * 1000;

export interface UssdSessionRow {
  id: string;
  provider: UssdProviderName;
  provider_session_id: string;
  phone_number: string;
  service_code: string;
  menu_state: UssdMenuState;
  context_json: string;
  last_input_seq: number;
  order_id: string | null;
  created_at: string;
  updated_at: string;
  expires_at: string;
}

export function parseSessionContext(rawJson: string): UssdSessionContext {
  try {
    const parsed = JSON.parse(rawJson);
    return parsed && typeof parsed === 'object' ? (parsed as UssdSessionContext) : {};
  } catch {
    return {};
  }
}

export function getCachedUssdCallbackResponse(
  db: DatabaseSync,
  provider: UssdProviderName,
  providerSessionId: string,
  inputSeq: number,
  rawText: string,
): string | null {
  const row = db
    .prepare(
      `SELECT response_text FROM ussd_callback_events
       WHERE provider = ? AND provider_session_id = ? AND input_seq = ? AND raw_text = ?
       LIMIT 1`,
    )
    .get(provider, providerSessionId, inputSeq, rawText) as { response_text: string } | undefined;
  return row ? row.response_text : null;
}

export function recordUssdCallbackResponse(
  db: DatabaseSync,
  provider: UssdProviderName,
  providerSessionId: string,
  inputSeq: number,
  rawText: string,
  responseText: string,
): void {
  db.prepare(
    `INSERT OR IGNORE INTO ussd_callback_events (
      id, provider, provider_session_id, input_seq, raw_text, response_text, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    crypto.randomUUID(),
    provider,
    providerSessionId,
    inputSeq,
    rawText,
    responseText,
    new Date().toISOString(),
  );
}

export function getUssdSession(
  db: DatabaseSync,
  provider: UssdProviderName,
  providerSessionId: string,
): UssdSessionRow | undefined {
  return db
    .prepare('SELECT * FROM ussd_sessions WHERE provider = ? AND provider_session_id = ? LIMIT 1')
    .get(provider, providerSessionId) as UssdSessionRow | undefined;
}

export function createUssdSession(
  db: DatabaseSync,
  params: {
    provider: UssdProviderName;
    providerSessionId: string;
    phoneNumber: string;
    serviceCode: string;
    menuState: UssdMenuState;
    context: UssdSessionContext;
    lastInputSeq: number;
  },
): UssdSessionRow {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const expiresAtIso = new Date(now + USSD_SESSION_TTL_MS).toISOString();
  const id = crypto.randomUUID();

  db.prepare(
    `INSERT INTO ussd_sessions (
      id, provider, provider_session_id, phone_number, service_code,
      menu_state, context_json, last_input_seq, order_id, created_at, updated_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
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
    expiresAtIso,
  );

  return getUssdSession(db, params.provider, params.providerSessionId)!;
}

export function updateUssdSession(
  db: DatabaseSync,
  sessionId: string,
  params: {
    menuState: UssdMenuState;
    context: UssdSessionContext;
    lastInputSeq: number;
    orderId?: string | null;
  },
): void {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const expiresAtIso = new Date(now + USSD_SESSION_TTL_MS).toISOString();

  if (params.orderId !== undefined) {
    db.prepare(
      `UPDATE ussd_sessions
       SET menu_state = ?, context_json = ?, last_input_seq = ?, order_id = ?, updated_at = ?, expires_at = ?
       WHERE id = ?`,
    ).run(
      params.menuState,
      JSON.stringify(params.context),
      params.lastInputSeq,
      params.orderId,
      nowIso,
      expiresAtIso,
      sessionId,
    );
  } else {
    db.prepare(
      `UPDATE ussd_sessions
       SET menu_state = ?, context_json = ?, last_input_seq = ?, updated_at = ?, expires_at = ?
       WHERE id = ?`,
    ).run(
      params.menuState,
      JSON.stringify(params.context),
      params.lastInputSeq,
      nowIso,
      expiresAtIso,
      sessionId,
    );
  }
}

export function findCustomerIdsByNormalizedPhone(db: DatabaseSync, normalizedPhone: string): string[] {
  const rows = db
    .prepare("SELECT id, phone, phone_normalized FROM users WHERE role = 'CUSTOMER'")
    .all() as { id: string; phone: string | null; phone_normalized: string | null }[];

  const matchedIds: string[] = [];
  for (const row of rows) {
    const candidate = row.phone_normalized || row.phone;
    if (!candidate) continue;
    try {
      if (normalizeNigerianPhone(candidate) === normalizedPhone) {
        matchedIds.push(row.id);
      }
    } catch {
      // Ignore malformed stored phone
    }
  }
  return matchedIds;
}

export function findOrCreateUssdCustomer(
  db: DatabaseSync,
  normalizedPhone: string,
  preferredArea = 'Oke-Fia',
): AuthUser {
  const existingCustomerIds = findCustomerIdsByNormalizedPhone(db, normalizedPhone);

  if (existingCustomerIds.length > 0) {
    const existing = db
      .prepare('SELECT * FROM users WHERE id = ? LIMIT 1')
      .get(existingCustomerIds[0]) as Record<string, unknown>;

    if (!existing.phone_normalized) {
      db.prepare('UPDATE users SET phone_normalized = ?, updated_at = ? WHERE id = ?').run(
        normalizedPhone,
        new Date().toISOString(),
        String(existing.id),
      );
    }

    return {
      id: String(existing.id),
      email: existing.email ? String(existing.email) : '',
      fullName: String(existing.full_name),
      phone: String(existing.phone || normalizedPhone),
      role: 'CUSTOMER',
      organisationId: null,
      organisationName: null,
      defaultArea: String(existing.default_area || preferredArea),
      savedAddress: String(existing.saved_address || ''),
      notifySms: Number(existing.notify_sms ?? 1) === 1,
      notifyEmail: Number(existing.notify_email ?? 0) === 1,
    };
  }

  const nowIso = new Date().toISOString();
  const userId = crypto.randomUUID();
  const displayName = `USSD Customer ${normalizedPhone.slice(-4)}`;

  db.prepare(
    `INSERT INTO users (
      id, email, password_hash, full_name, phone, phone_normalized, is_ussd_guest,
      role, default_area, saved_address, notify_sms, notify_email, is_suspended,
      created_at, updated_at
    ) VALUES (?, NULL, NULL, ?, ?, ?, 1, 'CUSTOMER', ?, '', 1, 0, 0, ?, ?)`,
  ).run(userId, displayName, normalizedPhone, normalizedPhone, preferredArea, nowIso, nowIso);

  return {
    id: userId,
    email: '',
    fullName: displayName,
    phone: normalizedPhone,
    role: 'CUSTOMER',
    organisationId: null,
    organisationName: null,
    defaultArea: preferredArea,
    savedAddress: '',
    notifySms: true,
    notifyEmail: false,
  };
}
