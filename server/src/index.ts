// Server entry point: starts the HTTP server (Express API + Socket.io) first, then connects to PostgreSQL in the
// background. If the database is missing or down, the server stays up and reports it on /health and /admin instead
// of exiting (an exit makes the host restart it in a loop, and the apps only see a server that never answers).
import { createServer } from 'node:http';

import { createApp } from './app';
import { config } from './config';
import { startDatabase } from './db';
import { attachRealtime } from './realtime';

const server = createServer(createApp());
attachRealtime(server);
server.listen(config.port, () => {
  console.log(`MyCarRepair API listening on :${config.port} (/api/v1)`);
});
startDatabase();
