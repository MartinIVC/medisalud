const { Pool } = require('pg');

const LOCAL_DB_HOSTS = new Set(['localhost', '127.0.0.1', '::1', 'db', 'db-test']);

function parsePositiveInt(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function stripSslModeParam(connectionString) {
  try {
    const parsed = new URL(connectionString);
    parsed.searchParams.delete('sslmode');
    parsed.searchParams.delete('uselibpqcompat');
    return parsed.toString();
  } catch {
    return connectionString;
  }
}

function shouldUseSsl(env = process.env) {
  const raw = String(env.DB_SSL || '')
    .trim()
    .toLowerCase();
  if (['true', '1', 'require', 'yes'].includes(raw)) return true;
  if (['false', '0', 'disable', 'no'].includes(raw)) return false;

  const url = String(env.DATABASE_URL || '').trim();
  if (!url) return false;
  if (/[?&]sslmode=disable(?:&|$)/i.test(url)) return false;
  if (/[?&]sslmode=(?:require|verify-ca|verify-full|prefer)(?:&|$)/i.test(url)) return true;

  try {
    const { hostname } = new URL(url);
    return !LOCAL_DB_HOSTS.has(hostname.toLowerCase());
  } catch {
    return false;
  }
}

function buildPoolConfig(env = process.env) {
  const isProd =
    String(env.NODE_ENV || '')
      .trim()
      .toLowerCase() === 'production';
  const defaultMax = isProd ? 10 : 60;
  const defaultConnectionTimeoutMs = isProd ? 15000 : 5000;
  const base = {
    max: parsePositiveInt(env.DB_POOL_MAX, defaultMax), // 60 en local/test (MED-16); 10 por defecto en producción gratuita
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: parsePositiveInt(
      env.DB_CONNECTION_TIMEOUT_MS,
      defaultConnectionTimeoutMs,
    ),
    keepAlive: true,
    keepAliveInitialDelayMillis: parsePositiveInt(env.DB_KEEPALIVE_INITIAL_DELAY_MS, 10000),
  };

  const useSsl = shouldUseSsl(env);
  if (useSsl) {
    const rejectUnauthorized =
      String(env.DB_SSL_REJECT_UNAUTHORIZED || '')
        .trim()
        .toLowerCase() !== 'false';
    base.ssl = { rejectUnauthorized };
  }

  const rawUrl = String(env.DATABASE_URL || '').trim();
  if (rawUrl) {
    return {
      ...base,
      connectionString: stripSslModeParam(rawUrl),
    };
  }

  return {
    ...base,
    host: env.DB_HOST || 'localhost',
    port: Number(env.DB_PORT || 5432),
    user: env.DB_USER || 'medisalud',
    password: env.DB_PASSWORD || 'medisalud_secret_2026',
    database: env.DB_NAME || 'medisalud_db',
  };
}

const pool = new Pool(buildPoolConfig());

pool.on('error', (error) => {
  console.error('[DB] Error en conexión inactiva del pool:', error?.message || error);
});

module.exports = { pool, buildPoolConfig, shouldUseSsl, stripSslModeParam };
