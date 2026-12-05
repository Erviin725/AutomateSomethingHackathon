// Hotel Premium app: booking service + REST API + website + admin dashboard.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { pool, initDatabaseWithRetry } from './db.js';
import { ApiError } from './errors.js';
import { router as publicRouter } from './routes/public.js';
import { router as toolsRouter } from './routes/tools.js';
import { router as adminRouter } from './routes/admin.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.set('trust proxy', true); // Replit terminates HTTPS in front of the app
app.disable('x-powered-by');

// One log line per API call (no request bodies, so no guest data in the logs).
app.use('/api', (req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const conv = req.body?.conversation_id ? ` conv=${String(req.body.conversation_id).slice(0, 40)}` : '';
    const src = req.serviceSource ? ` src=${req.serviceSource}` : '';
    const code = res.locals.errorCode ? ` ${res.locals.errorCode}` : '';
    console.log(`${req.method} ${req.originalUrl.split('?')[0]} ${res.statusCode}${code} ${Date.now() - start}ms${src}${conv}`);
  });
  next();
});

app.use(express.json({ limit: '10kb' }));

app.use('/api/tools', toolsRouter);
app.use('/api/admin', adminRouter);
app.use('/api', publicRouter);
app.use('/api', (req, res) => {
  res.status(404).json({ ok: false, error_code: 'NOT_FOUND', message: `No API endpoint ${req.method} ${req.path}.` });
});

app.use(express.static(path.join(here, '..', 'public'), { extensions: ['html'] }));

const DB_DOWN_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', '57P01', '57P03', '08000', '08001', '08003', '08006', '53300']);

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  let error = err;
  if (err?.type === 'entity.parse.failed') {
    error = new ApiError(400, 'INVALID_FIELD', 'The request body is not valid JSON.', { field: 'body' });
  } else if (err?.type === 'entity.too.large') {
    error = new ApiError(413, 'INVALID_FIELD', 'The request body is too large.', { field: 'body' });
  } else if (!(err instanceof ApiError)) {
    const dbDown = DB_DOWN_CODES.has(err?.code) || /timeout|terminat|connect/i.test(err?.message || '');
    console.error(`[error] ${req.method} ${req.originalUrl}:`, err);
    error = dbDown
      ? new ApiError(503, 'DB_UNAVAILABLE', 'The booking database is not reachable right now. Please try again in a moment.')
      : new ApiError(500, 'INTERNAL_ERROR', 'Something went wrong on our side. The request was not completed.');
  }
  res.locals.errorCode = error.errorCode;
  // Tool endpoints: business outcomes are HTTP 200 + ok:false so the AI can relay the message.
  const isTool = req.originalUrl.startsWith('/api/tools/');
  const businessError = error.status >= 400 && error.status < 500 && error.status !== 401;
  res.status(isTool && businessError ? 200 : error.status).json(error.toJSON());
});

const port = Number(process.env.PORT) || 5000;
const server = app.listen(port, '0.0.0.0', () => {
  console.log(`[app] Hotel Premium listening on port ${port} (${process.env.REPLIT_DEPLOYMENT === '1' ? 'production' : 'development'})`);
});
initDatabaseWithRetry();

function shutdown(signal) {
  console.log(`[app] ${signal} received, shutting down.`);
  server.close(() => pool.end().finally(() => process.exit(0)));
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
