const { Pool, types } = require('pg');
require('dotenv').config();

// Preserve DATE (1082) and TIME (1083) as raw strings without UTC Date conversion (NFR-04, BR-02)
types.setTypeParser(1082, (val) => val);
types.setTypeParser(1083, (val) => val);
// Parse BIGINT / INT8 (20) to JS integer for exact IDR currency values (BR-04, NFR-12)
types.setTypeParser(20, (val) => (val === null ? null : parseInt(val, 10)));

const dbUrl = (process.env.DATABASE_URL || '').trim();
const host = (process.env.DB_HOST || '127.0.0.1').trim();
const isLocalTarget = dbUrl
  ? /@(localhost|127\.0\.0\.1)(:|\/|$)/i.test(dbUrl)
  : ['127.0.0.1', 'localhost'].includes(host);

// Enable SSL automatically for remote/Supabase hosts; disable for local PostgreSQL unless forced
const sslFlag = (process.env.DB_SSL || '').trim().toLowerCase();
const useSsl = sslFlag === 'false' ? false : sslFlag === 'require' ? true : !isLocalTarget;

const baseConfig = dbUrl
  ? { connectionString: dbUrl }
  : {
      host,
      port: Number(process.env.DB_PORT || 5432),
      user: process.env.DB_USER || 'postgres',
      password: process.env.DB_PASSWORD || '',
      database: process.env.DB_NAME || 'presenmuh_db',
    };

const poolConfig = {
  ...baseConfig,
  ssl: useSsl ? { rejectUnauthorized: false } : false,
  max: Number(process.env.DB_POOL_MAX || 5),
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
};

// Reuse singleton Pool across warm Vercel Serverless invocations
const globalForPg = globalThis;
const pool = globalForPg.__presenmuhPgPool || new Pool(poolConfig);

if (!globalForPg.__presenmuhPgPool) {
  pool.on('connect', (client) => {
    client.query("SET TIME ZONE 'Asia/Jakarta'").catch((err) => {
      console.error('Failed to set PostgreSQL session timezone:', err.message);
    });
  });
  globalForPg.__presenmuhPgPool = pool;
}

/**
 * Verifies PostgreSQL pool connectivity.
 */
async function testConnection() {
  const client = await pool.connect();
  try {
    await client.query('SELECT 1');
  } finally {
    client.release();
  }
}

/**
 * Verifies that required PresenMUH v3.0 schema tables and columns are present.
 */
async function verifySchemaReady() {
  const { rows: [row] } = await pool.query(`
    SELECT
      to_regclass('public.tarif_gaji') IS NOT NULL AS has_tarif,
      to_regclass('public.matakuliah') IS NOT NULL AS has_matakuliah,
      to_regclass('public.jadwal_pengampu') IS NOT NULL AS has_pengampu,
      EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'users'
          AND column_name = 'status'
      ) AS has_v3_users
  `);
  return Boolean(
    row && row.has_tarif && row.has_matakuliah && row.has_pengampu && row.has_v3_users
  );
}

module.exports = { pool, testConnection, verifySchemaReady };
