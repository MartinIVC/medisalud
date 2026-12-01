const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildPoolConfig, shouldUseSsl, stripSslModeParam } = require('../src/db');
const { createApp, resolveTrustProxy } = require('../src/app');
const { parseArgs } = require('../src/cli/init-db');

test('buildPoolConfig conserva los parámetros locales y max=60 cuando no hay DATABASE_URL', () => {
  const config = buildPoolConfig({});
  assert.equal(config.host, 'localhost');
  assert.equal(config.port, 5432);
  assert.equal(config.user, 'medisalud');
  assert.equal(config.database, 'medisalud_db');
  assert.equal(config.max, 60);
  assert.equal(config.ssl, undefined);
});

test('buildPoolConfig usa DATABASE_URL, SSL estricto y max=10 por defecto en producción', () => {
  const config = buildPoolConfig({
    NODE_ENV: 'production',
    DATABASE_URL:
      'postgresql://usuario:clave@ep-demo.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require',
  });
  assert.equal(config.max, 10);
  assert.deepEqual(config.ssl, { rejectUnauthorized: true });
  assert.equal(config.connectionString.includes('sslmode='), false);
  assert.equal(config.connectionString.includes('channel_binding=require'), true);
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
