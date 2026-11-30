const fs = require('fs');
const path = require('path');
const { pool } = require('../config/db');

/**
 * Drops all legacy and current PresenMUH tables and recreates the fresh schema.
 */
async function resetDb() {
  const schemaPath = path.join(__dirname, 'schema.sql');
  const schemaSql = fs.readFileSync(schemaPath, 'utf8');
  const dropSql = `
    DROP TABLE IF EXISTS
      presensi_detail,
      enrollments,
      presensi_materi,
      rekap_gaji,
      presensi,
      materi,
      jadwal_pertemuan,
      jadwal,
      refresh_tokens,
      users
    CASCADE;
  `;

  let client;
  try {
    client = await pool.connect();
    await client.query(dropSql);
    await client.query(schemaSql);
    console.log('PostgreSQL database reset successfully (6 tables recreated).');
  } catch (err) {
    console.error('Database reset failed:', err.code || err.message);
    process.exitCode = 1;
  } finally {
    if (client) client.release();
    await pool.end();
  }
}

resetDb();
