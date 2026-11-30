const { pool } = require('../config/db');
const {
  AppError,
  VALID_PAYMENT_STATUS,
  parseDynamicFields,
  requireNonEmpty,
  validatePositiveInt,
  validateNonNegativeInt,
} = require('../utils/validation');
const { withTransaction, assertScheduleAccess } = require('../utils/dbHelpers');
const { recomputePayrollForSchedule } = require('../utils/payroll');

const REKAP_GAJI_SELECT = `
  SELECT rg.*,
         u.nama AS nama_asisten,
         u.nomor_induk AS nim_asisten,
         u.email AS email_asisten,
         j.matakuliah,
         j.kelas,
         j.hari,
         j.target_pertemuan,
         (SELECT COUNT(CASE WHEN p.status_kehadiran = 'HADIR' THEN 1 END)::int
          FROM presensi p
          WHERE p.id_jadwal = j.id AND p.id_asisten = rg.id_asisten) AS raw_hadir_count,
         (SELECT COUNT(*)::int
          FROM presensi p
          WHERE p.id_jadwal = j.id AND p.id_asisten = rg.id_asisten AND p.status_kehadiran <> 'BELUM_ABSEN') AS raw_sesi_count
  FROM rekap_gaji rg
  JOIN users u ON u.id = rg.id_asisten
  JOIN jadwal j ON j.id = rg.id_jadwal
`;

/**
 * GET /api/rekap/kehadiran?jadwalId=...&asistenId=...&q=...
 * Returns 8-meeting attendance summary and session logs per schedule & assistant
 * ready for UI display and local PDF/CSV export.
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

    if (req.query.q && String(req.query.q).trim() !== '') {
      const q = `%${String(req.query.q).trim()}%`;
      params.push(q);
      const idx = params.length;
      conditions.push(
        `(j.matakuliah ILIKE $${idx} OR j.kelas ILIKE $${idx} OR j.ruangan ILIKE $${idx} OR u.nama ILIKE $${idx} OR u.nomor_induk ILIKE $${idx})`
      );
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const { rows: jadwalRows } = await pool.query(
      `SELECT j.id, j.matakuliah, j.kelas, j.hari, j.jam_mulai, j.jam_selesai, j.ruangan,
              j.target_pertemuan, u.id AS id_asisten, u.nama AS nama_asisten,
              u.nomor_induk AS nim_asisten, u.email AS email_asisten,
              (SELECT COUNT(CASE WHEN p.status_kehadiran = 'HADIR' THEN 1 END)::int FROM presensi p WHERE p.id_jadwal = j.id) AS total_hadir,
              (SELECT COUNT(CASE WHEN p.status_kehadiran = 'IZIN' THEN 1 END)::int FROM presensi p WHERE p.id_jadwal = j.id) AS total_izin,
              (SELECT COUNT(CASE WHEN p.status_kehadiran = 'SAKIT' THEN 1 END)::int FROM presensi p WHERE p.id_jadwal = j.id) AS total_sakit,
              (SELECT COUNT(*)::int FROM presensi p WHERE p.id_jadwal = j.id AND p.status_kehadiran <> 'BELUM_ABSEN') AS total_sesi_terlaksana
       FROM jadwal j
       JOIN users u ON u.id = j.id_asisten
       ${whereClause}
       ORDER BY u.nama ASC, j.id ASC`,
      params
    );

    const jadwalIds = jadwalRows.map((j) => j.id);
    const sessionsByJadwal = new Map();

    if (jadwalIds.length > 0) {
      const { rows: sessionRows } = await pool.query(
        `SELECT p.id, p.id_jadwal, p.pertemuan_ke,
                COALESCE(jp.tanggal_pertemuan, p.tanggal) AS tanggal,
                p.jam_masuk, p.jam_keluar,
                p.status_kehadiran, p.catatan_kegiatan,
                COALESCE(jp.judul_materi, '') AS materi_titles
         FROM presensi p
         LEFT JOIN jadwal_pertemuan jp
           ON jp.id = p.id_pertemuan
           OR (p.id_pertemuan IS NULL AND jp.id_jadwal = p.id_jadwal AND jp.pertemuan_ke = p.pertemuan_ke)
         WHERE p.id_jadwal = ANY($1::int[]) AND p.status_kehadiran <> 'BELUM_ABSEN'
         ORDER BY p.pertemuan_ke ASC, tanggal ASC`,
        [jadwalIds]
      );

      for (const s of sessionRows) {
        if (!sessionsByJadwal.has(s.id_jadwal)) {
          sessionsByJadwal.set(s.id_jadwal, []);
        }
        sessionsByJadwal.get(s.id_jadwal).push(s);
      }
    }

    const results = jadwalRows.map((j) => ({
      ...j,
      pertemuan_dibayar: Math.min(j.total_hadir, Math.min(Number(j.target_pertemuan || 8), 8)),
      riwayat_presensi: sessionsByJadwal.get(j.id) || [],
    }));

    res.json({ success: true, data: results });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/rekap/gaji?asistenId=...&q=...&status=...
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

    if (req.query.status && String(req.query.status).trim() !== '') {
      const status = String(req.query.status).trim().toUpperCase();
      if (!VALID_PAYMENT_STATUS.includes(status)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Filter status harus BELUM_DIBAYAR atau SUDAH_DIBAYAR.');
      }
      params.push(status);
      conditions.push(`rg.status_pembayaran = $${params.length}`);
    }

    if (req.query.q && String(req.query.q).trim() !== '') {
      const q = `%${String(req.query.q).trim()}%`;
      params.push(q);
      const idx = params.length;
      conditions.push(
        `(u.nama ILIKE $${idx} OR u.nomor_induk ILIKE $${idx} OR j.matakuliah ILIKE $${idx} OR j.kelas ILIKE $${idx} OR rg.periode ILIKE $${idx} OR rg.status_pembayaran ILIKE $${idx})`
      );
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows } = await pool.query(
      `${REKAP_GAJI_SELECT} ${whereClause} ORDER BY rg.id DESC`,
      params
    );

    res.json({ success: true, data: rows });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/rekap/gaji/:id
 */
async function getRekapGajiById(req, res, next) {
  try {
    const gajiId = validatePositiveInt(req.params.id, 'id');
    const { rows: [row] } = await pool.query(
      `${REKAP_GAJI_SELECT} WHERE rg.id = $1`,
      [gajiId]
    );
    if (!row) {
      throw new AppError(404, 'GAJI_NOT_FOUND', 'Data rekap gaji tidak ditemukan.');
    }
    if (req.user.role !== 'ADMIN' && row.id_asisten !== req.user.id) {
      throw new AppError(403, 'FORBIDDEN', 'Anda tidak memiliki akses ke rekap gaji asisten lain.');
    }
    res.json({ success: true, data: row });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/rekap/gaji (ADMIN CRUDS Create/Sync)
 */
async function createRekapGaji(req, res, next) {
  try {
    const jadwalId = validatePositiveInt(req.body.id_jadwal, 'id_jadwal');
    const periode =
      req.body.periode !== undefined ? requireNonEmpty(req.body.periode, 'periode') : 'Semester Ganjil 2026';
    const bonus = req.body.bonus !== undefined ? validateNonNegativeInt(req.body.bonus, 'bonus') : 0;
    const potongan = req.body.potongan !== undefined ? validateNonNegativeInt(req.body.potongan, 'potongan') : 0;
    const statusPembayaran = req.body.status_pembayaran
      ? String(req.body.status_pembayaran).trim().toUpperCase()
      : 'BELUM_DIBAYAR';
    if (!VALID_PAYMENT_STATUS.includes(statusPembayaran)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'status_pembayaran harus BELUM_DIBAYAR atau SUDAH_DIBAYAR.');
    }
    const catatan =
      req.body.catatan !== undefined && req.body.catatan !== null ? String(req.body.catatan).trim() : null;
    const dynamicFields = parseDynamicFields(req.body.dynamic_fields);

    const upserted = await withTransaction(async (client) => {
      const row = await recomputePayrollForSchedule(client, jadwalId, {
        periode,
        bonus,
        potongan,
        status_pembayaran: statusPembayaran,
        catatan,
        dynamic_fields: dynamicFields,
      });
      if (!row) {
        throw new AppError(404, 'JADWAL_NOT_FOUND', 'Jadwal perkuliahan tidak ditemukan.');
      }
      return row;
    });

    const { rows: [enriched] } = await pool.query(`${REKAP_GAJI_SELECT} WHERE rg.id = $1`, [upserted.id]);

    res.status(201).json({
      success: true,
      message: 'Rekap gaji 8 pertemuan berhasil dibuat dan dihitung otomatis.',
      data: enriched,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * PUT /api/rekap/gaji/:id (ADMIN CRUDS Update & Recompute)
 */
async function updateRekapGaji(req, res, next) {
  try {
    const gajiId = validatePositiveInt(req.params.id, 'id');

    const updated = await withTransaction(async (client) => {
      const { rows: [existing] } = await client.query('SELECT * FROM rekap_gaji WHERE id = $1', [gajiId]);
      if (!existing) {
        throw new AppError(404, 'GAJI_NOT_FOUND', 'Data rekap gaji tidak ditemukan.');
      }

      const periode = req.body.periode !== undefined ? requireNonEmpty(req.body.periode, 'periode') : existing.periode;
      const bonus =
        req.body.bonus !== undefined ? validateNonNegativeInt(req.body.bonus, 'bonus') : Number(existing.bonus || 0);
      const potongan =
        req.body.potongan !== undefined
          ? validateNonNegativeInt(req.body.potongan, 'potongan')
          : Number(existing.potongan || 0);
      const statusPembayaran =
        req.body.status_pembayaran !== undefined
          ? String(req.body.status_pembayaran).trim().toUpperCase()
          : existing.status_pembayaran;
      if (!VALID_PAYMENT_STATUS.includes(statusPembayaran)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'status_pembayaran harus BELUM_DIBAYAR atau SUDAH_DIBAYAR.');
      }
      const catatan =
        req.body.catatan !== undefined
          ? req.body.catatan === null
            ? null
            : String(req.body.catatan).trim()
          : existing.catatan;
      const dynamicFields =
        req.body.dynamic_fields !== undefined ? parseDynamicFields(req.body.dynamic_fields) : existing.dynamic_fields;

      return recomputePayrollForSchedule(client, existing.id_jadwal, {
        periode,
        bonus,
        potongan,
        status_pembayaran: statusPembayaran,
        catatan,
        dynamic_fields: dynamicFields,
      });
    });

    const { rows: [enriched] } = await pool.query(`${REKAP_GAJI_SELECT} WHERE rg.id = $1`, [updated.id]);

    res.json({
      success: true,
      message: 'Data rekap gaji berhasil diperbarui dan dihitung ulang.',
      data: enriched,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * PUT /api/rekap/gaji/:id/status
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

    const { rows: [enriched] } = await pool.query(`${REKAP_GAJI_SELECT} WHERE rg.id = $1`, [updated.id]);

    res.json({
      success: true,
      message: `Status pembayaran gaji diperbarui menjadi ${updated.status_pembayaran}.`,
      data: enriched,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * DELETE /api/rekap/gaji/:id (ADMIN CRUDS Delete)
 */
async function deleteRekapGaji(req, res, next) {
  try {
    const gajiId = validatePositiveInt(req.params.id, 'id');
    const { rows: [deleted] } = await pool.query(
      'DELETE FROM rekap_gaji WHERE id = $1 RETURNING id',
      [gajiId]
    );
    if (!deleted) {
      throw new AppError(404, 'GAJI_NOT_FOUND', 'Data rekap gaji tidak ditemukan.');
    }
    res.json({
      success: true,
      message: 'Data rekap gaji berhasil dihapus.',
      data: deleted,
    });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getRekapKehadiran,
  getRekapGaji,
  getRekapGajiById,
  createRekapGaji,
  updateRekapGaji,
  updateStatusPembayaran,
  deleteRekapGaji,
};
