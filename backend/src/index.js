const { app } = require('./app');
const { pool } = require('./db');
const { processNotificationQueue } = require('./notifications/queue');
const { processVerificationQueue } = require('./notifications/verification-worker');
const { validateHmacSecretConfig } = require('./services/verificacion-correo');
const { isProductionEnv, hasConfiguredPublicWebUrl } = require('./utils/public-url');

function resolveNotificationPollIntervalMs(env = process.env) {
  const parsed = Number(env.NOTIFICATION_POLL_INTERVAL_MS);
  if (Number.isInteger(parsed) && parsed > 0) return parsed;
  return isProductionEnv(env) ? 60_000 : 10_000;
}

function start({
  port = Number(process.env.PORT || 4000),
  database = pool,
  notificationWorker = app.locals.notificationWorker || processNotificationQueue,
  verificationWorker = app.locals.verificationWorker || processVerificationQueue,
  env = process.env,
} = {}) {
  validateHmacSecretConfig(env);
  if (isProductionEnv(env) && !hasConfiguredPublicWebUrl(env)) {
    console.warn(
      '[Medisalud Backend] Advertencia: PUBLIC_WEB_URL y RENDER_EXTERNAL_URL no están definidas en producción; los enlaces en correos usarán http://localhost:5173.',
    );
  }
  const pollIntervalMs = resolveNotificationPollIntervalMs(env);
  let processingQueue = false;
  const processNotifications = async () => {
    if (processingQueue) return;
    processingQueue = true;
    try {
      await notificationWorker();
    } catch (error) {
      console.error('[Notificaciones] No se pudo procesar la cola:', error.message);
    }
    try {
      await verificationWorker();
    } catch (error) {
      console.error('[Verificación] No se pudo procesar la cola de códigos:', error.message);
    } finally {
      processingQueue = false;
    }
  };

  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`[Medisalud Backend] Servidor activo en http://0.0.0.0:${port}`);
  });
  processNotifications();
  const timer = setInterval(processNotifications, pollIntervalMs);
  timer.unref();

  return {
    server,
    async close() {
      clearInterval(timer);
      await new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      await database.end();
    },
  };
}

if (require.main === module) {
  const running = start();
  const shutdown = () =>
    running
      .close()
      .then(() => process.exit(0))
      .catch((error) => {
        console.error('[Medisalud Backend] Error al cerrar:', error.message);
        process.exit(1);
      });
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

module.exports = { start, resolveNotificationPollIntervalMs };
