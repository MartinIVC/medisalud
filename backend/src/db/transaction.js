const DEFAULT_SERIALIZATION_MAX_ATTEMPTS = 5;
const DEFAULT_LOCK_TIMEOUT = '1500ms';

async function withTransaction(pool, operation, { isolation = 'READ COMMITTED' } = {}) {
  if (!['READ COMMITTED', 'REPEATABLE READ', 'SERIALIZABLE'].includes(isolation)) {
    throw new TypeError('Nivel de aislamiento de transacción no permitido.');
  }

  const client = typeof pool.connect === 'function' ? await pool.connect() : pool;
  let transactionStarted = false;
  try {
    await client.query(`BEGIN ISOLATION LEVEL ${isolation}`);
    transactionStarted = true;
    const result = await operation(client);
    await client.query('COMMIT');
    transactionStarted = false;
    return result;
  } catch (error) {
    if (transactionStarted) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        console.error('[DB] No se pudo revertir la transacción:', rollbackError.message);
      }
    }
    throw error;
  } finally {
    if (typeof client.release === 'function') {
      client.release();
    }
  }
}

async function withSerializableRetry(
  pool,
  operation,
  {
    maxAttempts = DEFAULT_SERIALIZATION_MAX_ATTEMPTS,
    lockTimeout = DEFAULT_LOCK_TIMEOUT,
    delayFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  } = {},
) {
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new TypeError('maxAttempts debe ser un entero positivo.');
  }
  if (lockTimeout !== null && !/^\d+ms$/.test(String(lockTimeout))) {
    throw new TypeError('lockTimeout debe tener formato "<entero>ms" o ser null.');
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await withTransaction(
        pool,
        async (client) => {
          if (lockTimeout) {
            await client.query(`SET LOCAL lock_timeout = '${lockTimeout}'`);
          }
          return operation(client);
        },
        { isolation: 'SERIALIZABLE' },
      );
    } catch (error) {
      if (error?.code !== '40001' || attempt === maxAttempts) throw error;
      const delayMs = Math.min(10 * 2 ** (attempt - 1), 80) + Math.floor(Math.random() * 10);
      await delayFn(delayMs);
    }
  }
}

module.exports = { withTransaction, withSerializableRetry };
