// PostgreSQL access for the API: the shared connection pool, query/transaction helpers, the schema migration, and
// the database health state that /health, /admin and the API use to explain an outage instead of crashing.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { RequestHandler } from 'express';
import pg from 'pg';

import { config } from './config';

// Timestamps are stored as UTC wall-clock time (TIMESTAMP columns, like the web schema) and returned as
// ISO-8601 with "Z" (§5.1). Parse TIMESTAMP and DATE deterministically, independent of the host timezone.
pg.types.setTypeParser(1114, (v) => new Date(`${v.replace(' ', 'T')}Z`)); // timestamp
pg.types.setTypeParser(1082, (v) => v); // date → 'YYYY-MM-DD'
pg.types.setTypeParser(1700, (v) => Number(v)); // numeric/decimal → number (UGX, lat/lng)

// Managed transaction poolers (Neon's `-pooler` PgBouncer endpoints, Supabase's `:6543` / `.pooler.` endpoints)
// reject startup `options` packets; those cloud databases already run in UTC by default.
const isPooledUrl = /(-pooler\.|\.pooler\.|:6543(\/|\?|$))/i.test(config.databaseUrl);

/** Shared PostgreSQL connection pool for the API server. */
export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  ssl: config.databaseSsl ? { rejectUnauthorized: false } : undefined,
  max: 10,
  // Fail fast when the database can't be reached, so requests get a clear 503 instead of hanging until the
  // app's own timeout (which it would report as "no internet"). 15 s still covers a serverless database
  // (e.g. Neon) waking from scale-to-zero.
  connectionTimeoutMillis: 15_000,
  // Sessions run in UTC so now() → TIMESTAMP columns hold UTC wall-clock time (set at connection startup on direct connections).
  ...(isPooledUrl ? {} : { options: '-c TimeZone=UTC' }),
});

// An idle client losing its connection (database restarted, or a serverless database such as Neon closing idle
// connections when it scales to zero) emits 'error' on the pool. Without a listener Node treats it as an unhandled
// error and the whole server exits. The pool drops that client and opens a fresh one on the next query, so a log
// line is enough; real outages are caught when a query fails (noteDatabaseFailure).
pool.on('error', (e) => {
  console.warn('Idle PostgreSQL connection closed:', e.message);
});

/** Minimal queryable database handle (either the pool or a transaction client). */
export type Db = Pick<pg.PoolClient, 'query'>;

/** Runs a parameterized SQL query on the pool and returns all matching rows. */
export async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(text: string, params: unknown[] = []) {
  return (await pool.query<T>(text, params)).rows;
}

/** Runs a parameterized SQL query on the pool and returns the first row, or undefined when none match. */
export async function one<T extends pg.QueryResultRow = pg.QueryResultRow>(text: string, params: unknown[] = []) {
  return (await pool.query<T>(text, params)).rows[0] as T | undefined;
}

/** Runs fn in a transaction (BEGIN … COMMIT / ROLLBACK). */
export async function tx<T>(fn: (db: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

// ── Database health ────────────────────────────────────────────────────────────────────────────────────

/** What the server currently knows about its database. `ready` turns true once the schema migration succeeds. */
export interface DatabaseStatus {
  ready: boolean;
  /** Short, staff-facing reason for the last failure (never includes the connection string). */
  error: string | null;
  /** When the current outage started (ISO), or null while healthy. */
  downSince: string | null;
  /** Connection attempts since the outage started. */
  attempts: number;
}

const status: DatabaseStatus = { ready: false, error: null, downSince: null, attempts: 0 };

/** A copy of the current database status, for /health and the admin console. */
export const databaseStatus = (): DatabaseStatus => ({ ...status });

/** Turns a pg / network error into a plain-English reason staff can act on. */
export function describeDatabaseError(e: unknown): string {
  const err = e as { code?: string; message?: string } | undefined;
  const msg = err?.message ?? String(e);
  switch (err?.code) {
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return 'The database host in DATABASE_URL does not exist. The database may have been deleted (free Render databases are deleted after they expire).';
    case 'ECONNREFUSED':
      return 'The database refused the connection. It may be suspended, restarting, or DATABASE_URL points at the wrong host/port.';
    case 'ETIMEDOUT':
      return 'Timed out connecting to the database. It may be suspended or unreachable.';
    case '28P01':
    case '28000':
      return 'The database rejected the username or password in DATABASE_URL.';
    case '3D000':
      return 'The database named in DATABASE_URL does not exist.';
    case '53300':
      return 'The database has too many connections.';
  }
  if (/timeout/i.test(msg)) return 'Timed out connecting to the database. It may be suspended or unreachable.';
  if (/ssl|tls/i.test(msg)) return `SSL problem connecting to the database (set DATABASE_SSL=true for hosted databases such as Neon or Supabase): ${msg}`;
  return msg;
}

/** Records that the database is unreachable (keeps the original start time of an ongoing outage). */
function markDatabaseDown(e: unknown) {
  status.ready = false;
  status.error = describeDatabaseError(e);
  status.downSince ??= new Date().toISOString();
}

/** Creates or updates the schema. Marks the database ready on success; throws (and records why) on failure. */
export async function migrate() {
  const sql = readFileSync(fileURLToPath(new URL('./schema.sql', import.meta.url)), 'utf8');
  try {
    await pool.query(sql);
  } catch (e) {
    markDatabaseDown(e);
    throw e;
  }
  status.ready = true;
  status.error = null;
  status.downSince = null;
  status.attempts = 0;
}

/**
 * Connects to the database and migrates it, retrying forever with backoff (5 s doubling up to 60 s) until it
 * works. The HTTP server starts first and stays up meanwhile, so /health and /admin can say what is wrong
 * instead of the host seeing a crash loop and the apps seeing a server that never answers.
 */
export function startDatabase() {
  let delay = 5_000;
  const attempt = async () => {
    status.attempts += 1;
    try {
      await migrate();
      console.log('Database connected and schema up to date.');
    } catch (e) {
      console.error(`Database unavailable (attempt ${status.attempts}): ${status.error}`);
      setTimeout(attempt, delay);
      delay = Math.min(delay * 2, 60_000);
    }
  };
  void attempt();
}

/** True for errors meaning "can't reach the database" (as opposed to a bad query). */
export function isDatabaseUnavailable(e: unknown): boolean {
  const err = e as { code?: string; message?: string } | undefined;
  const code = err?.code ?? '';
  return (
    ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', '57P01', '57P03', '53300', '28P01', '3D000'].includes(code) ||
    /Connection terminated|connection timeout|timeout exceeded when trying to connect/i.test(err?.message ?? '')
  );
}

/**
 * Express middleware: answers 503 with a clear message while the database isn't ready, instead of letting each
 * route fail or hang. Used on /api/v1 and /seller; /admin shows its own status page.
 */
export const requireDatabase: RequestHandler = (_req, res, next) => {
  if (status.ready) {
    next();
    return;
  }
  res
    .status(503)
    .set('Retry-After', '30')
    .json({ error: { code: 'DATABASE_UNAVAILABLE', message: 'MyCarRepair is temporarily unavailable. Please try again in a few minutes.' } });
};

/** Called by the error handler when a query fails because the connection dropped, so status stays accurate. */
export function noteDatabaseFailure(e: unknown) {
  if (!isDatabaseUnavailable(e)) return;
  markDatabaseDown(e);
  // Check again soon: when the connection comes back, the probe marks the database ready again.
  scheduleRecoveryProbe();
}

let probing = false;
/**
 * After a dropped connection, re-runs the migration right away and then every 10 s until it succeeds. The schema
 * is idempotent, so this also recreates the tables if the database came back empty; success marks it ready.
 */
function scheduleRecoveryProbe() {
  if (probing) return;
  probing = true;
  const probe = async () => {
    try {
      await migrate();
      probing = false;
      console.log('Database connection restored.');
    } catch {
      setTimeout(probe, 10_000);
    }
  };
  void probe();
}
