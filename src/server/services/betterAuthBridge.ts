import type { Express, Request, Response } from 'express';
import { betterAuth } from 'better-auth';
import { toNodeHandler } from 'better-auth/node';
import { Pool } from 'pg';
import {
  getDatabaseConnectionConfig,
  getRequiredSessionSecret,
  resolveBetterAuthBaseUrl,
} from '../config/env';
import { getDb } from '../db/client';
import { emitStructuredLog } from '../middleware/requestLogger';

function createBetterAuthInstance(pool: Pool) {
  return betterAuth({
    appName: 'Nítòsí',
    baseURL: resolveBetterAuthBaseUrl(),
    basePath: '/api/better-auth',
    secret: getRequiredSessionSecret(),
    database: pool,
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
    },
    user: {
      modelName: 'users',
      fields: {
        name: 'full_name',
        emailVerified: 'email_verified',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
    },
  });
}

let betterAuthInstance: ReturnType<typeof createBetterAuthInstance> | null = null;
let betterAuthPool: Pool | null = null;

function getBetterAuthInstance() {
  const dbUrl = process.env.DATABASE_URL?.trim();
  if (!dbUrl) {
    return null;
  }
  if (betterAuthInstance) {
    return betterAuthInstance;
  }

  try {
    const dbCfg = getDatabaseConnectionConfig(dbUrl);
    betterAuthPool = new Pool({
      connectionString: dbCfg.connectionString,
      ssl: dbCfg.ssl,
      max: 2,
      idleTimeoutMillis: dbCfg.idleTimeoutMillis,
      connectionTimeoutMillis: dbCfg.connectionTimeoutMillis,
      allowExitOnIdle: true,
    });

    betterAuthInstance = createBetterAuthInstance(betterAuthPool);
    return betterAuthInstance;
  } catch (err) {
    emitStructuredLog('warn', 'better_auth_init_skipped', {
      message: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

export function getBetterAuthStatus(): { configured: boolean; basePath: string; baseUrl: string } {
  return {
    configured: Boolean(process.env.DATABASE_URL?.trim()),
    basePath: '/api/better-auth',
    baseUrl: resolveBetterAuthBaseUrl(),
  };
}

/**
 * Invalidates both custom Nítòsí PostgreSQL user_sessions and any Better Auth session
 * records linked to the user upon password reset or security lockout.
 */
export async function invalidateBetterAuthSessionsForUser(userId: string): Promise<void> {
  try {
    const db = getDb();
    await db.execute('UPDATE user_sessions SET revoked_at = COALESCE(revoked_at, NOW()) WHERE user_id = $1', [userId]);
    // Best-effort cleanup if Better Auth's `session` table is provisioned alongside `users`
    const baSessionExists = await db.queryOne<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.tables
         WHERE table_schema = current_schema() AND table_name = 'session'
       ) AS exists`,
    );
    if (baSessionExists?.exists) {
      await db.execute('DELETE FROM "session" WHERE "userId" = $1', [userId]);
    }
  } catch (err) {
    emitStructuredLog('warn', 'better_auth_session_invalidation_warning', {
      userId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

export function mountBetterAuthRoutes(app: Express): void {
  app.get('/api/better-auth/session-bridge', (req: Request, res: Response) => {
    res.json({
      authenticated: Boolean(req.authUser),
      user: req.authUser ?? null,
      betterAuth: getBetterAuthStatus(),
    });
  });

  app.all(['/api/better-auth', '/api/better-auth/*'], (req: Request, res: Response) => {
    const instance = getBetterAuthInstance();
    if (!instance) {
      res.status(503).json({
        error: {
          code: 'BETTER_AUTH_POSTGRES_REQUIRED',
          message: 'Better Auth endpoints require a PostgreSQL DATABASE_URL connection.',
        },
      });
      return;
    }
    const handler = toNodeHandler(instance);
    return handler(req, res);
  });
}
