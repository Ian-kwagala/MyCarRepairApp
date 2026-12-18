// Integration test for database outages: verifies that when PostgreSQL is unreachable, the HTTP server stays up,
// /health reports `ok: false` (200 for Render liveness, 503 with ?strict=1), /api/v1 returns 503 DATABASE_UNAVAILABLE,
// /admin and /seller render their 503 HTML diagnostic pages, and Socket.io reports 'unavailable' instead of
// 'unauthorized' (so mobile clients do not wipe user tokens).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';

import { io as connect } from 'socket.io-client';

// Point DATABASE_URL at a closed local port so every connection attempt fails immediately with ECONNREFUSED.
process.env.DATABASE_URL = 'postgres://postgres@127.0.0.1:1/mycarrepair_unreachable';
process.env.ADMIN_PASSWORD = 'admin-outage-test';

const { createApp } = await import('../src/app');
const { databaseStatus, describeDatabaseError, migrate, pool } = await import('../src/db');
const { attachRealtime, closeRealtime } = await import('../src/realtime');

const server = createServer(createApp());
let base = '';
const adminAuth = `Basic ${Buffer.from('staff:admin-outage-test').toString('base64')}`;

before(async () => {
  attachRealtime(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await assert.rejects(() => migrate());
});

after(async () => {
  closeRealtime();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end();
});

describe('Database outage resilience', () => {
  test('records plain-English outage status without crashing', () => {
    const db = databaseStatus();
    assert.equal(db.ready, false);
    assert.ok(db.downSince);
    assert.match(db.error ?? '', /refused the connection/i);
    assert.match(describeDatabaseError({ code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND dpg-xyz' }), /does not exist/i);
  });

  test('/health stays 200 for host liveness and 503 for ?strict=1 monitors', async () => {
    const live = await fetch(`${base}/health`);
    assert.equal(live.status, 200);
    const liveBody = (await live.json()) as { ok: boolean; database: { ok: boolean; error?: string; downSince: string | null } };
    assert.equal(liveBody.ok, false);
    assert.equal(liveBody.database.ok, false);
    assert.ok(liveBody.database.downSince);
    // Detailed host/error text stays out of the public /health response.
    assert.equal(liveBody.database.error, undefined);

    const strict = await fetch(`${base}/health?strict=1`);
    assert.equal(strict.status, 503);
  });

  test('/api/v1 answers 503 DATABASE_UNAVAILABLE with Retry-After', async () => {
    const res = await fetch(`${base}/api/v1/config`);
    assert.equal(res.status, 503);
    assert.equal(res.headers.get('retry-after'), '30');
    const body = (await res.json()) as { error: { code: string; message: string } };
    assert.equal(body.error.code, 'DATABASE_UNAVAILABLE');
    assert.match(body.error.message, /temporarily unavailable/i);
  });

  test('/admin requires auth, serves admin.js, and shows the database outage page', async () => {
    const unauth = await fetch(`${base}/admin`);
    assert.equal(unauth.status, 401);

    const js = await fetch(`${base}/admin/assets/admin.js`, { headers: { Authorization: adminAuth } });
    assert.equal(js.status, 200);

    const htmlRes = await fetch(`${base}/admin/settings`, { headers: { Authorization: adminAuth } });
    assert.equal(htmlRes.status, 503);
    const html = await htmlRes.text();
    assert.match(html, /Database unavailable/);
    assert.match(html, /Disconnected/);
    assert.match(html, /refused the connection/i);
    assert.match(html, /data-refresh="15"/);
  });

  test('/seller serves portal.js and shows a friendly 503 page', async () => {
    const js = await fetch(`${base}/seller/assets/portal.js`);
    assert.equal(js.status, 200);

    const res = await fetch(`${base}/seller/login`);
    assert.equal(res.status, 503);
    const html = await res.text();
    assert.match(html, /Temporarily unavailable/);
  });

  test('Socket.io reports unavailable rather than unauthorized during a DB outage', async () => {
    const socket = connect(base, { transports: ['websocket'], auth: { token: 'some-jwt' }, reconnection: false });
    const err = await new Promise<Error>((resolve) => socket.on('connect_error', resolve));
    socket.disconnect();
    assert.equal(err.message, 'unavailable');
  });
});
