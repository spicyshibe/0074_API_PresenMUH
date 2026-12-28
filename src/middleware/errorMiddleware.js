const { AppError } = require('../utils/validation');

function notFoundHandler(req, res) {
  res.status(404).json({
    success: false,
    code: 'ROUTE_NOT_FOUND',
    message: `Endpoint ${req.method} ${req.originalUrl} tidak ditemukan.`,
  });
}

/**
 * Centralized Express error handler mapping domain errors and PostgreSQL constraint
 * codes cleanly to stable JSON responses without leaking credentials (NFR-16).
 */
function errorHandler(err, req, res, _next) {
  if (err instanceof AppError) {
    return res.status(err.statusCode).json({
      success: false,
      code: err.code,
      message: err.message,
    });
  }

  if (err && err.name === 'MulterError') {
    const code = err.code === 'LIMIT_FILE_SIZE' ? 'FILE_TOO_LARGE' : 'UPLOAD_ERROR';
    const msg =
      err.code === 'LIMIT_FILE_SIZE'
        ? 'Ukuran berkas melebihi batas maksimal (2 MB).'
        : `Gagal mengunggah berkas: ${err.message}`;
    return res.status(400).json({ success: false, code, message: msg });
  }

  if (err.type === 'entity.parse.failed' || err instanceof SyntaxError) {
    return res.status(400).json({
      success: false,
      code: 'INVALID_JSON',
      message: 'Format body JSON tidak valid.',
    });
  }

  // PostgreSQL constraint mappings
  if (err.code === '23505') {
    return res.status(409).json({
      success: false,
      code: 'DUPLICATE_ENTRY',
      message: 'Data dengan identitas unik tersebut sudah terdaftar (duplikat).',
    });
  }
  if (err.code === '23503') {
    return res.status(409).json({
      success: false,
      code: 'FOREIGN_KEY_CONSTRAINT',
      message: 'Operasi ditolak karena data masih terhubung dengan catatan presensi, jadwal, atau gaji.',
    });
  }
  if (err.code === '23514' || err.code === '22P02') {
    return res.status(400).json({
      success: false,
      code: 'CONSTRAINT_VIOLATION',
      message: 'Nilai input tidak memenuhi batasan skema data.',
    });
  }

  if (err.code === '42703' || err.code === '42P01') {
    console.error(`[SCHEMA_OUTDATED] ${req.method} ${req.originalUrl}: ${err.code} ${err.message}`);
    return res.status(503).json({
      success: false,
      code: 'DATABASE_SCHEMA_OUTDATED',
      message: 'Skema database belum dimigrasi ke versi 3.0. Jalankan npm run db:reset && npm run seed.',
    });
  }

  console.error(`[ERROR] ${req.method} ${req.originalUrl}:`, err.code || err.message);
  return res.status(500).json({
    success: false,
    code: 'INTERNAL_SERVER_ERROR',
    message: 'Terjadi kesalahan internal pada server.',
  });
}

module.exports = { notFoundHandler, errorHandler };
