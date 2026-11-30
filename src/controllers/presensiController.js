const { pool } = require('../config/db');
const {
  AppError,
  VALID_ATTENDANCE_STATUS,
  validatePositiveInt,
  normalizeTime,
  parsePagination,
} = require('../utils/validation');
const { withTransaction, assertScheduleAccess } = require('../utils/dbHelpers');
const { recomputePayrollForSchedule } = require('../utils/payroll');
const { syncMeetingAndPresensiSlots } = require('../utils/scheduleMeetings');

const PRESENSI_JOIN_SELECT = `
  SELECT p.id, p.id_jadwal, p.id_asisten, p.id_pertemuan, p.pertemuan_ke,
         COALESCE(jp.tanggal_pertemuan, p.tanggal) AS tanggal,
         p.jam_masuk, p.jam_keluar, p.status_kehadiran, p.catatan_kegiatan,
         p.created_at, p.updated_at,
         j.matakuliah, j.kelas,
         COALESCE(jp.ruangan, j.ruangan) AS ruangan,
         jp.hari AS hari_pertemuan,
         jp.jam_mulai AS jadwal_jam_mulai,
         jp.jam_selesai AS jadwal_jam_selesai,
         COALESCE(jp.judul_materi, '') AS judul_materi,
         jp.deskripsi_materi,
         jp.catatan_perubahan,
         u.nama AS nama_asisten,
         u.nomor_induk AS nim_asisten
  FROM presensi p
  JOIN jadwal j ON j.id = p.id_jadwal
  JOIN users u ON u.id = p.id_asisten
  LEFT JOIN jadwal_pertemuan jp
    ON jp.id = p.id_pertemuan
    OR (p.id_pertemuan IS NULL AND jp.id_jadwal = p.id_jadwal AND jp.pertemuan_ke = p.pertemuan_ke)
`;

function resolveAttendanceFields(body, existing, minJamMulai = null) {
  const rawStatus = body.status_kehadiran !== undefined ? body.status_kehadiran : existing?.status_kehadiran;
  const statusKehadiran = String(rawStatus || 'HADIR').trim().toUpperCase();
  if (!VALID_ATTENDANCE_STATUS.includes(statusKehadiran)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'status_kehadiran harus BELUM_ABSEN, HADIR, IZIN, atau SAKIT.');
  }

  if (statusKehadiran === 'BELUM_ABSEN') {
    return { statusKehadiran, jamMasuk: null, jamKeluar: null, catatan: null };
  }

  const rawMasuk = body.jam_masuk !== undefined ? body.jam_masuk : existing?.jam_masuk;
  const jamMasuk =
    rawMasuk !== undefined && rawMasuk !== null && String(rawMasuk).trim() !== ''
      ? normalizeTime(rawMasuk, 'jam_masuk')
      : null;

  if (statusKehadiran === 'HADIR' && !jamMasuk) {
    throw new AppError(400, 'VALIDATION_ERROR', 'jam_masuk wajib diisi untuk status HADIR.');
  }

  if (jamMasuk && minJamMulai) {
    const normalizedMinMulai = normalizeTime(minJamMulai, 'jam_mulai');
    if (jamMasuk < normalizedMinMulai) {
      throw new AppError(
        400,
        'INVALID_TIME_RANGE',
        `Jam masuk tidak boleh kurang dari jam mulai sesi (${normalizedMinMulai.slice(0, 5)} WIB).`
      );
    }
  }

  const rawKeluar = body.jam_keluar !== undefined ? body.jam_keluar : existing?.jam_keluar;
  const jamKeluar =
    rawKeluar !== undefined && rawKeluar !== null && String(rawKeluar).trim() !== ''
      ? normalizeTime(rawKeluar, 'jam_keluar')
      : null;

  if (jamMasuk && jamKeluar && jamKeluar <= jamMasuk) {
    throw new AppError(400, 'INVALID_TIME_RANGE', 'Jam keluar harus lebih besar dari jam masuk.');
  }

  const rawCatatan = body.catatan_kegiatan !== undefined ? body.catatan_kegiatan : existing?.catatan_kegiatan;
  const catatan =
    rawCatatan !== undefined && rawCatatan !== null && String(rawCatatan).trim() !== ''
      ? String(rawCatatan).trim()
      : null;

  return { statusKehadiran, jamMasuk, jamKeluar, catatan };
}

/**
 * GET /api/presensi?jadwalId=...&q=...
 */
async function listPresensi(req, res, next) {
  try {
    const { limit, offset, page } = parsePagination(req.query);
    const conditions = [];
    const params = [];
    let hasJadwalFilter = false;

    if (req.query.jadwalId) {
      const jadwalId = validatePositiveInt(req.query.jadwalId, 'jadwalId');
      const jadwal = await assertScheduleAccess(pool, jadwalId, req.user);
      await syncMeetingAndPresensiSlots(pool, jadwal);
      params.push(jadwalId);
      conditions.push(`p.id_jadwal = $${params.length}`);
      hasJadwalFilter = true;
    } else if (req.user.role === 'ASISTEN') {
      params.push(req.user.id);
      conditions.push(`j.id_asisten = $${params.length}`);
    }

    if (req.query.q && String(req.query.q).trim() !== '') {
      const q = `%${String(req.query.q).trim()}%`;
      params.push(q);
      const idx = params.length;
      conditions.push(
        `(p.pertemuan_ke::text ILIKE $${idx}
          OR COALESCE(jp.tanggal_pertemuan, p.tanggal)::text ILIKE $${idx}
          OR p.status_kehadiran ILIKE $${idx}
          OR p.catatan_kegiatan ILIKE $${idx}
          OR jp.judul_materi ILIKE $${idx}
          OR j.matakuliah ILIKE $${idx}
          OR j.kelas ILIKE $${idx}
          OR u.nama ILIKE $${idx})`
      );
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows: [countRow] } = await pool.query(
      `SELECT COUNT(*)::int AS total
       FROM presensi p
       JOIN jadwal j ON j.id = p.id_jadwal
       JOIN users u ON u.id = p.id_asisten
       LEFT JOIN jadwal_pertemuan jp
         ON jp.id = p.id_pertemuan
         OR (p.id_pertemuan IS NULL AND jp.id_jadwal = p.id_jadwal AND jp.pertemuan_ke = p.pertemuan_ke)
       ${whereClause}`,
      params
    );

    const orderBy = hasJadwalFilter
      ? 'ORDER BY p.pertemuan_ke ASC'
      : 'ORDER BY p.id_jadwal ASC, p.pertemuan_ke ASC';

    params.push(limit, offset);
    const { rows } = await pool.query(
      `${PRESENSI_JOIN_SELECT}
       ${whereClause}
       ${orderBy}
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
 * GET /api/presensi/:id
 */
async function getPresensiById(req, res, next) {
  try {
    const presensiId = validatePositiveInt(req.params.id, 'id');
    const { rows: [session] } = await pool.query(
      `${PRESENSI_JOIN_SELECT} WHERE p.id = $1`,
      [presensiId]
    );
    if (!session) {
      throw new AppError(404, 'PRESENSI_NOT_FOUND', 'Catatan presensi asisten tidak ditemukan.');
    }
    await assertScheduleAccess(pool, session.id_jadwal, req.user);

    res.json({ success: true, data: session });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/presensi (Fallback upsert synchronized to jadwal_pertemuan)
 */
async function createPresensi(req, res, next) {
  try {
    const jadwalId = validatePositiveInt(req.body.id_jadwal, 'id_jadwal');
    const pertemuanKe = validatePositiveInt(req.body.pertemuan_ke, 'pertemuan_ke');
    if (pertemuanKe > 16) {
      throw new AppError(400, 'VALIDATION_ERROR', 'pertemuan_ke maksimal 16.');
    }

    const savedId = await withTransaction(async (client) => {
      const jadwal = await assertScheduleAccess(client, jadwalId, req.user);
      const { rows: [jp] } = await client.query(
        'SELECT id, tanggal_pertemuan, jam_mulai FROM jadwal_pertemuan WHERE id_jadwal = $1 AND pertemuan_ke = $2',
        [jadwalId, pertemuanKe]
      );
      if (!jp) {
        throw new AppError(404, 'PERTEMUAN_NOT_FOUND', `Sesi Pertemuan ${pertemuanKe} belum terdaftar pada Atur Pertemuan.`);
      }
      const parsed = resolveAttendanceFields(req.body, null, jp.jam_mulai || jadwal.jam_mulai);

      const { rows: [session] } = await client.query(
        `INSERT INTO presensi
           (id_jadwal, id_asisten, id_pertemuan, pertemuan_ke, tanggal, jam_masuk, jam_keluar, status_kehadiran, catatan_kegiatan)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (id_jadwal, pertemuan_ke) DO UPDATE
         SET id_pertemuan = EXCLUDED.id_pertemuan,
             id_asisten = EXCLUDED.id_asisten,
             tanggal = EXCLUDED.tanggal,
             jam_masuk = EXCLUDED.jam_masuk,
             jam_keluar = EXCLUDED.jam_keluar,
             status_kehadiran = EXCLUDED.status_kehadiran,
             catatan_kegiatan = EXCLUDED.catatan_kegiatan
         RETURNING id`,
        [
          jadwalId,
          jadwal.id_asisten,
          jp.id,
          pertemuanKe,
          jp.tanggal_pertemuan,
          parsed.jamMasuk,
          parsed.jamKeluar,
          parsed.statusKehadiran,
          parsed.catatan,
        ]
      );

      await recomputePayrollForSchedule(client, jadwalId);
      return session.id;
    });

    const { rows: [enriched] } = await pool.query(`${PRESENSI_JOIN_SELECT} WHERE p.id = $1`, [savedId]);
    res.status(201).json({
      success: true,
      message: 'Presensi asisten berhasil disimpan dan rekap gaji diperbarui.',
      data: enriched,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * PUT /api/presensi/:id
 * Updates only status_kehadiran, jam_masuk, jam_keluar, and catatan_kegiatan;
 * tanggal stays automatically synchronized with jadwal_pertemuan.tanggal_pertemuan.
 */
async function updatePresensi(req, res, next) {
  try {
    const presensiId = validatePositiveInt(req.params.id, 'id');

    const updatedId = await withTransaction(async (client) => {
      const { rows: [existing] } = await client.query('SELECT * FROM presensi WHERE id = $1', [presensiId]);
      if (!existing) {
        throw new AppError(404, 'PRESENSI_NOT_FOUND', 'Catatan presensi asisten tidak ditemukan.');
      }
      const jadwal = await assertScheduleAccess(client, existing.id_jadwal, req.user);

      const { rows: [jp] } = await client.query(
        `SELECT id, tanggal_pertemuan, jam_mulai
         FROM jadwal_pertemuan
         WHERE id = $1 OR (id_jadwal = $2 AND pertemuan_ke = $3)
         LIMIT 1`,
        [existing.id_pertemuan, existing.id_jadwal, existing.pertemuan_ke]
      );
      const syncedTanggal = jp ? jp.tanggal_pertemuan : existing.tanggal;
      const minJamMulai = jp ? jp.jam_mulai : jadwal.jam_mulai;
      const parsed = resolveAttendanceFields(req.body, existing, minJamMulai);

      await client.query(
        `UPDATE presensi
         SET id_pertemuan = $1,
             tanggal = $2,
             jam_masuk = $3,
             jam_keluar = $4,
             status_kehadiran = $5,
             catatan_kegiatan = $6
         WHERE id = $7`,
        [
          jp ? jp.id : existing.id_pertemuan,
          syncedTanggal,
          parsed.jamMasuk,
          parsed.jamKeluar,
          parsed.statusKehadiran,
          parsed.catatan,
          presensiId,
        ]
      );

      await recomputePayrollForSchedule(client, existing.id_jadwal);
      return presensiId;
    });

    const { rows: [enriched] } = await pool.query(`${PRESENSI_JOIN_SELECT} WHERE p.id = $1`, [updatedId]);
    res.json({
      success: true,
      message: 'Presensi asisten berhasil diperbarui dan rekap gaji disinkronkan.',
      data: enriched,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * DELETE /api/presensi/:id
 * Resets an auto-generated meeting attendance row back to BELUM_ABSEN and recalculates payroll.
 */
async function deletePresensi(req, res, next) {
  try {
    const presensiId = validatePositiveInt(req.params.id, 'id');

    await withTransaction(async (client) => {
      const { rows: [existing] } = await client.query('SELECT id, id_jadwal FROM presensi WHERE id = $1', [presensiId]);
      if (!existing) {
        throw new AppError(404, 'PRESENSI_NOT_FOUND', 'Catatan presensi asisten tidak ditemukan.');
      }
      await assertScheduleAccess(client, existing.id_jadwal, req.user);

      await client.query(
        `UPDATE presensi
         SET status_kehadiran = 'BELUM_ABSEN',
             jam_masuk = NULL,
             jam_keluar = NULL,
             catatan_kegiatan = NULL
         WHERE id = $1`,
        [presensiId]
      );
      await recomputePayrollForSchedule(client, existing.id_jadwal);
    });

    res.json({
      success: true,
      message: 'Presensi pertemuan berhasil direset ke BELUM_ABSEN dan rekap gaji diperbarui.',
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
