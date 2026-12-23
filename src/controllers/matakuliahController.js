const { pool } = require('../config/db');
const {
  AppError,
  parseDynamicFields,
  requireNonEmpty,
  validateIntInRange,
  validatePositiveInt,
  parsePagination,
} = require('../utils/validation');
const { withTransaction } = require('../utils/dbHelpers');
const { parseCsvInput } = require('../utils/csvHelper');

/**
 * GET /api/matakuliah?q=...
 */
async function listMatakuliah(req, res, next) {
  try {
    const { limit, offset, page } = parsePagination(req.query);
    const conditions = [];
    const params = [];

    if (req.query.q && String(req.query.q).trim() !== '') {
      const q = `%${String(req.query.q).trim()}%`;
      params.push(q);
      const idx = params.length;
      conditions.push(`(nama_matakuliah ILIKE $${idx} OR tahun_ajaran ILIKE $${idx} OR semester::text ILIKE $${idx})`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows: [countRow] } = await pool.query(
      `SELECT COUNT(*)::int AS total FROM matakuliah ${whereClause}`,
      params
    );

    params.push(limit, offset);
    const { rows } = await pool.query(
      `SELECT * FROM matakuliah
       ${whereClause}
       ORDER BY semester ASC, nama_matakuliah ASC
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
 * GET /api/matakuliah/:id (FR-28)
 */
async function getMatakuliahById(req, res, next) {
  try {
    const mkId = validatePositiveInt(req.params.id, 'id');
    const { rows: [mk] } = await pool.query('SELECT * FROM matakuliah WHERE id = $1', [mkId]);
    if (!mk) {
      throw new AppError(404, 'MATAKULIAH_NOT_FOUND', 'Data matakuliah tidak ditemukan.');
    }
    res.json({ success: true, data: mk });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/matakuliah (FR-27)
 */
async function createMatakuliah(req, res, next) {
  try {
    const namaMatakuliah = requireNonEmpty(req.body.nama_matakuliah || req.body.matakuliah, 'nama_matakuliah');
    const semester = validateIntInRange(req.body.semester !== undefined ? req.body.semester : req.body.smt, 'semester', 1, 14);
    const tahunAjaran = requireNonEmpty(req.body.tahun_ajaran, 'tahun_ajaran');
    const sks = validateIntInRange(req.body.sks, 'sks', 1, 6);
    const dynamicFields = parseDynamicFields(req.body.dynamic_fields);

    const { rows: [created] } = await pool.query(
      `INSERT INTO matakuliah (nama_matakuliah, semester, tahun_ajaran, sks, dynamic_fields)
       VALUES ($1, $2, $3, $4, $5::jsonb)
       RETURNING *`,
      [namaMatakuliah, semester, tahunAjaran, sks, dynamicFields ? JSON.stringify(dynamicFields) : null]
    );

    res.status(201).json({
      success: true,
      message: 'Matakuliah berhasil ditambahkan.',
      data: created,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * PUT /api/matakuliah/:id
 */
async function updateMatakuliah(req, res, next) {
  try {
    const mkId = validatePositiveInt(req.params.id, 'id');
    const { rows: [existing] } = await pool.query('SELECT * FROM matakuliah WHERE id = $1', [mkId]);
    if (!existing) {
      throw new AppError(404, 'MATAKULIAH_NOT_FOUND', 'Data matakuliah tidak ditemukan.');
    }

    const rawNama = req.body.nama_matakuliah !== undefined ? req.body.nama_matakuliah : req.body.matakuliah;
    const namaMatakuliah = rawNama !== undefined ? requireNonEmpty(rawNama, 'nama_matakuliah') : existing.nama_matakuliah;

    const rawSmt = req.body.semester !== undefined ? req.body.semester : req.body.smt;
    const semester = rawSmt !== undefined ? validateIntInRange(rawSmt, 'semester', 1, 14) : existing.semester;

    const tahunAjaran =
      req.body.tahun_ajaran !== undefined ? requireNonEmpty(req.body.tahun_ajaran, 'tahun_ajaran') : existing.tahun_ajaran;

    const sks = req.body.sks !== undefined ? validateIntInRange(req.body.sks, 'sks', 1, 6) : existing.sks;

    const dynamicFields =
      req.body.dynamic_fields !== undefined ? parseDynamicFields(req.body.dynamic_fields) : existing.dynamic_fields;

    const { rows: [updated] } = await pool.query(
      `UPDATE matakuliah
       SET nama_matakuliah = $1, semester = $2, tahun_ajaran = $3, sks = $4, dynamic_fields = $5::jsonb
       WHERE id = $6
       RETURNING *`,
      [namaMatakuliah, semester, tahunAjaran, sks, dynamicFields ? JSON.stringify(dynamicFields) : null, mkId]
    );

    res.json({
      success: true,
      message: 'Data matakuliah berhasil diperbarui.',
      data: updated,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * DELETE /api/matakuliah/:id (FR-30)
 */
async function deleteMatakuliah(req, res, next) {
  try {
    const mkId = validatePositiveInt(req.params.id, 'id');
    const { rows: [deleted] } = await pool.query(
      'DELETE FROM matakuliah WHERE id = $1 RETURNING *',
      [mkId]
    );
    if (!deleted) {
      throw new AppError(404, 'MATAKULIAH_NOT_FOUND', 'Data matakuliah tidak ditemukan.');
    }
    res.json({
      success: true,
      message: `Matakuliah '${deleted.nama_matakuliah}' berhasil dihapus.`,
      data: deleted,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/matakuliah/import-csv (FR-29, NFR-04 ACID Upsert)
 * Supported CSV columns: matakuliah/nama_matakuliah, smt/semester, tahun_ajaran, sks
 */
async function importMatakuliahCsv(req, res, next) {
  try {
    const records = parseCsvInput(req, 'CSV Matakuliah');

    const saved = await withTransaction(async (client) => {
      const out = [];
      for (let idx = 0; idx < records.length; idx++) {
        const rowNum = idx + 2;
        const row = records[idx];
        const nama = (row.nama_matakuliah || row.matakuliah || '').trim();
        if (!nama) {
          throw new AppError(400, 'CSV_ROW_INVALID', `Baris ${rowNum}: Kolom 'matakuliah' wajib diisi.`);
        }
        const smt = Number(row.semester || row.smt);
        if (!Number.isInteger(smt) || smt < 1 || smt > 14) {
          throw new AppError(400, 'CSV_ROW_INVALID', `Baris ${rowNum}: Semester/SMT harus bilangan bulat 1..14.`);
        }
        const ta = String(row.tahun_ajaran || '').trim();
        if (!ta) {
          throw new AppError(400, 'CSV_ROW_INVALID', `Baris ${rowNum}: Kolom 'tahun_ajaran' wajib diisi.`);
        }
        const sks = Number(row.sks);
        if (!Number.isInteger(sks) || sks < 1 || sks > 6) {
          throw new AppError(400, 'CSV_ROW_INVALID', `Baris ${rowNum}: SKS harus bilangan bulat 1..6.`);
        }

        const { rows: [upserted] } = await client.query(
          `INSERT INTO matakuliah (nama_matakuliah, semester, tahun_ajaran, sks)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (nama_matakuliah) DO UPDATE
           SET semester = EXCLUDED.semester,
               tahun_ajaran = EXCLUDED.tahun_ajaran,
               sks = EXCLUDED.sks
           RETURNING *`,
          [nama, smt, ta, sks]
        );
        out.push(upserted);
      }
      return out;
    });

    res.status(201).json({
      success: true,
      message: `${saved.length} matakuliah berhasil diimpor dari CSV.`,
      data: saved,
      meta: { count: saved.length },
    });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  listMatakuliah,
  getMatakuliahById,
  createMatakuliah,
  updateMatakuliah,
  deleteMatakuliah,
  importMatakuliahCsv,
};
