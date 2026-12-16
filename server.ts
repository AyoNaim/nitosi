import 'dotenv/config';
import path from 'node:path';
import fs from 'node:fs';
import { createServer as createViteServer } from 'vite';
import { isProductionLikeRuntime, validateServerEnv } from './src/server/config/env';
import { closeDb, setTestDb } from './src/server/db/client';
import { runMigrations } from './src/server/db/migrations';
import { seedInitialData } from './src/server/db/seed';
import { startBackgroundScheduler, stopBackgroundScheduler } from './src/server/services/jobScheduler';
import { logGoogleOAuthStartupDiagnostics } from './src/server/services/googleAuthService';
import { attachRealtimeWebSocketServer } from './src/server/services/realtimeService';
import { createApiApp } from './src/server/app';

async function bootstrap() {
  validateServerEnv({
    requireDatabase: isProductionLikeRuntime() || Boolean(process.env.DATABASE_URL?.trim()),
  });

  if (!isProductionLikeRuntime() && !process.env.DATABASE_URL?.trim()) {
    const { createLocalDevPgExecutor } = await import('./src/server/db/localDevPg');
    const devPgDir = path.resolve(process.cwd(), '.data', 'pglite');
    const localPg = await createLocalDevPgExecutor(devPgDir);
    setTestDb(localPg);
    console.info(`[Nitosi Dev] DATABASE_URL not set; initialized local PostgreSQL (PGlite) at ${devPgDir}`);
  }

  await runMigrations();
  await seedInitialData();
  logGoogleOAuthStartupDiagnostics();
  startBackgroundScheduler();

  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(process.cwd(), 'dist');
  const app = createApiApp({
    mountSsrHtml: isProd,
    staticDistDir: isProd ? distDir : undefined,
  });

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'custom',
    });
    app.use(vite.middlewares);

    const { renderSeoHtmlResponse } = await import('./src/server/services/seoHtmlService');
    app.get('*', async (req, res, next) => {
      if (
        req.path.startsWith('/api') ||
        req.path.startsWith('/ws') ||
        /\.[a-z0-9]{1,8}$/i.test(req.path)
      ) {
        next();
        return;
      }
      try {
        const rawIndex = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
        const transformed = await vite.transformIndexHtml(req.originalUrl, rawIndex);
        await renderSeoHtmlResponse(req, res, transformed);
      } catch (err) {
        vite.ssrFixStacktrace(err as Error);
        console.error('[Dev SSR Error]', err);
        if (!res.headersSent) {
          res.status(500).type('text/plain').send('Failed to render page.');
        }
      }
    });
  }

  const isCloudRunNginxProxy = Boolean(process.env.K_SERVICE) && process.env.PORT === '8080';
  const port = isCloudRunNginxProxy ? 3000 : Number(process.env.NITOSI_PORT || process.env.PORT) || 3000;
  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`Nitosi server listening on http://0.0.0.0:${port}`);
  });
  attachRealtimeWebSocketServer(server);

  const shutdown = async () => {
    stopBackgroundScheduler();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    await closeDb();
    process.exit(0);
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

bootstrap().catch((err) => {
  console.error('Failed to start Nitosi server:', err);
  process.exit(1);
});
