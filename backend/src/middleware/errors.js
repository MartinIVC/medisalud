class HttpError extends Error {
  constructor(status, code, message, fields) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

function asyncHandler(handler) {
  return function handledAsyncRoute(req, res, next) {
    return Promise.resolve(handler(req, res, next)).catch(next);
  };
}

function sendError(res, status, code, message, fields, legacyCode = code) {
  return res.status(status).json({
    ok: false,
    code,
    codigo_error: legacyCode,
    error: message,
    mensaje: message,
    ...(fields ? { fields } : {}),
  });
}

const TRANSIENT_DB_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ECONNRESET',
  '53300',
  '57P01',
  '57P03',
  '08006',
]);

function errorHandler(error, _req, res, _next) {
  if (res.headersSent) return;
  if (error.type === 'entity.parse.failed') {
    return sendError(
      res,
      400,
      'INVALID_JSON',
      'El cuerpo de la solicitud no contiene JSON válido.',
    );
  }
  if (error.type === 'entity.too.large') {
    return sendError(res, 413, 'PHOTO_TOO_LARGE', 'La foto no puede superar 2 MiB.');
  }

  const status = error.status || (TRANSIENT_DB_ERROR_CODES.has(error.code) ? 503 : 500);
  const code =
    error.status && error.code && typeof error.code === 'string' && /^[A-Z_]+$/.test(error.code)
      ? error.code
      : status === 503
        ? 'SERVICE_UNAVAILABLE'
        : 'INTERNAL_ERROR';
  if (status >= 500) console.error('[API] Error no controlado:', error.message);
  const message = status >= 500 ? 'Ocurrió un error interno. Intenta nuevamente.' : error.message;
  return sendError(res, status, code, message, error.fields);
}

module.exports = { HttpError, asyncHandler, sendError, errorHandler, TRANSIENT_DB_ERROR_CODES };
