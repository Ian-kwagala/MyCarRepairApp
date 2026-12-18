// The Express app: security middleware, the /api/v1 routes, photos, receipts, the /admin console and the /seller
// portal for marketplace sellers.
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';

import { adminRouter } from './admin/router';
import { config } from './config';
import { databaseStatus, requireDatabase } from './db';
import { errorHandler } from './errors';
import { serveMedia } from './media';
import { serveReceipt } from './receipt';
import { authRouter } from './routes/auth';
import { jobsRouter } from './routes/jobs';
import { mechanicRouter } from './routes/mechanic';
import { meRouter } from './routes/me';
import { shopRouter } from './routes/shop';
import { vehiclesRouter } from './routes/vehicles';
import { sellerRouter } from './seller/router';

/** Builds the Express app (index.ts adds the HTTP server and Socket.io; the tests reuse it). */
export function createApp() {
  const app = express();
  app.set('trust proxy', 1); // behind the hosting provider's TLS proxy
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(cors({ origin: config.corsOrigins.includes('*') ? '*' : config.corsOrigins }));
  app.use(express.json({ limit: '100kb' }));
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));

  app.get('/', (_req, res) => {
    res.json({ name: 'MyCarRepair API', version: 'v1', docs: '/api/v1/config' });
  });
  // Liveness + database status. Always 200 while the process is up, so the host's health check doesn't restart the
  // server in a loop during a database outage; `?strict=1` answers 503 when the database is down (uptime monitors).
  // The detailed reason is only shown in /admin and the logs: it can mention hostnames.
  app.get('/health', (req, res) => {
    const db = databaseStatus();
    const body = { ok: db.ready, database: { ok: db.ready, downSince: db.downSince, attempts: db.attempts } };
    res.status(!db.ready && req.query.strict ? 503 : 200).json(body);
  });

  const v1 = express.Router();
  v1.use(requireDatabase);
  v1.use('/auth', authRouter);
  v1.use(meRouter);
  v1.use('/vehicles', vehiclesRouter);
  v1.use('/mechanic', mechanicRouter);
  v1.use('/shop', shopRouter);
  v1.use(jobsRouter);
  v1.use((_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No such endpoint.' } });
  });
  app.use('/api/v1', v1);

  app.get('/media/:key', requireDatabase, serveMedia);
  app.get('/receipts/:id', requireDatabase, serveReceipt);
  app.use('/admin', adminRouter);
  app.use('/seller', sellerRouter);

  app.use(errorHandler);
  return app;
}
