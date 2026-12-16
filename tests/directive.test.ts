import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { InfiniteQueryObserver, QueryClient } from '@tanstack/react-query';
import { setTestDb, closeDb, getDb } from '../src/server/db/client';
import { runMigrations } from '../src/server/db/migrations';
import { seedInitialData } from '../src/server/db/seed';
import { createApiApp } from '../src/server/app';
import { setTestEmailTransport } from '../src/server/services/emailService';
import { createTestPgDb } from './helpers/pgTestDb';
import type {
  AuthUser,
  BusinessSummary,
  BusinessVerificationRecord,
  PaginatedBusinessesResponse,
  UniversalSearchResults,
  VerificationPhotoRecord,
} from '../src/shared/types';

// Minimal valid magic-byte payloads for real image validation tests
const VALID_1X1_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);
const VALID_JPEG_HEADER = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48,
  0x00, 0x48, 0x00, 0x00, 0xff, 0xd9,
]);

let server: http.Server;
let baseUrl: string;
const capturedOtpsByEmail = new Map<string, string>();

interface ApiResult<T> {
  status: number;
  data: T;
  headers: Headers;
  cookiePair: string | null;
}

function extractSessionCookie(headers: Headers): string | null {
  const getSetCookie = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  const cookies = typeof getSetCookie === 'function' ? getSetCookie.call(headers) : [];
  if (cookies.length === 0) {
    const raw = headers.get('set-cookie');
    if (raw) cookies.push(raw);
  }
  for (const c of cookies) {
    const match = c.match(/(nitosi_session=[^;]+)/);
    if (match) return match[1];
  }
  return null;
}

async function reqJson<T>(
  route: string,
  options: {
    method?: string;
    token?: string;
    cookie?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {},
): Promise<ApiResult<T>> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'fetch',
    ...(options.headers || {}),
  };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.token) headers['Authorization'] = `Bearer ${options.token}`;
  if (options.cookie) headers['Cookie'] = options.cookie;

  const res = await fetch(`${baseUrl}${route}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const text = await res.text();
  let data = {} as T;
  if (text) {
    try {
      data = JSON.parse(text) as T;
    } catch {
      data = text as unknown as T;
    }
  }
  return {
    status: res.status,
    data,
    headers: res.headers,
    cookiePair: extractSessionCookie(res.headers),
  };
}

async function uploadPhoto(
  buffer: Buffer,
  options: {
    token?: string;
    cookie?: string;
    contentType?: string;
    filename?: string;
  },
): Promise<ApiResult<{ photo?: VerificationPhotoRecord; error?: { code: string; message: string } }>> {
  const headers: Record<string, string> = {
    'Content-Type': options.contentType || 'image/png',
    'X-Filename': encodeURIComponent(options.filename || 'storefront.png'),
    'X-Requested-With': 'fetch',
  };
  if (options.token) headers['Authorization'] = `Bearer ${options.token}`;
  if (options.cookie) headers['Cookie'] = options.cookie;

  const res = await fetch(`${baseUrl}/api/merchant/verification/photos`, {
    method: 'POST',
    headers,
    body: new Uint8Array(buffer),
  });
  const data = (await res.json()) as {
    photo?: VerificationPhotoRecord;
    error?: { code: string; message: string };
  };
  return {
    status: res.status,
    data,
    headers: res.headers,
    cookiePair: extractSessionCookie(res.headers),
  };
}

beforeAll(async () => {
  setTestEmailTransport(async (msg) => {
    if (msg.otpCodeForTestOnly) {
      capturedOtpsByEmail.set(msg.to.toLowerCase(), msg.otpCodeForTestOnly);
    }
    return { id: `test-email-${Date.now()}` };
  });

  const pgDb = await createTestPgDb();
  setTestDb(pgDb);
  await runMigrations(pgDb);
  await seedInitialData(pgDb);

  const app = createApiApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  setTestEmailTransport(null);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closeDb();
});

async function completeSignupEmailOtp(email: string): Promise<ApiResult<{ token: string; user: AuthUser }>> {
  const code = capturedOtpsByEmail.get(email.toLowerCase());
  expect(code).toMatch(/^\d{6}$/);
  return reqJson<{ token: string; user: AuthUser }>('/api/auth/verify-email-otp', {
    method: 'POST',
    body: { email, code },
  });
}

describe('Principal Directive: Account Exclusivity, Verification & Automatic Discovery', () => {
  it('Part 1: enforces single-account exclusivity, persistent cookie sessions, CSRF guards, and genuine server-side logout', async () => {
    // 1. Unauthenticated access to protected routes is rejected
    expect((await reqJson('/api/merchant/workspace')).status).toBe(401);
    expect((await reqJson('/api/merchant/verification')).status).toBe(401);
    expect((await reqJson('/api/admin/overview')).status).toBe(401);
    expect((await reqJson('/api/orders/mine')).status).toBe(401);

    const anonSession = await reqJson<{ authenticated: boolean; user: AuthUser | null }>('/api/auth/session');
    expect(anonSession.status).toBe(200);
    expect(anonSession.data.authenticated).toBe(false);
    expect(anonSession.data.user).toBeNull();

    // 2. Customer registers cleanly (pending OTP), then verifies OTP to receive Bearer token and HttpOnly session cookie
    const custSignup = await reqJson<{ requiresEmailVerification: boolean }>('/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'Damilola Customer',
        email: 'damilola.exclusive@example.ng',
        password: 'CustomerPass2026!',
        phone: '+234 803 100 0001',
        defaultArea: 'Oke-Fia',
      },
    });
    expect(custSignup.status).toBe(201);
    expect(custSignup.data.requiresEmailVerification).toBe(true);
    expect(custSignup.cookiePair).toBeNull();

    const custReg = await completeSignupEmailOtp('damilola.exclusive@example.ng');
    expect(custReg.status).toBe(200);
    expect(custReg.data.user.role).toBe('CUSTOMER');
    expect(custReg.cookiePair).toBeTruthy();

    // 3. Simulated refresh using HttpOnly cookie preserves session without localStorage tokens
    const refreshedCust = await reqJson<{ authenticated: boolean; user: AuthUser }>('/api/auth/session', {
      cookie: custReg.cookiePair!,
    });
    expect(refreshedCust.status).toBe(200);
    expect(refreshedCust.data.authenticated).toBe(true);
    expect(refreshedCust.data.user.email).toBe('damilola.exclusive@example.ng');

    // 4. Logged-in customer CANNOT register a business, register another customer, or call login/google-url
    const blockBizFromCust = await reqJson<{ error: { code: string } }>('/api/auth/register-merchant', {
      method: 'POST',
      token: custReg.data.token,
      body: {
        fullName: 'Duplicate Biz',
        email: 'dup.biz@example.ng',
        password: 'BusinessPass2026!',
        phone: '+234 803 100 0002',
        businessName: 'Blocked Pharmacy',
        businessType: 'PHARMACY',
        area: 'Oke-Fia',
        address: '10 Oke-Fia Street',
      },
    });
    expect(blockBizFromCust.status).toBe(409);
    expect(blockBizFromCust.data.error.code).toBe('CONFLICT');

    const blockCustFromCustCookie = await reqJson('/api/auth/register', {
      method: 'POST',
      cookie: custReg.cookiePair!,
      body: {
        fullName: 'Second Customer',
        email: 'second.cust@example.ng',
        password: 'CustomerPass2026!',
        phone: '+234 803 100 0003',
        defaultArea: 'Dada Estate',
      },
    });
    expect(blockCustFromCustCookie.status).toBe(409);

    const blockLoginWhileAuthed = await reqJson('/api/auth/login', {
      method: 'POST',
      cookie: custReg.cookiePair!,
      body: { email: 'ada.customer@nitosi.ng', password: 'CustomerDemo2026!' },
    });
    expect(blockLoginWhileAuthed.status).toBe(409);

    const blockGoogleWhileAuthed = await reqJson('/api/auth/google/url?returnRoute=home', {
      token: custReg.data.token,
    });
    expect(blockGoogleWhileAuthed.status).toBe(409);

    // 5. Customer cannot access merchant or admin dashboards (403)
    expect((await reqJson('/api/merchant/workspace', { token: custReg.data.token })).status).toBe(403);
    expect((await reqJson('/api/admin/overview', { token: custReg.data.token })).status).toBe(403);

    // 6. Cookie-authenticated mutations without CSRF header/origin are neutralized
    const noCsrfLogout = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: custReg.cookiePair! },
    });
    expect(noCsrfLogout.status).toBe(200);
    // Session MUST still be valid because CSRF logout ignored the unverified cookie
    const stillAuthed = await reqJson<{ authenticated: boolean }>('/api/auth/session', {
      cookie: custReg.cookiePair!,
    });
    expect(stillAuthed.data.authenticated).toBe(true);

    const noCsrfPatchMe = await fetch(`${baseUrl}/api/auth/me`, {
      method: 'PATCH',
      headers: { Cookie: custReg.cookiePair!, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'CSRF Hijack' }),
    });
    expect(noCsrfPatchMe.status).toBe(401);

    // 7. Genuine server-side logout revokes session in DB and invalidates BOTH Bearer token and Cookie
    const logoutRes = await reqJson<{ ok: boolean }>('/api/auth/logout', {
      method: 'POST',
      cookie: custReg.cookiePair!,
    });
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.data.ok).toBe(true);
    expect(logoutRes.headers.get('set-cookie')).toContain('Max-Age=0');

    expect((await reqJson('/api/auth/me', { token: custReg.data.token })).status).toBe(401);
    const afterLogoutCookie = await reqJson<{ authenticated: boolean; user: null }>('/api/auth/session', {
      cookie: custReg.cookiePair!,
    });
    expect(afterLogoutCookie.status).toBe(200);
    expect(afterLogoutCookie.data.authenticated).toBe(false);
    expect(afterLogoutCookie.data.user).toBeNull();

    // 8. Business account cannot register a customer account while logged in, nor access customer-only endpoints
    const bizSignup = await reqJson<{ requiresEmailVerification: boolean }>('/api/auth/register-merchant', {
      method: 'POST',
      body: {
        fullName: 'Kemi Store Owner',
        email: 'kemi.exclusive@example.ng',
        password: 'BusinessPass2026!',
        phone: '+234 803 200 0001',
        businessName: 'Kemi Fresh Mart',
        businessType: 'LOCAL_BUSINESS',
        area: 'Alekuwodo',
        address: '42 Alekuwodo Road, Osogbo',
      },
    });
    expect(bizSignup.status).toBe(201);
    expect(bizSignup.data.requiresEmailVerification).toBe(true);
    const bizReg = await completeSignupEmailOtp('kemi.exclusive@example.ng');
    expect(bizReg.status).toBe(200);
    expect(bizReg.data.user.role).toBe('MERCHANT_OWNER');
    expect(bizReg.cookiePair).toBeTruthy();

    const blockCustFromBiz = await reqJson('/api/auth/register', {
      method: 'POST',
      token: bizReg.data.token,
      body: {
        fullName: 'Kemi Personal',
        email: 'kemi.personal@example.ng',
        password: 'CustomerPass2026!',
        phone: '+234 803 200 0002',
        defaultArea: 'Alekuwodo',
      },
    });
    expect(blockCustFromBiz.status).toBe(409);
    expect((await reqJson('/api/orders/mine', { token: bizReg.data.token })).status).toBe(403);

    // 9. Expired session row in DB fails cleanly
    const db = getDb();
    await db.execute('UPDATE user_sessions SET expires_at = $1 WHERE user_id = $2', [
      new Date(Date.now() - 60_000).toISOString(),
      bizReg.data.user.id,
    ]);
    const expiredSession = await reqJson<{ authenticated: boolean }>('/api/auth/session', {
      cookie: bizReg.cookiePair!,
    });
    expect(expiredSession.data.authenticated).toBe(false);
    expect((await reqJson('/api/merchant/workspace', { token: bizReg.data.token })).status).toBe(401);
  });

  it('Part 2: enforces UNVERIFIED registration, private photo upload validation & ACL, submission, rejection/resubmission, and admin approval', async () => {
    // Claim or log in as admin
    let adminToken = '';
    const claimRes = await reqJson<{ token: string }>('/api/auth/admin/claim', {
      method: 'POST',
      body: {
        email: 'ops.directive@nitosi.ng',
        fullName: 'Directive Admin',
        password: 'AdminDirective2026!',
      },
    });
    if (claimRes.status === 200) {
      adminToken = claimRes.data.token;
    } else {
      const loginAdmin = await reqJson<{ token: string }>('/api/auth/login', {
        method: 'POST',
        body: { email: 'ops.admin@nitosi.ng', password: 'AdminDemo2026!' },
      });
      adminToken = loginAdmin.data.token;
    }
    expect(adminToken).toBeTruthy();

    // 1. Register a brand-new local retail business and verify its email OTP
    const bizSignup2 = await reqJson<{ requiresEmailVerification: boolean }>('/api/auth/register-merchant', {
      method: 'POST',
      body: {
        fullName: 'Seyi Adeyemi',
        email: 'seyi.verify@example.ng',
        password: 'VerifyPass2026!',
        phone: '+234 803 300 0001',
        businessName: 'Seyi Craft & Provisions',
        businessType: 'LOCAL_BUSINESS',
        area: 'Ring Road',
        address: '15 Ring Road, Osogbo',
      },
    });
    expect(bizSignup2.status).toBe(201);
    const bizReg = await completeSignupEmailOtp('seyi.verify@example.ng');
    expect(bizReg.status).toBe(200);
    const merchantToken = bizReg.data.token;

    // 2. Newly registered business MUST start UNVERIFIED and NOT be publicly discoverable
    const ws = await reqJson<{
      business: BusinessSummary;
      verification: { verificationStatus: string; latestVerification: BusinessVerificationRecord | null };
    }>('/api/merchant/workspace', { token: merchantToken });
    expect(ws.status).toBe(200);
    expect(ws.data.business.verificationStatus).toBe('UNVERIFIED');
    expect(ws.data.verification.verificationStatus).toBe('UNVERIFIED');

    const bizId = ws.data.business.id;
    expect((await reqJson(`/api/businesses/${ws.data.business.slug}`)).status).toBe(404);
    const hiddenSearch = await reqJson<UniversalSearchResults>(
      '/api/search?q=Seyi%20Craft',
    );
    expect(hiddenSearch.data.localBusinesses.some((b) => b.id === bizId)).toBe(false);

    // 3. Invalid photo formats & oversized files are rejected
    const fakePng = await uploadPhoto(Buffer.from('not-actually-a-png-file-hello-world'), {
      token: merchantToken,
      contentType: 'image/png',
      filename: 'fake.png',
    });
    expect(fakePng.status).toBe(400);

    const oversizedBuf = Buffer.alloc(5 * 1024 * 1024 + 128, 0);
    VALID_1X1_PNG.copy(oversizedBuf);
    const tooLarge = await uploadPhoto(oversizedBuf, {
      token: merchantToken,
      contentType: 'image/png',
      filename: 'huge.png',
    });
    expect(tooLarge.status).toBe(413);

    // 4. Valid PNG upload succeeds, persists privately in PostgreSQL BYTEA storage, leaks no server paths
    const pngUpload = await uploadPhoto(VALID_1X1_PNG, {
      token: merchantToken,
      contentType: 'image/png',
      filename: 'shop-front.png',
    });
    expect(pngUpload.status).toBe(201);
    const photo1 = pngUpload.data.photo!;
    expect(photo1.id).toBeTruthy();
    expect(JSON.stringify(photo1)).not.toContain('verification-uploads');
    const blobCountRow = await getDb().queryOne<{ c: number }>(
      'SELECT COUNT(*)::int AS c FROM business_verification_photo_blobs',
    );
    expect(blobCountRow?.c).toBeGreaterThanOrEqual(1);

    // 5. Private verification photograph access is strictly enforced
    const custLogin = await reqJson<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: { email: 'ada.customer@nitosi.ng', password: 'CustomerDemo2026!' },
    });
    const otherMerchantLogin = await reqJson<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: { email: 'pharmacist@oluyolecare.ng', password: 'MerchantDemo2026!' },
    });

    const anonPhotoRes = await fetch(`${baseUrl}/api/verification-photos/${photo1.id}`);
    expect(anonPhotoRes.status).toBe(401);

    const custPhotoRes = await fetch(`${baseUrl}/api/verification-photos/${photo1.id}`, {
      headers: { Authorization: `Bearer ${custLogin.data.token}` },
    });
    expect(custPhotoRes.status).toBe(403);

    const otherBizPhotoRes = await fetch(`${baseUrl}/api/verification-photos/${photo1.id}`, {
      headers: { Authorization: `Bearer ${otherMerchantLogin.data.token}` },
    });
    expect(otherBizPhotoRes.status).toBe(403);

    const ownerPhotoRes = await fetch(`${baseUrl}/api/verification-photos/${photo1.id}`, {
      headers: { Authorization: `Bearer ${merchantToken}` },
    });
    expect(ownerPhotoRes.status).toBe(200);
    expect(ownerPhotoRes.headers.get('cache-control')).toContain('private');
    const returnedBytes = Buffer.from(await ownerPhotoRes.arrayBuffer());
    expect(returnedBytes.equals(VALID_1X1_PNG)).toBe(true);

    // 6. Incomplete verification submission (no photos) is rejected
    const missingPhotoSubmit = await reqJson('/api/merchant/verification', {
      method: 'POST',
      token: merchantToken,
      body: {
        businessName: 'Seyi Craft & Provisions',
        businessCategory: 'RETAIL',
        area: 'Ring Road',
        address: '15 Ring Road, Osogbo',
        phone: '+234 803 300 0001',
        photoIds: [],
      },
    });
    expect(missingPhotoSubmit.status).toBe(400);

    // 7. Valid submission transitions business to PENDING and locks duplicate submissions
    const validSubmit = await reqJson<{
      business: BusinessSummary;
      verification: BusinessVerificationRecord;
    }>('/api/merchant/verification', {
      method: 'POST',
      token: merchantToken,
      body: {
        businessName: 'Seyi Craft & Provisions',
        businessCategory: 'RETAIL',
        area: 'Ring Road',
        address: '15 Ring Road, Osogbo',
        phone: '+234 803 300 0001',
        photoIds: [photo1.id],
      },
    });
    expect(validSubmit.status).toBe(200);
    expect(validSubmit.data.business.verificationStatus).toBe('PENDING');
    expect(validSubmit.data.verification.decisionStatus).toBe('PENDING');
    expect(validSubmit.data.verification.photos).toHaveLength(1);
    expect(validSubmit.data.verification.photos[0].originalFilename).toBe('shop-front.png');

    const dupSubmit = await reqJson('/api/merchant/verification', {
      method: 'POST',
      token: merchantToken,
      body: {
        businessName: 'Seyi Craft & Provisions',
        businessCategory: 'RETAIL',
        area: 'Ring Road',
        address: '15 Ring Road, Osogbo',
        phone: '+234 803 300 0001',
        photoIds: [photo1.id],
      },
    });
    expect(dupSubmit.status).toBe(409);

    // While PENDING, business stays excluded from discovery
    const stillHiddenSearch = await reqJson<UniversalSearchResults>(
      '/api/search?q=Seyi%20Craft',
    );
    expect(stillHiddenSearch.data.localBusinesses.some((b) => b.id === bizId)).toBe(false);

    // 8. Non-admin cannot approve or reject
    const merchantSelfApprove = await reqJson(`/api/admin/businesses/${bizId}/verify`, {
      method: 'POST',
      token: merchantToken,
      body: {
        verificationStatus: 'VERIFIED',
        hoursVerified: true,
        reviewNote: 'Self approve attempt',
      },
    });
    expect(merchantSelfApprove.status).toBe(403);

    const custApprove = await reqJson(`/api/admin/businesses/${bizId}/verify`, {
      method: 'POST',
      token: custLogin.data.token,
      body: {
        verificationStatus: 'VERIFIED',
        hoursVerified: true,
        reviewNote: 'Customer approve attempt',
      },
    });
    expect(custApprove.status).toBe(403);

    // 9. Admin inspects photo, requests resubmission -> business stays hidden, merchant preserves data & photos
    const adminPhotoRes = await fetch(`${baseUrl}/api/verification-photos/${photo1.id}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(adminPhotoRes.status).toBe(200);

    const reqResub = await reqJson(`/api/admin/businesses/${bizId}/verify`, {
      method: 'POST',
      token: adminToken,
      body: {
        verificationStatus: 'RESUBMISSION_REQUIRED',
        hoursVerified: false,
        reviewNote: 'Please upload a clearer exterior signboard photograph.',
      },
    });
    expect(reqResub.status).toBe(200);

    const wsAfterResub = await reqJson<{
      verification: { verificationStatus: string; latestVerification: BusinessVerificationRecord };
    }>('/api/merchant/workspace', { token: merchantToken });
    expect(wsAfterResub.data.verification.verificationStatus).toBe('RESUBMISSION_REQUIRED');
    expect(wsAfterResub.data.verification.latestVerification.reviewNote).toContain('exterior signboard');
    expect(wsAfterResub.data.verification.latestVerification.photos).toHaveLength(1);

    // 10. Merchant uploads replacement JPEG & resubmits (preserving photo1 + adding photo2) -> Admin rejects -> Merchant resubmits -> Admin approves
    const jpgUpload = await uploadPhoto(VALID_JPEG_HEADER, {
      token: merchantToken,
      contentType: 'image/jpeg',
      filename: 'signboard.jpg',
    });
    expect(jpgUpload.status).toBe(201);
    const photo2 = jpgUpload.data.photo!;

    const resubmit = await reqJson<{
      business: BusinessSummary;
      verification: BusinessVerificationRecord;
    }>('/api/merchant/verification', {
      method: 'POST',
      token: merchantToken,
      body: {
        businessName: 'Seyi Craft & Provisions',
        businessCategory: 'RETAIL',
        area: 'Ring Road',
        address: '15 Ring Road, Osogbo',
        phone: '+234 803 300 0001',
        photoIds: [photo1.id, photo2.id],
      },
    });
    expect(resubmit.status).toBe(200);
    expect(resubmit.data.business.verificationStatus).toBe('PENDING');
    expect(resubmit.data.verification.decisionStatus).toBe('PENDING');

    const rejectRes = await reqJson(`/api/admin/businesses/${bizId}/verify`, {
      method: 'POST',
      token: adminToken,
      body: {
        verificationStatus: 'REJECTED',
        hoursVerified: false,
        reviewNote: 'Street number obscured in second upload.',
      },
    });
    expect(rejectRes.status).toBe(200);

    // Rejected business can still resubmit
    const resubmitAfterReject = await reqJson<{ verificationStatus: string }>('/api/merchant/verification', {
      method: 'POST',
      token: merchantToken,
      body: {
        businessName: 'Seyi Craft & Provisions',
        businessCategory: 'RETAIL',
        area: 'Ring Road',
        address: '15 Ring Road, Osogbo',
        phone: '+234 803 300 0001',
        photoIds: [photo2.id],
      },
    });
    expect(resubmitAfterReject.status).toBe(200);

    // Admin approves -> VERIFIED, duplicate approve blocked (409), automatically discoverable
    const approveRes = await reqJson(`/api/admin/businesses/${bizId}/verify`, {
      method: 'POST',
      token: adminToken,
      body: {
        verificationStatus: 'VERIFIED',
        hoursVerified: true,
        reviewNote: 'Verified premises and signage in Ring Road.',
      },
    });
    expect(approveRes.status).toBe(200);

    const dupApprove = await reqJson(`/api/admin/businesses/${bizId}/verify`, {
      method: 'POST',
      token: adminToken,
      body: {
        verificationStatus: 'VERIFIED',
        hoursVerified: true,
        reviewNote: 'Duplicate approval click',
      },
    });
    expect(dupApprove.status).toBe(409);

    // Automatically discoverable across /api/businesses, /api/search, and /api/businesses/:slug
    const pubDetail = await reqJson<{ business: BusinessSummary }>(
      `/api/businesses/${ws.data.business.slug}`,
    );
    expect(pubDetail.status).toBe(200);
    expect(pubDetail.data.business.verificationStatus).toBe('VERIFIED');

    const pubList = await reqJson<PaginatedBusinessesResponse>(
      '/api/businesses?type=LOCAL_BUSINESS&area=Ring%20Road',
    );
    expect(pubList.data.businesses.some((b) => b.id === bizId)).toBe(true);

    const pubSearch = await reqJson<UniversalSearchResults>('/api/search?q=Seyi%20Craft');
    expect(pubSearch.data.localBusinesses.some((b) => b.id === bizId)).toBe(true);
  });

  it('Part 3 & 6: enforces limit=5 cursor pagination, zero duplicates/skips across pages, category/location filters, empty state, and TanStack Query infinite cache lifecycle', async () => {
    let adminToken = '';
    const adminLogin = await reqJson<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: { email: 'ops.admin@nitosi.ng', password: 'AdminDemo2026!' },
    });
    if (adminLogin.status === 200) {
      adminToken = adminLogin.data.token;
    } else {
      const claim = await reqJson<{ token: string }>('/api/auth/admin/claim', {
        method: 'POST',
        body: {
          email: 'ops.directive@nitosi.ng',
          fullName: 'Directive Admin',
          password: 'AdminDirective2026!',
        },
      });
      adminToken = claim.data.token;
    }

    // Create & verify 10 additional businesses across categories so total verified businesses >= 12
    const createdBizIds: string[] = [];
    for (let i = 1; i <= 10; i++) {
      const category = i % 3 === 0 ? 'LOCAL_BUSINESS' : i % 2 === 0 ? 'PHARMACY' : 'RESTAURANT';
      const area = i <= 4 ? 'Oke-Fia' : i <= 7 ? 'Dada Estate' : 'Alekuwodo';
      const signupReg = await reqJson<{ requiresEmailVerification: boolean }>('/api/auth/register-merchant', {
        method: 'POST',
        body: {
          fullName: `Owner ${i}`,
          email: `paginated.biz.${i}@example.ng`,
          password: 'BizPassword2026!',
          phone: `+234 803 400 00${String(i).padStart(2, '0')}`,
          businessName: `Osogbo Paginated Spot ${String(i).padStart(2, '0')}`,
          businessType: category,
          area,
          address: `${i * 3} Heritage Way, ${area}, Osogbo`,
        },
      });
      expect(signupReg.status).toBe(201);
      const reg = await completeSignupEmailOtp(`paginated.biz.${i}@example.ng`);
      expect(reg.status).toBe(200);

      const photoUp = await uploadPhoto(VALID_1X1_PNG, {
        token: reg.data.token,
        contentType: 'image/png',
        filename: `spot-${i}.png`,
      });
      expect(photoUp.status).toBe(201);

      const submit = await reqJson('/api/merchant/verification', {
        method: 'POST',
        token: reg.data.token,
        body: {
          businessName: `Osogbo Paginated Spot ${String(i).padStart(2, '0')}`,
          businessCategory: category === 'LOCAL_BUSINESS' ? 'RETAIL' : category,
          area,
          address: `${i * 3} Heritage Way, ${area}, Osogbo`,
          phone: `+234 803 400 00${String(i).padStart(2, '0')}`,
          photoIds: [photoUp.data.photo!.id],
        },
      });
      expect(submit.status).toBe(200);

      const ws = await reqJson<{ business: { id: string } }>('/api/merchant/workspace', {
        token: reg.data.token,
      });
      const bizId = ws.data.business.id;
      createdBizIds.push(bizId);

      const approve = await reqJson(`/api/admin/businesses/${bizId}/verify`, {
        method: 'POST',
        token: adminToken,
        body: {
          verificationStatus: 'VERIFIED',
          hoursVerified: true,
          reviewNote: `Approved spot ${i}`,
        },
      });
      expect(approve.status).toBe(200);
    }

    // Confirm malformed cursor returns 400
    const badCursor = await reqJson('/api/businesses?cursor=not-valid-base64');
    expect(badCursor.status).toBe(400);

    // Confirm empty filter result returns graceful empty structure
    const emptyRes = await reqJson<PaginatedBusinessesResponse>('/api/businesses?area=NonExistentDistrict');
    expect(emptyRes.status).toBe(200);
    expect(emptyRes.data).toEqual({ businesses: [], nextCursor: null, hasMore: false });

    // Paginate through all verified businesses with default limit=5
    const seenIds: string[] = [];
    let cursor: string | null = null;
    let pageCount = 0;

    do {
      const url: string = cursor
        ? `/api/businesses?cursor=${encodeURIComponent(cursor)}`
        : '/api/businesses';
      const page: ApiResult<PaginatedBusinessesResponse> = await reqJson<PaginatedBusinessesResponse>(url);
      expect(page.status).toBe(200);
      expect(page.data.businesses.length).toBeLessThanOrEqual(5);

      if (pageCount === 0) {
        // First page strictly returns 5 businesses
        expect(page.data.businesses).toHaveLength(5);
        expect(page.data.hasMore).toBe(true);
        expect(page.data.nextCursor).toBeTruthy();
      }
      if (pageCount === 1) {
        // Second page returns next 5 businesses
        expect(page.data.businesses).toHaveLength(5);
        expect(page.data.hasMore).toBe(true);
      }

      for (const b of page.data.businesses) {
        expect(seenIds).not.toContain(b.id);
        expect(b.verificationStatus).toBe('VERIFIED');
        seenIds.push(b.id);
      }

      cursor = page.data.nextCursor;
      pageCount += 1;
      if (!page.data.hasMore) {
        expect(page.data.nextCursor).toBeNull();
      }
    } while (cursor);

    expect(pageCount).toBeGreaterThanOrEqual(3);
    for (const id of createdBizIds) {
      expect(seenIds).toContain(id);
    }

    // Complete 10-step E2E integration lifecycle + TanStack Query caching verification
    // Step 1: Create new business account & verify OTP
    const e2eBizSignup = await reqJson<{ requiresEmailVerification: boolean }>('/api/auth/register-merchant', {
      method: 'POST',
      body: {
        fullName: 'E2E Founder',
        email: 'e2e.lifecycle@example.ng',
        password: 'LifecyclePass2026!',
        phone: '+234 803 555 9090',
        businessName: 'E2E Verified Pharmacy',
        businessType: 'PHARMACY',
        area: 'Oke-Fia',
        address: '88 Oke-Fia Avenue, Osogbo',
      },
    });
    expect(e2eBizSignup.status).toBe(201);
    const e2eBizReg = await completeSignupEmailOtp('e2e.lifecycle@example.ng');
    expect(e2eBizReg.status).toBe(200);

    // Step 2: Upload photo & submit business verification
    const e2ePhoto = await uploadPhoto(VALID_1X1_PNG, {
      token: e2eBizReg.data.token,
      contentType: 'image/png',
      filename: 'e2e-pharmacy.png',
    });
    expect(e2ePhoto.status).toBe(201);

    const e2eSubmit = await reqJson('/api/merchant/verification', {
      method: 'POST',
      token: e2eBizReg.data.token,
      body: {
        businessName: 'E2E Verified Pharmacy',
        businessCategory: 'PHARMACY',
        area: 'Oke-Fia',
        address: '88 Oke-Fia Avenue, Osogbo',
        phone: '+234 803 555 9090',
        pcnLicenseRef: 'PCN-OS-E2E-101',
        superintendentPharmacist: 'Pharm. E2E Lead',
        photoIds: [e2ePhoto.data.photo!.id],
      },
    });
    expect(e2eSubmit.status).toBe(200);
    const e2eWs = await reqJson<{ business: { id: string } }>('/api/merchant/workspace', {
      token: e2eBizReg.data.token,
    });
    const e2eBizId = e2eWs.data.business.id;

    // Step 3 & 4: Admin logs in & approves business
    const e2eApprove = await reqJson(`/api/admin/businesses/${e2eBizId}/verify`, {
      method: 'POST',
      token: adminToken,
      body: {
        verificationStatus: 'VERIFIED',
        hoursVerified: true,
        reviewNote: 'Verified PCN pharmacy premises for E2E discovery.',
      },
    });
    expect(e2eApprove.status).toBe(200);

    // Step 5: Customer logs in
    const e2eCust = await reqJson<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: { email: 'ada.customer@nitosi.ng', password: 'CustomerDemo2026!' },
    });
    expect(e2eCust.status).toBe(200);

    // Steps 6-10: TanStack Query infinite discovery cache lifecycle
    const qc = new QueryClient({
      defaultOptions: {
        queries: {
          staleTime: 60_000,
          gcTime: 5 * 60_000,
          refetchOnWindowFocus: false,
        },
      },
    });

    let networkCalls = 0;
    const fetchDiscoveryPage = async (filters: {
      category: string;
      area: string;
      pageParam: string | null;
    }) => {
      networkCalls += 1;
      const params = new URLSearchParams({ limit: '5' });
      if (filters.category !== 'ALL') params.set('type', filters.category);
      if (filters.area !== 'All Osogbo') params.set('area', filters.area);
      if (filters.pageParam) params.set('cursor', filters.pageParam);
      const res = await reqJson<PaginatedBusinessesResponse>(`/api/businesses?${params.toString()}`);
      return res.data;
    };

    const allKey = ['businesses-discovery', 'directory', 'ALL', 'All Osogbo', false] as const;
    const allQueryOptions = {
      queryKey: allKey,
      initialPageParam: null as string | null,
      queryFn: ({ pageParam }: { pageParam: string | null }) =>
        fetchDiscoveryPage({ category: 'ALL', area: 'All Osogbo', pageParam }),
      getNextPageParam: (lastPage: PaginatedBusinessesResponse) =>
        lastPage.hasMore ? (lastPage.nextCursor ?? undefined) : undefined,
    };

    const observer1 = new InfiniteQueryObserver(qc, allQueryOptions);
    const unsub1 = observer1.subscribe(() => { });

    // Step 6 & 7: Open business discovery -> 5 items, newest approved business is on Page 1
    const firstPageData = await qc.fetchInfiniteQuery(allQueryOptions);
    expect(networkCalls).toBe(1);
    expect(firstPageData.pages[0].businesses).toHaveLength(5);
    expect(firstPageData.pages[0].businesses.some((b) => b.id === e2eBizId)).toBe(true);

    // Step 8: Click "Load more" (fetchNextPage) -> appends next 5 items cleanly without duplicates
    const nextRes = await observer1.fetchNextPage();
    expect(networkCalls).toBe(2);
    expect(nextRes.data?.pages).toHaveLength(2);
    const combinedIds = (nextRes.data?.pages ?? []).flatMap((p) => p.businesses.map((b) => b.id));
    expect(combinedIds).toHaveLength(10);
    expect(new Set(combinedIds).size).toBe(10);
    unsub1();

    // Step 9 & 10: Navigate away & return -> cached pages remain fresh and are reused with zero network calls
    const cachedReuse = await qc.ensureInfiniteQueryData(allQueryOptions);
    expect(networkCalls).toBe(2); // Zero redundant requests!
    expect(cachedReuse.pages).toHaveLength(2);

    // Different category & area cache keys are strictly isolated
    const pharmacyKey = ['businesses-discovery', 'directory', 'PHARMACY', 'Oke-Fia', false] as const;
    const pharmacyPage = await qc.fetchInfiniteQuery({
      queryKey: pharmacyKey,
      initialPageParam: null as string | null,
      queryFn: ({ pageParam }) =>
        fetchDiscoveryPage({ category: 'PHARMACY', area: 'Oke-Fia', pageParam }),
      getNextPageParam: (lastPage) => (lastPage.hasMore ? (lastPage.nextCursor ?? undefined) : undefined),
    });
    expect(networkCalls).toBe(3);
    expect(
      pharmacyPage.pages[0].businesses.every((b) => b.type === 'PHARMACY' && b.area === 'Oke-Fia'),
    ).toBe(true);
    expect(pharmacyPage.pages[0].businesses.some((b) => b.id === e2eBizId)).toBe(true);

    // Suspending approved business + cache invalidation removes it immediately from discovery
    const suspendRes = await reqJson(`/api/admin/businesses/${e2eBizId}/verify`, {
      method: 'POST',
      token: adminToken,
      body: {
        verificationStatus: 'SUSPENDED',
        hoursVerified: false,
        reviewNote: 'Suspended during inspection test.',
      },
    });
    expect(suspendRes.status).toBe(200);

    await qc.invalidateQueries({ queryKey: ['businesses-discovery'] });
    const refreshedAll = await qc.fetchInfiniteQuery(allQueryOptions);
    const allIdsAfterSuspend = refreshedAll.pages.flatMap((p) => p.businesses.map((b) => b.id));
    expect(allIdsAfterSuspend).not.toContain(e2eBizId);
    const afterSuspendSearch = await reqJson<UniversalSearchResults>('/api/search?q=E2E%20Verified');
    expect(afterSuspendSearch.data.pharmacies.some((b) => b.id === e2eBizId)).toBe(false);
  });
});
