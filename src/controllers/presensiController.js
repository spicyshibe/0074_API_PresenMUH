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
 * Shared validator for linking 0..N materi IDs belonging to the target schedule (BR-03).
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
 * GET /api/presensi/prepare/:jadwalId (FR-38, FR-39, BR-01, BR-02)
 * Pre-fills next meeting number, current WIB date/time, ONLY AKTIF enrolled students,
 * and available lesson topics for the selected schedule.
 */
async function preparePresensi(req, res, next) {
  try {
    const jadwalId = validatePositiveInt(req.params.jadwalId, 'jadwalId');
    const jadwal = await assertScheduleAccess(pool, jadwalId, req.user);

    const { rows: [maxRow] } = await pool.query(
      'SELECT COALESCE(MAX(pertemuan_ke), 0)::int AS last_pertemuan FROM presensi WHERE id_jadwal = $1',
      [jadwalId]
    );

    const { rows: activeStudents } = await pool.query(
      `SELECT u.id AS id_siswa, u.nama AS nama_siswa, u.nomor_induk AS nim_siswa
       FROM enrollments e
       JOIN users u ON u.id = e.id_siswa
       WHERE e.id_jadwal = $1 AND e.status = 'AKTIF'
       ORDER BY u.nama ASC`,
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
        next_pertemuan_ke: maxRow.last_pertemuan + 1,
        server_tanggal: wibNow.tanggal,
        server_jam_masuk: wibNow.jam_masuk,
        active_students: activeStudents,
        available_materi: availableMateri,
      },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/presensi?jadwalId=...&q=... (FR-42, FR-45)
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
      conditions.push(`(p.tanggal::text ILIKE $${idx} OR p.pertemuan_ke::text ILIKE $${idx} OR p.catatan_kegiatan ILIKE $${idx} OR j.matakuliah ILIKE $${idx})`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows: [countRow] } = await pool.query(
      `SELECT COUNT(*)::int AS total
       FROM presensi p
       JOIN jadwal j ON j.id = p.id_jadwal
       ${whereClause}`,
      params
    );

    params.push(limit, offset);
    const { rows } = await pool.query(
      `SELECT p.*,
              j.matakuliah,
              j.kelas,
              u.nama AS nama_asisten,
              (SELECT COUNT(*)::int FROM presensi_detail pd WHERE pd.id_presensi = p.id AND pd.status_kehadiran = 'HADIR') AS hadir_count,
              (SELECT COUNT(*)::int FROM presensi_detail pd WHERE pd.id_presensi = p.id AND pd.status_kehadiran = 'IZIN') AS izin_count,
              (SELECT COUNT(*)::int FROM presensi_detail pd WHERE pd.id_presensi = p.id AND pd.status_kehadiran = 'SAKIT') AS sakit_count,
              (SELECT COUNT(*)::int FROM presensi_detail pd WHERE pd.id_presensi = p.id AND pd.status_kehadiran = 'ALPA') AS alpa_count
       FROM presensi p
       JOIN jadwal j ON j.id = p.id_jadwal
       JOIN users u ON u.id = p.id_asisten
       ${whereClause}
       ORDER BY p.tanggal DESC, p.pertemuan_ke DESC, p.id DESC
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
 * GET /api/presensi/:id (FR-42)
 */
async function getPresensiById(req, res, next) {
  try {
    const presensiId = validatePositiveInt(req.params.id, 'id');
    const { rows: [session] } = await pool.query(
      `SELECT p.*, j.matakuliah, j.kelas, u.nama AS nama_asisten
       FROM presensi p
       JOIN jadwal j ON j.id = p.id_jadwal
       JOIN users u ON u.id = p.id_asisten
       WHERE p.id = $1`,
      [presensiId]
    );
    if (!session) {
      throw new AppError(404, 'PRESENSI_NOT_FOUND', 'Sesi presensi tidak ditemukan.');
    }
    await assertScheduleAccess(pool, session.id_jadwal, req.user);

    const { rows: materiList } = await pool.query(
      `SELECT m.id, m.pertemuan_ke, m.judul_materi
       FROM presensi_materi pm
       JOIN materi m ON m.id = pm.id_materi
       WHERE pm.id_presensi = $1
       ORDER BY m.pertemuan_ke ASC`,
      [presensiId]
    );

    const { rows: siswaDetails } = await pool.query(
      `SELECT pd.*, u.nama AS nama_siswa, u.nomor_induk AS nim_siswa
       FROM presensi_detail pd
       JOIN users u ON u.id = pd.id_siswa
       WHERE pd.id_presensi = $1
       ORDER BY u.nama ASC`,
      [presensiId]
    );

    res.json({
      success: true,
      data: {
        ...session,
        materi_list: materiList,
        details: siswaDetails,
      },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/presensi (FR-38..41, BR-01..04, NFR-11)
 * Atomic ACID transaction creating session header, 0..N topic links,
 * batch student attendance rows, and updating 8-meeting payroll.
 */
async function createPresensi(req, res, next) {
  try {
    const jadwalId = validatePositiveInt(req.body.id_jadwal, 'id_jadwal');
    const pertemuanKe = validatePositiveInt(req.body.pertemuan_ke, 'pertemuan_ke');
    const wibNow = getWibNow();
    const tanggal = req.body.tanggal ? validateDateString(req.body.tanggal, 'tanggal') : wibNow.tanggal;
    const jamMasuk = req.body.jam_masuk ? normalizeTime(req.body.jam_masuk, 'jam_masuk') : wibNow.jam_masuk;
    const catatan =
      req.body.catatan_kegiatan !== undefined && req.body.catatan_kegiatan !== null
        ? String(req.body.catatan_kegiatan).trim()
        : null;
    const dynamicFields = parseDynamicFields(req.body.dynamic_fields);
    const materiIds = req.body.materi_ids || [];
    const details = Array.isArray(req.body.details) ? req.body.details : [];

    const created = await withTransaction(async (client) => {
      const jadwal = await assertScheduleAccess(client, jadwalId, req.user);

      // Verify only AKTIF enrolled students on this schedule can be checked in (BR-01)
      if (details.length > 0) {
        const { rows: activeRows } = await client.query(
          "SELECT id_siswa FROM enrollments WHERE id_jadwal = $1 AND status = 'AKTIF'",
          [jadwalId]
        );
        const activeSet = new Set(activeRows.map((r) => r.id_siswa));

        for (const item of details) {
          const idSiswa = validatePositiveInt(item.id_siswa, 'details.id_siswa');
          if (!activeSet.has(idSiswa)) {
            throw new AppError(400, 'STUDENT_NOT_ACTIVE', `Siswa ID ${idSiswa} belum berstatus AKTIF di kelas ini (BR-01).`);
          }
          const status = String(item.status_kehadiran || 'HADIR').trim().toUpperCase();
          if (!VALID_ATTENDANCE_STATUS.includes(status)) {
            throw new AppError(400, 'VALIDATION_ERROR', 'status_kehadiran harus HADIR, IZIN, SAKIT, atau ALPA.');
          }
        }
      }

      const { rows: [session] } = await client.query(
        `INSERT INTO presensi
         (id_jadwal, id_asisten, pertemuan_ke, tanggal, jam_masuk, catatan_kegiatan, dynamic_fields)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
         RETURNING *`,
        [
          jadwalId,
          jadwal.id_asisten,
          pertemuanKe,
          tanggal,
          jamMasuk,
          catatan,
          dynamicFields ? JSON.stringify(dynamicFields) : null,
        ]
      );

      await syncPresensiMateri(client, session.id, jadwalId, materiIds);

      for (const item of details) {
        const idSiswa = validatePositiveInt(item.id_siswa, 'details.id_siswa');
        const status = String(item.status_kehadiran || 'HADIR').trim().toUpperCase();
        const ket = item.keterangan !== undefined && item.keterangan !== null ? String(item.keterangan).trim() : null;
        await client.query(
          `INSERT INTO presensi_detail (id_presensi, id_siswa, status_kehadiran, keterangan)
           VALUES ($1, $2, $3, $4)`,
          [session.id, idSiswa, status, ket]
        );
      }

      await recomputePayrollForSchedule(client, jadwalId);
      return session;
    });

    res.status(201).json({
      success: true,
      message: 'Presensi perkuliahan berhasil disimpan dan rekap gaji diperbarui.',
      data: created,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * PUT /api/presensi/:id (FR-43)
 */
async function updatePresensi(req, res, next) {
  try {
    const presensiId = validatePositiveInt(req.params.id, 'id');

    const updated = await withTransaction(async (client) => {
      const { rows: [existing] } = await client.query('SELECT * FROM presensi WHERE id = $1', [presensiId]);
      if (!existing) {
        throw new AppError(404, 'PRESENSI_NOT_FOUND', 'Sesi presensi tidak ditemukan.');
      }
      await assertScheduleAccess(client, existing.id_jadwal, req.user);

      const pertemuanKe = req.body.pertemuan_ke !== undefined ? validatePositiveInt(req.body.pertemuan_ke, 'pertemuan_ke') : existing.pertemuan_ke;
      const tanggal = req.body.tanggal !== undefined ? validateDateString(req.body.tanggal, 'tanggal') : existing.tanggal;
      const jamMasuk = req.body.jam_masuk !== undefined ? normalizeTime(req.body.jam_masuk, 'jam_masuk') : existing.jam_masuk;
      const catatan = req.body.catatan_kegiatan !== undefined
        ? (req.body.catatan_kegiatan === null ? null : String(req.body.catatan_kegiatan).trim())
        : existing.catatan_kegiatan;
      const dynamicFields = req.body.dynamic_fields !== undefined
        ? parseDynamicFields(req.body.dynamic_fields)
        : existing.dynamic_fields;

      const { rows: [session] } = await client.query(
        `UPDATE presensi
         SET pertemuan_ke = $1, tanggal = $2, jam_masuk = $3, catatan_kegiatan = $4, dynamic_fields = $5::jsonb
         WHERE id = $6
         RETURNING *`,
        [
          pertemuanKe,
          tanggal,
          jamMasuk,
          catatan,
          dynamicFields ? JSON.stringify(dynamicFields) : null,
          presensiId,
        ]
      );

      if (req.body.materi_ids !== undefined) {
        await syncPresensiMateri(client, presensiId, existing.id_jadwal, req.body.materi_ids);
      }

      if (Array.isArray(req.body.details)) {
        for (const item of req.body.details) {
          const idSiswa = validatePositiveInt(item.id_siswa, 'details.id_siswa');
          const status = String(item.status_kehadiran || 'HADIR').trim().toUpperCase();
          if (!VALID_ATTENDANCE_STATUS.includes(status)) {
            throw new AppError(400, 'VALIDATION_ERROR', 'status_kehadiran harus HADIR, IZIN, SAKIT, atau ALPA.');
          }
          const ket = item.keterangan !== undefined && item.keterangan !== null ? String(item.keterangan).trim() : null;
          await client.query(
            `INSERT INTO presensi_detail (id_presensi, id_siswa, status_kehadiran, keterangan)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (id_presensi, id_siswa) DO UPDATE
             SET status_kehadiran = EXCLUDED.status_kehadiran,
                 keterangan = EXCLUDED.keterangan`,
            [presensiId, idSiswa, status, ket]
          );
        }
      }

      await recomputePayrollForSchedule(client, existing.id_jadwal);
      return session;
    });

    res.json({
      success: true,
      message: 'Sesi presensi berhasil diperbarui.',
      data: updated,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * DELETE /api/presensi/:id (FR-44)
 */
async function deletePresensi(req, res, next) {
  try {
    const presensiId = validatePositiveInt(req.params.id, 'id');

    await withTransaction(async (client) => {
      const { rows: [existing] } = await client.query('SELECT id, id_jadwal FROM presensi WHERE id = $1', [presensiId]);
      if (!existing) {
        throw new AppError(404, 'PRESENSI_NOT_FOUND', 'Sesi presensi tidak ditemukan.');
      }
      await assertScheduleAccess(client, existing.id_jadwal, req.user);

      await client.query('DELETE FROM presensi WHERE id = $1', [presensiId]);
      await recomputePayrollForSchedule(client, existing.id_jadwal);
    });

    res.json({
      success: true,
      message: 'Sesi presensi berhasil dihapus dan rekap gaji diperbarui.',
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
