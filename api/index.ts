import 'dotenv/config';
import type { Request, Response } from 'express';
import { getDb } from '../src/server/db/client';
import { runMigrations } from '../src/server/db/migrations';
import { seedInitialData } from '../src/server/db/seed';
import { createApiApp } from '../src/server/app';

type ApiApp = ReturnType<typeof createApiApp>;

let appPromise: Promise<ApiApp> | null = null;

async function getInitializedApp(): Promise<ApiApp> {
  if (!appPromise) {
    appPromise = Promise.resolve()
      .then(() => {
        const db = getDb();
        runMigrations(db);
        seedInitialData(db);
        return createApiApp();
      })
      .catch((err) => {
        appPromise = null;
        throw err;
      });
  }
  return appPromise;
}

export default async function handler(req: Request, res: Response) {
  try {
    const app = await getInitializedApp();
    return app(req, res);
  } catch (err) {
    console.error('[Nitosi Vercel Handler] Initialization error:', err);
    if (!res.headersSent) {
      res.status(500).json({
        error: 'INTERNAL_SERVER_ERROR',
        message: 'Service temporarily unavailable. Please try again.',
      });
    }
  }
}
