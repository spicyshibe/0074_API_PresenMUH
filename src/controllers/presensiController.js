const { pool } = require('../config/db');
const {
  AppError,
  VALID_ATTENDANCE_STATUS,
  parseDynamicFields,
  validatePositiveInt,
  normalizeTime,
  validateDateString,
  parsePagination,
  getWibNow,
} = require('../utils/validation');
const { withTransaction, assertScheduleAccess } = require('../utils/dbHelpers');
const { recomputePayrollForSchedule } = require('../utils/payroll');

/**
 * Links 0..N topic IDs belonging to the target schedule in presensi_materi.
 */
async function syncPresensiMateri(client, presensiId, jadwalId, materiIds) {
  await client.query('DELETE FROM presensi_materi WHERE id_presensi = $1', [presensiId]);
  if (!Array.isArray(materiIds) || materiIds.length === 0) return;

  const uniqueIds = [...new Set(materiIds.map((id) => validatePositiveInt(id, 'materi_ids')))];
  const { rows: validRows } = await client.query(
    'SELECT id FROM materi WHERE id_jadwal = $1 AND id = ANY($2::int[])',
    [jadwalId, uniqueIds]
  );
  if (validRows.length !== uniqueIds.length) {
    throw new AppError(400, 'INVALID_MATERI', 'Terdapat materi yang tidak terdaftar pada jadwal ini.');
  }

  for (const mId of uniqueIds) {
    await client.query(
      'INSERT INTO presensi_materi (id_presensi, id_materi) VALUES ($1, $2)',
      [presensiId, mId]
    );
  }
}

/**
 * Batch-fetches linked materi options for a list of presensi IDs.
 */
async function attachMateriToSessions(sessions) {
  if (!sessions.length) return sessions;
  const ids = sessions.map((s) => s.id);
  const { rows: links } = await pool.query(
    `SELECT pm.id_presensi, m.id, m.pertemuan_ke, m.judul_materi
     FROM presensi_materi pm
     JOIN materi m ON m.id = pm.id_materi
     WHERE pm.id_presensi = ANY($1::int[])
     ORDER BY m.pertemuan_ke ASC, m.id ASC`,
    [ids]
  );

  const mapByPresensi = new Map();
  for (const row of links) {
    if (!mapByPresensi.has(row.id_presensi)) {
      mapByPresensi.set(row.id_presensi, []);
    }
    mapByPresensi.get(row.id_presensi).push({
      id: row.id,
      pertemuan_ke: row.pertemuan_ke,
      judul_materi: row.judul_materi,
    });
  }

  return sessions.map((s) => ({
    ...s,
    materi_list: mapByPresensi.get(s.id) || [],
  }));
}

/**
 * GET /api/presensi/prepare/:jadwalId
 * Pre-fills next meeting number, real-time WIB date/time, and available lesson topics.
 */
async function preparePresensi(req, res, next) {
  try {
    const jadwalId = validatePositiveInt(req.params.jadwalId, 'jadwalId');
    const jadwal = await assertScheduleAccess(pool, jadwalId, req.user);

    const { rows: [maxRow] } = await pool.query(
      'SELECT COALESCE(MAX(pertemuan_ke), 0)::int AS last_pertemuan FROM presensi WHERE id_jadwal = $1',
      [jadwalId]
    );

    const { rows: availableMateri } = await pool.query(
      `SELECT id, pertemuan_ke, judul_materi
       FROM materi
       WHERE id_jadwal = $1
       ORDER BY pertemuan_ke ASC, id ASC`,
      [jadwalId]
    );

    const wibNow = getWibNow();
    res.json({
      success: true,
      data: {
        jadwal,
        next_pertemuan_ke: Math.min(maxRow.last_pertemuan + 1, 16),
        server_tanggal: wibNow.tanggal,
        server_jam_masuk: wibNow.jam_masuk,
        available_materi: availableMateri,
      },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/presensi?jadwalId=...&q=...
 */
async function listPresensi(req, res, next) {
  try {
    const { limit, offset, page } = parsePagination(req.query);
    const conditions = [];
    const params = [];

    if (req.query.jadwalId) {
      const jadwalId = validatePositiveInt(req.query.jadwalId, 'jadwalId');
      await assertScheduleAccess(pool, jadwalId, req.user);
      params.push(jadwalId);
      conditions.push(`p.id_jadwal = $${params.length}`);
    } else if (req.user.role === 'ASISTEN') {
      params.push(req.user.id);
      conditions.push(`j.id_asisten = $${params.length}`);
    }

    if (req.query.q && String(req.query.q).trim() !== '') {
      const q = `%${String(req.query.q).trim()}%`;
      params.push(q);
      const idx = params.length;
      conditions.push(
        `(p.tanggal::text ILIKE $${idx}
          OR p.pertemuan_ke::text ILIKE $${idx}
          OR p.status_kehadiran ILIKE $${idx}
          OR p.catatan_kegiatan ILIKE $${idx}
          OR j.matakuliah ILIKE $${idx}
          OR j.kelas ILIKE $${idx}
          OR u.nama ILIKE $${idx}
          OR EXISTS (
            SELECT 1 FROM presensi_materi pm2
            JOIN materi m2 ON m2.id = pm2.id_materi
            WHERE pm2.id_presensi = p.id AND m2.judul_materi ILIKE $${idx}
          ))`
      );
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows: [countRow] } = await pool.query(
      `SELECT COUNT(*)::int AS total
       FROM presensi p
       JOIN jadwal j ON j.id = p.id_jadwal
       JOIN users u ON u.id = p.id_asisten
       ${whereClause}`,
      params
    );

    params.push(limit, offset);
    const { rows } = await pool.query(
      `SELECT p.*,
              j.matakuliah,
              j.kelas,
              j.ruangan,
              u.nama AS nama_asisten,
              u.nomor_induk AS nim_asisten
       FROM presensi p
       JOIN jadwal j ON j.id = p.id_jadwal
       JOIN users u ON u.id = p.id_asisten
       ${whereClause}
       ORDER BY p.tanggal DESC, p.pertemuan_ke DESC, p.id DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    const enriched = await attachMateriToSessions(rows);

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
 * GET /api/presensi/:id
 */
async function getPresensiById(req, res, next) {
  try {
    const presensiId = validatePositiveInt(req.params.id, 'id');
    const { rows: [session] } = await pool.query(
      `SELECT p.*, j.matakuliah, j.kelas, j.ruangan,
              u.nama AS nama_asisten, u.nomor_induk AS nim_asisten
       FROM presensi p
       JOIN jadwal j ON j.id = p.id_jadwal
       JOIN users u ON u.id = p.id_asisten
       WHERE p.id = $1`,
      [presensiId]
    );
    if (!session) {
      throw new AppError(404, 'PRESENSI_NOT_FOUND', 'Catatan presensi asisten tidak ditemukan.');
    }
    await assertScheduleAccess(pool, session.id_jadwal, req.user);

    const [enriched] = await attachMateriToSessions([session]);
    res.json({ success: true, data: enriched });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/presensi
 * Office-style assistant attendance check-in inside an ACID transaction; updates 8-meeting payroll.
 */
async function createPresensi(req, res, next) {
  try {
    const jadwalId = validatePositiveInt(req.body.id_jadwal, 'id_jadwal');
    const pertemuanKe = validatePositiveInt(req.body.pertemuan_ke, 'pertemuan_ke');
    if (pertemuanKe > 16) {
      throw new AppError(400, 'VALIDATION_ERROR', 'pertemuan_ke maksimal 16.');
    }

    const wibNow = getWibNow();
    const tanggal = req.body.tanggal ? validateDateString(req.body.tanggal, 'tanggal') : wibNow.tanggal;
    const jamMasuk = req.body.jam_masuk ? normalizeTime(req.body.jam_masuk, 'jam_masuk') : wibNow.jam_masuk;
    const rawJamKeluar = req.body.jam_keluar;
    const jamKeluar =
      rawJamKeluar !== undefined && rawJamKeluar !== null && String(rawJamKeluar).trim() !== ''
        ? normalizeTime(rawJamKeluar, 'jam_keluar')
        : null;
    if (jamKeluar && jamKeluar <= jamMasuk) {
      throw new AppError(400, 'INVALID_TIME_RANGE', 'Jam keluar harus lebih besar dari jam masuk.');
    }

    const statusKehadiran = String(req.body.status_kehadiran || 'HADIR').trim().toUpperCase();
    if (!VALID_ATTENDANCE_STATUS.includes(statusKehadiran)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'status_kehadiran harus HADIR, IZIN, atau SAKIT.');
    }

    const catatan =
      req.body.catatan_kegiatan !== undefined && req.body.catatan_kegiatan !== null
        ? String(req.body.catatan_kegiatan).trim()
        : null;
    const dynamicFields = parseDynamicFields(req.body.dynamic_fields);
    const materiIds = req.body.materi_ids || [];

    const created = await withTransaction(async (client) => {
      const jadwal = await assertScheduleAccess(client, jadwalId, req.user);

      const { rows: [session] } = await client.query(
        `INSERT INTO presensi
         (id_jadwal, id_asisten, pertemuan_ke, tanggal, jam_masuk, jam_keluar, status_kehadiran, catatan_kegiatan, dynamic_fields)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
         RETURNING *`,
        [
          jadwalId,
          jadwal.id_asisten,
          pertemuanKe,
          tanggal,
          jamMasuk,
          jamKeluar,
          statusKehadiran,
          catatan,
          dynamicFields ? JSON.stringify(dynamicFields) : null,
        ]
      );

      await syncPresensiMateri(client, session.id, jadwalId, materiIds);
      await recomputePayrollForSchedule(client, jadwalId);
      return session;
    });

    const [enriched] = await attachMateriToSessions([created]);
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
 */
async function updatePresensi(req, res, next) {
  try {
    const presensiId = validatePositiveInt(req.params.id, 'id');

    const updated = await withTransaction(async (client) => {
      const { rows: [existing] } = await client.query('SELECT * FROM presensi WHERE id = $1', [presensiId]);
      if (!existing) {
        throw new AppError(404, 'PRESENSI_NOT_FOUND', 'Catatan presensi asisten tidak ditemukan.');
      }
      await assertScheduleAccess(client, existing.id_jadwal, req.user);

      const pertemuanKe =
        req.body.pertemuan_ke !== undefined
          ? validatePositiveInt(req.body.pertemuan_ke, 'pertemuan_ke')
          : existing.pertemuan_ke;
      if (pertemuanKe > 16) {
        throw new AppError(400, 'VALIDATION_ERROR', 'pertemuan_ke maksimal 16.');
      }

      const tanggal = req.body.tanggal !== undefined ? validateDateString(req.body.tanggal, 'tanggal') : existing.tanggal;
      const jamMasuk = req.body.jam_masuk !== undefined ? normalizeTime(req.body.jam_masuk, 'jam_masuk') : existing.jam_masuk;
      let jamKeluar = existing.jam_keluar;
      if (req.body.jam_keluar !== undefined) {
        jamKeluar =
          req.body.jam_keluar === null || String(req.body.jam_keluar).trim() === ''
            ? null
            : normalizeTime(req.body.jam_keluar, 'jam_keluar');
      }
      if (jamKeluar && jamKeluar <= jamMasuk) {
        throw new AppError(400, 'INVALID_TIME_RANGE', 'Jam keluar harus lebih besar dari jam masuk.');
      }

      const statusKehadiran =
        req.body.status_kehadiran !== undefined
          ? String(req.body.status_kehadiran).trim().toUpperCase()
          : existing.status_kehadiran;
      if (!VALID_ATTENDANCE_STATUS.includes(statusKehadiran)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'status_kehadiran harus HADIR, IZIN, atau SAKIT.');
      }

      const catatan =
        req.body.catatan_kegiatan !== undefined
          ? req.body.catatan_kegiatan === null
            ? null
            : String(req.body.catatan_kegiatan).trim()
          : existing.catatan_kegiatan;
      const dynamicFields =
        req.body.dynamic_fields !== undefined
          ? parseDynamicFields(req.body.dynamic_fields)
          : existing.dynamic_fields;

      const { rows: [session] } = await client.query(
        `UPDATE presensi
         SET pertemuan_ke = $1, tanggal = $2, jam_masuk = $3, jam_keluar = $4,
             status_kehadiran = $5, catatan_kegiatan = $6, dynamic_fields = $7::jsonb
         WHERE id = $8
         RETURNING *`,
        [
          pertemuanKe,
          tanggal,
          jamMasuk,
          jamKeluar,
          statusKehadiran,
          catatan,
          dynamicFields ? JSON.stringify(dynamicFields) : null,
          presensiId,
        ]
      );

      if (req.body.materi_ids !== undefined) {
        await syncPresensiMateri(client, presensiId, existing.id_jadwal, req.body.materi_ids);
      }

      await recomputePayrollForSchedule(client, existing.id_jadwal);
      return session;
    });

    const [enriched] = await attachMateriToSessions([updated]);
    res.json({
      success: true,
      message: 'Catatan presensi asisten berhasil diperbarui dan rekap gaji disinkronkan.',
      data: enriched,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * DELETE /api/presensi/:id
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

      await client.query('DELETE FROM presensi WHERE id = $1', [presensiId]);
      await recomputePayrollForSchedule(client, existing.id_jadwal);
    });

    res.json({
      success: true,
      message: 'Catatan presensi berhasil dihapus dan rekap gaji diperbarui.',
    });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  preparePresensi,
  listPresensi,
  getPresensiById,
  createPresensi,
  updatePresensi,
  deletePresensi,
};
