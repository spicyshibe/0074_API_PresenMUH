const { pool } = require('../config/db');
const { AppError } = require('./validation');

/**
 * Wraps an async database callback inside a PostgreSQL ACID transaction.
 */
async function withTransaction(callback) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Verifies that a schedule exists and the requesting user is either ADMIN
 * or the owning ASISTEN (BR-06, NFR-15).
 */
async function assertScheduleAccess(db, jadwalId, reqUser) {
  const { rows: [jadwal] } = await db.query(
    'SELECT * FROM jadwal WHERE id = $1',
    [jadwalId]
  );
  if (!jadwal) {
    throw new AppError(404, 'JADWAL_NOT_FOUND', 'Jadwal perkuliahan tidak ditemukan.');
  }
  if (reqUser.role !== 'ADMIN' && jadwal.id_asisten !== reqUser.id) {
    throw new AppError(403, 'FORBIDDEN', 'Anda tidak memiliki akses ke jadwal milik asisten lain.');
  }
  return jadwal;
}

module.exports = { withTransaction, assertScheduleAccess };
