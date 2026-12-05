import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import type { DbExecutor, DbQueryResult } from './client';

function normalizeRowValue(value: unknown): unknown {
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === 'bigint') {
    return Number.isSafeInteger(Number(value)) ? Number(value) : value.toString();
  }
  return value;
}

function normalizeRow<T extends Record<string, unknown>>(row: Record<string, unknown>): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = normalizeRowValue(v);
  }
  return out as T;
}

function sanitizeParams(params: unknown[] = []): unknown[] {
  return params.map((p) => (Buffer.isBuffer(p) ? new Uint8Array(p) : p));
}

/**
 * Local development-only PostgreSQL executor powered by PGlite when DATABASE_URL
 * is not provided. Never imported or used by Vercel serverless handlers or production builds.
 */
export async function createLocalDevPgExecutor(dataDirPath?: string): Promise<DbExecutor> {
  const resolvedDir = dataDirPath ? path.resolve(dataDirPath) : undefined;
  if (resolvedDir) {
    fs.mkdirSync(resolvedDir, { recursive: true });
  }

  const pglite = await PGlite.create({
    dataDir: resolvedDir,
    extensions: { pg_trgm },
  });

  let txQueue: Promise<void> = Promise.resolve();
  let insideTx = false;

  const executor: DbExecutor = {
    async query<T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params: unknown[] = [],
    ): Promise<DbQueryResult<T>> {
      const res = await pglite.query<Record<string, unknown>>(sql, sanitizeParams(params));
      return {
        rows: res.rows.map((r) => normalizeRow<T>(r)),
        rowCount: res.affectedRows ?? res.rows.length,
      };
    },
    async queryOne<T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params: unknown[] = [],
    ): Promise<T | undefined> {
      const res = await pglite.query<Record<string, unknown>>(sql, sanitizeParams(params));
      if (!res.rows[0]) return undefined;
      return normalizeRow<T>(res.rows[0]);
    },
    async execute(sql: string, params: unknown[] = []): Promise<{ rowCount: number }> {
      const res = await pglite.query(sql, sanitizeParams(params));
      return { rowCount: res.affectedRows ?? res.rows.length ?? 0 };
    },
    async exec(sql: string): Promise<void> {
      await pglite.exec(sql);
    },
    async withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
      if (insideTx) {
        const sp = `sp_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
        await pglite.exec(`SAVEPOINT ${sp}`);
        try {
          const result = await fn(executor);
          await pglite.exec(`RELEASE SAVEPOINT ${sp}`);
          return result;
        } catch (err) {
          await pglite.exec(`ROLLBACK TO SAVEPOINT ${sp}`).catch(() => {});
          throw err;
        }
      }

      const prevQueue = txQueue;
      let releaseLock!: () => void;
      txQueue = new Promise<void>((resolve) => {
        releaseLock = resolve;
      });
      await prevQueue;

      insideTx = true;
      try {
        await pglite.exec('BEGIN');
        try {
          const result = await fn(executor);
          await pglite.exec('COMMIT');
          return result;
        } catch (err) {
          await pglite.exec('ROLLBACK').catch(() => {});
          throw err;
        }
      } finally {
        insideTx = false;
        releaseLock();
      }
    },
    async close(): Promise<void> {
      await pglite.close();
    },
  };

  return executor;
}
