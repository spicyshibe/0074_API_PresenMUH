const { pool } = require('../config/db');
const { validatePositiveInt } = require('../utils/validation');

/**
 * GET /api/siswa/jadwal (FR-55)
 * Read-only view of classes enrolled by the authenticated SISWA (showing AKTIF/NONAKTIF).
 */
async function getMyClasses(req, res, next) {
  try {
    const { rows } = await pool.query(
      `SELECT e.id AS enrollment_id,
              e.status AS status_enrollment,
              e.tanggal_enroll,
              e.catatan_enroll,
              j.id AS id_jadwal,
              j.matakuliah,
              j.kelas,
              j.hari,
              j.jam_mulai,
              j.jam_selesai,
              j.ruangan,
              j.target_pertemuan,
              u.nama AS nama_asisten
       FROM enrollments e
       JOIN jadwal j ON j.id = e.id_jadwal
       JOIN users u ON u.id = j.id_asisten
       WHERE e.id_siswa = $1
       ORDER BY j.hari ASC, j.jam_mulai ASC`,
      [req.user.id]
    );

    res.json({ success: true, data: rows });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/siswa/presensi?jadwalId=... (FR-56)
 * Read-only view of personal attendance history for the authenticated SISWA.
 */
async function getMyAttendanceHistory(req, res, next) {
  try {
    const params = [req.user.id];
    let jadwalFilter = '';
    if (req.query.jadwalId) {
      params.push(validatePositiveInt(req.query.jadwalId, 'jadwalId'));
      jadwalFilter = `AND p.id_jadwal = $${params.length}`;
    }

    const { rows } = await pool.query(
      `SELECT pd.id,
              pd.status_kehadiran,
              pd.keterangan,
              p.id AS id_presensi,
              p.id_jadwal,
              p.pertemuan_ke,
              p.tanggal,
              p.jam_masuk,
              p.catatan_kegiatan,
              j.matakuliah,
              j.kelas,
              u.nama AS nama_asisten
       FROM presensi_detail pd
       JOIN presensi p ON p.id = pd.id_presensi
       JOIN jadwal j ON j.id = p.id_jadwal
       JOIN users u ON u.id = p.id_asisten
       WHERE pd.id_siswa = $1 ${jadwalFilter}
       ORDER BY p.tanggal DESC, p.pertemuan_ke DESC`,
      params
    );

    res.json({ success: true, data: rows });
  } catch (err) {
    next(err);
  }
}

module.exports = { getMyClasses, getMyAttendanceHistory };
