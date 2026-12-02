const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { pool, buildPoolConfig, shouldUseSsl, stripSslModeParam } = require('../src/db');
const { createApp, resolveTrustProxy } = require('../src/app');
const { resolveNotificationPollIntervalMs } = require('../src/index');
const { parseArgs } = require('../src/cli/init-db');
const { resolvePublicWebUrl } = require('../src/utils/public-url');
const {
  deliverEmail,
  parseFromAddress,
  renderEmailHtml,
} = require('../src/notifications/email-provider');

test('buildPoolConfig conserva los parámetros locales y max=60 cuando no hay DATABASE_URL', () => {
  const config = buildPoolConfig({});
  assert.equal(config.host, 'localhost');
  assert.equal(config.port, 5432);
  assert.equal(config.user, 'medisalud');
  assert.equal(config.database, 'medisalud_db');
  assert.equal(config.max, 60);
  assert.equal(config.connectionTimeoutMillis, 5000);
  assert.equal(config.keepAlive, true);
  assert.equal(config.ssl, undefined);
  assert.equal(pool.listenerCount('error') > 0, true);
});

test('buildPoolConfig usa DATABASE_URL, SSL estricto, timeout 15s y max=10 por defecto en producción', () => {
  const config = buildPoolConfig({
    NODE_ENV: 'production',
    DATABASE_URL:
      'postgresql://usuario:clave@ep-demo.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require',
  });
  assert.equal(config.max, 10);
  assert.equal(config.connectionTimeoutMillis, 15000);
  assert.equal(config.keepAlive, true);
  assert.deepEqual(config.ssl, { rejectUnauthorized: true });
  assert.equal(config.connectionString.includes('sslmode='), false);
  assert.equal(config.connectionString.includes('channel_binding=require'), true);

  const customTimeout = buildPoolConfig({
    NODE_ENV: 'production',
    DB_CONNECTION_TIMEOUT_MS: '25000',
  });
  assert.equal(customTimeout.connectionTimeoutMillis, 25000);
});

test('buildPoolConfig respeta DB_SSL_REJECT_UNAUTHORIZED=false, DB_SSL=false y DB_POOL_MAX', () => {
  const relaxed = buildPoolConfig({
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://u:p@db.render.com/medisalud?sslmode=require',
    DB_SSL_REJECT_UNAUTHORIZED: 'false',
    DB_POOL_MAX: '15',
  });
  assert.equal(relaxed.max, 15);
  assert.deepEqual(relaxed.ssl, { rejectUnauthorized: false });
  assert.equal(relaxed.connectionString.includes('sslmode='), false);

  const disabled = buildPoolConfig({
    DATABASE_URL: 'postgresql://u:p@db.render.com/medisalud?sslmode=require',
    DB_SSL: 'false',
  });
  assert.equal(disabled.ssl, undefined);
  assert.equal(shouldUseSsl({ DATABASE_URL: 'postgresql://u:p@localhost:5432/medisalud' }), false);
  assert.equal(
    shouldUseSsl({ DATABASE_URL: 'postgresql://u:p@db-test:5432/medisalud_test' }),
    false,
  );
  assert.equal(
    stripSslModeParam('postgresql://u:p@host/db?sslmode=require&foo=1'),
    'postgresql://u:p@host/db?foo=1',
  );
});

test('resolveTrustProxy interpreta correctamente valores booleanos, numéricos y por defecto', () => {
  assert.equal(resolveTrustProxy({}), 1);
  assert.equal(resolveTrustProxy({ TRUST_PROXY: 'false' }), false);
  assert.equal(resolveTrustProxy({ TRUST_PROXY: '0' }), false);
  assert.equal(resolveTrustProxy({ TRUST_PROXY: 'true' }), true);
  assert.equal(resolveTrustProxy({ TRUST_PROXY: '2' }), 2);
});

test('createApp sirve frontend/dist y fallback SPA sin interceptar rutas /api inexistentes', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'medisalud-dist-'));
  fs.mkdirSync(path.join(tempDir, 'assets'));
  fs.writeFileSync(path.join(tempDir, 'index.html'), '<!doctype html><div id="root">demo</div>');
  fs.writeFileSync(path.join(tempDir, 'assets', 'app-abc123.js'), 'console.log("ok");');
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  const fakeDb = {
    async query() {
      return {
        rowCount: 1,
        rows: [
          {
            especialidades: 4,
            medicos_activos: 15,
            bloques_disponibles: 10,
            bloques_reservados: 1,
            bloques_bloqueados: 0,
            citas_confirmadas: 1,
          },
        ],
      };
    },
  };

  const server = createApp({ database: fakeDb, frontendDistDir: tempDir }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const rootRes = await fetch(`${baseUrl}/`);
  assert.equal(rootRes.status, 200);
  assert.match(await rootRes.text(), /id="root"/);
  assert.equal(rootRes.headers.get('cache-control'), 'no-cache');

  const spaRes = await fetch(`${baseUrl}/reservar`);
  assert.equal(spaRes.status, 200);
  assert.match(await spaRes.text(), /id="root"/);

  const assetRes = await fetch(`${baseUrl}/assets/app-abc123.js`);
  assert.equal(assetRes.status, 200);
  assert.match(assetRes.headers.get('cache-control') || '', /immutable/);

  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  assert.equal((await healthRes.json()).ok, true);

  const missingApiRes = await fetch(`${baseUrl}/api/reservas/mis-citas?rut=12345678-5`);
  assert.equal(missingApiRes.status, 404);
});

test('init-db CLI valida las opciones --schema-only y --seed-only', () => {
  assert.deepEqual(parseArgs([]), { runSchema: true, runSeed: true });
  assert.deepEqual(parseArgs(['--schema-only']), { runSchema: true, runSeed: false });
  assert.deepEqual(parseArgs(['--seed-only']), { runSchema: false, runSeed: true });
  assert.throws(() => parseArgs(['--schema-only', '--seed-only']));
  assert.throws(() => parseArgs(['--unknown']));
});

test('resolveNotificationPollIntervalMs usa 60s en producción, 10s en desarrollo y respeta variable de entorno', () => {
  assert.equal(resolveNotificationPollIntervalMs({ NODE_ENV: 'production' }), 60000);
  assert.equal(resolveNotificationPollIntervalMs({ NODE_ENV: 'development' }), 10000);
  assert.equal(resolveNotificationPollIntervalMs({ NODE_ENV: 'test' }), 10000);
  assert.equal(
    resolveNotificationPollIntervalMs({
      NODE_ENV: 'production',
      NOTIFICATION_POLL_INTERVAL_MS: '30000',
    }),
    30000,
  );
});

test('resolvePublicWebUrl prioriza PUBLIC_WEB_URL, respalda con RENDER_EXTERNAL_URL y cae a localhost', () => {
  assert.equal(
    resolvePublicWebUrl({
      PUBLIC_WEB_URL: 'https://portal.medisalud.cl',
      RENDER_EXTERNAL_URL: 'https://medisalud-demo.onrender.com',
    }),
    'https://portal.medisalud.cl',
  );
  assert.equal(
    resolvePublicWebUrl({
      RENDER_EXTERNAL_URL: 'https://medisalud-demo.onrender.com',
    }),
    'https://medisalud-demo.onrender.com',
  );
  assert.equal(resolvePublicWebUrl({}), 'http://localhost:5173');
});

test('createApp aplica cabeceras de seguridad y restringe CORS en producción', async (t) => {
  const fakeDb = {
    async query() {
      return {
        rowCount: 1,
        rows: [
          {
            especialidades: 4,
            medicos_activos: 15,
            bloques_disponibles: 10,
            bloques_reservados: 1,
            bloques_bloqueados: 0,
            citas_confirmadas: 1,
          },
        ],
      };
    },
  };

  const server = createApp({
    database: fakeDb,
    frontendDistDir: null,
    env: {
      NODE_ENV: 'production',
      RENDER_EXTERNAL_URL: 'https://medisalud-demo.onrender.com',
      CORS_ORIGINS: 'https://extra.medisalud.cl/',
    },
  }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const allowedRes = await fetch(`${baseUrl}/api/health`, {
    headers: { Origin: 'https://medisalud-demo.onrender.com' },
  });
  assert.equal(allowedRes.status, 200);
  assert.equal(
    allowedRes.headers.get('access-control-allow-origin'),
    'https://medisalud-demo.onrender.com',
  );
  assert.equal(allowedRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(allowedRes.headers.get('x-frame-options'), 'DENY');
  assert.equal(allowedRes.headers.get('referrer-policy'), 'no-referrer');

  const extraAllowedRes = await fetch(`${baseUrl}/api/health`, {
    headers: { Origin: 'https://extra.medisalud.cl' },
  });
  assert.equal(
    extraAllowedRes.headers.get('access-control-allow-origin'),
    'https://extra.medisalud.cl',
  );

  const blockedRes = await fetch(`${baseUrl}/api/health`, {
    headers: { Origin: 'https://sitio-no-autorizado.example' },
  });
  assert.equal(blockedRes.status, 200);
  assert.equal(blockedRes.headers.get('access-control-allow-origin'), null);
});

test('deliverEmail con SendGrid parsea remitente, desactiva tracking, envía HTML/texto y reporta detalle de error', async (t) => {
  assert.deepEqual(parseFromAddress('Centro Medisalud <no-reply@medisalud.cl>'), {
    email: 'no-reply@medisalud.cl',
    name: 'Centro Medisalud',
  });
  assert.deepEqual(parseFromAddress('no-reply@medisalud.cl', 'Medisalud Demo'), {
    email: 'no-reply@medisalud.cl',
    name: 'Medisalud Demo',
  });

  const htmlSample = renderEmailHtml({
    subject: 'Prueba <script>',
    text: 'Hola\n\nVisita https://medisalud-demo.onrender.com/?cita_token=abc',
  });
  assert.equal(htmlSample.includes('<script>'), false);
  assert.match(htmlSample, /&lt;script&gt;/);
  assert.match(htmlSample, /href="https:\/\/medisalud-demo\.onrender\.com\/\?cita_token=abc"/);

  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  let capturedRequest = null;
  globalThis.fetch = async (url, options) => {
    capturedRequest = { url, options, body: JSON.parse(options.body) };
    return {
      ok: true,
      status: 202,
      headers: new Headers({ 'x-message-id': 'sg-msg-42' }),
      async text() {
        return '';
      },
    };
  };

  const result = await deliverEmail(
    {
      to: 'paciente@example.cl',
      subject: 'Código de verificación',
      text: 'Tu código es 123456',
    },
    {
      SENDGRID_API_KEY: 'SG.fake-key',
      SENDGRID_FROM: '"Medisalud Clínica" <no-reply@medisalud.cl>',
      SENDGRID_REPLY_TO: 'soporte@medisalud.cl',
    },
  );

  assert.deepEqual(result, {
    status: 'ACEPTADO',
    provider: 'SendGrid',
    providerId: 'sg-msg-42',
  });
  assert.equal(capturedRequest.url, 'https://api.sendgrid.com/v3/mail/send');
  assert.deepEqual(capturedRequest.body.from, {
    email: 'no-reply@medisalud.cl',
    name: 'Medisalud Clínica',
  });
  assert.deepEqual(capturedRequest.body.reply_to, { email: 'soporte@medisalud.cl' });
  assert.deepEqual(capturedRequest.body.tracking_settings, {
    click_tracking: { enable: false, enable_text: false },
    open_tracking: { enable: false },
  });
  assert.equal(capturedRequest.body.content.length, 2);
  assert.equal(capturedRequest.body.content[0].type, 'text/plain');
  assert.equal(capturedRequest.body.content[1].type, 'text/html');

  globalThis.fetch = async () => ({
    ok: false,
    status: 403,
    headers: new Headers(),
    async text() {
      return JSON.stringify({
        errors: [{ message: 'The from address does not match a verified Sender Identity' }],
      });
    },
  });

  await assert.rejects(
    () =>
      deliverEmail(
        {
          to: 'paciente@example.cl',
          subject: 'Prueba',
          text: 'Texto',
        },
        {
          SENDGRID_API_KEY: 'SG.fake-key',
          SENDGRID_FROM: 'no-reply@medisalud.cl',
        },
      ),
    /SendGrid respondió HTTP 403: The from address does not match a verified Sender Identity/,
  );
});
