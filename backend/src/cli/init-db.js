const fs = require('node:fs');
const path = require('node:path');
const { pool } = require('../db');

const DATABASE_DIR = path.resolve(__dirname, '../../../database');

function parseArgs(argv) {
  const flags = new Set(argv);
  const allowed = new Set(['--schema-only', '--seed-only']);
  for (const flag of flags) {
    if (!allowed.has(flag)) {
      throw new Error(`Opción no reconocida: ${flag}`);
    }
  }
  if (flags.has('--schema-only') && flags.has('--seed-only')) {
    throw new Error('No puedes combinar --schema-only y --seed-only al mismo tiempo.');
  }
  return {
    runSchema: !flags.has('--seed-only'),
    runSeed: !flags.has('--schema-only'),
  };
}

async function runSqlFile(client, filename) {
  const filePath = path.join(DATABASE_DIR, filename);
  const sql = fs.readFileSync(filePath, 'utf8');
  await client.query(sql);
}

async function main() {
  const { runSchema, runSeed } = parseArgs(process.argv.slice(2));
  const client = await pool.connect();
  try {
    await client.query("SET TIME ZONE 'America/Santiago'");
    if (runSchema) {
      await runSqlFile(client, '01_init.sql');
      console.log('[DB] Esquema inicial aplicado (01_init.sql).');
    }
    if (runSeed) {
      await runSqlFile(client, '02_seed.sql');
      console.log('[DB] Datos semilla y bloques futuros aplicados (02_seed.sql).');
    }

    const summary = await client.query(`
      SELECT
        (SELECT COUNT(*)::INT FROM especialidades) AS especialidades,
        (SELECT COUNT(*)::INT FROM medicos WHERE activo = TRUE) AS medicos_activos,
        (SELECT COUNT(*)::INT FROM agendas WHERE estado = 'DISPONIBLE') AS bloques_disponibles,
        (SELECT COUNT(*)::INT FROM secretarias WHERE activo = TRUE) AS secretarias_activas
    `);
    const stats = summary.rows[0];
    console.log(
      `[DB] Resumen: ${stats.especialidades} especialidades, ${stats.medicos_activos} médicos activos, ${stats.bloques_disponibles} bloques disponibles, ${stats.secretarias_activas} cuentas de secretaría activas.`,
    );
    if (stats.secretarias_activas === 0) {
      console.log(
        '[DB] Recuerda crear una cuenta de secretaría con: node backend/src/cli/secretarias.js crear secretaria.demo',
      );
    }
  } finally {
    client.release();
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error('[DB] Error al inicializar la base de datos:', error.message);
    console.error('Uso: node backend/src/cli/init-db.js [--schema-only | --seed-only]');
    process.exit(1);
  });
}

module.exports = { parseArgs };
