const test = require('node:test');
const assert = require('node:assert/strict');
const { createReservation } = require('../src/services/reservas');
const { manageReservation } = require('../src/services/gestionar-reserva');
const { assertNoDoctorBoxChangeConflict } = require('../src/services/conflictos-cita');
const { hashSecretToken } = require('../src/services/verificacion-correo');
const { HttpError } = require('../src/middleware/errors');
const { createApp } = require('../src/app');

const VALID_AUTH_TOKEN = 'A'.repeat(43);

function baseReservationValues(overrides = {}) {
  return {
    agendaId: 12,
    rut: '12.345.678-5',
    nombre: 'Paciente Prueba',
    email: 'paciente.prueba@example.cl',
    telefono: '+56912345678',
    origen: 'WEB',
    requestKey: null,
    autorizacionReserva: VALID_AUTH_TOKEN,
    ...overrides,
  };
}

function reservationFakePool({ patientConflict = null, boxConflict = null } = {}) {
  const queries = [];
  return {
    queries,
    async connect() {
      return {
        async query(sql, values = []) {
          queries.push({ sql, values });
          if (sql.startsWith('SELECT medico_id FROM agendas'))
            return { rowCount: 1, rows: [{ medico_id: 3 }] };
          if (sql.startsWith('SELECT id, activo FROM medicos'))
            return { rowCount: 1, rows: [{ id: 3, activo: true }] };
          if (sql.startsWith('SELECT a.id, a.medico_id')) {
            return {
              rowCount: 1,
              rows: [
                {
                  id: 12,
                  medico_id: 3,
                  estado: 'DISPONIBLE',
                  fecha: '2026-12-01',
                  hora_inicio: '09:00',
                  hora_fin: '09:30',
                  medico_nombre: 'Dr. Cristóbal Herrera Díaz',
                  box_atencion: 'Box 101',
                  especialidad_nombre: 'Medicina General',
                  activo: true,
                  futuro: true,
                  bloqueado: false,
                },
              ],
            };
          }
          if (sql.includes('FROM autorizaciones_reserva_correo')) {
            return {
              rowCount: 1,
              rows: [
                {
                  token_hash: hashSecretToken(VALID_AUTH_TOKEN),
                  paciente_rut: '12.345.678-5',
                  correo_normalizado: 'paciente.prueba@example.cl',
                  expira_en: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
                  consumida_en: null,
                },
              ],
            };
          }
          if (sql.includes('c.paciente_rut') && patientConflict) {
            return { rowCount: 1, rows: [patientConflict] };
          }
          if (sql.includes('m.box_atencion') && boxConflict) {
            return { rowCount: 1, rows: [boxConflict] };
          }
          return { rowCount: 0, rows: [] };
        },
        release() {},
      };
    },
  };
}

test('createReservation WEB rechaza con 409 PATIENT_OVERLAP sin exponer médico ni horario ajeno', async () => {
  const database = reservationFakePool({
    patientConflict: {
      id: 90,
      medico_nombre: 'Dr. Alejandro Soto Rojas',
      hora_inicio: '09:00',
      hora_fin: '09:30',
    },
  });

  await assert.rejects(
    () => createReservation({ database, values: baseReservationValues() }),
    (error) => {
      assert.ok(error instanceof HttpError);
      assert.equal(error.status, 409);
      assert.equal(error.code, 'PATIENT_OVERLAP');
      assert.equal(error.message.includes('Dr. Alejandro Soto Rojas'), false);
      assert.equal(error.message.includes('09:00'), false);
      return true;
    },
  );
  assert.equal(
    database.queries.some(({ sql }) => sql.startsWith('UPDATE agendas')),
    false,
  );
  assert.equal(database.queries.at(-1).sql, 'ROLLBACK');
});

test('createReservation PRESENCIAL rechaza con 409 PATIENT_OVERLAP incluyendo detalle para secretaría', async () => {
  const database = reservationFakePool({
    patientConflict: {
      id: 90,
      medico_nombre: 'Dr. Alejandro Soto Rojas',
      hora_inicio: '09:00',
      hora_fin: '09:30',
    },
  });

  await assert.rejects(
    () =>
      createReservation({
        database,
        values: baseReservationValues({ origen: 'PRESENCIAL', autorizacionReserva: null }),
        secretary: { id: 1, usuario: 'secretaria.prueba' },
      }),
    (error) => {
      assert.ok(error instanceof HttpError);
      assert.equal(error.status, 409);
      assert.equal(error.code, 'PATIENT_OVERLAP');
      assert.match(error.message, /09:00 a 09:30 con Dr\. Alejandro Soto Rojas/);
      return true;
    },
  );
  assert.equal(database.queries.at(-1).sql, 'ROLLBACK');
});

test('createReservation rechaza con 409 BOX_OVERLAP si otro médico ocupa el mismo box a esa hora', async () => {
  const database = reservationFakePool({
    boxConflict: {
      id: 91,
      medico_nombre: 'Dr. Alejandro Soto Rojas',
      box_atencion: 'Box 101',
      hora_inicio: '09:00',
      hora_fin: '09:30',
    },
  });

  await assert.rejects(
    () => createReservation({ database, values: baseReservationValues() }),
    (error) => {
      assert.ok(error instanceof HttpError);
      assert.equal(error.status, 409);
      assert.equal(error.code, 'BOX_OVERLAP');
      assert.match(error.message, /box de atención \(Box 101\)/i);
      return true;
    },
  );
  assert.equal(
    database.queries.some(({ sql }) => sql.startsWith('UPDATE agendas')),
    false,
  );
  assert.equal(database.queries.at(-1).sql, 'ROLLBACK');
});

test('manageReservation al mover usa SERIALIZABLE, excluye la propia cita y rechaza BOX_OVERLAP', async () => {
  const queries = [];
  const database = {
    async connect() {
      return {
        async query(sql, values = []) {
          queries.push({ sql, values });
          if (sql.startsWith('SELECT id, agenda_id, medico_id FROM citas_medicas'))
            return { rowCount: 1, rows: [{ id: 50, agenda_id: 10, medico_id: 1 }] };
          if (sql.startsWith('SELECT medico_id FROM agendas'))
            return { rowCount: 1, rows: [{ medico_id: 3 }] };
          if (sql.startsWith('SELECT id FROM medicos'))
            return { rowCount: 2, rows: [{ id: 1 }, { id: 3 }] };
          if (sql.startsWith('SELECT c.id, c.codigo_reserva')) {
            return {
              rowCount: 1,
              rows: [
                {
                  id: 50,
                  codigo_reserva: 'MED-2026-TEST',
                  agenda_id: 10,
                  medico_id: 1,
                  estado: 'CONFIRMADA',
                  paciente_rut: '12.345.678-5',
                  paciente_nombre: 'Paciente Prueba',
                  paciente_email: 'paciente.prueba@example.cl',
                  paciente_telefono: '+56912345678',
                  fecha: '2026-12-01',
                  hora_inicio: '09:00',
                  hora_fin: '09:30',
                  medico_nombre: 'Dr. Alejandro Soto Rojas',
                  futuro: true,
                },
              ],
            };
          }
          if (sql.startsWith('SELECT a.id, a.medico_id')) {
            return {
              rowCount: 1,
              rows: [
                {
                  id: 20,
                  medico_id: 3,
                  estado: 'DISPONIBLE',
                  fecha: '2026-12-01',
                  hora_inicio: '10:00',
                  hora_fin: '10:30',
                  medico_nombre: 'Dr. Cristóbal Herrera Díaz',
                  box_atencion: 'Box 101',
                  medico_activo: true,
                  futuro: true,
                  bloqueado: false,
                },
              ],
            };
          }
          if (sql.includes('m.box_atencion')) {
            return {
              rowCount: 1,
              rows: [
                {
                  id: 99,
                  medico_nombre: 'Dra. Camila Valdés Muñoz',
                  box_atencion: 'Box 101',
                  hora_inicio: '10:00',
                  hora_fin: '10:30',
                },
              ],
            };
          }
          return { rowCount: 0, rows: [] };
        },
        release() {},
      };
    },
  };

  await assert.rejects(
    () =>
      manageReservation({
        database,
        reservationId: 50,
        action: 'MOVER',
        agendaId: 20,
        motivo: 'Cambio solicitado por paciente',
      }),
    (error) => error instanceof HttpError && error.status === 409 && error.code === 'BOX_OVERLAP',
  );

  assert.equal(queries[0].sql, 'BEGIN ISOLATION LEVEL SERIALIZABLE');
  const patientQuery = queries.find(({ sql }) => sql.includes('REGEXP_REPLACE(c.paciente_rut'));
  const boxQuery = queries.find(({ sql }) => sql.includes('REGEXP_REPLACE(m.box_atencion'));
  assert.equal(patientQuery.values[4], 50);
  assert.equal(boxQuery.values[5], 50);
  assert.equal(
    queries.some(({ sql }) => sql.startsWith('UPDATE agendas')),
    false,
  );
  assert.equal(queries.at(-1).sql, 'ROLLBACK');
});

test('manageReservation traduce 55P03 a 409 CONCURRENT_RESERVATION', async () => {
  const database = {
    async connect() {
      return {
        async query(sql) {
          if (sql.startsWith('SELECT id, agenda_id, medico_id FROM citas_medicas')) {
            const err = new Error('lock timeout');
            err.code = '55P03';
            throw err;
          }
          return { rowCount: 0, rows: [] };
        },
        release() {},
      };
    },
  };

  await assert.rejects(
    () =>
      manageReservation({
        database,
        reservationId: 50,
        action: 'MOVER',
        agendaId: 20,
        motivo: 'Cambio concurrente',
      }),
    (error) =>
      error instanceof HttpError && error.status === 409 && error.code === 'CONCURRENT_RESERVATION',
  );
});

test('PUT /api/medicos/:id usa SERIALIZABLE y rechaza con 409 BOX_CONFLICT ante choque futuro', async (t) => {
  const executedSql = [];
  const database = {
    async query(sql) {
      executedSql.push(sql);
      if (sql.includes('JOIN secretarias')) {
        return { rowCount: 1, rows: [{ id: 1, usuario: 'secretaria.prueba' }] };
      }
      if (sql.includes('FROM medicos WHERE id = $1 FOR UPDATE')) {
        return {
          rowCount: 1,
          rows: [
            {
              id: 3,
              rut: '19.000.003-6',
              nombre: 'Dr. Cristóbal Herrera Díaz',
              email: 'cherrera@medisalud.cl',
              box_atencion: 'Box 103',
              especialidad_id: 1,
              activo: true,
              foto_actualizada_en: null,
            },
          ],
        };
      }
      if (sql.includes('SELECT id FROM especialidades')) {
        return { rowCount: 1, rows: [{ id: 1 }] };
      }
      if (sql.includes('FROM citas_medicas c1')) {
        return {
          rowCount: 1,
          rows: [
            {
              cita_id: 88,
              fecha: '2026-12-01',
              hora_inicio: '09:00',
              hora_fin: '09:30',
              otro_medico_nombre: 'Dr. Alejandro Soto Rojas',
            },
          ],
        };
      }
      return { rowCount: 0, rows: [] };
    },
  };

  const server = createApp({ database }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/medicos/3`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${'A'.repeat(43)}`,
    },
    body: JSON.stringify({
      rut: '19.000.003-6',
      nombre: 'Dr. Cristóbal Herrera Díaz',
      email: 'cherrera@medisalud.cl',
      especialidad_id: 1,
      box_atencion: 'Box 101',
    }),
  });

  assert.equal(response.status, 409);
  assert.ok(executedSql.includes('BEGIN ISOLATION LEVEL SERIALIZABLE'));
  const data = await response.json();
  assert.ok(data.fields?.box_atencion);
  assert.match(JSON.stringify(data), /BOX_CONFLICT/);
});

test('PUT /api/medicos/:id traduce 55P03 a 409 DOCTOR_BUSY', async (t) => {
  const database = {
    async query(sql) {
      if (sql.includes('JOIN secretarias')) {
        return { rowCount: 1, rows: [{ id: 1, usuario: 'secretaria.prueba' }] };
      }
      if (sql.includes('FROM medicos WHERE id = $1 FOR UPDATE')) {
        const err = new Error('lock timeout');
        err.code = '55P03';
        throw err;
      }
      return { rowCount: 0, rows: [] };
    },
  };

  const server = createApp({ database }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/medicos/3`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${'A'.repeat(43)}`,
    },
    body: JSON.stringify({
      rut: '19.000.003-6',
      nombre: 'Dr. Cristóbal Herrera Díaz',
      email: 'cherrera@medisalud.cl',
      especialidad_id: 1,
      box_atencion: 'Box 101',
    }),
  });

  assert.equal(response.status, 409);
  const data = await response.json();
  assert.equal(data.code, 'DOCTOR_BUSY');
});

test('assertNoDoctorBoxChangeConflict no consulta si el box normalizado no cambia', async () => {
  let called = false;
  const client = {
    async query() {
      called = true;
      return { rowCount: 0, rows: [] };
    },
  };

  await assertNoDoctorBoxChangeConflict(client, {
    medicoId: 1,
    previousBoxAtencion: 'Box 101',
    newBoxAtencion: '  box   101 ',
  });

  assert.equal(called, false);
});
