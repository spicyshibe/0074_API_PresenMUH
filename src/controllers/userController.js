const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { pool } = require('../config/db');
const {
  AppError,
  VALID_ROLES,
  VALID_TEACHER_STATUS,
  parseDynamicFields,
  requireNonEmpty,
  normalizeTelegramId,
  validatePositiveInt,
  parsePagination,
} = require('../utils/validation');
const { withTransaction } = require('../utils/dbHelpers');
const { parseCsvInput } = require('../utils/csvHelper');

const SAFE_USER_COLS =
  'u.id, u.username, u.nama, u.role, u.status, u.telegram_id, u.foto_profil_url, u.is_profile_completed, u.dynamic_fields, u.created_at, u.updated_at';

function slugifyUsername(nama) {
  const base = String(nama || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 32);
  return base || 'user';
}

async function generateUniqueUsername(dbClient, nama, preferredUsername = null) {
  if (preferredUsername) {
    const clean = String(preferredUsername).trim().toLowerCase().replace(/\s+/g, '');
    if (clean.length >= 3) {
      const { rows } = await dbClient.query('SELECT id FROM users WHERE LOWER(username) = $1', [clean]);
      if (rows.length === 0) return clean;
    }
  }
  const base = slugifyUsername(nama);
  let candidate = base;
  let counter = 1;
  while (true) {
    const { rows } = await dbClient.query('SELECT id FROM users WHERE LOWER(username) = $1', [candidate]);
    if (rows.length === 0) return candidate;
    counter += 1;
    candidate = `${base}${counter}`;
    if (counter > 999) {
      candidate = `${base}_${crypto.randomBytes(2).toString('hex')}`;
      return candidate;
    }
  }
}

function getDefaultPassword() {
  return (process.env.DEFAULT_USER_PASSWORD || 'Presenmuh@2026').trim();
}

async function attachSchedulesToUsers(db, users) {
  if (!users || users.length === 0) return users;
  const userIds = users.map((u) => u.id);
  const { rows: mappings } = await db.query(
    `SELECT jp.id_user, jp.id_jadwal, jp.peran_di_kelas,
            j.hari, j.jam_masuk, j.jam_keluar, j.kelas, j.ruangan,
            m.nama_matakuliah AS matakuliah
     FROM jadwal_pengampu jp
     JOIN jadwal j ON j.id = jp.id_jadwal
     JOIN matakuliah m ON m.id = j.id_matakuliah
     WHERE jp.id_user = ANY($1::int[])
     ORDER BY j.id ASC`,
    [userIds]
  );

  const byUser = new Map();
  for (const row of mappings) {
    if (!byUser.has(row.id_user)) byUser.set(row.id_user, []);
    byUser.get(row.id_user).push({
      id: row.id_jadwal,
      matakuliah: row.matakuliah,
      hari: row.hari,
      jam_masuk: row.jam_masuk,
      jam_keluar: row.jam_keluar,
      kelas: row.kelas,
      ruangan: row.ruangan,
      peran_di_kelas: row.peran_di_kelas,
      label: `${row.matakuliah}${row.kelas ? ` (${row.kelas})` : ''} • ${row.hari} ${String(row.jam_masuk).slice(0, 5)}`,
    });
  }

  return users.map((u) => {
    const list = byUser.get(u.id) || [];
    return {
      ...u,
      jadwal_ids: list.map((s) => s.id),
      jadwal_list: list,
    };
  });
}

async function syncUserSchedules(client, userId, status, jadwalIds) {
  if (!Array.isArray(jadwalIds)) return;
  await client.query('DELETE FROM jadwal_pengampu WHERE id_user = $1', [userId]);
  const cleanIds = [...new Set(jadwalIds.map((x) => Number(x)).filter((x) => Number.isInteger(x) && x > 0))];
  if (cleanIds.length === 0) return;

  const peran = status === 'INSTRUKTUR' ? 'INSTRUKTUR' : 'ASISTEN';
  for (const jId of cleanIds) {
    const { rows: [exists] } = await client.query('SELECT id FROM jadwal WHERE id = $1', [jId]);
    if (!exists) {
      throw new AppError(404, 'JADWAL_NOT_FOUND', `Jadwal dengan id ${jId} tidak ditemukan.`);
    }
    await client.query(
      `INSERT INTO jadwal_pengampu (id_jadwal, id_user, peran_di_kelas)
       VALUES ($1, $2, $3)
       ON CONFLICT (id_jadwal, id_user) DO UPDATE SET peran_di_kelas = EXCLUDED.peran_di_kelas`,
      [jId, userId, peran]
    );
  }
}

/**
 * GET /api/users?status=INSTRUKTUR|ASISTEN&role=...&q=...
 */
async function listUsers(req, res, next) {
  try {
    const { limit, offset, page } = parsePagination(req.query);
    const conditions = [];
    const params = [];

    if (req.query.role) {
      const role = String(req.query.role).trim().toUpperCase();
      if (!VALID_ROLES.includes(role)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Filter role harus ADMIN atau ASDOS_INSTRUKTUR.');
      }
      params.push(role);
      conditions.push(`u.role = $${params.length}`);
    }

    if (req.query.status) {
      const status = String(req.query.status).trim().toUpperCase();
      if (!VALID_TEACHER_STATUS.includes(status)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Filter status harus INSTRUKTUR atau ASISTEN.');
      }
      params.push(status);
      conditions.push(`u.status = $${params.length}`);
    }

    if (req.query.q && String(req.query.q).trim() !== '') {
      const q = `%${String(req.query.q).trim()}%`;
      params.push(q);
      const idx = params.length;
      conditions.push(`(u.nama ILIKE $${idx} OR u.username ILIKE $${idx} OR COALESCE(u.status, '') ILIKE $${idx} OR COALESCE(u.telegram_id, '') ILIKE $${idx})`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows: [countRow] } = await pool.query(`SELECT COUNT(*)::int AS total FROM users u ${whereClause}`, params);

    params.push(limit, offset);
    const { rows } = await pool.query(
      `SELECT ${SAFE_USER_COLS}
       FROM users u
       ${whereClause}
       ORDER BY u.id DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    const enriched = await attachSchedulesToUsers(pool, rows);

    res.json({
      success: true,
      data: enriched,
      meta: { page, limit, total: countRow.total },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/users/:id (FR-23)
 */
async function getUserById(req, res, next) {
  try {
    const userId = validatePositiveInt(req.params.id, 'id');
    const { rows: [user] } = await pool.query(
      `SELECT ${SAFE_USER_COLS} FROM users u WHERE u.id = $1`,
      [userId]
    );
    if (!user) {
      throw new AppError(404, 'USER_NOT_FOUND', 'Pengguna tidak ditemukan.');
    }
    const [enriched] = await attachSchedulesToUsers(pool, [user]);
    res.json({ success: true, data: enriched });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/users (FR-21, FR-22)
 * Generates unique username and hashed default password when omitted;
 * returns temporary credentials ONCE in response for Admin.
 */
async function createUser(req, res, next) {
  try {
    const nama = requireNonEmpty(req.body.nama, 'nama');
    const role = req.body.role ? String(req.body.role).trim().toUpperCase() : 'ASDOS_INSTRUKTUR';
    if (!VALID_ROLES.includes(role)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Role harus ADMIN atau ASDOS_INSTRUKTUR.');
    }

    let status = null;
    if (role === 'ASDOS_INSTRUKTUR') {
      status = String(req.body.status || 'ASISTEN').trim().toUpperCase();
      if (!VALID_TEACHER_STATUS.includes(status)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Status pengajar harus INSTRUKTUR atau ASISTEN.');
      }
    }

    const rawPassword =
      req.body.password !== undefined && String(req.body.password).trim() !== ''
        ? String(req.body.password)
        : getDefaultPassword();
    if (rawPassword.length < 6 || rawPassword.length > 200) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Password harus antara 6 hingga 200 karakter.');
    }

    const telegramId = normalizeTelegramId(req.body.telegram_id);
    const dynamicFields = parseDynamicFields(req.body.dynamic_fields);
    const jadwalIds = Array.isArray(req.body.jadwal_ids) ? req.body.jadwal_ids : undefined;

    const result = await withTransaction(async (client) => {
      const username = await generateUniqueUsername(client, nama, req.body.username);
      const passwordHash = await bcrypt.hash(rawPassword, 10);
      const isCompleted = role === 'ADMIN';

      const { rows: [created] } = await client.query(
        `INSERT INTO users
         (username, password_hash, nama, role, status, telegram_id, is_profile_completed, dynamic_fields)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
         RETURNING id, username, nama, role, status, telegram_id, foto_profil_url, is_profile_completed, dynamic_fields, created_at, updated_at`,
        [
          username,
          passwordHash,
          nama,
          role,
          status,
          telegramId,
          isCompleted,
          dynamicFields ? JSON.stringify(dynamicFields) : null,
        ]
      );

      if (role === 'ASDOS_INSTRUKTUR' && jadwalIds) {
        await syncUserSchedules(client, created.id, status, jadwalIds);
      }

      const [enriched] = await attachSchedulesToUsers(client, [created]);
      return {
        user: enriched,
        generated_credentials: {
          nama: enriched.nama,
          status: enriched.status || enriched.role,
          username,
          temporary_password: rawPassword,
        },
      };
    });

    res.status(201).json({
      success: true,
      message: `Akun ${result.user.nama} berhasil ditambahkan.`,
      data: result.user,
      meta: { generated_credentials: result.generated_credentials },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * PUT /api/users/:id
 */
async function updateUser(req, res, next) {
  try {
    const userId = validatePositiveInt(req.params.id, 'id');
    const updatedUser = await withTransaction(async (client) => {
      const { rows: [existing] } = await client.query('SELECT * FROM users WHERE id = $1', [userId]);
      if (!existing) {
        throw new AppError(404, 'USER_NOT_FOUND', 'Pengguna tidak ditemukan.');
      }

      const nama = req.body.nama !== undefined ? requireNonEmpty(req.body.nama, 'nama') : existing.nama;
      const role = req.body.role !== undefined ? String(req.body.role).trim().toUpperCase() : existing.role;
      if (!VALID_ROLES.includes(role)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Role harus ADMIN atau ASDOS_INSTRUKTUR.');
      }

      let status = existing.status;
      if (role === 'ADMIN') {
        status = null;
      } else if (req.body.status !== undefined) {
        status = String(req.body.status).trim().toUpperCase();
        if (!VALID_TEACHER_STATUS.includes(status)) {
          throw new AppError(400, 'VALIDATION_ERROR', 'Status pengajar harus INSTRUKTUR atau ASISTEN.');
        }
      } else if (!status) {
        status = 'ASISTEN';
      }

      const username =
        req.body.username !== undefined && String(req.body.username).trim() !== ''
          ? String(req.body.username).trim().toLowerCase()
          : existing.username;

      const telegramId =
        req.body.telegram_id !== undefined
          ? normalizeTelegramId(req.body.telegram_id)
          : existing.telegram_id;

      let passwordHash = existing.password_hash;
      if (req.body.password !== undefined && String(req.body.password).trim() !== '') {
        const pw = String(req.body.password);
        if (pw.length < 6 || pw.length > 200) {
          throw new AppError(400, 'VALIDATION_ERROR', 'Password baru harus antara 6 hingga 200 karakter.');
        }
        passwordHash = await bcrypt.hash(pw, 10);
      }

      const dynamicFields =
        req.body.dynamic_fields !== undefined
          ? parseDynamicFields(req.body.dynamic_fields)
          : existing.dynamic_fields;

      const { rows: [updated] } = await client.query(
        `UPDATE users
         SET username = $1, nama = $2, role = $3, status = $4, telegram_id = $5,
             password_hash = $6, dynamic_fields = $7::jsonb
         WHERE id = $8
         RETURNING id, username, nama, role, status, telegram_id, foto_profil_url, is_profile_completed, dynamic_fields, created_at, updated_at`,
        [
          username,
          nama,
          role,
          status,
          telegramId,
          passwordHash,
          dynamicFields ? JSON.stringify(dynamicFields) : null,
          userId,
        ]
      );

      if (role === 'ASDOS_INSTRUKTUR' && Array.isArray(req.body.jadwal_ids)) {
        await syncUserSchedules(client, userId, status, req.body.jadwal_ids);
      } else if (role === 'ASDOS_INSTRUKTUR' && status !== existing.status) {
        await client.query('UPDATE jadwal_pengampu SET peran_di_kelas = $1 WHERE id_user = $2', [status, userId]);
      }

      const [enriched] = await attachSchedulesToUsers(client, [updated]);
      return enriched;
    });

    res.json({
      success: true,
      message: 'Data pengguna berhasil diperbarui.',
      data: updatedUser,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * DELETE /api/users/:id (FR-25)
 */
async function deleteUser(req, res, next) {
  try {
    const userId = validatePositiveInt(req.params.id, 'id');
    if (userId === req.user.id) {
      throw new AppError(400, 'SELF_DELETE_FORBIDDEN', 'Anda tidak dapat menghapus akun Anda sendiri.');
    }

    const { rows: [deleted] } = await pool.query(
      'DELETE FROM users WHERE id = $1 RETURNING id, username, nama, role, status',
      [userId]
    );
    if (!deleted) {
      throw new AppError(404, 'USER_NOT_FOUND', 'Pengguna tidak ditemukan.');
    }

    res.json({
      success: true,
      message: `Akun ${deleted.nama} berhasil dihapus.`,
      data: deleted,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/users/import-csv (FR-24, NFR-04 ACID Batch)
 * CSV columns supported: nama, status (INSTRUKTUR/ASISTEN), optional username, password, telegram_id, jadwal
 */
async function importUsersCsv(req, res, next) {
  try {
    const records = parseCsvInput(req, 'CSV Pengguna');
    const defaultPw = getDefaultPassword();

    const imported = await withTransaction(async (client) => {
      const usersOut = [];
      const credentialsOut = [];

      for (let idx = 0; idx < records.length; idx++) {
        const rowNum = idx + 2; // 1-indexed + header
        const row = records[idx];
        const rawNama = row.nama || row.nama_lengkap || row.name;
        if (!rawNama || !String(rawNama).trim()) {
          throw new AppError(400, 'CSV_ROW_INVALID', `Baris ${rowNum}: Kolom 'nama' wajib diisi.`);
        }
        const nama = String(rawNama).trim();

        const rawStatus = String(row.status || row.jabatan || 'ASISTEN').trim().toUpperCase();
        if (!VALID_TEACHER_STATUS.includes(rawStatus)) {
          throw new AppError(
            400,
            'CSV_ROW_INVALID',
            `Baris ${rowNum}: Kolom 'status' harus INSTRUKTUR atau ASISTEN (ditemukan: '${rawStatus}').`
          );
        }

        const rawPw = row.password && String(row.password).trim() ? String(row.password).trim() : defaultPw;
        if (rawPw.length < 6) {
          throw new AppError(400, 'CSV_ROW_INVALID', `Baris ${rowNum}: Password minimal 6 karakter.`);
        }

        const username = await generateUniqueUsername(client, nama, row.username);
        const passwordHash = await bcrypt.hash(rawPw, 10);
        const telegramId = normalizeTelegramId(row.telegram_id || row.telegram);

        const { rows: [created] } = await client.query(
          `INSERT INTO users
           (username, password_hash, nama, role, status, telegram_id, is_profile_completed)
           VALUES ($1, $2, $3, 'ASDOS_INSTRUKTUR', $4, $5, FALSE)
           RETURNING id, username, nama, role, status, telegram_id, foto_profil_url, is_profile_completed, dynamic_fields, created_at, updated_at`,
          [username, passwordHash, nama, rawStatus, telegramId]
        );

        // Optional jadwal assignment by ID(s) or MK name(s) separated by '|'
        const rawJadwal = row.jadwal || row.jadwal_ids || '';
        if (String(rawJadwal).trim()) {
          const tokens = String(rawJadwal)
            .split('|')
            .map((s) => s.trim())
            .filter(Boolean);
          const resolvedIds = [];
          for (const tk of tokens) {
            if (/^\d+$/.test(tk)) {
              resolvedIds.push(Number(tk));
            } else {
              const { rows: foundJ } = await client.query(
                `SELECT j.id FROM jadwal j
                 JOIN matakuliah m ON m.id = j.id_matakuliah
                 WHERE LOWER(m.nama_matakuliah) = LOWER($1)
                 LIMIT 1`,
                [tk]
              );
              if (foundJ.length === 0) {
                throw new AppError(
                  400,
                  'CSV_ROW_INVALID',
                  `Baris ${rowNum}: Jadwal/Matakuliah '${tk}' belum terdaftar.`
                );
              }
              resolvedIds.push(foundJ[0].id);
            }
          }
          await syncUserSchedules(client, created.id, rawStatus, resolvedIds);
        }

        usersOut.push(created);
        credentialsOut.push({
          nama: created.nama,
          status: created.status,
          username,
          temporary_password: rawPw,
        });
      }

      const enriched = await attachSchedulesToUsers(client, usersOut);
      return { users: enriched, generated_credentials: credentialsOut };
    });

    res.status(201).json({
      success: true,
      message: `${imported.users.length} pengguna berhasil diimpor dari CSV.`,
      data: imported.users,
      meta: {
        count: imported.users.length,
        generated_credentials: imported.generated_credentials,
      },
    });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  listUsers,
  getUserById,
  createUser,
  updateUser,
  deleteUser,
  importUsersCsv,
};
