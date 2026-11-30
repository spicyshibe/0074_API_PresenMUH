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
const { withTransaction, assertScheduleAccess } = require('../utils/dbHelpers');
const { recomputePayrollForSchedule } = require('../utils/payroll');
const {
  computeMeetingDate,
  syncMeetingAndPresensiSlots,
} = require('../utils/scheduleMeetings');

/**
 * GET /api/jadwal?q=...
 * ADMIN sees all course schedules; ASISTEN only sees courses assigned by ADMIN.
 */
async function listJadwal(req, res, next) {
  try {
    const { limit, offset, page } = parsePagination(req.query);
    const conditions = [];
    const params = [];

    if (req.user.role === 'ASISTEN') {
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
      conditions.push(`(j.matakuliah ILIKE $${idx} OR j.kelas ILIKE $${idx} OR j.hari ILIKE $${idx} OR j.ruangan ILIKE $${idx} OR u.nama ILIKE $${idx})`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows: [countRow] } = await pool.query(
      `SELECT COUNT(*)::int AS total
       FROM jadwal j
       JOIN users u ON u.id = j.id_asisten
       ${whereClause}`,
      params
    );

    params.push(limit, offset);
    const { rows } = await pool.query(
      `SELECT j.*,
              u.nama AS nama_asisten,
              u.nomor_induk AS nim_asisten,
              (SELECT COUNT(*)::int FROM jadwal_pertemuan jp WHERE jp.id_jadwal = j.id) AS pertemuan_count,
              (SELECT COUNT(CASE WHEN p.status_kehadiran = 'HADIR' THEN 1 END)::int FROM presensi p WHERE p.id_jadwal = j.id) AS hadir_count,
              (SELECT COUNT(*)::int FROM presensi p WHERE p.id_jadwal = j.id AND p.status_kehadiran <> 'BELUM_ABSEN') AS sesi_terlaksana_count
       FROM jadwal j
       JOIN users u ON u.id = j.id_asisten
       ${whereClause}
       ORDER BY j.id DESC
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
 * GET /api/jadwal/:id
 */
async function getJadwalById(req, res, next) {
  try {
    const jadwalId = validatePositiveInt(req.params.id, 'id');
    await assertScheduleAccess(pool, jadwalId, req.user);

    const { rows: [row] } = await pool.query(
      `SELECT j.*,
              u.nama AS nama_asisten,
              u.nomor_induk AS nim_asisten,
              (SELECT COUNT(*)::int FROM jadwal_pertemuan jp WHERE jp.id_jadwal = j.id) AS pertemuan_count,
              (SELECT COUNT(CASE WHEN p.status_kehadiran = 'HADIR' THEN 1 END)::int FROM presensi p WHERE p.id_jadwal = j.id) AS hadir_count,
              (SELECT COUNT(*)::int FROM presensi p WHERE p.id_jadwal = j.id AND p.status_kehadiran <> 'BELUM_ABSEN') AS sesi_terlaksana_count
       FROM jadwal j
       JOIN users u ON u.id = j.id_asisten
       WHERE j.id = $1`,
      [jadwalId]
    );

    res.json({ success: true, data: row });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/jadwal (ADMIN only — creates course schedule, assigns assistant, sets salary rate)
 */
async function createJadwal(req, res, next) {
  try {
    if (req.user.role !== 'ADMIN') {
      throw new AppError(403, 'FORBIDDEN', 'Hanya Admin yang dapat menambahkan mata kuliah dan menentukan tarif asisten.');
    }

    const matakuliah = requireNonEmpty(req.body.matakuliah, 'matakuliah');
    const kelas = requireNonEmpty(req.body.kelas, 'kelas');
    const hari = requireNonEmpty(req.body.hari, 'hari');
    const jamMulai = normalizeTime(req.body.jam_mulai, 'jam_mulai');
    const jamSelesai = normalizeTime(req.body.jam_selesai, 'jam_selesai');
    if (jamSelesai <= jamMulai) {
      throw new AppError(400, 'INVALID_TIME_RANGE', 'Jam selesai harus lebih besar dari jam mulai.');
    }
    const ruangan = requireNonEmpty(req.body.ruangan, 'ruangan');
    const targetPertemuan = req.body.target_pertemuan !== undefined
      ? validatePositiveInt(req.body.target_pertemuan, 'target_pertemuan')
      : 16;
    if (targetPertemuan > 16) {
      throw new AppError(400, 'VALIDATION_ERROR', 'target_pertemuan harus antara 1 sampai 16.');
    }
    const tarifPerPertemuan = req.body.tarif_per_pertemuan !== undefined ? Number(req.body.tarif_per_pertemuan) : 50000;
    if (!Number.isInteger(tarifPerPertemuan) || tarifPerPertemuan < 0) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Tarif per pertemuan harus berupa bilangan bulat >= 0.');
    }
    const dynamicFields = parseDynamicFields(req.body.dynamic_fields);
    const idAsisten = validatePositiveInt(req.body.id_asisten, 'id_asisten');

    const created = await withTransaction(async (client) => {
      const { rows: [asisten] } = await client.query(
        'SELECT id, role FROM users WHERE id = $1',
        [idAsisten]
      );
      if (!asisten || asisten.role !== 'ASISTEN') {
        throw new AppError(400, 'INVALID_ASISTEN', 'Pengguna pengampu jadwal harus memiliki peran ASISTEN.');
      }

      const { rows: [jadwal] } = await client.query(
        `INSERT INTO jadwal
         (id_asisten, matakuliah, kelas, hari, jam_mulai, jam_selesai, ruangan, target_pertemuan, tarif_per_pertemuan, dynamic_fields)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
         RETURNING *`,
        [
          idAsisten,
          matakuliah,
          kelas,
          hari,
          jamMulai,
          jamSelesai,
          ruangan,
          targetPertemuan,
          tarifPerPertemuan,
          dynamicFields ? JSON.stringify(dynamicFields) : null,
        ]
      );

      await syncMeetingAndPresensiSlots(client, jadwal);
      await recomputePayrollForSchedule(client, jadwal.id);
      return jadwal;
    });

    res.status(201).json({
      success: true,
      message: 'Mata kuliah dan jadwal asistensi berhasil ditambahkan.',
      data: created,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * PUT /api/jadwal/:id (ADMIN only — edits course schedule, assigned assistant, and salary rate)
 */
async function updateJadwal(req, res, next) {
  try {
    if (req.user.role !== 'ADMIN') {
      throw new AppError(403, 'FORBIDDEN', 'Hanya Admin yang dapat mengubah mata kuliah, penugasan asisten, atau tarif gaji.');
    }

    const jadwalId = validatePositiveInt(req.params.id, 'id');

    const updated = await withTransaction(async (client) => {
      const existing = await assertScheduleAccess(client, jadwalId, req.user);

      const matakuliah = req.body.matakuliah !== undefined ? requireNonEmpty(req.body.matakuliah, 'matakuliah') : existing.matakuliah;
      const kelas = req.body.kelas !== undefined ? requireNonEmpty(req.body.kelas, 'kelas') : existing.kelas;
      const hari = req.body.hari !== undefined ? requireNonEmpty(req.body.hari, 'hari') : existing.hari;
      const jamMulai = req.body.jam_mulai !== undefined ? normalizeTime(req.body.jam_mulai, 'jam_mulai') : existing.jam_mulai;
      const jamSelesai = req.body.jam_selesai !== undefined ? normalizeTime(req.body.jam_selesai, 'jam_selesai') : existing.jam_selesai;
      if (jamSelesai <= jamMulai) {
        throw new AppError(400, 'INVALID_TIME_RANGE', 'Jam selesai harus lebih besar dari jam mulai.');
      }
      const ruangan = req.body.ruangan !== undefined ? requireNonEmpty(req.body.ruangan, 'ruangan') : existing.ruangan;
      const targetPertemuan = req.body.target_pertemuan !== undefined
        ? validatePositiveInt(req.body.target_pertemuan, 'target_pertemuan')
        : existing.target_pertemuan;
      if (targetPertemuan > 16) {
        throw new AppError(400, 'VALIDATION_ERROR', 'target_pertemuan harus antara 1 sampai 16.');
      }
      const tarifPerPertemuan = req.body.tarif_per_pertemuan !== undefined ? Number(req.body.tarif_per_pertemuan) : existing.tarif_per_pertemuan;
      if (!Number.isInteger(tarifPerPertemuan) || tarifPerPertemuan < 0) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Tarif per pertemuan harus berupa bilangan bulat >= 0.');
      }
      const dynamicFields =
        req.body.dynamic_fields !== undefined
          ? parseDynamicFields(req.body.dynamic_fields)
          : existing.dynamic_fields;

      let idAsisten = existing.id_asisten;
      if (req.body.id_asisten !== undefined) {
        idAsisten = validatePositiveInt(req.body.id_asisten, 'id_asisten');
        const { rows: [asisten] } = await client.query(
          'SELECT id, role FROM users WHERE id = $1',
          [idAsisten]
        );
        if (!asisten || asisten.role !== 'ASISTEN') {
          throw new AppError(400, 'INVALID_ASISTEN', 'Pengguna pengampu jadwal harus memiliki peran ASISTEN.');
        }
      }

      const { rows: [row] } = await client.query(
        `UPDATE jadwal
         SET id_asisten = $1, matakuliah = $2, kelas = $3, hari = $4, jam_mulai = $5, jam_selesai = $6,
             ruangan = $7, target_pertemuan = $8, tarif_per_pertemuan = $9, dynamic_fields = $10::jsonb
         WHERE id = $11
         RETURNING *`,
        [
          idAsisten,
          matakuliah,
          kelas,
          hari,
          jamMulai,
          jamSelesai,
          ruangan,
          targetPertemuan,
          tarifPerPertemuan,
          dynamicFields ? JSON.stringify(dynamicFields) : null,
          jadwalId,
        ]
      );

      if (idAsisten !== existing.id_asisten) {
        await client.query(
          'DELETE FROM rekap_gaji WHERE id_jadwal = $1 AND id_asisten = $2',
          [jadwalId, existing.id_asisten]
        );
      }
      await syncMeetingAndPresensiSlots(client, row);
      await recomputePayrollForSchedule(client, jadwalId);
      return row;
    });

    res.json({
      success: true,
      message: 'Mata kuliah dan jadwal asistensi berhasil diperbarui.',
      data: updated,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * DELETE /api/jadwal/:id (ADMIN only)
 */
async function deleteJadwal(req, res, next) {
  try {
    if (req.user.role !== 'ADMIN') {
      throw new AppError(403, 'FORBIDDEN', 'Hanya Admin yang dapat menghapus mata kuliah dan jadwal asistensi.');
    }
    const jadwalId = validatePositiveInt(req.params.id, 'id');
    await assertScheduleAccess(pool, jadwalId, req.user);

    await pool.query('DELETE FROM jadwal WHERE id = $1', [jadwalId]);
    res.json({
      success: true,
      message: 'Mata kuliah dan jadwal asistensi berhasil dihapus.',
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/jadwal/:jadwalId/pertemuan?q=...
 * Lists unified meeting schedules & lesson topics (Pertemuan 1..16).
 */
async function listPertemuanJadwal(req, res, next) {
  try {
    const jadwalId = validatePositiveInt(req.params.jadwalId, 'jadwalId');
    const jadwal = await assertScheduleAccess(pool, jadwalId, req.user);
    await syncMeetingAndPresensiSlots(pool, jadwal);

    const conditions = ['jp.id_jadwal = $1'];
    const params = [jadwalId];

    if (req.query.q && String(req.query.q).trim() !== '') {
      const q = `%${String(req.query.q).trim()}%`;
      params.push(q);
      const idx = params.length;
      conditions.push(
        `(jp.pertemuan_ke::text ILIKE $${idx}
          OR jp.judul_materi ILIKE $${idx}
          OR jp.deskripsi_materi ILIKE $${idx}
          OR jp.hari ILIKE $${idx}
          OR jp.ruangan ILIKE $${idx}
          OR jp.catatan_perubahan ILIKE $${idx}
          OR jp.tanggal_pertemuan::text ILIKE $${idx})`
      );
    }

    const { rows } = await pool.query(
      `SELECT jp.*,
              j.matakuliah,
              j.kelas,
              COALESCE(p.status_kehadiran, 'BELUM_ABSEN') AS status_presensi
       FROM jadwal_pertemuan jp
       JOIN jadwal j ON j.id = jp.id_jadwal
       LEFT JOIN presensi p
         ON p.id_pertemuan = jp.id
         OR (p.id_pertemuan IS NULL AND p.id_jadwal = jp.id_jadwal AND p.pertemuan_ke = jp.pertemuan_ke)
       WHERE ${conditions.join(' AND ')}
       ORDER BY jp.pertemuan_ke ASC`,
      params
    );

    res.json({ success: true, data: rows });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/jadwal/:jadwalId/pertemuan (ADMIN & assigned ASISTEN)
 * Creates a meeting slot with lesson topic (1..16) and auto-creates matching presensi row.
 */
async function createPertemuanJadwal(req, res, next) {
  try {
    const jadwalId = validatePositiveInt(req.params.jadwalId, 'jadwalId');
    const pertemuanKe = validatePositiveInt(req.body.pertemuan_ke, 'pertemuan_ke');
    if (pertemuanKe > 16) {
      throw new AppError(400, 'VALIDATION_ERROR', 'pertemuan_ke harus antara 1 sampai 16.');
    }

    const hari = requireNonEmpty(req.body.hari, 'hari');
    const tanggalPertemuan =
      req.body.tanggal_pertemuan !== undefined &&
      req.body.tanggal_pertemuan !== null &&
      String(req.body.tanggal_pertemuan).trim() !== ''
        ? validateDateString(req.body.tanggal_pertemuan, 'tanggal_pertemuan')
        : computeMeetingDate(hari, pertemuanKe);
    const jamMulai = normalizeTime(req.body.jam_mulai, 'jam_mulai');
    const jamSelesai = normalizeTime(req.body.jam_selesai, 'jam_selesai');
    if (jamSelesai <= jamMulai) {
      throw new AppError(400, 'INVALID_TIME_RANGE', 'Jam selesai pertemuan harus lebih besar dari jam mulai.');
    }
    const ruangan = requireNonEmpty(req.body.ruangan, 'ruangan');
    const judulMateri = requireNonEmpty(req.body.judul_materi, 'judul_materi');
    const deskripsiMateri =
      req.body.deskripsi_materi !== undefined && req.body.deskripsi_materi !== null
        ? String(req.body.deskripsi_materi).trim()
        : null;
    const catatanPerubahan =
      req.body.catatan_perubahan !== undefined && req.body.catatan_perubahan !== null
        ? String(req.body.catatan_perubahan).trim()
        : null;
    const dynamicFields = parseDynamicFields(req.body.dynamic_fields);

    const created = await withTransaction(async (client) => {
      const jadwal = await assertScheduleAccess(client, jadwalId, req.user);

      const { rows: [jp] } = await client.query(
        `INSERT INTO jadwal_pertemuan
           (id_jadwal, pertemuan_ke, hari, tanggal_pertemuan, jam_mulai, jam_selesai, ruangan, judul_materi, deskripsi_materi, catatan_perubahan, dynamic_fields)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
         RETURNING *`,
        [
          jadwalId,
          pertemuanKe,
          hari,
          tanggalPertemuan,
          jamMulai,
          jamSelesai,
          ruangan,
          judulMateri,
          deskripsiMateri,
          catatanPerubahan,
          dynamicFields ? JSON.stringify(dynamicFields) : null,
        ]
      );

      await client.query(
        `INSERT INTO presensi
           (id_jadwal, id_asisten, id_pertemuan, pertemuan_ke, tanggal, jam_masuk, jam_keluar, status_kehadiran)
         VALUES ($1, $2, $3, $4, $5, NULL, NULL, 'BELUM_ABSEN')
         ON CONFLICT (id_jadwal, pertemuan_ke) DO UPDATE
         SET id_pertemuan = EXCLUDED.id_pertemuan,
             id_asisten = EXCLUDED.id_asisten,
             tanggal = EXCLUDED.tanggal`,
        [jadwalId, jadwal.id_asisten, jp.id, pertemuanKe, jp.tanggal_pertemuan]
      );

      return { ...jp, matakuliah: jadwal.matakuliah, kelas: jadwal.kelas, status_presensi: 'BELUM_ABSEN' };
    });

    res.status(201).json({
      success: true,
      message: `Pertemuan ${created.pertemuan_ke} dan materi berhasil ditambahkan.`,
      data: created,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * PUT /api/jadwal/:jadwalId/pertemuan/:pertemuanId (ADMIN & assigned ASISTEN)
 * Updates per-meeting schedule & lesson topic and automatically syncs presensi.tanggal.
 */
async function updatePertemuanJadwal(req, res, next) {
  try {
    const jadwalId = validatePositiveInt(req.params.jadwalId, 'jadwalId');
    const pertemuanId = validatePositiveInt(req.params.pertemuanId, 'pertemuanId');

    const updated = await withTransaction(async (client) => {
      const jadwal = await assertScheduleAccess(client, jadwalId, req.user);

      const { rows: [existing] } = await client.query(
        'SELECT * FROM jadwal_pertemuan WHERE id = $1 AND id_jadwal = $2',
        [pertemuanId, jadwalId]
      );
      if (!existing) {
        throw new AppError(404, 'PERTEMUAN_NOT_FOUND', 'Jadwal pertemuan tidak ditemukan.');
      }

      const hari = req.body.hari !== undefined ? requireNonEmpty(req.body.hari, 'hari') : existing.hari;
      let tanggalPertemuan = existing.tanggal_pertemuan;
      if (req.body.tanggal_pertemuan !== undefined && req.body.tanggal_pertemuan !== null && String(req.body.tanggal_pertemuan).trim() !== '') {
        tanggalPertemuan = validateDateString(req.body.tanggal_pertemuan, 'tanggal_pertemuan');
      }

      const jamMulai = req.body.jam_mulai !== undefined ? normalizeTime(req.body.jam_mulai, 'jam_mulai') : existing.jam_mulai;
      const jamSelesai = req.body.jam_selesai !== undefined ? normalizeTime(req.body.jam_selesai, 'jam_selesai') : existing.jam_selesai;
      if (jamSelesai <= jamMulai) {
        throw new AppError(400, 'INVALID_TIME_RANGE', 'Jam selesai pertemuan harus lebih besar dari jam mulai.');
      }

      const ruangan = req.body.ruangan !== undefined ? requireNonEmpty(req.body.ruangan, 'ruangan') : existing.ruangan;
      const judulMateri =
        req.body.judul_materi !== undefined
          ? requireNonEmpty(req.body.judul_materi, 'judul_materi')
          : existing.judul_materi;
      const deskripsiMateri =
        req.body.deskripsi_materi !== undefined
          ? req.body.deskripsi_materi === null
            ? null
            : String(req.body.deskripsi_materi).trim()
          : existing.deskripsi_materi;
      const catatanPerubahan =
        req.body.catatan_perubahan !== undefined
          ? req.body.catatan_perubahan === null
            ? null
            : String(req.body.catatan_perubahan).trim()
          : existing.catatan_perubahan;
      const dynamicFields =
        req.body.dynamic_fields !== undefined
          ? parseDynamicFields(req.body.dynamic_fields)
          : existing.dynamic_fields;

      const { rows: [jp] } = await client.query(
        `UPDATE jadwal_pertemuan
         SET hari = $1, tanggal_pertemuan = $2, jam_mulai = $3, jam_selesai = $4,
             ruangan = $5, judul_materi = $6, deskripsi_materi = $7, catatan_perubahan = $8, dynamic_fields = $9::jsonb
         WHERE id = $10 AND id_jadwal = $11
         RETURNING *`,
        [
          hari,
          tanggalPertemuan,
          jamMulai,
          jamSelesai,
          ruangan,
          judulMateri,
          deskripsiMateri,
          catatanPerubahan,
          dynamicFields ? JSON.stringify(dynamicFields) : null,
          pertemuanId,
          jadwalId,
        ]
      );

      await client.query(
        `UPDATE presensi
         SET tanggal = $1
         WHERE id_pertemuan = $2 OR (id_jadwal = $3 AND pertemuan_ke = $4)`,
        [jp.tanggal_pertemuan, jp.id, jadwalId, jp.pertemuan_ke]
      );

      return { ...jp, matakuliah: jadwal.matakuliah, kelas: jadwal.kelas };
    });

    res.json({
      success: true,
      message: `Pertemuan ${updated.pertemuan_ke} dan tanggal presensi berhasil diperbarui.`,
      data: updated,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * DELETE /api/jadwal/:jadwalId/pertemuan/:pertemuanId (ADMIN & assigned ASISTEN)
 */
async function deletePertemuanJadwal(req, res, next) {
  try {
    const jadwalId = validatePositiveInt(req.params.jadwalId, 'jadwalId');
    const pertemuanId = validatePositiveInt(req.params.pertemuanId, 'pertemuanId');

    await withTransaction(async (client) => {
      await assertScheduleAccess(client, jadwalId, req.user);

      const { rows: [deleted] } = await client.query(
        'DELETE FROM jadwal_pertemuan WHERE id = $1 AND id_jadwal = $2 RETURNING id, pertemuan_ke',
        [pertemuanId, jadwalId]
      );
      if (!deleted) {
        throw new AppError(404, 'PERTEMUAN_NOT_FOUND', 'Jadwal pertemuan tidak ditemukan.');
      }

      await client.query(
        'DELETE FROM presensi WHERE id_jadwal = $1 AND pertemuan_ke = $2',
        [jadwalId, deleted.pertemuan_ke]
      );
      await recomputePayrollForSchedule(client, jadwalId);
    });

    res.json({
      success: true,
      message: 'Jadwal pertemuan berhasil dihapus dan rekap gaji diperbarui.',
    });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  listJadwal,
  getJadwalById,
  createJadwal,
  updateJadwal,
  deleteJadwal,
  listPertemuanJadwal,
  createPertemuanJadwal,
  updatePertemuanJadwal,
  deletePertemuanJadwal,
};
