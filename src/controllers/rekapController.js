const { pool } = require('../config/db');
const {
  AppError,
  VALID_PAYMENT_STATUS,
  validatePositiveInt,
} = require('../utils/validation');
const { assertScheduleAccess } = require('../utils/dbHelpers');

/**
 * GET /api/rekap/kehadiran?jadwalId=... (BR-05, FR-50..54)
 * Returns deterministic attendance recapitulation per schedule and per enrolled student
 * ready for UI display and PDF/CSV export.
 */
async function getRekapKehadiran(req, res, next) {
  try {
    const conditions = [];
    const params = [];

    if (req.query.jadwalId) {
      const jadwalId = validatePositiveInt(req.query.jadwalId, 'jadwalId');
      await assertScheduleAccess(pool, jadwalId, req.user);
      params.push(jadwalId);
      conditions.push(`j.id = $${params.length}`);
    } else if (req.user.role === 'ASISTEN') {
      params.push(req.user.id);
      conditions.push(`j.id_asisten = $${params.length}`);
    } else if (req.user.role === 'ADMIN' && req.query.asistenId) {
      params.push(validatePositiveInt(req.query.asistenId, 'asistenId'));
      conditions.push(`j.id_asisten = $${params.length}`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const { rows: jadwalRows } = await pool.query(
      `SELECT j.id, j.matakuliah, j.kelas, j.hari, j.jam_mulai, j.jam_selesai, j.ruangan,
              j.target_pertemuan, u.id AS id_asisten, u.nama AS nama_asisten, u.nomor_induk AS nim_asisten,
              (SELECT COUNT(*)::int FROM presensi p WHERE p.id_jadwal = j.id) AS total_pertemuan_terlaksana
       FROM jadwal j
       JOIN users u ON u.id = j.id_asisten
       ${whereClause}
       ORDER BY j.id ASC`,
      params
    );

    const results = [];
    for (const j of jadwalRows) {
      const { rows: siswaSummary } = await pool.query(
        `SELECT u.id AS id_siswa,
                u.nama AS nama_siswa,
                u.nomor_induk AS nim_siswa,
                e.status AS status_enrollment,
                COUNT(CASE WHEN pd.status_kehadiran = 'HADIR' THEN 1 END)::int AS total_hadir,
                COUNT(CASE WHEN pd.status_kehadiran = 'IZIN' THEN 1 END)::int AS total_izin,
                COUNT(CASE WHEN pd.status_kehadiran = 'SAKIT' THEN 1 END)::int AS total_sakit,
                COUNT(CASE WHEN pd.status_kehadiran = 'ALPA' THEN 1 END)::int AS total_alpa
         FROM enrollments e
         JOIN users u ON u.id = e.id_siswa
         LEFT JOIN presensi p ON p.id_jadwal = e.id_jadwal
         LEFT JOIN presensi_detail pd ON pd.id_presensi = p.id AND pd.id_siswa = u.id
         WHERE e.id_jadwal = $1
         GROUP BY u.id, u.nama, u.nomor_induk, e.status
         ORDER BY u.nama ASC`,
        [j.id]
      );
      results.push({
        ...j,
        siswa_summary: siswaSummary,
      });
    }

    res.json({ success: true, data: results });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/rekap/gaji?asistenId=... (FR-46, FR-47, FR-48, BR-04)
 * Returns deterministic 8-meeting capped IDR payroll records.
 */
async function getRekapGaji(req, res, next) {
  try {
    const conditions = [];
    const params = [];

    if (req.user.role === 'ASISTEN') {
      params.push(req.user.id);
      conditions.push(`rg.id_asisten = $${params.length}`);
    } else if (req.user.role === 'ADMIN' && req.query.asistenId) {
      params.push(validatePositiveInt(req.query.asistenId, 'asistenId'));
      conditions.push(`rg.id_asisten = $${params.length}`);
    }

    if (req.query.q && String(req.query.q).trim() !== '') {
      const q = `%${String(req.query.q).trim()}%`;
      params.push(q);
      const idx = params.length;
      conditions.push(`(u.nama ILIKE $${idx} OR u.nomor_induk ILIKE $${idx} OR j.matakuliah ILIKE $${idx} OR rg.status_pembayaran ILIKE $${idx})`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows } = await pool.query(
      `SELECT rg.*,
              u.nama AS nama_asisten,
              u.nomor_induk AS nim_asisten,
              j.matakuliah,
              j.kelas,
              j.target_pertemuan,
              (SELECT COUNT(*)::int FROM presensi p WHERE p.id_jadwal = j.id AND p.id_asisten = rg.id_asisten) AS raw_sesi_count
       FROM rekap_gaji rg
       JOIN users u ON u.id = rg.id_asisten
       JOIN jadwal j ON j.id = rg.id_jadwal
       ${whereClause}
       ORDER BY rg.id DESC`,
      params
    );

    res.json({ success: true, data: rows });
  } catch (err) {
    next(err);
  }
}

/**
 * PUT /api/rekap/gaji/:id/status (FR-49)
 */
async function updateStatusPembayaran(req, res, next) {
  try {
    const gajiId = validatePositiveInt(req.params.id, 'id');
    const status = String(req.body.status_pembayaran || '').trim().toUpperCase();
    if (!VALID_PAYMENT_STATUS.includes(status)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'status_pembayaran harus BELUM_DIBAYAR atau SUDAH_DIBAYAR.');
    }

    const { rows: [updated] } = await pool.query(
      `UPDATE rekap_gaji
       SET status_pembayaran = $1
       WHERE id = $2
       RETURNING *`,
      [status, gajiId]
    );
    if (!updated) {
      throw new AppError(404, 'GAJI_NOT_FOUND', 'Data rekap gaji tidak ditemukan.');
    }

    res.json({
      success: true,
      message: `Status pembayaran gaji diperbarui menjadi ${updated.status_pembayaran}.`,
      data: updated,
    });
  } catch (err) {
    next(err);
  }
}

module.exports = { getRekapKehadiran, getRekapGaji, updateStatusPembayaran };
