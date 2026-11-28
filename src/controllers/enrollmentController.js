const { pool } = require('../config/db');
const {
  AppError,
  VALID_ENROLL_STATUS,
  validatePositiveInt,
  parsePagination,
} = require('../utils/validation');
const { assertScheduleAccess } = require('../utils/dbHelpers');

/**
 * GET /api/enrollments?jadwalId=...&status=AKTIF|NONAKTIF&q=... (FR-18, FR-21)
 */
async function listEnrollments(req, res, next) {
  try {
    const { limit, offset, page } = parsePagination(req.query);
    const conditions = [];
    const params = [];

    if (req.query.jadwalId) {
      const jadwalId = validatePositiveInt(req.query.jadwalId, 'jadwalId');
      await assertScheduleAccess(pool, jadwalId, req.user);
      params.push(jadwalId);
      conditions.push(`e.id_jadwal = $${params.length}`);
    } else if (req.user.role === 'ASISTEN') {
      params.push(req.user.id);
      conditions.push(`j.id_asisten = $${params.length}`);
    }

    if (req.query.status) {
      const st = String(req.query.status).trim().toUpperCase();
      if (!VALID_ENROLL_STATUS.includes(st)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Status enrollment harus NONAKTIF atau AKTIF.');
      }
      params.push(st);
      conditions.push(`e.status = $${params.length}`);
    }

    if (req.query.q && String(req.query.q).trim() !== '') {
      const q = `%${String(req.query.q).trim()}%`;
      params.push(q);
      const idx = params.length;
      conditions.push(`(u.nama ILIKE $${idx} OR u.nomor_induk ILIKE $${idx} OR e.status ILIKE $${idx} OR j.matakuliah ILIKE $${idx})`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows: [countRow] } = await pool.query(
      `SELECT COUNT(*)::int AS total
       FROM enrollments e
       JOIN users u ON u.id = e.id_siswa
       JOIN jadwal j ON j.id = e.id_jadwal
       ${whereClause}`,
      params
    );

    params.push(limit, offset);
    const { rows } = await pool.query(
      `SELECT e.*,
              u.nama AS nama_siswa,
              u.nomor_induk AS nim_siswa,
              u.email AS email_siswa,
              j.matakuliah,
              j.kelas
       FROM enrollments e
       JOIN users u ON u.id = e.id_siswa
       JOIN jadwal j ON j.id = e.id_jadwal
       ${whereClause}
       ORDER BY e.id DESC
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
 * POST /api/enrollments (FR-16, FR-17, FR-22, BR-01)
 * Mandatory default status is ALWAYS 'NONAKTIF' on creation.
 */
async function createEnrollment(req, res, next) {
  try {
    const idSiswa = validatePositiveInt(req.body.id_siswa, 'id_siswa');
    const idJadwal = validatePositiveInt(req.body.id_jadwal, 'id_jadwal');
    const catatan =
      req.body.catatan_enroll !== undefined && req.body.catatan_enroll !== null
        ? String(req.body.catatan_enroll).trim()
        : null;

    const { rows: [siswa] } = await pool.query('SELECT id, role FROM users WHERE id = $1', [idSiswa]);
    if (!siswa || siswa.role !== 'SISWA') {
      throw new AppError(400, 'INVALID_SISWA', 'Pengguna yang didaftarkan harus memiliki peran SISWA.');
    }

    const { rows: [jadwal] } = await pool.query('SELECT id FROM jadwal WHERE id = $1', [idJadwal]);
    if (!jadwal) {
      throw new AppError(404, 'JADWAL_NOT_FOUND', 'Jadwal perkuliahan tidak ditemukan.');
    }

    // Force 'NONAKTIF' default per BR-01 / FR-17
    const { rows: [created] } = await pool.query(
      `INSERT INTO enrollments (id_siswa, id_jadwal, status, catatan_enroll)
       VALUES ($1, $2, 'NONAKTIF', $3)
       RETURNING *`,
      [idSiswa, idJadwal, catatan]
    );

    res.status(201).json({
      success: true,
      message: 'Siswa berhasil di-enroll ke kelas dengan status default NONAKTIF.',
      data: created,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * PUT /api/enrollments/:id (FR-19)
 */
async function updateEnrollment(req, res, next) {
  try {
    const enrollId = validatePositiveInt(req.params.id, 'id');
    const { rows: [existing] } = await pool.query('SELECT * FROM enrollments WHERE id = $1', [enrollId]);
    if (!existing) {
      throw new AppError(404, 'ENROLLMENT_NOT_FOUND', 'Data enrollment tidak ditemukan.');
    }

    let status = existing.status;
    if (req.body.status !== undefined) {
      status = String(req.body.status).trim().toUpperCase();
      if (!VALID_ENROLL_STATUS.includes(status)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Status enrollment harus NONAKTIF atau AKTIF.');
      }
    }

    const catatan =
      req.body.catatan_enroll !== undefined
        ? (req.body.catatan_enroll === null ? null : String(req.body.catatan_enroll).trim())
        : existing.catatan_enroll;

    const { rows: [updated] } = await pool.query(
      `UPDATE enrollments
       SET status = $1, catatan_enroll = $2
       WHERE id = $3
       RETURNING *`,
      [status, catatan, enrollId]
    );

    res.json({
      success: true,
      message: `Status enrollment berhasil diubah menjadi ${updated.status}.`,
      data: updated,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * DELETE /api/enrollments/:id (FR-20)
 */
async function deleteEnrollment(req, res, next) {
  try {
    const enrollId = validatePositiveInt(req.params.id, 'id');
    const { rows: [deleted] } = await pool.query(
      'DELETE FROM enrollments WHERE id = $1 RETURNING id',
      [enrollId]
    );
    if (!deleted) {
      throw new AppError(404, 'ENROLLMENT_NOT_FOUND', 'Data enrollment tidak ditemukan.');
    }

    res.json({
      success: true,
      message: 'Siswa berhasil dihapus (unenroll) dari kelas.',
    });
  } catch (err) {
    next(err);
  }
}

module.exports = { listEnrollments, createEnrollment, updateEnrollment, deleteEnrollment };
