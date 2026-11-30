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
const { syncMeetingSlotsForJadwal } = require('../utils/scheduleMeetings');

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
              (SELECT COUNT(*)::int FROM materi m WHERE m.id_jadwal = j.id) AS materi_count,
              (SELECT COUNT(CASE WHEN p.status_kehadiran = 'HADIR' THEN 1 END)::int FROM presensi p WHERE p.id_jadwal = j.id) AS hadir_count,
              (SELECT COUNT(*)::int FROM presensi p WHERE p.id_jadwal = j.id) AS sesi_terlaksana_count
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
              (SELECT COUNT(*)::int FROM materi m WHERE m.id_jadwal = j.id) AS materi_count,
              (SELECT COUNT(CASE WHEN p.status_kehadiran = 'HADIR' THEN 1 END)::int FROM presensi p WHERE p.id_jadwal = j.id) AS hadir_count,
              (SELECT COUNT(*)::int FROM presensi p WHERE p.id_jadwal = j.id) AS sesi_terlaksana_count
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
    const targetPertemuan = req.body.target_pertemuan !== undefined ? validatePositiveInt(req.body.target_pertemuan, 'target_pertemuan') : 8;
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

      await syncMeetingSlotsForJadwal(client, jadwal);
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
      const targetPertemuan = req.body.target_pertemuan !== undefined ? validatePositiveInt(req.body.target_pertemuan, 'target_pertemuan') : existing.target_pertemuan;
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
      await syncMeetingSlotsForJadwal(client, row);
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
 * Lists per-meeting schedules (Pertemuan 1..N) for an assigned course.
 */
async function listPertemuanJadwal(req, res, next) {
  try {
    const jadwalId = validatePositiveInt(req.params.jadwalId, 'jadwalId');
    const jadwal = await assertScheduleAccess(pool, jadwalId, req.user);
    await syncMeetingSlotsForJadwal(pool, jadwal);

    const conditions = ['jp.id_jadwal = $1'];
    const params = [jadwalId];

    if (req.query.q && String(req.query.q).trim() !== '') {
      const q = `%${String(req.query.q).trim()}%`;
      params.push(q);
      const idx = params.length;
      conditions.push(
        `(jp.pertemuan_ke::text ILIKE $${idx} OR jp.hari ILIKE $${idx} OR jp.ruangan ILIKE $${idx} OR jp.catatan_perubahan ILIKE $${idx} OR jp.tanggal_pertemuan::text ILIKE $${idx})`
      );
    }

    const { rows } = await pool.query(
      `SELECT jp.*, j.matakuliah, j.kelas
       FROM jadwal_pertemuan jp
       JOIN jadwal j ON j.id = jp.id_jadwal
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
 * PUT /api/jadwal/:jadwalId/pertemuan/:pertemuanId
 * Lets the assigned ASISTEN (or ADMIN) adjust day, date, time range, or room for a specific meeting.
 */
async function updatePertemuanJadwal(req, res, next) {
  try {
    const jadwalId = validatePositiveInt(req.params.jadwalId, 'jadwalId');
    const pertemuanId = validatePositiveInt(req.params.pertemuanId, 'pertemuanId');
    await assertScheduleAccess(pool, jadwalId, req.user);

    const { rows: [existing] } = await pool.query(
      'SELECT * FROM jadwal_pertemuan WHERE id = $1 AND id_jadwal = $2',
      [pertemuanId, jadwalId]
    );
    if (!existing) {
      throw new AppError(404, 'PERTEMUAN_NOT_FOUND', 'Jadwal pertemuan tidak ditemukan.');
    }

    const hari = req.body.hari !== undefined ? requireNonEmpty(req.body.hari, 'hari') : existing.hari;
    let tanggalPertemuan = existing.tanggal_pertemuan;
    if (req.body.tanggal_pertemuan !== undefined) {
      tanggalPertemuan =
        req.body.tanggal_pertemuan === null || String(req.body.tanggal_pertemuan).trim() === ''
          ? null
          : validateDateString(req.body.tanggal_pertemuan, 'tanggal_pertemuan');
    }

    const jamMulai = req.body.jam_mulai !== undefined ? normalizeTime(req.body.jam_mulai, 'jam_mulai') : existing.jam_mulai;
    const jamSelesai = req.body.jam_selesai !== undefined ? normalizeTime(req.body.jam_selesai, 'jam_selesai') : existing.jam_selesai;
    if (jamSelesai <= jamMulai) {
      throw new AppError(400, 'INVALID_TIME_RANGE', 'Jam selesai pertemuan harus lebih besar dari jam mulai.');
    }

    const ruangan = req.body.ruangan !== undefined ? requireNonEmpty(req.body.ruangan, 'ruangan') : existing.ruangan;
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

    const { rows: [updated] } = await pool.query(
      `UPDATE jadwal_pertemuan
       SET hari = $1, tanggal_pertemuan = $2, jam_mulai = $3, jam_selesai = $4,
           ruangan = $5, catatan_perubahan = $6, dynamic_fields = $7::jsonb
       WHERE id = $8 AND id_jadwal = $9
       RETURNING *`,
      [
        hari,
        tanggalPertemuan,
        jamMulai,
        jamSelesai,
        ruangan,
        catatanPerubahan,
        dynamicFields ? JSON.stringify(dynamicFields) : null,
        pertemuanId,
        jadwalId,
      ]
    );

    res.json({
      success: true,
      message: `Jadwal Pertemuan ${updated.pertemuan_ke} berhasil diperbarui.`,
      data: updated,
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
  updatePertemuanJadwal,
};
