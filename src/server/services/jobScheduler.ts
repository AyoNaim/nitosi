import crypto from 'node:crypto';
import { getDb, withTransaction } from '../db/client';
import { logObservedError } from '../middleware/errorHandler';

let schedulerTimer: ReturnType<typeof setInterval> | null = null;

export function enqueueBackgroundJob(
  jobType: string,
  payload: Record<string, unknown>,
  runAt: Date = new Date(),
): void {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO background_jobs (id, job_type, payload_json, status, attempts, run_at, created_at, updated_at)
     VALUES (?, ?, ?, 'PENDING', 0, ?, ?, ?)`,
  ).run(crypto.randomUUID(), jobType, JSON.stringify(payload), runAt.toISOString(), now, now);
}

export function createNotificationSafe(params: {
  userId: string;
  title: string;
  message: string;
  category: 'ENQUIRY' | 'ORDER' | 'SYSTEM';
}): void {
  try {
    const db = getDb();
    db.prepare(
      'INSERT INTO notifications (id, user_id, title, message, category, is_read, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)',
    ).run(crypto.randomUUID(), params.userId, params.title, params.message, params.category, new Date().toISOString());
  } catch (err) {
    // Graceful external/notification provider isolation: log failure, never fail core transaction
    logObservedError('notification_dispatch', err);
  }
}

export function expireOverdueEnquiries(): number {
  const nowIso = new Date().toISOString();
  return withTransaction((db) => {
    const overdue = db
      .prepare(
        `SELECT e.id, e.reference_code, e.customer_id, b.name as business_name
         FROM availability_enquiries e
         JOIN businesses b ON b.id = e.business_id
         WHERE e.status IN ('PENDING', 'RESPONDED') AND e.expires_at <= ?`,
      )
      .all(nowIso) as { id: string; reference_code: string; customer_id: string; business_name: string }[];

    if (overdue.length === 0) return 0;

    const updateStmt = db.prepare(
      "UPDATE availability_enquiries SET status = 'EXPIRED', updated_at = ? WHERE id = ?",
    );
    for (const row of overdue) {
      updateStmt.run(nowIso, row.id);
      createNotificationSafe({
        userId: row.customer_id,
        title: `Enquiry ${row.reference_code} expired`,
        message: `${row.business_name} did not confirm within the response window. You may submit a fresh enquiry to another verified pharmacy.`,
        category: 'ENQUIRY',
      });
    }
    return overdue.length;
  });
}

export function runPendingBackgroundJobs(): { processed: number; expiredCount: number } {
  const expiredCount = expireOverdueEnquiries();
  const db = getDb();
  const nowIso = new Date().toISOString();

  const jobs = db
    .prepare(
      `SELECT id, job_type, payload_json, attempts
       FROM background_jobs
       WHERE status = 'PENDING' AND run_at <= ?
       ORDER BY run_at ASC
       LIMIT 25`,
    )
    .all(nowIso) as { id: string; job_type: string; payload_json: string; attempts: number }[];

  let processed = 0;
  for (const job of jobs) {
    try {
      db.prepare("UPDATE background_jobs SET status = 'RUNNING', attempts = attempts + 1, updated_at = ? WHERE id = ?").run(
        nowIso,
        job.id,
      );
      const payload = JSON.parse(job.payload_json) as Record<string, unknown>;
      if (job.job_type === 'DISPATCH_NOTIFICATION' && typeof payload.userId === 'string') {
        createNotificationSafe({
          userId: payload.userId,
          title: String(payload.title || 'Nítòsí Update'),
          message: String(payload.message || ''),
          category: (payload.category as 'ENQUIRY' | 'ORDER' | 'SYSTEM') || 'SYSTEM',
        });
      }
      db.prepare("UPDATE background_jobs SET status = 'COMPLETED', updated_at = ? WHERE id = ?").run(nowIso, job.id);
      processed += 1;
    } catch (err) {
      const nextStatus = job.attempts + 1 >= 3 ? 'FAILED' : 'PENDING';
      db.prepare("UPDATE background_jobs SET status = ?, last_error = ?, updated_at = ? WHERE id = ?").run(
        nextStatus,
        err instanceof Error ? err.message : String(err),
        nowIso,
        job.id,
      );
      logObservedError(`background_job:${job.job_type}`, err);
    }
  }

  return { processed, expiredCount };
}

export function startBackgroundScheduler(): void {
  if (schedulerTimer) return;
  runPendingBackgroundJobs();
  schedulerTimer = setInterval(() => {
    try {
      runPendingBackgroundJobs();
    } catch (err) {
      logObservedError('scheduler_tick', err);
    }
  }, 30_000);
}

export function stopBackgroundScheduler(): void {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
}
