/**
 * Suite de aceptación MED-31: validación transaccional de cruces horarios por
 * RUT de paciente y box de atención en reservas, reprogramación, cambio de box,
 * disponibilidad pública y concurrencia real en PostgreSQL.
 */
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { requireDisposableTestEnvironment } = require('./disposable-env');
const { ensureTestSecretary } = require('./secretary-fixture');
const { authorizeWebBookingEmail, clearMailpit } = require('./mailpit-fixture');

const { apiUrl } = requireDisposableTestEnvironment();
const db = new Pool({ connectionString: process.env.TEST_DATABASE_URL });

async function apiJson(path, { method = 'POST', token = null, headers = {}, body } = {}) {
  const response = await fetch(`${apiUrl}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10_000),
  });
  let data;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  return { status: response.status, headers: response.headers, data };
}

async function createDoctor(token, { rut, nombre, email, boxAtencion, especialidadId = 1 }) {
  const res = await apiJson('/medicos', {
    token,
    body: {
      rut,
      nombre,
      email,
      especialidad_id: especialidadId,
      box_atencion: boxAtencion,
    },
  });
  assert.equal(res.status, 201, JSON.stringify(res));
  return res.data.medico;
}

async function configureSlots(token, medicoId, fecha, horaInicio, horaFin, duracionMin) {
  const res = await apiJson('/agendas/configurar', {
    token,
    body: {
      medico_id: medicoId,
      fecha,
      hora_inicio: horaInicio,
      hora_fin: horaFin,
      duracion_min: duracionMin,
    },
  });
  assert.equal(res.status, 201, JSON.stringify(res));
  const agenda = await apiJson(`/agendas?medico_id=${medicoId}&fecha=${fecha}`, {
    method: 'GET',
    token,
  });
  assert.equal(agenda.status, 200, JSON.stringify(agenda));
  return agenda.data.bloques;
}

function findSlot(slots, horaInicio) {
  const found = slots.find((slot) => slot.hora_inicio === horaInicio);
  assert.ok(found, `No se encontró el bloque ${horaInicio} en ${JSON.stringify(slots)}`);
  return found;
}

async function bookManual(token, agendaId, { rut, nombre, email, telefono = '+56912345678' }) {
  return apiJson('/reservas', {
    token,
    body: {
      agenda_id: agendaId,
      origen: 'PRESENCIAL',
      paciente_rut: rut,
      paciente_nombre: nombre,
      paciente_email: email,
      paciente_telefono: telefono,
    },
  });
}

async function run() {
  console.log('--- Iniciando verificación de aceptación MED-31 ---');
  await clearMailpit();
  await db.query('DELETE FROM limites_verificacion_correo');

  const seenMessages = new Set();
  const credentials = await ensureTestSecretary();
  const login = await apiJson('/auth/secretaria', { body: credentials });
  assert.equal(login.status, 200, JSON.stringify(login));
  const token = login.data.token;

  const dateQuery = await db.query(
    `SELECT TO_CHAR((NOW() AT TIME ZONE 'America/Santiago')::date + 60, 'YYYY-MM-DD') AS fecha1,
            TO_CHAR((NOW() AT TIME ZONE 'America/Santiago')::date + 61, 'YYYY-MM-DD') AS fecha2`,
  );
  const { fecha1, fecha2 } = dateQuery.rows[0];

  const createdDoctorIds = [];
  const createdVinculoRuts = ['19.000.201-2'];

  try {
    const docA = await createDoctor(token, {
      rut: '19.000.101-6',
      nombre: 'Dr. Prueba Box Uno',
      email: 'med31.doca@medisalud.test',
      boxAtencion: 'Box 901',
    });
    createdDoctorIds.push(docA.id);

    const docB = await createDoctor(token, {
      rut: '19.000.102-4',
      nombre: 'Dra. Prueba Box Compartido',
      email: 'med31.docb@medisalud.test',
      boxAtencion: '  box   901 ',
    });
    createdDoctorIds.push(docB.id);

    const docC = await createDoctor(token, {
      rut: '19.000.103-2',
      nombre: 'Dr. Prueba Box Dos',
      email: 'med31.docc@medisalud.test',
      boxAtencion: 'Box 902',
    });
    createdDoctorIds.push(docC.id);

    const docD = await createDoctor(token, {
      rut: '19.000.104-0',
      nombre: 'Dra. Prueba Cambio Box',
      email: 'med31.docd@medisalud.test',
      boxAtencion: 'Box 904',
    });
    createdDoctorIds.push(docD.id);

    // Configurar bloques en fecha1 (duraciones 30 min y 20 min para probar solapamientos parciales)
    const slotsA1 = await configureSlots(token, docA.id, fecha1, '09:00', '11:00', 30);
    const slotsB1 = await configureSlots(token, docB.id, fecha1, '09:00', '11:00', 20);
    const slotsC1 = await configureSlots(token, docC.id, fecha1, '09:00', '11:00', 30);

    // -------------------------------------------------------------------------
    // Caso 1: PATIENT_OVERLAP en WEB (privacidad + conservación de token) y PRESENCIAL
    // -------------------------------------------------------------------------
    const bookingP1 = await bookManual(token, findSlot(slotsA1, '09:00').agenda_id, {
      rut: '19.000.201-2',
      nombre: 'Paciente Uno Prueba',
      email: 'med31.p1@medisalud.test',
    });
    assert.equal(bookingP1.status, 201, JSON.stringify(bookingP1));
    const citaP1Id = bookingP1.data.reserva.id;

    // Un tercero verifica su propio correo con el RUT de P1 e intenta reservar en la misma franja
    const webAuth = await authorizeWebBookingEmail({
      apiUrl,
      rut: '190002012',
      correo: 'med31.sondeo@medisalud.test',
      seenMessageIds: seenMessages,
    });
    const webOverlap = await apiJson('/reservas', {
      body: {
        agenda_id: findSlot(slotsC1, '09:00').agenda_id,
        origen: 'WEB',
        paciente_rut: '190002012',
        paciente_nombre: 'Paciente Uno Prueba',
        paciente_email: 'med31.sondeo@medisalud.test',
        paciente_telefono: '+56912345678',
        autorizacion_reserva: webAuth.autorizacionReserva,
      },
    });
    assert.equal(webOverlap.status, 409, JSON.stringify(webOverlap));
    assert.equal(webOverlap.data.code, 'PATIENT_OVERLAP');
    assert.equal(
      webOverlap.data.mensaje.includes(docA.nombre),
      false,
      'El rechazo WEB no debe exponer el nombre del médico de otra cita.',
    );
    assert.equal(
      webOverlap.data.mensaje.includes('09:00'),
      false,
      'El rechazo WEB no debe exponer el horario exacto de otra cita.',
    );

    // La autorización sigue vigente tras el rollback y el bloque contiguo (09:30-10:00) sí se permite
    const contiguousWeb = await apiJson('/reservas', {
      body: {
        agenda_id: findSlot(slotsC1, '09:30').agenda_id,
        origen: 'WEB',
        paciente_rut: '19.000.201-2',
        paciente_nombre: 'Paciente Uno Prueba',
        paciente_email: 'med31.sondeo@medisalud.test',
        paciente_telefono: '+56912345678',
        autorizacion_reserva: webAuth.autorizacionReserva,
      },
    });
    assert.equal(contiguousWeb.status, 201, JSON.stringify(contiguousWeb));
    const citaP1ContiguaId = contiguousWeb.data.reserva.id;

    // En reserva presencial (secretaría), PATIENT_OVERLAP sí incluye horario y médico
    const manualOverlap = await bookManual(token, findSlot(slotsC1, '09:00').agenda_id, {
      rut: '19000201-2',
      nombre: 'Paciente Uno Prueba',
      email: 'med31.p1@medisalud.test',
    });
    assert.equal(manualOverlap.status, 409, JSON.stringify(manualOverlap));
    assert.equal(manualOverlap.data.code, 'PATIENT_OVERLAP');
    assert.match(manualOverlap.data.mensaje, /09:00 a 09:30/);
    assert.ok(manualOverlap.data.mensaje.includes(docA.nombre));

    // -------------------------------------------------------------------------
    // Caso 2: BOX_OVERLAP (parcial y normalizado) y filtro en GET /api/disponibilidad
    // -------------------------------------------------------------------------
    const dispB = await apiJson(`/disponibilidad?medico_id=${docB.id}&fecha=${fecha1}`, {
      method: 'GET',
    });
    assert.equal(dispB.status, 200, JSON.stringify(dispB));
    assert.equal(dispB.data.cumple_umbral_2s, true);
    const availableHoursB = dispB.data.bloques.map((b) => b.hora_inicio);
    assert.equal(
      availableHoursB.includes('09:00'),
      false,
      'Disponibilidad debe ocultar 09:00-09:20 por box ocupado (09:00-09:30).',
    );
    assert.equal(
      availableHoursB.includes('09:20'),
      false,
      'Disponibilidad debe ocultar 09:20-09:40 por solapamiento parcial con 09:00-09:30.',
    );
    assert.equal(
      availableHoursB.includes('09:40'),
      true,
      'Disponibilidad debe mantener 09:40-10:00 (box libre en ese horario).',
    );

    // Intento directo de reservar bloque parcialmente superpuesto en el mismo box (normalizado)
    const boxPartialOverlap = await bookManual(token, findSlot(slotsB1, '09:20').agenda_id, {
      rut: '19.000.202-0',
      nombre: 'Paciente Dos Prueba',
      email: 'med31.p2@medisalud.test',
    });
    assert.equal(boxPartialOverlap.status, 409, JSON.stringify(boxPartialOverlap));
    assert.equal(boxPartialOverlap.data.code, 'BOX_OVERLAP');

    // En horario sin cruce, el mismo box compartido sí permite reservar
    const sharedBoxFree = await bookManual(token, findSlot(slotsB1, '09:40').agenda_id, {
      rut: '19.000.202-0',
      nombre: 'Paciente Dos Prueba',
      email: 'med31.p2@medisalud.test',
    });
    assert.equal(sharedBoxFree.status, 201, JSON.stringify(sharedBoxFree));
    const citaP2Id = sharedBoxFree.data.reserva.id;

    // -------------------------------------------------------------------------
    // Caso 3: MOVER con exclusión de cita propia y rechazo de cruces RUT / Box
    // -------------------------------------------------------------------------
    // Mover cita de P1 (docA 09:00-09:30) a docC 09:00-09:30 (misma franja, propia cita excluida)
    const moveSameTime = await apiJson(`/reservas/${citaP1Id}/gestionar`, {
      token,
      body: {
        accion: 'MOVER',
        agenda_id: findSlot(slotsC1, '09:00').agenda_id,
        motivo: 'Cambio de profesional en el mismo horario',
      },
    });
    assert.equal(moveSameTime.status, 200, JSON.stringify(moveSameTime));

    // Reservar docA 10:00-10:30 para P3 y probar MOVER de P2 a docB 10:00-10:20 (BOX_OVERLAP)
    const bookingP3 = await bookManual(token, findSlot(slotsA1, '10:00').agenda_id, {
      rut: '19.000.203-9',
      nombre: 'Paciente Tres Prueba',
      email: 'med31.p3@medisalud.test',
    });
    assert.equal(bookingP3.status, 201, JSON.stringify(bookingP3));

    const moveBoxConflict = await apiJson(`/reservas/${citaP2Id}/gestionar`, {
      token,
      body: {
        accion: 'MOVER',
        agenda_id: findSlot(slotsB1, '10:00').agenda_id,
        motivo: 'Intento de mover a box ocupado',
      },
    });
    assert.equal(moveBoxConflict.status, 409, JSON.stringify(moveBoxConflict));
    assert.equal(moveBoxConflict.data.code, 'BOX_OVERLAP');

    // Mover la cita contigua de P1 (09:30) a docA 09:00 choca con la otra cita de P1 en docC 09:00
    const movePatientConflict = await apiJson(`/reservas/${citaP1ContiguaId}/gestionar`, {
      token,
      body: {
        accion: 'MOVER',
        agenda_id: findSlot(slotsA1, '09:00').agenda_id,
        motivo: 'Intento de cruce de paciente',
      },
    });
    assert.equal(movePatientConflict.status, 409, JSON.stringify(movePatientConflict));
    assert.equal(movePatientConflict.data.code, 'PATIENT_OVERLAP');

    // -------------------------------------------------------------------------
    // Caso 4: PUT /api/medicos/:id (BOX_CONFLICT vs mismo box normalizado vs box libre)
    // -------------------------------------------------------------------------
    // docC (09:30-10:00) se superpone con docB (09:40-10:00) en Box 901
    const boxChangeConflict = await apiJson(`/medicos/${docC.id}`, {
      method: 'PUT',
      token,
      body: {
        rut: docC.rut,
        nombre: docC.nombre,
        email: docC.email,
        especialidad_id: 1,
        box_atencion: 'Box 901',
      },
    });
    assert.equal(boxChangeConflict.status, 409, JSON.stringify(boxChangeConflict));
    assert.equal(boxChangeConflict.data.code, 'BOX_CONFLICT');
    assert.ok(boxChangeConflict.data.fields?.box_atencion);

    // Cambio solo de espacios/mayúsculas en el mismo box no genera conflicto
    const sameBoxUpdate = await apiJson(`/medicos/${docC.id}`, {
      method: 'PUT',
      token,
      body: {
        rut: docC.rut,
        nombre: docC.nombre,
        email: docC.email,
        especialidad_id: 1,
        box_atencion: '  box   902 ',
      },
    });
    assert.equal(sameBoxUpdate.status, 200, JSON.stringify(sameBoxUpdate));

    // Cambio a un box sin choques futuros sí se permite
    const freeBoxUpdate = await apiJson(`/medicos/${docC.id}`, {
      method: 'PUT',
      token,
      body: {
        rut: docC.rut,
        nombre: docC.nombre,
        email: docC.email,
        especialidad_id: 1,
        box_atencion: 'Box 903',
      },
    });
    assert.equal(freeBoxUpdate.status, 200, JSON.stringify(freeBoxUpdate));

    // -------------------------------------------------------------------------
    // Caso 5: Concurrencia real en PostgreSQL (SERIALIZABLE)
    // -------------------------------------------------------------------------
    const slotsA2 = await configureSlots(token, docA.id, fecha2, '09:00', '12:00', 30);
    const slotsB2 = await configureSlots(token, docB.id, fecha2, '09:00', '12:00', 30);
    const slotsC2 = await configureSlots(token, docC.id, fecha2, '09:00', '12:00', 30);
    const slotsD2 = await configureSlots(token, docD.id, fecha2, '09:00', '12:00', 30);

    // 5a: Dos reservas simultáneas en el mismo box (docA 09:00 vs docB 09:00)
    const raceBox = await Promise.all([
      bookManual(token, findSlot(slotsA2, '09:00').agenda_id, {
        rut: '19.000.204-7',
        nombre: 'Paciente Cuatro Prueba',
        email: 'med31.p4@medisalud.test',
      }),
      bookManual(token, findSlot(slotsB2, '09:00').agenda_id, {
        rut: '19.000.205-5',
        nombre: 'Paciente Cinco Prueba',
        email: 'med31.p5@medisalud.test',
      }),
    ]);
    assert.equal(
      raceBox.filter((r) => r.status === 201).length,
      1,
      `Carrera mismo box debe confirmar exactamente 1: ${JSON.stringify(raceBox)}`,
    );
    assert.equal(
      raceBox.filter(
        (r) => r.status === 409 && ['BOX_OVERLAP', 'CONCURRENT_RESERVATION'].includes(r.data?.code),
      ).length,
      1,
      `Carrera mismo box debe rechazar la otra con 409: ${JSON.stringify(raceBox)}`,
    );

    // 5b: Dos reservas simultáneas para el mismo RUT en boxes distintos (docA 10:00 vs docC 10:00)
    const racePatient = await Promise.all([
      bookManual(token, findSlot(slotsA2, '10:00').agenda_id, {
        rut: '19.000.206-3',
        nombre: 'Paciente Seis Prueba',
        email: 'med31.p6@medisalud.test',
      }),
      bookManual(token, findSlot(slotsC2, '10:00').agenda_id, {
        rut: '190002063',
        nombre: 'Paciente Seis Prueba',
        email: 'med31.p6@medisalud.test',
      }),
    ]);
    assert.equal(
      racePatient.filter((r) => r.status === 201).length,
      1,
      `Carrera mismo RUT debe confirmar exactamente 1: ${JSON.stringify(racePatient)}`,
    );
    assert.equal(
      racePatient.filter(
        (r) =>
          r.status === 409 && ['PATIENT_OVERLAP', 'CONCURRENT_RESERVATION'].includes(r.data?.code),
      ).length,
      1,
      `Carrera mismo RUT debe rechazar la otra con 409: ${JSON.stringify(racePatient)}`,
    );

    // 5c: MOVER concurrente con POST /api/reservas sobre el mismo box (10:30)
    const preMoveBooking = await bookManual(token, findSlot(slotsC2, '11:00').agenda_id, {
      rut: '19.000.207-1',
      nombre: 'Paciente Siete Prueba',
      email: 'med31.p7@medisalud.test',
    });
    assert.equal(preMoveBooking.status, 201, JSON.stringify(preMoveBooking));

    const raceMoveVsBook = await Promise.all([
      apiJson(`/reservas/${preMoveBooking.data.reserva.id}/gestionar`, {
        token,
        body: {
          accion: 'MOVER',
          agenda_id: findSlot(slotsA2, '10:30').agenda_id,
          motivo: 'Reprogramación concurrente',
        },
      }),
      bookManual(token, findSlot(slotsB2, '10:30').agenda_id, {
        rut: '19.000.208-K',
        nombre: 'Paciente Ocho Prueba',
        email: 'med31.p8@medisalud.test',
      }),
    ]);
    assert.equal(
      raceMoveVsBook.filter((r) => r.status === 200 || r.status === 201).length,
      1,
      `Carrera MOVER vs reserva mismo box debe aceptar solo 1: ${JSON.stringify(raceMoveVsBook)}`,
    );
    assert.equal(
      raceMoveVsBook.filter(
        (r) => r.status === 409 && ['BOX_OVERLAP', 'CONCURRENT_RESERVATION'].includes(r.data?.code),
      ).length,
      1,
      `Carrera MOVER vs reserva mismo box debe rechazar 1 con 409: ${JSON.stringify(raceMoveVsBook)}`,
    );

    // 5d: PUT /api/medicos/:id (cambio de box) concurrente con POST /api/reservas en box destino
    const preBoxMoveCita = await bookManual(token, findSlot(slotsD2, '11:30').agenda_id, {
      rut: '19.000.209-8',
      nombre: 'Paciente Nueve Prueba',
      email: 'med31.p9@medisalud.test',
    });
    assert.equal(preBoxMoveCita.status, 201, JSON.stringify(preBoxMoveCita));

    const raceDoctorBoxVsBook = await Promise.all([
      apiJson(`/medicos/${docD.id}`, {
        method: 'PUT',
        token,
        body: {
          rut: docD.rut,
          nombre: docD.nombre,
          email: docD.email,
          especialidad_id: 1,
          box_atencion: 'Box 901',
        },
      }),
      bookManual(token, findSlot(slotsA2, '11:30').agenda_id, {
        rut: '19.000.210-1',
        nombre: 'Paciente Diez Prueba',
        email: 'med31.p10@medisalud.test',
      }),
    ]);
    assert.equal(
      raceDoctorBoxVsBook.filter((r) => r.status === 200 || r.status === 201).length,
      1,
      `Carrera cambio de box vs reserva debe aceptar solo 1: ${JSON.stringify(raceDoctorBoxVsBook)}`,
    );
    assert.equal(
      raceDoctorBoxVsBook.filter(
        (r) =>
          r.status === 409 &&
          ['BOX_CONFLICT', 'BOX_OVERLAP', 'DOCTOR_BUSY', 'CONCURRENT_RESERVATION'].includes(
            r.data?.code,
          ),
      ).length,
      1,
      `Carrera cambio de box vs reserva debe rechazar 1 con 409: ${JSON.stringify(raceDoctorBoxVsBook)}`,
    );

    // Invariantes finales en PostgreSQL: 0 cruces de RUT y 0 cruces de box en las fechas de prueba
    const patientOverlapsInDb = await db.query(
      `SELECT c1.id, c2.id
       FROM citas_medicas c1
       JOIN agendas a1 ON a1.id = c1.agenda_id
       JOIN citas_medicas c2 ON c2.id > c1.id AND c2.estado = 'CONFIRMADA'
       JOIN agendas a2 ON a2.id = c2.agenda_id
       WHERE c1.estado = 'CONFIRMADA'
         AND a1.fecha IN ($1::date, $2::date)
         AND a2.fecha = a1.fecha
         AND UPPER(REGEXP_REPLACE(c1.paciente_rut, '[^0-9kK]', '', 'g')) =
             UPPER(REGEXP_REPLACE(c2.paciente_rut, '[^0-9kK]', '', 'g'))
         AND a1.hora_inicio < a2.hora_fin
         AND a1.hora_fin > a2.hora_inicio`,
      [fecha1, fecha2],
    );
    assert.equal(patientOverlapsInDb.rowCount, 0, 'No deben existir cruces de RUT confirmados.');

    const boxOverlapsInDb = await db.query(
      `SELECT c1.id, c2.id
       FROM citas_medicas c1
       JOIN agendas a1 ON a1.id = c1.agenda_id
       JOIN medicos m1 ON m1.id = c1.medico_id
       JOIN citas_medicas c2 ON c2.id > c1.id AND c2.estado = 'CONFIRMADA'
       JOIN agendas a2 ON a2.id = c2.agenda_id
       JOIN medicos m2 ON m2.id = c2.medico_id
       WHERE c1.estado = 'CONFIRMADA'
         AND a1.fecha IN ($1::date, $2::date)
         AND a2.fecha = a1.fecha
         AND LOWER(BTRIM(REGEXP_REPLACE(m1.box_atencion, '\\s+', ' ', 'g'))) =
             LOWER(BTRIM(REGEXP_REPLACE(m2.box_atencion, '\\s+', ' ', 'g')))
         AND a1.hora_inicio < a2.hora_fin
         AND a1.hora_fin > a2.hora_inicio`,
      [fecha1, fecha2],
    );
    assert.equal(boxOverlapsInDb.rowCount, 0, 'No deben existir cruces de box confirmados.');

    console.log(
      'Aceptación MED-31 OK: cruces de RUT/box, privacidad WEB, disponibilidad, cambio de box y concurrencia SERIALIZABLE verificados.',
    );
  } finally {
    if (createdDoctorIds.length) {
      await db.query('DELETE FROM citas_medicas WHERE medico_id = ANY($1::int[])', [
        createdDoctorIds,
      ]);
      await db.query('DELETE FROM agendas WHERE medico_id = ANY($1::int[])', [createdDoctorIds]);
      await db.query('DELETE FROM medicos WHERE id = ANY($1::int[])', [createdDoctorIds]);
    }
    if (createdVinculoRuts.length) {
      await db.query(
        'DELETE FROM solicitudes_verificacion_correo WHERE paciente_rut = ANY($1::varchar[])',
        [createdVinculoRuts],
      );
      await db.query(
        'DELETE FROM vinculos_consulta_paciente WHERE paciente_rut = ANY($1::varchar[])',
        [createdVinculoRuts],
      );
    }
    await db.end();
  }
}

run().catch((error) => {
  console.error('Falló la verificación de aceptación MED-31:', error);
  process.exitCode = 1;
});
