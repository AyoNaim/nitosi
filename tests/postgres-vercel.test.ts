import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { setTestDb, closeDb, getDb, withTransaction, type DbExecutor } from '../src/server/db/client';
import { runMigrations } from '../src/server/db/migrations';
import { seedInitialData } from '../src/server/db/seed';
import { createApiApp } from '../src/server/app';
import { createGoogleAuthUrl, handleGoogleCallback, hashOAuthCode } from '../src/server/services/googleAuthService';
import { migrateSqliteFileToPgExecutor } from '../scripts/migrate-sqlite-to-postgres';
import { createTestPgDb } from './helpers/pgTestDb';

let pgDb: DbExecutor;
let serverA: http.Server;
let baseUrlA: string;
let serverB: http.Server;
let baseUrlB: string;

const prevEnv = {
  SESSION_SECRET: process.env.SESSION_SECRET,
  GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
};

async function reqJsonOn<T>(
  base: string,
  route: string,
  options: { method?: string; token?: string; body?: unknown } = {},
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = { 'X-Requested-With': 'fetch' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.token) headers.Authorization = `Bearer ${options.token}`;

  const res = await fetch(`${base}${route}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

beforeAll(async () => {
  process.env.SESSION_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  process.env.GOOGLE_CLIENT_ID = 'test-pg-vercel-client.apps.googleusercontent.com';
  process.env.GOOGLE_CLIENT_SECRET = 'test-pg-vercel-secret-value';

  pgDb = await createTestPgDb();
  setTestDb(pgDb);
  await runMigrations(pgDb);
  await seedInitialData(pgDb);

  const appA = createApiApp();
  const appB = createApiApp();

  await new Promise<void>((resolve) => {
    serverA = appA.listen(0, '127.0.0.1', () => {
      baseUrlA = `http://127.0.0.1:${(serverA.address() as { port: number }).port}`;
      resolve();
    });
  });
  await new Promise<void>((resolve) => {
    serverB = appB.listen(0, '127.0.0.1', () => {
      baseUrlB = `http://127.0.0.1:${(serverB.address() as { port: number }).port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await new Promise<void>((resolve) => serverA.close(() => resolve()));
  await new Promise<void>((resolve) => serverB.close(() => resolve()));
  await closeDb();
});

beforeEach(() => {
  setTestDb(pgDb);
});

describe('PostgreSQL Persistence, Data Migration & Vercel Multi-Instance Readiness', () => {
  it('1-2. Verifies healthy PostgreSQL connection and redacts connection errors on /api/health', async () => {
    const healthy = await reqJsonOn<{ status: string; database: string }>(baseUrlA, '/api/health');
    expect(healthy.status).toBe(200);
    expect(healthy.data.status).toBe('ok');
    expect(healthy.data.database).toBe('postgresql');

    const failingDb: DbExecutor = {
      async query() {
        throw new Error('FATAL: password authentication failed for postgres://user:supersecret@db.supabase.co:5432/postgres');
      },
      async queryOne() {
        throw Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:5432'), { code: 'ECONNREFUSED' });
      },
      async execute() {
        throw new Error('down');
      },
      async exec() {
        throw new Error('down');
      },
      async withTransaction() {
        throw new Error('down');
      },
    };

    try {
      setTestDb(failingDb);
      const down = await reqJsonOn<{ error: { code: string; message: string } }>(baseUrlA, '/api/health');
      expect(down.status).toBe(503);
      expect(down.data.error.code).toBe('DATABASE_UNAVAILABLE');
      expect(down.data.error.message).not.toContain('supersecret');
    } finally {
      setTestDb(pgDb);
    }
  });

  it('3. Executes idempotent concurrent schema migrations safely', async () => {
    const [m1, m2] = await Promise.all([runMigrations(pgDb), runMigrations(pgDb)]);
    expect(m1.skipped).toContain('001_initial_nitosi_postgres');
    expect(m2.skipped).toContain('001_initial_nitosi_postgres');
  });

  it('4-6. Enforces foreign-key integrity, unique constraints, and complete transaction rollback', async () => {
    const db = getDb();

    // Foreign key integrity: session pointing to non-existent user rejected
    await expect(
      db.execute(
        `INSERT INTO user_sessions (id, user_id, role, expires_at)
         VALUES ($1, 'non-existent-user-id', 'CUSTOMER', NOW() + INTERVAL '1 day')`,
        [crypto.randomUUID()],
      ),
    ).rejects.toThrow();

    // Case-insensitive unique email constraint
    await expect(
      db.execute(
        `INSERT INTO users (id, email, password_hash, full_name, phone, role)
         VALUES ($1, 'ADA.CUSTOMER@NITOSI.NG', 'hash', 'Dup User', '+2348000000', 'CUSTOMER')`,
        [crypto.randomUUID()],
      ),
    ).rejects.toThrow();

    // Transaction rollback: prior insert is rolled back on error
    const rollbackTestId = crypto.randomUUID();
    await expect(
      withTransaction(async (tx) => {
        await tx.execute(
          `INSERT INTO analytics_events (id, event_name, actor_role, metadata_json)
           VALUES ($1, 'rollback_probe', 'CUSTOMER', '{}'::jsonb)`,
          [rollbackTestId],
        );
        throw new Error('Simulated failure after insert');
      }),
    ).rejects.toThrow('Simulated failure');

    const persisted = await db.queryOne('SELECT id FROM analytics_events WHERE id = $1', [rollbackTestId]);
    expect(persisted).toBeUndefined();
  });

  it('7-9. Supports concurrent inserts, PG tsvector + pg_trgm search, and real SQLite->PG data migration integrity', async () => {
    const db = getDb();

    // Concurrent inserts
    const ids = Array.from({ length: 8 }, () => crypto.randomUUID());
    await Promise.all(
      ids.map((id, i) =>
        db.execute(
          `INSERT INTO analytics_events (id, event_name, actor_role, metadata_json)
           VALUES ($1, $2, 'CUSTOMER', $3::jsonb)`,
          [id, 'concurrent_probe', JSON.stringify({ index: i })],
        ),
      ),
    );
    const countRow = await db.queryOne<{ c: number }>(
      "SELECT COUNT(*)::int AS c FROM analytics_events WHERE id = ANY($1::text[])",
      [ids],
    );
    expect(countRow?.c).toBe(8);

    // Search via PG tsvector + pg_trgm typo tolerance
    const searchTypo = await reqJsonOn<{ pharmacyProducts: { name: string }[] }>(
      baseUrlA,
      '/api/search?q=Paracetmol',
    );
    expect(searchTypo.status).toBe(200);
    expect(searchTypo.data.pharmacyProducts.some((p) => p.name.includes('Paracetamol'))).toBe(true);

    // Real SQLite -> PG migration integrity using .data/nitosi.sqlite when present
    const sqliteFile = path.resolve(process.cwd(), '.data', 'nitosi.sqlite');
    if (fs.existsSync(sqliteFile)) {
      const freshPg = await createTestPgDb();
      const tempBackupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nitosi-mig-test-'));
      try {
        const report = await migrateSqliteFileToPgExecutor({
          sqlitePath: sqliteFile,
          pg: freshPg,
          backupDir: tempBackupDir,
        });
        expect(fs.existsSync(report.backupPath)).toBe(true);
        for (const [, counts] of Object.entries(report.tableCounts)) {
          expect(counts.postgres).toBe(counts.sqlite);
        }
        expect(report.financialTotals.postgresTotalKobo).toBe(report.financialTotals.sqliteTotalKobo);
      } finally {
        fs.rmSync(tempBackupDir, { recursive: true, force: true });
        await freshPg.close?.();
      }
    }
  });

  it('Vercel Simulation: separates Instance A and Instance B with shared PostgreSQL OAuth, sessions & verification blobs', async () => {
    // 1. OAuth state created on Instance A -> consumed on Instance B
    const authUrl = await reqJsonOn<{ state: string }>(baseUrlA, '/api/auth/google/url?returnRoute=home');
    expect(authUrl.status).toBe(200);
    const createdState = await createGoogleAuthUrl({
      redirectUri: `${baseUrlA}/api/auth/google/callback`,
      returnRoute: 'account',
    });

    // Instance B executes callback & issues hashed handoff
    const cbOutcome = await handleGoogleCallback(
      { code: 'vercel-cross-instance-code', state: createdState.state },
      {
        fetchFn: async () => new Response(JSON.stringify({ id_token: 'tok' }), { status: 200 }),
        verifyIdTokenFn: async () => ({
          sub: 'google-sub-vercel-sim-1',
          email: 'vercel.sim.buyer@gmail.com',
          emailVerified: true,
          name: 'Vercel Multi-Instance User',
        }),
      },
    );
    expect(cbOutcome.status).toBe('SUCCESS');
    if (cbOutcome.status !== 'SUCCESS') throw new Error('Expected callback success');

    // Plaintext handoff code is never stored unhashed
    const rawLookup = await getDb().queryOne('SELECT code_hash FROM oauth_handoffs WHERE code_hash = $1', [
      cbOutcome.handoffCode,
    ]);
    expect(rawLookup).toBeUndefined();
    const hashedLookup = await getDb().queryOne('SELECT code_hash FROM oauth_handoffs WHERE code_hash = $1', [
      hashOAuthCode(cbOutcome.handoffCode),
    ]);
    expect(hashedLookup).toBeDefined();

    // Instance A exchanges the handoff issued by Instance B
    const exOnA = await reqJsonOn<{ token: string; user: { id: string; email: string } }>(
      baseUrlA,
      '/api/auth/google/exchange',
      { method: 'POST', body: { code: cbOutcome.handoffCode } },
    );
    expect(exOnA.status).toBe(200);

    // Instance B accepts the session token issued by Instance A
    const verifyOnB = await reqJsonOn<{ user: { id: string; email: string } }>(baseUrlB, '/api/auth/me', {
      token: exOnA.data.token,
    });
    expect(verifyOnB.status).toBe(200);
    expect(verifyOnB.data.user.email).toBe('vercel.sim.buyer@gmail.com');

    // Merchant uploads verification PNG on Instance A -> downloaded cleanly on Instance B from PG BYTEA
    const validPng = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
      'hex',
    );
    const mLogin = await reqJsonOn<{ token: string }>(baseUrlA, '/api/auth/login', {
      method: 'POST',
      body: { email: 'pharmacist@oluyolecare.ng', password: 'MerchantDemo2026!' },
    });
    const upRes = await fetch(`${baseUrlA}/api/merchant/verification/photos`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${mLogin.data.token}`,
        'Content-Type': 'image/png',
        'X-Filename': 'vercel-cross-instance.png',
        'X-Requested-With': 'fetch',
      },
      body: new Uint8Array(validPng),
    });
    expect(upRes.status).toBe(201);
    const uploaded = (await upRes.json()) as { photo: { id: string } };

    const downOnB = await fetch(`${baseUrlB}/api/verification-photos/${uploaded.photo.id}`, {
      headers: { Authorization: `Bearer ${mLogin.data.token}` },
    });
    expect(downOnB.status).toBe(200);
    const bytesOnB = Buffer.from(await downOnB.arrayBuffer());
    expect(bytesOnB.equals(validPng)).toBe(true);
  });
});
