const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const cors = require('cors');
const { pool } = require('./db');
const disponibilidadRoutes = require('./routes/disponibilidad');
const agendasRoutes = require('./routes/agendas');
const reservasRoutes = require('./routes/reservas');
const medicosRoutes = require('./routes/medicos');
const auditoriaRoutes = require('./routes/auditoria');
const { requireSecretary } = require('./middleware/auth');
const { authenticateSecretary, revokeSecretarySession } = require('./services/secretary-accounts');
const { createNotificationWorker, processNotificationQueue } = require('./notifications/queue');
const {
  createVerificationWorker,
  processVerificationQueue,
} = require('./notifications/verification-worker');
const { errorHandler, sendError, asyncHandler } = require('./middleware/errors');
const { isProductionEnv } = require('./utils/public-url');

const DEFAULT_FRONTEND_DIST = path.resolve(__dirname, '../../frontend/dist');

function normalizeOrigin(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

function resolveAllowedCorsOrigins(env = process.env) {
  const allowed = new Set();
  const explicitList = String(env.CORS_ORIGINS || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  for (const candidate of [...explicitList, env.PUBLIC_WEB_URL, env.RENDER_EXTERNAL_URL]) {
    const origin = normalizeOrigin(candidate);
    if (origin) allowed.add(origin);
  }
  return allowed;
}

function resolveCorsOptions(env = process.env) {
  if (!isProductionEnv(env)) return {};
  const allowedOrigins = resolveAllowedCorsOrigins(env);
  return {
    origin(requestOrigin, callback) {
      if (!requestOrigin) return callback(null, true);
      const normalized = normalizeOrigin(requestOrigin);
      return callback(null, Boolean(normalized && allowedOrigins.has(normalized)));
    },
  };
}

function resolveTrustProxy(env = process.env) {
  if (env.TRUST_PROXY === undefined || env.TRUST_PROXY === '') return 1;
  const raw = String(env.TRUST_PROXY).trim().toLowerCase();
  if (raw === 'false' || raw === '0') return false;
  if (raw === 'true') return true;
  const hops = Number(raw);
  return Number.isInteger(hops) && hops >= 0 ? hops : 1;
}

function createApp({
  database = pool,
  notificationWorker,
  verificationWorker,
  frontendDistDir = DEFAULT_FRONTEND_DIST,
  env = process.env,
} = {}) {
  const app = express();
  app.set('trust proxy', resolveTrustProxy(env));
  app.locals.database = database;
  app.locals.notificationWorker =
    notificationWorker ||
    (database === pool ? processNotificationQueue : createNotificationWorker({ database }));
  app.locals.verificationWorker =
    verificationWorker ||
    (database === pool ? processVerificationQueue : createVerificationWorker({ database }));

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  app.use(cors(resolveCorsOptions(env)));
  app.use(express.json());

  app.post(
    '/api/auth/secretaria',
    asyncHandler(async (req, res) => {
      res.set('Cache-Control', 'no-store');
      const session = await authenticateSecretary(database, {
        username: req.body?.username,
        password: req.body?.password,
      });
      if (!session)
        return sendError(
          res,
          401,
          'UNAUTHORIZED',
          'Credenciales inválidas o acceso temporalmente limitado.',
        );
      return res.json({ ok: true, ...session });
    }),
  );

  app.post(
    '/api/auth/secretaria/logout',
    requireSecretary,
    asyncHandler(async (req, res) => {
      await revokeSecretarySession(database, req.secretarySessionHash);
      res.set('Cache-Control', 'no-store');
      return res.json({ ok: true });
    }),
  );

  app.get('/api/health', async (_req, res, next) => {
    const startHr = process.hrtime.bigint();
    try {
      const stats = await database.query(`
        SELECT
          (SELECT COUNT(*)::INT FROM especialidades) AS especialidades,
          (SELECT COUNT(*)::INT FROM medicos WHERE activo = TRUE) AS medicos_activos,
          (SELECT COUNT(*)::INT FROM agendas WHERE estado = 'DISPONIBLE') AS bloques_disponibles,
          (SELECT COUNT(*)::INT FROM agendas WHERE estado = 'RESERVADO') AS bloques_reservados,
          (SELECT COUNT(*)::INT FROM agendas WHERE estado = 'BLOQUEADO') AS bloques_bloqueados,
          (SELECT COUNT(*)::INT FROM citas_medicas WHERE estado = 'CONFIRMADA') AS citas_confirmadas
      `);
      const elapsedMs = Number(process.hrtime.bigint() - startHr) / 1e6;
      return res.json({
        ok: true,
        jira: 'MED-15',
        requisito: 'RNF-02 Configuración de ambiente Staging y base de datos PostgreSQL',
        database_status: 'CONNECTED',
        ping_ms: Number(elapsedMs.toFixed(2)),
        resumen: stats.rows[0],
      });
    } catch (error) {
      return next(error);
    }
  });

  app.use('/api', disponibilidadRoutes);
  app.use('/api', agendasRoutes);
  app.use('/api', reservasRoutes);
  app.use('/api', medicosRoutes);
  app.use('/api', auditoriaRoutes);

  const indexHtmlPath = frontendDistDir ? path.join(frontendDistDir, 'index.html') : null;
  if (indexHtmlPath && fs.existsSync(indexHtmlPath)) {
    app.use(
      express.static(frontendDistDir, {
        index: false,
        setHeaders(res, filePath) {
          if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      }),
    );

    app.get('*', (req, res, next) => {
      if (req.path === '/api' || req.path.startsWith('/api/')) return next();
      res.set('Cache-Control', 'no-cache');
      return res.sendFile(indexHtmlPath);
    });
  }

  app.use(errorHandler);

  return app;
}

module.exports = {
  createApp,
  app: createApp(),
  resolveTrustProxy,
  resolveCorsOptions,
  resolveAllowedCorsOrigins,
};
