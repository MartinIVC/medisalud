const { HttpError } = require('../middleware/errors');

function normalizeBoxName(value) {
  return String(value || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

async function assertNoPatientOverlap(
  client,
  { pacienteRut, fecha, horaInicio, horaFin, excludeCitaId = null, includeConflictDetails = true },
) {
  const conflict = await client.query(
    `SELECT c.id,
            m.nombre AS medico_nombre,
            TO_CHAR(a.hora_inicio, 'HH24:MI') AS hora_inicio,
            TO_CHAR(a.hora_fin, 'HH24:MI') AS hora_fin
     FROM citas_medicas c
     INNER JOIN agendas a ON a.id = c.agenda_id
     INNER JOIN medicos m ON m.id = c.medico_id
     WHERE c.estado = 'CONFIRMADA'
       AND ($5::int IS NULL OR c.id <> $5)
       AND UPPER(REGEXP_REPLACE(c.paciente_rut, '[^0-9kK]', '', 'g')) =
           UPPER(REGEXP_REPLACE($1, '[^0-9kK]', '', 'g'))
       AND a.fecha = $2::date
       AND a.hora_inicio < $4::time
       AND a.hora_fin > $3::time
     ORDER BY a.hora_inicio, c.id
     LIMIT 1`,
    [pacienteRut, fecha, horaInicio, horaFin, excludeCitaId],
  );

  if (conflict.rowCount) {
    if (!includeConflictDetails) {
      throw new HttpError(
        409,
        'PATIENT_OVERLAP',
        'Ya existe una cita confirmada para este RUT en ese horario. Selecciona otro bloque.',
      );
    }
    const row = conflict.rows[0];
    const detail =
      row.hora_inicio && row.hora_fin && row.medico_nombre
        ? ` (${row.hora_inicio} a ${row.hora_fin} con ${row.medico_nombre})`
        : '';
    throw new HttpError(
      409,
      'PATIENT_OVERLAP',
      `El paciente ya tiene otra cita confirmada en ese horario${detail}.`,
    );
  }
}

async function assertNoBoxOverlap(
  client,
  { boxAtencion, medicoId, fecha, horaInicio, horaFin, excludeCitaId = null },
) {
  if (!normalizeBoxName(boxAtencion)) return;

  const conflict = await client.query(
    `SELECT c.id,
            m.nombre AS medico_nombre,
            m.box_atencion,
            TO_CHAR(a.hora_inicio, 'HH24:MI') AS hora_inicio,
            TO_CHAR(a.hora_fin, 'HH24:MI') AS hora_fin
     FROM citas_medicas c
     INNER JOIN agendas a ON a.id = c.agenda_id
     INNER JOIN medicos m ON m.id = c.medico_id
     WHERE c.estado = 'CONFIRMADA'
       AND c.medico_id <> $1
       AND ($6::int IS NULL OR c.id <> $6)
       AND LOWER(BTRIM(REGEXP_REPLACE(m.box_atencion, '\\s+', ' ', 'g'))) =
           LOWER(BTRIM(REGEXP_REPLACE($2, '\\s+', ' ', 'g')))
       AND a.fecha = $3::date
       AND a.hora_inicio < $5::time
       AND a.hora_fin > $4::time
     ORDER BY a.hora_inicio, c.id
     LIMIT 1`,
    [medicoId, boxAtencion, fecha, horaInicio, horaFin, excludeCitaId],
  );

  if (conflict.rowCount) {
    const row = conflict.rows[0];
    const detail =
      row.hora_inicio && row.hora_fin && row.medico_nombre
        ? ` (${row.hora_inicio} a ${row.hora_fin} con ${row.medico_nombre})`
        : '';
    throw new HttpError(
      409,
      'BOX_OVERLAP',
      `El box de atención (${boxAtencion}) ya está ocupado por otra atención en ese horario${detail}.`,
    );
  }
}

async function assertNoDoctorBoxChangeConflict(
  client,
  { medicoId, previousBoxAtencion, newBoxAtencion },
) {
  if (normalizeBoxName(previousBoxAtencion) === normalizeBoxName(newBoxAtencion)) {
    return;
  }

  const conflict = await client.query(
    `SELECT c1.id AS cita_id,
            TO_CHAR(a1.fecha, 'YYYY-MM-DD') AS fecha,
            TO_CHAR(a1.hora_inicio, 'HH24:MI') AS hora_inicio,
            TO_CHAR(a1.hora_fin, 'HH24:MI') AS hora_fin,
            m2.nombre AS otro_medico_nombre
     FROM citas_medicas c1
     INNER JOIN agendas a1 ON a1.id = c1.agenda_id
     INNER JOIN citas_medicas c2
       ON c2.estado = 'CONFIRMADA'
      AND c2.medico_id <> c1.medico_id
     INNER JOIN agendas a2 ON a2.id = c2.agenda_id
     INNER JOIN medicos m2 ON m2.id = c2.medico_id
     WHERE c1.medico_id = $1
       AND c1.estado = 'CONFIRMADA'
       AND ((a1.fecha + a1.hora_inicio) AT TIME ZONE 'America/Santiago') > NOW()
       AND LOWER(BTRIM(REGEXP_REPLACE(m2.box_atencion, '\\s+', ' ', 'g'))) =
           LOWER(BTRIM(REGEXP_REPLACE($2, '\\s+', ' ', 'g')))
       AND a2.fecha = a1.fecha
       AND a2.hora_inicio < a1.hora_fin
       AND a2.hora_fin > a1.hora_inicio
     ORDER BY a1.fecha, a1.hora_inicio, c1.id
     LIMIT 1`,
    [medicoId, newBoxAtencion],
  );

  if (conflict.rowCount) {
    const row = conflict.rows[0];
    const detail =
      row.fecha && row.hora_inicio && row.hora_fin && row.otro_medico_nombre
        ? ` (${row.fecha} de ${row.hora_inicio} a ${row.hora_fin} con ${row.otro_medico_nombre})`
        : '';
    throw new HttpError(
      409,
      'BOX_CONFLICT',
      `No se puede asignar ${newBoxAtencion} porque coincide con citas futuras ya confirmadas${detail}.`,
      {
        box_atencion: `Este box ya tiene citas confirmadas en horarios que coinciden con este profesional${detail}.`,
      },
    );
  }
}

module.exports = {
  normalizeBoxName,
  assertNoPatientOverlap,
  assertNoBoxOverlap,
  assertNoDoctorBoxChangeConflict,
};
