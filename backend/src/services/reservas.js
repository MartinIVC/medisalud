const crypto = require('node:crypto');
const { pool: defaultPool } = require('../db');
const { withTransaction } = require('../db/transaction');
const { HttpError } = require('../middleware/errors');
const { enqueueConfirmationEmail } = require('../notifications/queue');
const { recordAuditEvent } = require('./auditoria');
const { normalizeEmail } = require('../utils/email');
const { hashSecretToken } = require('./verificacion-correo');
const { assertNoPatientOverlap, assertNoBoxOverlap } = require('./conflictos-cita');

const SERIALIZATION_MAX_ATTEMPTS = 5;
const RESERVATION_LOCK_TIMEOUT = '1500ms';

function reservationFingerprint(values) {
  const canonical = JSON.stringify([
    values.agendaId,
    values.rut,
    values.nombre,
    normalizeEmail(values.email),
    values.telefono,
    values.origen,
    values.origen === 'WEB' ? hashSecretToken(values.autorizacionReserva || '') : null,
  ]);
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

async function withSerializableRetry(database, operation) {
  for (let attempt = 1; attempt <= SERIALIZATION_MAX_ATTEMPTS; attempt += 1) {
    try {
      return await withTransaction(
        database,
        async (client) => {
          await client.query(`SET LOCAL lock_timeout = '${RESERVATION_LOCK_TIMEOUT}'`);
          return operation(client);
        },
        { isolation: 'SERIALIZABLE' },
      );
    } catch (error) {
      if (error.code !== '40001' || attempt === SERIALIZATION_MAX_ATTEMPTS) throw error;
      const delayMs = Math.min(10 * 2 ** (attempt - 1), 80) + Math.floor(Math.random() * 10);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

async function readIdempotentResponse(database, requestKey, fingerprint) {
  const existing = await database.query(
    'SELECT solicitud_payload_hash, solicitud_respuesta FROM citas_medicas WHERE solicitud_id=$1',
    [requestKey],
  );
  if (!existing.rowCount) return null;
  const row = existing.rows[0];
  if (row.solicitud_payload_hash !== fingerprint || !row.solicitud_respuesta) {
    throw new HttpError(
      409,
      'IDEMPOTENCY_CONFLICT',
      'La clave de reintento ya se usó con otra solicitud o no puede recuperarse.',
    );
  }
  const response =
    typeof row.solicitud_respuesta === 'string'
      ? JSON.parse(row.solicitud_respuesta)
      : row.solicitud_respuesta;
  return { repeated: true, response };
}

async function createReservation({
  database = defaultPool,
  values,
  secretary,
  publicWebUrl = process.env.PUBLIC_WEB_URL || 'http://localhost:5173',
  enqueueConfirmation = enqueueConfirmationEmail,
  randomBytes = crypto.randomBytes,
}) {
  const normalizedEmail = normalizeEmail(values.email);
  const isWeb = values.origen === 'WEB';
  if (isWeb && !values.autorizacionReserva) {
    throw new HttpError(
      403,
      'EMAIL_VERIFICATION_REQUIRED',
      'Debes verificar tu correo electrónico con el código de 6 dígitos antes de confirmar la reserva.',
    );
  }
  const authTokenHash = isWeb ? hashSecretToken(values.autorizacionReserva) : null;
  const normalizedValues = { ...values, email: normalizedEmail };
  const fingerprint = normalizedValues.requestKey ? reservationFingerprint(normalizedValues) : null;
  try {
    const operation = async (client) => {
      const target = await client.query('SELECT medico_id FROM agendas WHERE id=$1', [
        normalizedValues.agendaId,
      ]);
      if (!target.rowCount)
        throw new HttpError(404, 'SLOT_NOT_FOUND', 'El bloque horario seleccionado no existe.');

      // Reservas, bloqueos y configuración bloquean primero al médico y después sus bloques.
      const doctor = await client.query('SELECT id, activo FROM medicos WHERE id=$1 FOR UPDATE', [
        target.rows[0].medico_id,
      ]);
      if (!doctor.rowCount)
        throw new HttpError(404, 'DOCTOR_NOT_FOUND', 'El profesional seleccionado ya no existe.');

      const slotResult = await client.query(
        `SELECT a.id, a.medico_id, a.estado,
                TO_CHAR(a.fecha, 'YYYY-MM-DD') AS fecha,
                TO_CHAR(a.hora_inicio, 'HH24:MI') AS hora_inicio,
                TO_CHAR(a.hora_fin, 'HH24:MI') AS hora_fin,
                m.nombre AS medico_nombre, m.box_atencion,
                e.nombre AS especialidad_nombre,
                m.activo,
                ((a.fecha + a.hora_inicio) AT TIME ZONE 'America/Santiago') > NOW() AS futuro,
                EXISTS (
                  SELECT 1 FROM bloqueos_agenda ba
                  WHERE ba.fecha=a.fecha AND (ba.medico_id IS NULL OR ba.medico_id=a.medico_id)
                ) AS bloqueado
         FROM agendas a
         INNER JOIN medicos m ON m.id=a.medico_id
         INNER JOIN especialidades e ON e.id=m.especialidad_id
         WHERE a.id=$1
         FOR UPDATE OF a`,
        [normalizedValues.agendaId],
      );
      if (!slotResult.rowCount)
        throw new HttpError(
          404,
          'SLOT_NOT_FOUND',
          'El bloque horario seleccionado no existe en la agenda médica.',
        );
      const slot = slotResult.rows[0];

      if (normalizedValues.requestKey) {
        const previous = await client.query(
          `SELECT solicitud_payload_hash, solicitud_respuesta
           FROM citas_medicas WHERE solicitud_id=$1`,
          [normalizedValues.requestKey],
        );
        if (previous.rowCount) {
          const existing = previous.rows[0];
          if (existing.solicitud_payload_hash !== fingerprint || !existing.solicitud_respuesta) {
            throw new HttpError(
              409,
              'IDEMPOTENCY_CONFLICT',
              'La clave de reintento ya se usó con otra solicitud o no puede recuperarse.',
            );
          }
          const response =
            typeof existing.solicitud_respuesta === 'string'
              ? JSON.parse(existing.solicitud_respuesta)
              : existing.solicitud_respuesta;
          return { repeated: true, response };
        }
      }

      if (isWeb) {
        const authResult = await client.query(
          `SELECT token_hash, paciente_rut, correo_normalizado, expira_en, consumida_en
           FROM autorizaciones_reserva_correo
           WHERE token_hash = $1
           FOR UPDATE`,
          [authTokenHash],
        );
        const authRow = authResult.rows[0];
        if (
          !authRow ||
          authRow.consumida_en ||
          new Date(authRow.expira_en).getTime() <= Date.now() ||
          authRow.paciente_rut !== normalizedValues.rut ||
          authRow.correo_normalizado !== normalizedEmail
        ) {
          throw new HttpError(
            403,
            'EMAIL_VERIFICATION_REQUIRED',
            'La verificación de correo venció, ya fue utilizada o no corresponde al RUT y correo ingresados. Solicita un nuevo código.',
          );
        }
      }

      if (!slot.activo || !slot.futuro || slot.bloqueado) {
        throw new HttpError(
          409,
          'SLOT_NOT_BOOKABLE',
          'El profesional o el horario ya no está disponible.',
        );
      }

      const conflicting = await client.query(
        `SELECT id FROM agendas
         WHERE medico_id=$1 AND fecha=$2::date AND id<>$3
           AND estado='RESERVADO' AND hora_inicio < $5::time AND hora_fin > $4::time
         LIMIT 1`,
        [slot.medico_id, slot.fecha, slot.id, slot.hora_inicio, slot.hora_fin],
      );
      if (conflicting.rowCount)
        throw new HttpError(
          409,
          'SLOT_OVERLAP',
          'El horario se superpone con otra cita reservada.',
        );

      if (slot.estado !== 'DISPONIBLE') {
        throw new HttpError(
          409,
          'SLOT_TAKEN',
          `El bloque de ${slot.hora_inicio} a ${slot.hora_fin} ya no está disponible.`,
        );
      }
      await assertNoPatientOverlap(client, {
        pacienteRut: normalizedValues.rut,
        fecha: slot.fecha,
        horaInicio: slot.hora_inicio,
        horaFin: slot.hora_fin,
      });

      await assertNoBoxOverlap(client, {
        boxAtencion: slot.box_atencion,
        medicoId: slot.medico_id,
        fecha: slot.fecha,
        horaInicio: slot.hora_inicio,
        horaFin: slot.hora_fin,
      });

      const reserved = await client.query(
        `UPDATE agendas SET estado='RESERVADO', updated_at=CURRENT_TIMESTAMP
         WHERE id=$1 AND estado='DISPONIBLE' RETURNING id`,
        [slot.id],
      );
      if (!reserved.rowCount)
        throw new HttpError(409, 'SLOT_TAKEN', 'El horario fue reservado por otra persona.');

      let vinculoConsultaId = null;
      if (isWeb) {
        const linkResult = await client.query(
          `INSERT INTO vinculos_consulta_paciente (paciente_rut, correo_normalizado, verificado_en)
           VALUES ($1, $2, NOW())
           ON CONFLICT (paciente_rut, correo_normalizado)
           DO UPDATE SET verificado_en = NOW(), actualizado_en = NOW()
           RETURNING id`,
          [normalizedValues.rut, normalizedEmail],
        );
        vinculoConsultaId = Number(linkResult.rows[0].id);
      }

      const codigoReserva = `MED-${new Date().getFullYear()}-${randomBytes(6).toString('hex').toUpperCase()}`;
      const responseToken = randomBytes(32).toString('base64url');
      const responseTokenHash = crypto.createHash('sha256').update(responseToken).digest('hex');
      const responseUrl = `${publicWebUrl.replace(/\/$/, '')}/?cita_token=${responseToken}`;
      const insertCita = await client.query(
        `INSERT INTO citas_medicas (
           codigo_reserva, agenda_id, medico_id, paciente_rut, paciente_nombre,
           paciente_email, paciente_telefono, vinculo_consulta_id, estado, correo_enviado, origen,
           solicitud_id, solicitud_payload_hash, token_respuesta_hash, token_respuesta_expira, reminder_programado
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'CONFIRMADA', FALSE, $9, $10, $11, $12,
                   NOW() + INTERVAL '30 days',
                   ((($13::date + $14::time) AT TIME ZONE 'America/Santiago') - INTERVAL '24 hours'))
         RETURNING id, codigo_reserva, created_at`,
        [
          codigoReserva,
          slot.id,
          slot.medico_id,
          normalizedValues.rut,
          normalizedValues.nombre,
          normalizedEmail,
          normalizedValues.telefono,
          vinculoConsultaId,
          normalizedValues.origen,
          normalizedValues.requestKey,
          fingerprint,
          responseTokenHash,
          slot.fecha,
          slot.hora_inicio,
        ],
      );

      const appointment = insertCita.rows[0];
      if (isWeb) {
        const consumed = await client.query(
          `UPDATE autorizaciones_reserva_correo
           SET consumida_en = NOW(), cita_id = $2
           WHERE token_hash = $1 AND consumida_en IS NULL
           RETURNING token_hash`,
          [authTokenHash, appointment.id],
        );
        if (!consumed.rowCount) {
          throw new HttpError(
            403,
            'EMAIL_VERIFICATION_REQUIRED',
            'La verificación de correo ya fue utilizada. Solicita un nuevo código.',
          );
        }
      }

      const emailComprobante = await enqueueConfirmation({
        client,
        codigoReserva,
        pacienteNombre: normalizedValues.nombre,
        pacienteRut: normalizedValues.rut,
        pacienteEmail: normalizedEmail,
        medicoNombre: slot.medico_nombre,
        especialidadNombre: slot.especialidad_nombre,
        boxAtencion: slot.box_atencion,
        fecha: slot.fecha,
        horaInicio: slot.hora_inicio,
        horaFin: slot.hora_fin,
        responseUrl,
      });

      const reminderText = `Medisalud: recuerda tu cita con ${slot.medico_nombre} el ${slot.fecha} a las ${slot.hora_inicio}. Confirma o cancela aquí: ${responseUrl}`;
      for (const [channel, recipient, subject] of [
        ['EMAIL', normalizedEmail, 'Recordatorio de cita — Medisalud'],
        ['WHATSAPP', normalizedValues.telefono, null],
      ]) {
        await client.query(
          `INSERT INTO notificaciones (cita_id, canal, tipo, destinatario, asunto, contenido, programado_en, estado)
           VALUES ($1, $2, 'RECORDATORIO', $3, $4, $5,
             ((($6::date + $7::time) AT TIME ZONE 'America/Santiago') - INTERVAL '24 hours'),
             CASE WHEN ((($6::date + $7::time) AT TIME ZONE 'America/Santiago') - INTERVAL '24 hours') <= NOW()
               THEN 'OMITIDA' ELSE 'PENDIENTE' END)
           ON CONFLICT (cita_id, canal, tipo)
             WHERE tipo IN ('CONFIRMACION','RECORDATORIO') DO NOTHING`,
          [appointment.id, channel, recipient, subject, reminderText, slot.fecha, slot.hora_inicio],
        );
      }

      const response = {
        ok: true,
        jira: 'MED-11 / MED-16',
        criterio: 'CA-02 Sin conflicto (Recorrido exitoso)',
        actividad_bpmn: 'A-05 Registrar reserva y encolar confirmación',
        mensaje: `Reserva confirmada exitosamente con código ${codigoReserva}. El comprobante se enviará al correo del paciente.`,
        reserva: {
          id: appointment.id,
          codigo_reserva: codigoReserva,
          agenda_id: slot.id,
          paciente_rut: normalizedValues.rut,
          paciente_nombre: normalizedValues.nombre,
          paciente_email: normalizedEmail,
          paciente_telefono: normalizedValues.telefono,
          especialidad_nombre: slot.especialidad_nombre,
          medico_nombre: slot.medico_nombre,
          box_atencion: slot.box_atencion,
          fecha: slot.fecha,
          hora_inicio: slot.hora_inicio,
          hora_fin: slot.hora_fin,
          created_at: appointment.created_at,
          response_url: responseUrl,
        },
        comprobante_correo: emailComprobante,
      };
      if (['PRESENCIAL', 'TELEFONO'].includes(normalizedValues.origen) && secretary) {
        await recordAuditEvent(client, {
          secretary,
          accion: 'CITA_RESERVAR_MANUAL',
          entidadTipo: 'CITA',
          entidadId: String(appointment.id),
          detalles: {
            codigo_reserva: codigoReserva,
            origen: normalizedValues.origen,
            nuevo: {
              agenda_id: slot.id,
              medico_id: slot.medico_id,
              fecha: slot.fecha,
              hora_inicio: slot.hora_inicio,
              hora_fin: slot.hora_fin,
              estado: 'CONFIRMADA',
            },
          },
        });
      }

      if (normalizedValues.requestKey) {
        await client.query(
          'UPDATE citas_medicas SET solicitud_respuesta=$2::jsonb WHERE id=$1 AND solicitud_payload_hash=$3',
          [appointment.id, JSON.stringify(response), fingerprint],
        );
      }

      return {
        repeated: false,
        response,
      };
    };
    return await withSerializableRetry(database, operation);
  } catch (error) {
    if (error.code === '40001')
      throw new HttpError(
        409,
        'CONCURRENT_RESERVATION',
        'El horario cambió durante la reserva. Selecciona otro horario.',
      );
    if (error.code === '55P03')
      throw new HttpError(
        409,
        'CONCURRENT_RESERVATION',
        'El horario está siendo procesado por otra solicitud. Intenta nuevamente.',
      );
    if (
      error.code === '23505' &&
      normalizedValues.requestKey &&
      /solicitud_id/.test(error.constraint || '')
    ) {
      const repeated = await readIdempotentResponse(
        database,
        normalizedValues.requestKey,
        fingerprint,
      );
      if (repeated) return repeated;
      throw new HttpError(
        409,
        'IDEMPOTENCY_CONFLICT',
        'No fue posible recuperar el resultado de la solicitud repetida.',
      );
    }
    if (error.code === '23505')
      throw new HttpError(
        409,
        'CONCURRENT_RESERVATION',
        'El horario fue reservado por otra persona. Selecciona otro horario.',
      );
    throw error;
  }
}

module.exports = { createReservation, reservationFingerprint };
