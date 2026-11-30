const fs = require('fs');
const path = require('path');
const { pool } = require('../config/db');

/**
 * Executes src/database/schema.sql against the configured PostgreSQL / Supabase pool.
 */
async function initDb() {
  const schemaPath = path.join(__dirname, 'schema.sql');
  const sql = fs.readFileSync(schemaPath, 'utf8');
  let client;
  try {
    client = await pool.connect();
    await client.query(sql);
    console.log('PostgreSQL schema initialized successfully (7 tables ready).');
  } catch (err) {
    console.error('Schema initialization failed:', err.code || err.message);
    if (err.code === '3D000') {
      console.error('Hint: Database belum ada. Jalankan: createdb presenmuh_db (atau CREATE DATABASE presenmuh_db;)');
    }
    process.exitCode = 1;
  } finally {
    if (client) client.release();
    await pool.end();
  }
}

initDb();
