const { pool } = require('../config/db');
const { getWibNow, timeToMinutes } = require('../utils/validation');

/**
 * GET /api/dashboard/asdos (FR-07, FR-08, FR-09)
 * Returns teacher's assigned schedules and evaluates the 2-condition reminder card in WIB.
 */
async function getAsdosDashboard(req, res, next) {
  try {
    const wib = getWibNow();
    const { rows: schedules } = await pool.query(
      `SELECT j.id, j.id_matakuliah, j.hari, j.jam_masuk, j.jam_keluar, j.kelas, j.ruangan,
              m.nama_matakuliah AS matakuliah, m.semester, m.tahun_ajaran, m.sks,
              jp.peran_di_kelas,
              EXISTS(
                SELECT 1 FROM presensi p
                WHERE p.id_jadwal = j.id AND p.id_user = $1 AND p.tanggal = $2
              ) AS sudah_presensi_hari_ini
       FROM jadwal_pengampu jp
       JOIN jadwal j ON j.id = jp.id_jadwal
       JOIN matakuliah m ON m.id = j.id_matakuliah
       WHERE jp.id_user = $1
       ORDER BY
         CASE j.hari
           WHEN 'Senin' THEN 1
           WHEN 'Selasa' THEN 2
           WHEN 'Rabu' THEN 3
           WHEN 'Kamis' THEN 4
           WHEN 'Jumat' THEN 5
           WHEN 'Sabtu' THEN 6
           ELSE 7
         END,
         j.jam_masuk ASC`,
      [req.user.id, wib.tanggal]
    );

    let reminder = null;
    if (!req.user.is_profile_completed) {
      reminder = {
        type: 'COMPLETE_PROFILE',
        title: 'Pengingat',
        message: 'Akun Anda masih baru. Lengkapi profil dan ubah kata sandi Anda!',
        action_label: 'OK',
        action_route: 'profile',
        jadwal_id: null,
      };
    } else {
      const nowMin = timeToMinutes(wib.jam_masuk);
      const upcoming = schedules.find((sch) => {
        if (sch.sudah_presensi_hari_ini) return false;
        if (String(sch.hari).toLowerCase() !== String(wib.hari).toLowerCase()) return false;
        const startMin = timeToMinutes(sch.jam_masuk);
        const diff = startMin - nowMin;
        return diff >= 0 && diff <= 60;
      });

      if (upcoming) {
        reminder = {
          type: 'ATTENDANCE_REMINDER',
          title: 'Pengingat',
          message: 'Terdapat jadwal Asistensi untuk Anda. silahkan Presensi!',
          action_label: 'OK',
          action_route: 'attendance',
          jadwal_id: upcoming.id,
          matakuliah: upcoming.matakuliah,
          jam_masuk: upcoming.jam_masuk,
        };
      }
    }

    res.json({
      success: true,
      data: {
        schedules,
        reminder,
        server_wib: wib,
      },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/dashboard/admin (FR-37, FR-38)
 * Returns attendance summary table (Nama, MK, Kelas, Total Kehadiran) and global salary rates.
 */
async function getAdminDashboard(req, res, next) {
  try {
    const { rows: summaryRows } = await pool.query(
      `SELECT u.id AS id_user,
              u.nama,
              u.status,
              j.id AS id_jadwal,
              m.nama_matakuliah AS matakuliah,
              COALESCE(j.kelas, '-') AS kelas,
              COUNT(p.id)::int AS total_kehadiran
       FROM jadwal_pengampu jp
       JOIN users u ON u.id = jp.id_user
       JOIN jadwal j ON j.id = jp.id_jadwal
       JOIN matakuliah m ON m.id = j.id_matakuliah
       LEFT JOIN presensi p ON p.id_jadwal = j.id AND p.id_user = u.id
       GROUP BY u.id, u.nama, u.status, j.id, m.nama_matakuliah, j.kelas
       ORDER BY u.nama ASC, m.nama_matakuliah ASC`
    );

    const { rows: tarifRows } = await pool.query(
      `SELECT id, status_pengajar, nominal_per_pertemuan, updated_by, updated_at
       FROM tarif_gaji
       ORDER BY CASE WHEN status_pengajar = 'INSTRUKTUR' THEN 1 ELSE 2 END`
    );

    res.json({
      success: true,
      data: {
        attendance_summary: summaryRows,
        tarif_gaji: tarifRows,
      },
    });
  } catch (err) {
    next(err);
  }
}

module.exports = { getAsdosDashboard, getAdminDashboard };
