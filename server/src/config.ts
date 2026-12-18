// Environment configuration (secrets come from the environment, never the repo — §6 task 9).
import { existsSync } from 'node:fs';

import { VIDEO_MAX_MB } from '@/constants/config';

/** Reads a required variable, using `fallback` when given (development defaults); throws when neither is set. */
function required(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (!v) throw new Error(`Missing required environment variable ${name}`);
  return v;
}

const isProd = process.env.NODE_ENV === 'production';
const RENDER_SECRET_KEY = '/etc/secrets/firebase-key.json';

const databaseUrl = required('DATABASE_URL', isProd ? undefined : 'postgres://postgres@127.0.0.1:5433/mycarrepair');

/** Server settings, read once at start-up from environment variables. */
export const config = {
  isProd,
  port: Number(process.env.PORT ?? 4000),
  databaseUrl,
  /**
   * TLS for managed Postgres (Neon, Supabase, external Render, Aiven). Enabled when DATABASE_SSL=true, or
   * automatically for known cloud hosts unless DATABASE_SSL=false or the URL already specifies sslmode=.
   */
  databaseSsl:
    process.env.DATABASE_SSL === 'true' ||
    (process.env.DATABASE_SSL !== 'false' &&
      !/[?&]sslmode=/i.test(databaseUrl) &&
      /@[^/?]*\.(neon\.tech|supabase\.(co|com)|render\.com|aivencloud\.com)(:|\/|\?|$)/i.test(databaseUrl)),
  jwtSecret: required('JWT_SECRET', isProd ? undefined : 'dev-only-secret-change-me'),
  accessTokenTtl: process.env.ACCESS_TOKEN_TTL ?? '24h',
  refreshTokenDays: Number(process.env.REFRESH_TOKEN_DAYS ?? 30),
  /** Public base URL used in media and receipt links. Falls back to the request's host. */
  publicUrl: (process.env.PUBLIC_URL ?? process.env.RENDER_EXTERNAL_URL)?.replace(/\/+$/, '') ?? null,
  /** Comma-separated CORS allow-list for the web preview; '*' allows any origin (bearer tokens, no cookies). */
  corsOrigins: (process.env.CORS_ORIGINS ?? '*').split(',').map((s) => s.trim()),
  /** Password for the /admin page (mechanic approval, reset codes). Admin page is disabled when unset. */
  adminPassword: process.env.ADMIN_PASSWORD ?? null,
  /** Login attempts per minute per IP (blueprint §13.1 says 5). */
  loginRateLimit: Number(process.env.LOGIN_RATE_LIMIT ?? 5),
  maxUploadBytes: 5 * 1024 * 1024,
  /** Largest video proof for a job step (the app records at most VIDEO_MAX_SECONDS). */
  maxVideoBytes: VIDEO_MAX_MB * 1024 * 1024,
  /**
   * Firebase service-account key for push notifications (FCM HTTP v1): the key file's JSON, the same JSON
   * base64-encoded, or a path to the file. Without the variable, a Render secret file named firebase-key.json
   * is used when present. Push stays off otherwise.
   */
  fcmServiceAccount: process.env.FCM_SERVICE_ACCOUNT?.trim() || (existsSync(RENDER_SECRET_KEY) ? RENDER_SECRET_KEY : null),
  fcmApiBase: (process.env.FCM_API_BASE ?? 'https://fcm.googleapis.com').replace(/\/+$/, ''),
};
