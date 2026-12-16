import { AsyncLocalStorage } from 'node:async_hooks';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import type { DbExecutor, DbQueryResult } from '../../src/server/db/client';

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

export async function createTestPgDb(): Promise<DbExecutor> {
  const pglite = await PGlite.create({
    extensions: { pg_trgm },
  });

  // Track active transaction per async call chain so nested withTransaction calls use SAVEPOINTs,
  // while independent concurrent transactions serialize cleanly via txQueue.
  const txStorage = new AsyncLocalStorage<{ active: boolean }>();
  let txQueue: Promise<void> = Promise.resolve();

  const runDirectQuery = async <T extends Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): Promise<DbQueryResult<T>> => {
    const res = await pglite.query<Record<string, unknown>>(sql, sanitizeParams(params));
    return {
      rows: res.rows.map((r) => normalizeRow<T>(r)),
      rowCount: res.affectedRows ?? res.rows.length,
    };
  };

  const baseExecutor: DbExecutor = {
    async query<T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params: unknown[] = [],
    ): Promise<DbQueryResult<T>> {
      if (txStorage.getStore()?.active) {
        return runDirectQuery<T>(sql, params);
      }
      await txQueue;
      return runDirectQuery<T>(sql, params);
    },
    async queryOne<T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params: unknown[] = [],
    ): Promise<T | undefined> {
      const res = await baseExecutor.query<T>(sql, params);
      return res.rows[0];
    },
    async execute(sql: string, params: unknown[] = []): Promise<{ rowCount: number }> {
      if (txStorage.getStore()?.active) {
        const res = await pglite.query(sql, sanitizeParams(params));
        return { rowCount: res.affectedRows ?? res.rows.length ?? 0 };
      }
      await txQueue;
      const res = await pglite.query(sql, sanitizeParams(params));
      return { rowCount: res.affectedRows ?? res.rows.length ?? 0 };
    },
    async exec(sql: string): Promise<void> {
      if (txStorage.getStore()?.active) {
        await pglite.exec(sql);
        return;
      }
      await txQueue;
      await pglite.exec(sql);
    },
    async withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
      if (txStorage.getStore()?.active) {
        const sp = `sp_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
        await pglite.exec(`SAVEPOINT ${sp}`);
        try {
          const result = await fn(baseExecutor);
          await pglite.exec(`RELEASE SAVEPOINT ${sp}`);
          return result;
        } catch (err) {
          await pglite.exec(`ROLLBACK TO SAVEPOINT ${sp}`).catch(() => { });
          throw err;
        }
      }

      const prevQueue = txQueue;
      let releaseLock!: () => void;
      txQueue = new Promise<void>((resolve) => {
        releaseLock = resolve;
      });
      await prevQueue;

      try {
        await pglite.exec('BEGIN');
        try {
          const result = await txStorage.run({ active: true }, () => fn(baseExecutor));
          await pglite.exec('COMMIT');
          return result;
        } catch (err) {
          await pglite.exec('ROLLBACK').catch(() => { });
          throw err;
        }
      } finally {
        releaseLock();
      }
    },
    async close(): Promise<void> {
      await pglite.close();
    },
  };

  return baseExecutor;
}
