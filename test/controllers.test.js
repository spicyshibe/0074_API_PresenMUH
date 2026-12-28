const test = require('node:test');
const assert = require('node:assert/strict');
const { uploadProfilePhoto } = require('../src/utils/supabaseStorage');
const { AppError } = require('../src/utils/validation');

test('Profile photo upload helper enforces MIME, 2MB cap, and fallback limit', async () => {
  const prevUrl = process.env.SUPABASE_URL;
  const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;

  try {
    await assert.rejects(
      () => uploadProfilePhoto({ mimetype: 'application/pdf', size: 1000, buffer: Buffer.from('x') }, 1),
      (e) => e instanceof AppError && e.code === 'INVALID_IMAGE_TYPE'
    );

    await assert.rejects(
      () => uploadProfilePhoto({ mimetype: 'image/png', size: 3 * 1024 * 1024, buffer: Buffer.alloc(10) }, 1),
      (e) => e instanceof AppError && e.code === 'FILE_TOO_LARGE'
    );

    const tinyPng = Buffer.from('89504e470d0a1a0a', 'hex');
    const res = await uploadProfilePhoto(
      { mimetype: 'image/png', size: tinyPng.length, buffer: tinyPng, originalname: 'avatar.png' },
      7
    );
    assert.equal(res.storageMode, 'fallback');
    assert.ok(res.url.startsWith('data:image/png;base64,'));
  } finally {
    if (prevUrl !== undefined) process.env.SUPABASE_URL = prevUrl;
    if (prevKey !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
  }
});

test('All v3.0 controllers load without missing dependencies or exports', () => {
  const auth = require('../src/controllers/authController');
  const profile = require('../src/controllers/profileController');
  const dashboard = require('../src/controllers/dashboardController');
  const tarif = require('../src/controllers/tarifController');
  const user = require('../src/controllers/userController');
  const mk = require('../src/controllers/matakuliahController');
  const jadwal = require('../src/controllers/jadwalController');
  const presensi = require('../src/controllers/presensiController');
  const rekap = require('../src/controllers/rekapController');

  assert.equal(typeof auth.login, 'function');
  assert.equal(typeof auth.register, 'undefined');
  assert.equal(typeof profile.updateProfile, 'function');
  assert.equal(typeof dashboard.getAsdosDashboard, 'function');
  assert.equal(typeof dashboard.getAdminDashboard, 'function');
  assert.equal(typeof tarif.updateTarifGaji, 'function');
  assert.equal(typeof user.importUsersCsv, 'function');
  assert.equal(typeof mk.importMatakuliahCsv, 'function');
  assert.equal(typeof jadwal.importJadwalCsv, 'function');
  assert.equal(typeof presensi.createPresensi, 'function');
  assert.equal(typeof rekap.cetakRekapGaji, 'function');
});

test('User create returns one-time generated credentials without leaking password in GET', async () => {
  const dbConfig = require('../src/config/db');
  const origQuery = dbConfig.pool.query.bind(dbConfig.pool);
  const origConnect = dbConfig.pool.connect.bind(dbConfig.pool);

  const mockQ = async (sql) => {
    const s = String(sql).trim();
    if (s === 'BEGIN' || s === 'COMMIT' || s === 'ROLLBACK') return { rows: [] };
    if (s.includes('FROM users WHERE LOWER(username)')) return { rows: [] };
    if (s.startsWith('INSERT INTO users')) {
      return {
        rows: [
          {
            id: 99,
            username: 'budi.hartono',
            nama: 'Budi Hartono',
            role: 'ASDOS_INSTRUKTUR',
            status: 'ASISTEN',
            telegram_id: null,
            foto_profil_url: null,
            is_profile_completed: false,
            dynamic_fields: null,
          },
        ],
      };
    }
    if (s.includes('FROM jadwal_pengampu jp')) return { rows: [] };
    return { rows: [] };
  };

  dbConfig.pool.query = mockQ;
  dbConfig.pool.connect = async () => ({ query: mockQ, release: () => {} });

  try {
    const userController = require('../src/controllers/userController');
    let statusCode = 200;
    let payload = null;
    await userController.createUser(
      { body: { nama: 'Budi Hartono', status: 'ASISTEN' } },
      {
        status(c) {
          statusCode = c;
          return this;
        },
        json(body) {
          payload = body;
        },
      },
      (err) => {
        if (err) throw err;
      }
    );
    assert.equal(statusCode, 201);
    assert.equal(payload.data.is_profile_completed, false);
    assert.equal(payload.data.password_hash, undefined);
    assert.equal(payload.meta.generated_credentials.username, 'budi.hartono');
    assert.ok(payload.meta.generated_credentials.temporary_password.length >= 6);
  } finally {
    dbConfig.pool.query = origQuery;
    dbConfig.pool.connect = origConnect;
  }
});

test('errorHandler maps PostgreSQL schema mismatch (42703/42P01) to 503 DATABASE_SCHEMA_OUTDATED', () => {
  const { errorHandler } = require('../src/middleware/errorMiddleware');

  for (const pgCode of ['42703', '42P01']) {
    let statusCode = 200;
    let payload = null;
    const origConsoleError = console.error;
    console.error = () => {};
    try {
      errorHandler(
        { code: pgCode, message: 'column "status" does not exist' },
        { method: 'POST', originalUrl: '/api/auth/login' },
        {
          status(c) {
            statusCode = c;
            return this;
          },
          json(body) {
            payload = body;
          },
        },
        () => {}
      );
    } finally {
      console.error = origConsoleError;
    }
    assert.equal(statusCode, 503);
    assert.equal(payload.success, false);
    assert.equal(payload.code, 'DATABASE_SCHEMA_OUTDATED');
  }
});
