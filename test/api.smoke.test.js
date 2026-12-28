const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const bcrypt = require('bcryptjs');

// Mock pg pool BEFORE requiring controllers/app so unit & route smoke tests run hermetically
const dbConfig = require('../src/config/db');

test('Validation helpers enforce SRS v3.0 rules', () => {
  const {
    parseDynamicFields,
    validateDateString,
    validateYearMonth,
    normalizeTelegramId,
    normalizeHari,
    AppError,
  } = require('../src/utils/validation');

  assert.deepEqual(parseDynamicFields({ Lab: 'TI', Angkatan: 2024 }), { Lab: 'TI', Angkatan: '2024' });
  assert.throws(
    () => parseDynamicFields({ a: 1, b: 2, c: 3, d: 4, e: 5, f: 6 }),
    (e) => e instanceof AppError && e.code === 'DYNAMIC_FIELDS_LIMIT'
  );
  assert.equal(validateDateString('25/12/2026', 'tanggal'), '2026-12-25');
  assert.equal(validateDateString('2026-12-25', 'tanggal'), '2026-12-25');
  assert.equal(validateYearMonth('2026-11', 'bulan'), '2026-11');
  assert.equal(normalizeTelegramId('rafie_umy'), '@rafie_umy');
  assert.equal(normalizeTelegramId('@rafie_umy'), '@rafie_umy');
  assert.equal(normalizeHari('senin'), 'Senin');
});

test('CSV helper strips UTF-8 BOM and detects semicolon or comma delimiters', () => {
  const { parseCsvInput } = require('../src/utils/csvHelper');
  const bomSemi = Buffer.from('\uFEFFNama;Status;Jadwal\nBudi;ASISTEN;1\n', 'utf8');
  const rows = parseCsvInput({ file: { buffer: bomSemi } }, 'Pengguna');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].nama, 'Budi');
  assert.equal(rows[0].status, 'ASISTEN');
});

test('Express HTTP routes enforce auth, 8-column payroll without 8-cap, and INVALID_TIME_RANGE', async () => {
  const origQuery = dbConfig.pool.query.bind(dbConfig.pool);
  const origConnect = dbConfig.pool.connect.bind(dbConfig.pool);

  const pwHash = await bcrypt.hash('password123', 4);
  const users = [
    {
      id: 1,
      username: 'admin1',
      password_hash: pwHash,
      nama: 'Admin Lab TI',
      role: 'ADMIN',
      status: null,
      telegram_id: null,
      foto_profil_url: null,
      is_profile_completed: true,
      dynamic_fields: null,
    },
    {
      id: 2,
      username: 'asisten1',
      password_hash: pwHash,
      nama: 'Rafie Rasydan',
      role: 'ASDOS_INSTRUKTUR',
      status: 'ASISTEN',
      telegram_id: '@rafie',
      foto_profil_url: null,
      is_profile_completed: false,
      dynamic_fields: null,
    },
  ];

  const mockQuery = async (sql, params = []) => {
    const s = String(sql).trim();
    if (s.startsWith('SELECT 1')) return { rows: [{ '?column?': 1 }] };
    if (s.includes('FROM users') && s.includes('LOWER(username) = $1')) {
      const found = users.find((u) => u.username.toLowerCase() === String(params[0]).toLowerCase());
      return { rows: found ? [found] : [] };
    }
    if (s.includes('FROM users WHERE id = $1')) {
      const found = users.find((u) => u.id === Number(params[0]));
      return { rows: found ? [found] : [] };
    }
    if (s.startsWith('INSERT INTO refresh_tokens')) {
      return { rows: [] };
    }
    if (s.includes('FROM jadwal_pengampu jp') && s.includes('JOIN jadwal j ON j.id = jp.id_jadwal')) {
      return {
        rows: [
          {
            id: 10,
            id_matakuliah: 1,
            hari: 'Senin',
            jam_masuk: '08:50:00',
            jam_keluar: '10:30:00',
            kelas: 'TI-A',
            ruangan: 'Lab 1',
            matakuliah: 'Implementasi Basis Data',
            semester: 3,
            tahun_ajaran: '2025/2026',
            sks: 3,
            peran_di_kelas: 'ASISTEN',
            sudah_presensi_hari_ini: false,
          },
        ],
      };
    }
    if (s.includes('FROM jadwal j') && s.includes('JOIN matakuliah m') && s.includes('WHERE j.id = $1')) {
      return {
        rows: [
          {
            id: 10,
            id_matakuliah: 1,
            hari: 'Senin',
            jam_masuk: '08:50:00',
            jam_keluar: '10:30:00',
            kelas: 'TI-A',
            ruangan: 'Lab 1',
            nama_matakuliah: 'Implementasi Basis Data',
          },
        ],
      };
    }
    if (s.startsWith('SELECT id FROM jadwal_pengampu WHERE id_jadwal = $1 AND id_user = $2')) {
      return { rows: [{ id: 1 }] };
    }
    if (s.includes('FROM presensi p') && s.includes('GROUP BY u.id')) {
      // Simulate 14 meetings (> 8 cap!) at Rp75.000 = Rp1.050.000
      return {
        rows: [
          {
            id_user: 2,
            nama: 'Rafie Rasydan',
            status_pengajar: 'ASISTEN',
            id_jadwal: 10,
            matakuliah: 'Implementasi Basis Data',
            semester: 3,
            tahun_ajaran: '2025/2026',
            tanggal: '2026-12-14',
            total_kehadiran: 14,
            tarif_per_pertemuan: 75000,
            total_gaji: 1050000,
          },
        ],
      };
    }
    return { rows: [] };
  };

  dbConfig.pool.query = mockQuery;
  dbConfig.pool.connect = async () => ({
    query: mockQuery,
    release: () => {},
  });

  const app = require('../src/app');
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Register endpoint must NOT exist (BR-02)
    const regResp = await fetch(`${base}/api/auth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(regResp.status, 404);

    // 2. Login as new Asisten -> token + user
    const loginAsis = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'asisten1', password: 'password123' }),
    });
    assert.equal(loginAsis.status, 200);
    const asisBody = await loginAsis.json();
    const asisToken = asisBody.data.accessToken;
    assert.equal(asisBody.data.user.role, 'ASDOS_INSTRUKTUR');
    assert.equal(asisBody.data.user.is_profile_completed, false);

    // 3. Asdos dashboard triggers COMPLETE_PROFILE reminder when is_profile_completed == false
    const dashResp = await fetch(`${base}/api/dashboard/asdos`, {
      headers: { Authorization: `Bearer ${asisToken}` },
    });
    assert.equal(dashResp.status, 200);
    const dashBody = await dashResp.json();
    assert.equal(dashBody.data.reminder.type, 'COMPLETE_PROFILE');

    // 4. Presensi rejects jam_masuk < jadwal.jam_masuk (08:50)
    const badPresResp = await fetch(`${base}/api/presensi`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${asisToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id_jadwal: 10,
        tanggal: '2026-12-14',
        materi: 'Uji',
        jam_masuk: '08:00',
        jam_keluar: '10:00',
      }),
    });
    assert.equal(badPresResp.status, 400);
    const badPresBody = await badPresResp.json();
    assert.equal(badPresBody.code, 'INVALID_TIME_RANGE');

    // 5. RBAC: Asdos blocked from Admin rekap gaji (403)
    const forbiddenRekap = await fetch(`${base}/api/rekap/gaji?bulanAwal=2026-09&bulanAkhir=2026-12`, {
      headers: { Authorization: `Bearer ${asisToken}` },
    });
    assert.equal(forbiddenRekap.status, 403);

    // 6. Login as Admin -> Rekap gaji returns 14 meetings = Rp1.050.000 (no 8-cap)
    const loginAdmin = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin1', password: 'password123' }),
    });
    const adminBody = await loginAdmin.json();
    const adminToken = adminBody.data.accessToken;

    const rekapResp = await fetch(`${base}/api/rekap/gaji?bulanAwal=2026-09&bulanAkhir=2026-12`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(rekapResp.status, 200);
    const rekapBody = await rekapResp.json();
    assert.equal(rekapBody.data[0].total_kehadiran, 14);
    assert.equal(rekapBody.data[0].total_gaji, 1050000);
    assert.equal(rekapBody.meta.grand_total_gaji, 1050000);
  } finally {
    dbConfig.pool.query = origQuery;
    dbConfig.pool.connect = origConnect;
    await new Promise((resolve) => server.close(resolve));
  }
});

test('GET /api/health reports 503 schema_outdated before v3.0 migration and 200 when ready', async () => {
  const origQuery = dbConfig.pool.query.bind(dbConfig.pool);
  const origConnect = dbConfig.pool.connect.bind(dbConfig.pool);

  let schemaFlag = false;
  const mockQuery = async (sql) => {
    const s = String(sql).trim();
    if (s.startsWith('SELECT 1')) return { rows: [{ '?column?': 1 }] };
    if (s.includes("to_regclass('public.tarif_gaji')")) {
      return {
        rows: [
          {
            has_tarif: schemaFlag,
            has_matakuliah: schemaFlag,
            has_pengampu: schemaFlag,
            has_v3_users: schemaFlag,
          },
        ],
      };
    }
    return { rows: [] };
  };

  dbConfig.pool.query = mockQuery;
  dbConfig.pool.connect = async () => ({ query: mockQuery, release: () => {} });

  const app = require('../src/app');
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const outdatedResp = await fetch(`${base}/api/health`);
    assert.equal(outdatedResp.status, 503);
    const outdatedBody = await outdatedResp.json();
    assert.equal(outdatedBody.status, 'schema_outdated');
    assert.equal(outdatedBody.database, 'connected');

    schemaFlag = true;
    const readyResp = await fetch(`${base}/api/health`);
    assert.equal(readyResp.status, 200);
    const readyBody = await readyResp.json();
    assert.equal(readyBody.status, 'ok');
    assert.equal(readyBody.schema, 'v3.0-ready');
  } finally {
    dbConfig.pool.query = origQuery;
    dbConfig.pool.connect = origConnect;
    await new Promise((resolve) => server.close(resolve));
  }
});
