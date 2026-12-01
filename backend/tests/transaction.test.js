const test = require('node:test');
const assert = require('node:assert/strict');
const { withTransaction, withSerializableRetry } = require('../src/db/transaction');

function fakePool({ failRollback = false } = {}) {
  const events = [];
  const client = {
    async query(sql) {
      events.push(sql);
      if (failRollback && sql === 'ROLLBACK') throw new Error('rollback failed');
      return { rows: [] };
    },
    release() {
      events.push('RELEASE');
    },
  };
  return {
    events,
    async connect() {
      return client;
    },
  };
}

test('withTransaction confirma y libera en éxito', async () => {
  const pool = fakePool();
  const result = await withTransaction(pool, async () => 'done', { isolation: 'SERIALIZABLE' });
  assert.equal(result, 'done');
  assert.deepEqual(pool.events, ['BEGIN ISOLATION LEVEL SERIALIZABLE', 'COMMIT', 'RELEASE']);
});

test('withTransaction conserva el error original si falla el rollback', async () => {
  const pool = fakePool({ failRollback: true });
  const original = new Error('operation failed');
  await assert.rejects(
    () =>
      withTransaction(pool, async () => {
        throw original;
      }),
    (error) => error === original,
  );
  assert.deepEqual(pool.events, ['BEGIN ISOLATION LEVEL READ COMMITTED', 'ROLLBACK', 'RELEASE']);
});

test('withTransaction rechaza niveles de aislamiento no permitidos', async () => {
  const pool = fakePool();
  await assert.rejects(
    () => withTransaction(pool, async () => null, { isolation: 'READ UNCOMMITTED' }),
    TypeError,
  );
  assert.deepEqual(pool.events, []);
});

test('withSerializableRetry reintenta ante 40001 y confirma en el intento exitoso', async () => {
  const pool = fakePool();
  let attempts = 0;
  const result = await withSerializableRetry(
    pool,
    async () => {
      attempts += 1;
      if (attempts < 3) {
        const err = new Error('serialization failure');
        err.code = '40001';
        throw err;
      }
      return 'ok';
    },
    { maxAttempts: 5, delayFn: () => Promise.resolve() },
  );
  assert.equal(result, 'ok');
  assert.equal(attempts, 3);
  assert.equal(pool.events.filter((sql) => sql === 'BEGIN ISOLATION LEVEL SERIALIZABLE').length, 3);
  assert.equal(pool.events.filter((sql) => sql === "SET LOCAL lock_timeout = '1500ms'").length, 3);
  assert.equal(pool.events.filter((sql) => sql === 'ROLLBACK').length, 2);
  assert.equal(pool.events.filter((sql) => sql === 'COMMIT').length, 1);
});

test('withSerializableRetry propaga 40001 al agotar intentos y no reintenta otros errores', async () => {
  const pool = fakePool();
  let serializationAttempts = 0;
  await assert.rejects(
    () =>
      withSerializableRetry(
        pool,
        async () => {
          serializationAttempts += 1;
          const err = new Error('serialization failure');
          err.code = '40001';
          throw err;
        },
        { maxAttempts: 2, delayFn: () => Promise.resolve() },
      ),
    (error) => error.code === '40001',
  );
  assert.equal(serializationAttempts, 2);

  let otherAttempts = 0;
  await assert.rejects(
    () =>
      withSerializableRetry(
        pool,
        async () => {
          otherAttempts += 1;
          const err = new Error('lock timeout');
          err.code = '55P03';
          throw err;
        },
        { maxAttempts: 5, delayFn: () => Promise.resolve() },
      ),
    (error) => error.code === '55P03',
  );
  assert.equal(otherAttempts, 1);
});
