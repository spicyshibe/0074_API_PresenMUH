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
 * or an assigned teacher (INSTRUKTUR / ASISTEN) in jadwal_pengampu.
 */
async function assertScheduleMemberAccess(db, jadwalId, reqUser) {
  const { rows: [jadwal] } = await db.query(
    `SELECT j.*, m.nama_matakuliah, m.semester, m.tahun_ajaran, m.sks
     FROM jadwal j
     JOIN matakuliah m ON m.id = j.id_matakuliah
     WHERE j.id = $1`,
    [jadwalId]
  );
  if (!jadwal) {
    throw new AppError(404, 'JADWAL_NOT_FOUND', 'Jadwal mengajar tidak ditemukan.');
  }
  if (reqUser.role !== 'ADMIN') {
    const { rows: [assigned] } = await db.query(
      'SELECT id FROM jadwal_pengampu WHERE id_jadwal = $1 AND id_user = $2 LIMIT 1',
      [jadwalId, reqUser.id]
    );
    if (!assigned) {
      throw new AppError(403, 'FORBIDDEN', 'Anda tidak terdaftar sebagai pengampu jadwal ini.');
    }
  }
  return jadwal;
}

module.exports = { withTransaction, assertScheduleMemberAccess };
