const { pool } = require('../config/db');
const {
  AppError,
  parseDynamicFields,
  requireNonEmpty,
  validatePositiveInt,
  parsePagination,
} = require('../utils/validation');
const { assertScheduleAccess } = require('../utils/dbHelpers');

/**
 * GET /api/materi?jadwalId=...&q=... (FR-34, FR-37)
 */
async function listMateri(req, res, next) {
  try {
    const { limit, offset, page } = parsePagination(req.query);
    const conditions = [];
    const params = [];

    if (req.query.jadwalId) {
      const jadwalId = validatePositiveInt(req.query.jadwalId, 'jadwalId');
      await assertScheduleAccess(pool, jadwalId, req.user);
      params.push(jadwalId);
      conditions.push(`m.id_jadwal = $${params.length}`);
    } else if (req.user.role === 'ASISTEN') {
      params.push(req.user.id);
      conditions.push(`j.id_asisten = $${params.length}`);
    }

    if (req.query.q && String(req.query.q).trim() !== '') {
      const q = `%${String(req.query.q).trim()}%`;
      params.push(q);
      const idx = params.length;
      conditions.push(`(m.judul_materi ILIKE $${idx} OR m.deskripsi ILIKE $${idx} OR m.pertemuan_ke::text ILIKE $${idx})`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows: [countRow] } = await pool.query(
      `SELECT COUNT(*)::int AS total
       FROM materi m
       JOIN jadwal j ON j.id = m.id_jadwal
       ${whereClause}`,
      params
    );

    params.push(limit, offset);
    const { rows } = await pool.query(
      `SELECT m.*, j.matakuliah, j.kelas
       FROM materi m
       JOIN jadwal j ON j.id = m.id_jadwal
       ${whereClause}
       ORDER BY m.id_jadwal ASC, m.pertemuan_ke ASC, m.id ASC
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
 * GET /api/materi/:id
 */
async function getMateriById(req, res, next) {
  try {
    const materiId = validatePositiveInt(req.params.id, 'id');
    const { rows: [materi] } = await pool.query(
      `SELECT m.*, j.matakuliah, j.kelas
       FROM materi m
       JOIN jadwal j ON j.id = m.id_jadwal
       WHERE m.id = $1`,
      [materiId]
    );
    if (!materi) {
      throw new AppError(404, 'MATERI_NOT_FOUND', 'Materi perkuliahan tidak ditemukan.');
    }
    await assertScheduleAccess(pool, materi.id_jadwal, req.user);

    res.json({ success: true, data: materi });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/materi (FR-32, FR-33)
 */
async function createMateri(req, res, next) {
  try {
    const jadwalId = validatePositiveInt(req.body.id_jadwal, 'id_jadwal');
    await assertScheduleAccess(pool, jadwalId, req.user);

    const pertemuanKe = validatePositiveInt(req.body.pertemuan_ke, 'pertemuan_ke');
    if (pertemuanKe < 1 || pertemuanKe > 8) {
      throw new AppError(400, 'VALIDATION_ERROR', 'pertemuan_ke harus antara 1 sampai 8 (FR-33).');
    }
    const judulMateri = requireNonEmpty(req.body.judul_materi, 'judul_materi');
    const deskripsi = req.body.deskripsi !== undefined && req.body.deskripsi !== null ? String(req.body.deskripsi).trim() : null;
    const dynamicFields = parseDynamicFields(req.body.dynamic_fields);

    const { rows: [created] } = await pool.query(
      `INSERT INTO materi (id_jadwal, pertemuan_ke, judul_materi, deskripsi, dynamic_fields)
       VALUES ($1, $2, $3, $4, $5::jsonb)
       RETURNING *`,
      [
        jadwalId,
        pertemuanKe,
        judulMateri,
        deskripsi,
        dynamicFields ? JSON.stringify(dynamicFields) : null,
      ]
    );

    res.status(201).json({
      success: true,
      message: 'Judul materi berhasil ditambahkan.',
      data: created,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * PUT /api/materi/:id (FR-35)
 */
async function updateMateri(req, res, next) {
  try {
    const materiId = validatePositiveInt(req.params.id, 'id');
    const { rows: [existing] } = await pool.query('SELECT * FROM materi WHERE id = $1', [materiId]);
    if (!existing) {
      throw new AppError(404, 'MATERI_NOT_FOUND', 'Materi perkuliahan tidak ditemukan.');
    }
    await assertScheduleAccess(pool, existing.id_jadwal, req.user);

    const pertemuanKe = req.body.pertemuan_ke !== undefined ? validatePositiveInt(req.body.pertemuan_ke, 'pertemuan_ke') : existing.pertemuan_ke;
    if (pertemuanKe < 1 || pertemuanKe > 8) {
      throw new AppError(400, 'VALIDATION_ERROR', 'pertemuan_ke harus antara 1 sampai 8.');
    }
    const judulMateri = req.body.judul_materi !== undefined ? requireNonEmpty(req.body.judul_materi, 'judul_materi') : existing.judul_materi;
    const deskripsi = req.body.deskripsi !== undefined ? (req.body.deskripsi === null ? null : String(req.body.deskripsi).trim()) : existing.deskripsi;
    const dynamicFields =
      req.body.dynamic_fields !== undefined
        ? parseDynamicFields(req.body.dynamic_fields)
        : existing.dynamic_fields;

    const { rows: [updated] } = await pool.query(
      `UPDATE materi
       SET pertemuan_ke = $1, judul_materi = $2, deskripsi = $3, dynamic_fields = $4::jsonb
       WHERE id = $5
       RETURNING *`,
      [
        pertemuanKe,
        judulMateri,
        deskripsi,
        dynamicFields ? JSON.stringify(dynamicFields) : null,
        materiId,
      ]
    );

    res.json({
      success: true,
      message: 'Materi perkuliahan berhasil diperbarui.',
      data: updated,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * DELETE /api/materi/:id (FR-36)
 */
async function deleteMateri(req, res, next) {
  try {
    const materiId = validatePositiveInt(req.params.id, 'id');
    const { rows: [existing] } = await pool.query('SELECT id, id_jadwal FROM materi WHERE id = $1', [materiId]);
    if (!existing) {
      throw new AppError(404, 'MATERI_NOT_FOUND', 'Materi perkuliahan tidak ditemukan.');
    }
    await assertScheduleAccess(pool, existing.id_jadwal, req.user);

    await pool.query('DELETE FROM materi WHERE id = $1', [materiId]);
    res.json({
      success: true,
      message: 'Materi perkuliahan berhasil dihapus.',
    });
  } catch (err) {
    next(err);
  }
}

module.exports = { listMateri, getMateriById, createMateri, updateMateri, deleteMateri };
