const { pool } = require('../config/db');
const {
  AppError,
  parseDynamicFields,
  requireNonEmpty,
  validatePositiveInt,
  normalizeTime,
  validateDateString,
  parsePagination,
} = require('../utils/validation');
const { assertScheduleMemberAccess } = require('../utils/dbHelpers');

const PRESENSI_SELECT = `
  SELECT p.id, p.id_jadwal, p.id_user, p.tanggal, p.materi, p.jam_masuk, p.jam_keluar,
         p.dynamic_fields, p.created_at, p.updated_at,
         m.nama_matakuliah AS matakuliah,
         m.semester,
         m.tahun_ajaran,
         j.hari AS hari_jadwal,
         j.jam_masuk AS jadwal_jam_masuk,
         j.jam_keluar AS jadwal_jam_keluar,
         j.kelas,
         j.ruangan,
         u.nama,
         u.username,
         u.status
  FROM presensi p
  JOIN jadwal j ON j.id = p.id_jadwal
  JOIN matakuliah m ON m.id = j.id_matakuliah
  JOIN users u ON u.id = p.id_user
`;

/**
 * GET /api/presensi?jadwalId=...&q=...
 */
async function listPresensi(req, res, next) {
  try {
    const { limit, offset, page } = parsePagination(req.query);
    const conditions = [];
    const params = [];

    if (req.user.role !== 'ADMIN') {
      params.push(req.user.id);
      conditions.push(`p.id_user = $${params.length}`);
    }

    if (req.query.jadwalId) {
      const jadwalId = validatePositiveInt(req.query.jadwalId, 'jadwalId');
      params.push(jadwalId);
      conditions.push(`p.id_jadwal = $${params.length}`);
    }

    if (req.query.q && String(req.query.q).trim() !== '') {
      const q = `%${String(req.query.q).trim()}%`;
      params.push(q);
      const idx = params.length;
      conditions.push(
        `(p.tanggal::text ILIKE $${idx} OR p.materi ILIKE $${idx} OR m.nama_matakuliah ILIKE $${idx} OR u.nama ILIKE $${idx} OR COALESCE(j.kelas, '') ILIKE $${idx})`
      );
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows: [countRow] } = await pool.query(
      `SELECT COUNT(*)::int AS total
       FROM presensi p
       JOIN jadwal j ON j.id = p.id_jadwal
       JOIN matakuliah m ON m.id = j.id_matakuliah
       JOIN users u ON u.id = p.id_user
       ${whereClause}`,
      params
    );

    params.push(limit, offset);
    const { rows } = await pool.query(
      `${PRESENSI_SELECT}
       ${whereClause}
       ORDER BY p.tanggal DESC, p.jam_masuk DESC, p.id DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    res.json({
      success: true,
      data: rows,
      meta: { page, limit, total: countRow.total },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/presensi/:id (FR-18)
 */
async function getPresensiById(req, res, next) {
  try {
    const presensiId = validatePositiveInt(req.params.id, 'id');
    const { rows: [row] } = await pool.query(`${PRESENSI_SELECT} WHERE p.id = $1`, [presensiId]);
    if (!row) {
      throw new AppError(404, 'PRESENSI_NOT_FOUND', 'Catatan presensi tidak ditemukan.');
    }
    if (req.user.role !== 'ADMIN' && row.id_user !== req.user.id) {
      throw new AppError(403, 'FORBIDDEN', 'Anda tidak memiliki izin melihat presensi milik pengguna lain.');
    }
    res.json({ success: true, data: row });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/presensi (FR-15, FR-17)
 */
async function createPresensi(req, res, next) {
  try {
    const jadwalId = validatePositiveInt(req.body.id_jadwal, 'id_jadwal');
    const jadwal = await assertScheduleMemberAccess(pool, jadwalId, req.user);

    const targetUserId =
      req.user.role === 'ADMIN' && req.body.id_user
        ? validatePositiveInt(req.body.id_user, 'id_user')
        : req.user.id;

    const tanggal = validateDateString(req.body.tanggal, 'tanggal');
    const materi = requireNonEmpty(req.body.materi, 'materi');
    const jamMasuk = normalizeTime(req.body.jam_masuk, 'jam_masuk');
    const jamKeluar = normalizeTime(req.body.jam_keluar, 'jam_keluar');

    const scheduleMinMasuk = normalizeTime(jadwal.jam_masuk, 'jadwal.jam_masuk');
    if (jamMasuk < scheduleMinMasuk) {
      throw new AppError(
        400,
        'INVALID_TIME_RANGE',
        `Jam masuk tidak boleh kurang dari jam jadwal kelas (${scheduleMinMasuk.slice(0, 5)} WIB).`
      );
    }
    if (jamKeluar <= jamMasuk) {
      throw new AppError(400, 'INVALID_TIME_RANGE', 'Jam keluar harus lebih besar dari Jam masuk.');
    }

    const dynamicFields = parseDynamicFields(req.body.dynamic_fields);

    const { rows: [inserted] } = await pool.query(
      `INSERT INTO presensi (id_jadwal, id_user, tanggal, materi, jam_masuk, jam_keluar, dynamic_fields)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
       RETURNING id`,
      [jadwalId, targetUserId, tanggal, materi, jamMasuk, jamKeluar, dynamicFields ? JSON.stringify(dynamicFields) : null]
    );

    const { rows: [enriched] } = await pool.query(`${PRESENSI_SELECT} WHERE p.id = $1`, [inserted.id]);
    res.status(201).json({
      success: true,
      message: 'Presensi berhasil disimpan.',
      data: enriched,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * PUT /api/presensi/:id (FR-15, FR-17)
 */
async function updatePresensi(req, res, next) {
  try {
    const presensiId = validatePositiveInt(req.params.id, 'id');
    const { rows: [existing] } = await pool.query('SELECT * FROM presensi WHERE id = $1', [presensiId]);
    if (!existing) {
      throw new AppError(404, 'PRESENSI_NOT_FOUND', 'Catatan presensi tidak ditemukan.');
    }
    if (req.user.role !== 'ADMIN' && existing.id_user !== req.user.id) {
      throw new AppError(403, 'FORBIDDEN', 'Anda tidak memiliki izin mengubah presensi milik pengguna lain.');
    }

    const jadwalId = req.body.id_jadwal !== undefined ? validatePositiveInt(req.body.id_jadwal, 'id_jadwal') : existing.id_jadwal;
    const jadwal = await assertScheduleMemberAccess(pool, jadwalId, req.user);

    const tanggal = req.body.tanggal !== undefined ? validateDateString(req.body.tanggal, 'tanggal') : existing.tanggal;
    const materi = req.body.materi !== undefined ? requireNonEmpty(req.body.materi, 'materi') : existing.materi;
    const jamMasuk = req.body.jam_masuk !== undefined ? normalizeTime(req.body.jam_masuk, 'jam_masuk') : existing.jam_masuk;
    const jamKeluar = req.body.jam_keluar !== undefined ? normalizeTime(req.body.jam_keluar, 'jam_keluar') : existing.jam_keluar;

    const scheduleMinMasuk = normalizeTime(jadwal.jam_masuk, 'jadwal.jam_masuk');
    if (jamMasuk < scheduleMinMasuk) {
      throw new AppError(
        400,
        'INVALID_TIME_RANGE',
        `Jam masuk tidak boleh kurang dari jam jadwal kelas (${scheduleMinMasuk.slice(0, 5)} WIB).`
      );
    }
    if (jamKeluar <= jamMasuk) {
      throw new AppError(400, 'INVALID_TIME_RANGE', 'Jam keluar harus lebih besar dari Jam masuk.');
    }

    const dynamicFields =
      req.body.dynamic_fields !== undefined ? parseDynamicFields(req.body.dynamic_fields) : existing.dynamic_fields;

    await pool.query(
      `UPDATE presensi
       SET id_jadwal = $1, tanggal = $2, materi = $3, jam_masuk = $4, jam_keluar = $5, dynamic_fields = $6::jsonb
       WHERE id = $7`,
      [jadwalId, tanggal, materi, jamMasuk, jamKeluar, dynamicFields ? JSON.stringify(dynamicFields) : null, presensiId]
    );

    const { rows: [enriched] } = await pool.query(`${PRESENSI_SELECT} WHERE p.id = $1`, [presensiId]);
    res.json({
      success: true,
      message: 'Presensi berhasil diperbarui.',
      data: enriched,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * DELETE /api/presensi/:id (Activity Diagram 3C, FR-16)
 */
async function deletePresensi(req, res, next) {
  try {
    const presensiId = validatePositiveInt(req.params.id, 'id');
    const { rows: [existing] } = await pool.query('SELECT id, id_user FROM presensi WHERE id = $1', [presensiId]);
    if (!existing) {
      throw new AppError(404, 'PRESENSI_NOT_FOUND', 'Catatan presensi tidak ditemukan.');
    }
    if (req.user.role !== 'ADMIN' && existing.id_user !== req.user.id) {
      throw new AppError(403, 'FORBIDDEN', 'Anda tidak memiliki izin menghapus presensi milik pengguna lain.');
    }

    await pool.query('DELETE FROM presensi WHERE id = $1', [presensiId]);
    res.json({
      success: true,
      message: 'Data presensi berhasil dihapus.',
      data: { id: presensiId },
    });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  listPresensi,
  getPresensiById,
  createPresensi,
  updatePresensi,
  deletePresensi,
};
