const { pool } = require('../config/db');
const { AppError, VALID_TEACHER_STATUS, validateNonNegativeInt } = require('../utils/validation');

/**
 * GET /api/tarif-gaji (FR-38)
 */
async function listTarifGaji(_req, res, next) {
  try {
    const { rows } = await pool.query(
      `SELECT id, status_pengajar, nominal_per_pertemuan, updated_by, updated_at
       FROM tarif_gaji
       ORDER BY CASE WHEN status_pengajar = 'INSTRUKTUR' THEN 1 ELSE 2 END`
    );
    res.json({ success: true, data: rows });
  } catch (err) {
    next(err);
  }
}

/**
 * PUT /api/tarif-gaji/:status (FR-40, Activity Diagram 7)
 */
async function updateTarifGaji(req, res, next) {
  try {
    const status = String(req.params.status || '').trim().toUpperCase();
    if (!VALID_TEACHER_STATUS.includes(status)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Status tarif harus INSTRUKTUR atau ASISTEN.');
    }

    const rawNominal =
      req.body.nominal_per_pertemuan !== undefined
        ? req.body.nominal_per_pertemuan
        : req.body.nominal;
    const nominal = validateNonNegativeInt(rawNominal, 'nominal_per_pertemuan');

    const { rows: [updated] } = await pool.query(
      `INSERT INTO tarif_gaji (status_pengajar, nominal_per_pertemuan, updated_by)
       VALUES ($1, $2, $3)
       ON CONFLICT (status_pengajar) DO UPDATE
       SET nominal_per_pertemuan = EXCLUDED.nominal_per_pertemuan,
           updated_by = EXCLUDED.updated_by
       RETURNING id, status_pengajar, nominal_per_pertemuan, updated_by, updated_at`,
      [status, nominal, req.user.id]
    );

    res.json({
      success: true,
      message: `Tarif gaji ${status} berhasil diperbarui menjadi Rp${nominal.toLocaleString('id-ID')}.`,
      data: updated,
    });
  } catch (err) {
    next(err);
  }
}

module.exports = { listTarifGaji, updateTarifGaji };
