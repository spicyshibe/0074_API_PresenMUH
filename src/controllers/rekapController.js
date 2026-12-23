const { pool } = require('../config/db');
const {
  AppError,
  parseDynamicFields,
  validateYearMonth,
  getMonthEndDate,
  validatePositiveInt,
  getWibNow,
} = require('../utils/validation');
const { withTransaction } = require('../utils/dbHelpers');

async function computeMonthRangeRows(db, bulanAwal, bulanAkhir, searchQuery = '') {
  const startDate = `${bulanAwal}-01`;
  const endDate = getMonthEndDate(bulanAkhir);
  const wib = getWibNow();

  const conditions = ['p.tanggal BETWEEN $1 AND $2'];
  const params = [startDate, endDate, wib.tanggal];

  if (searchQuery && String(searchQuery).trim() !== '') {
    params.push(`%${String(searchQuery).trim()}%`);
    const idx = params.length;
    conditions.push(
      `(u.nama ILIKE $${idx} OR m.nama_matakuliah ILIKE $${idx} OR COALESCE(u.status, '') ILIKE $${idx} OR m.tahun_ajaran ILIKE $${idx})`
    );
  }

  const whereClause = `WHERE ${conditions.join(' AND ')}`;

  const { rows } = await db.query(
    `SELECT u.id AS id_user,
            u.nama,
            COALESCE(u.status, 'ASISTEN') AS status_pengajar,
            j.id AS id_jadwal,
            m.nama_matakuliah AS matakuliah,
            m.semester,
            m.tahun_ajaran,
            COALESCE(MAX(p.tanggal)::text, $3) AS tanggal,
            COUNT(p.id)::int AS total_kehadiran,
            COALESCE(tg.nominal_per_pertemuan, 0)::bigint AS tarif_per_pertemuan,
            (COUNT(p.id)::bigint * COALESCE(tg.nominal_per_pertemuan, 0)::bigint) AS total_gaji
     FROM presensi p
     JOIN users u ON u.id = p.id_user
     JOIN jadwal j ON j.id = p.id_jadwal
     JOIN matakuliah m ON m.id = j.id_matakuliah
     LEFT JOIN tarif_gaji tg ON tg.status_pengajar = COALESCE(u.status, 'ASISTEN')
     ${whereClause}
     GROUP BY u.id, u.nama, u.status, j.id, m.nama_matakuliah, m.semester, m.tahun_ajaran, tg.nominal_per_pertemuan
     ORDER BY u.nama ASC, m.nama_matakuliah ASC`,
    params
  );

  return rows;
}

/**
 * GET /api/rekap/gaji?bulanAwal=2026-10&bulanAkhir=2026-12&q=...
 * Computes 8-column payroll summary (Tanggal, Nama, MK, Semester, Tahun Ajaran, Status, Kehadiran, Gaji)
 * without 8-meeting cap (BR-06, FR-43).
 */
async function getRekapGaji(req, res, next) {
  try {
    const wib = getWibNow();
    const bulanAwal = req.query.bulanAwal ? validateYearMonth(req.query.bulanAwal, 'bulanAwal') : wib.currentMonth;
    const bulanAkhir = req.query.bulanAkhir ? validateYearMonth(req.query.bulanAkhir, 'bulanAkhir') : bulanAwal;

    if (bulanAkhir < bulanAwal) {
      throw new AppError(400, 'INVALID_MONTH_RANGE', 'Bulan akhir tidak boleh lebih kecil dari Bulan awal.');
    }

    const rows = await computeMonthRangeRows(pool, bulanAwal, bulanAkhir, req.query.q || '');

    res.json({
      success: true,
      data: rows,
      meta: {
        bulan_awal: bulanAwal,
        bulan_akhir: bulanAkhir,
        total_rows: rows.length,
        grand_total_gaji: rows.reduce((sum, r) => sum + Number(r.total_gaji || 0), 0),
      },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/rekap/gaji/cetak (FR-44, Activity Diagram 8B)
 * Saves deterministic printed archive rows into rekap_gaji table for selected month range.
 */
async function cetakRekapGaji(req, res, next) {
  try {
    const wib = getWibNow();
    const bulanAwal = req.body.bulan_awal ? validateYearMonth(req.body.bulan_awal, 'bulan_awal') : wib.currentMonth;
    const bulanAkhir = req.body.bulan_akhir ? validateYearMonth(req.body.bulan_akhir, 'bulan_akhir') : bulanAwal;

    if (bulanAkhir < bulanAwal) {
      throw new AppError(400, 'INVALID_MONTH_RANGE', 'Bulan akhir tidak boleh lebih kecil dari Bulan awal.');
    }

    const dynamicFields = parseDynamicFields(req.body.dynamic_fields);

    const saved = await withTransaction(async (client) => {
      const computedRows = await computeMonthRangeRows(client, bulanAwal, bulanAkhir, req.body.q || '');
      if (computedRows.length === 0) {
        throw new AppError(404, 'EMPTY_PAYROLL_RANGE', 'Tidak ada catatan kehadiran pada rentang bulan tersebut.');
      }

      const archivedRows = [];
      for (const item of computedRows) {
        const { rows: [inserted] } = await client.query(
          `INSERT INTO rekap_gaji
           (id_user, id_jadwal, status_pengajar, bulan_awal, bulan_akhir, tanggal_rekap, total_kehadiran, tarif_saat_cetak, total_gaji, dynamic_fields)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
           RETURNING *`,
          [
            item.id_user,
            item.id_jadwal,
            item.status_pengajar,
            bulanAwal,
            bulanAkhir,
            wib.tanggal,
            item.total_kehadiran,
            item.tarif_per_pertemuan,
            item.total_gaji,
            dynamicFields ? JSON.stringify(dynamicFields) : null,
          ]
        );
        archivedRows.push({ ...inserted, nama: item.nama, matakuliah: item.matakuliah, semester: item.semester, tahun_ajaran: item.tahun_ajaran });
      }
      return archivedRows;
    });

    res.status(201).json({
      success: true,
      message: `Arsip cetak rekap gaji (${bulanAwal} s.d. ${bulanAkhir}) berhasil disimpan (${saved.length} baris).`,
      data: saved,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/rekap/gaji/arsip?q=... (FR-46)
 */
async function listRekapArsip(req, res, next) {
  try {
    const conditions = [];
    const params = [];
    if (req.query.q && String(req.query.q).trim() !== '') {
      params.push(`%${String(req.query.q).trim()}%`);
      const idx = params.length;
      conditions.push(`(u.nama ILIKE $${idx} OR m.nama_matakuliah ILIKE $${idx} OR rg.bulan_awal ILIKE $${idx} OR rg.bulan_akhir ILIKE $${idx})`);
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows } = await pool.query(
      `SELECT rg.*, u.nama, m.nama_matakuliah AS matakuliah, m.semester, m.tahun_ajaran
       FROM rekap_gaji rg
       JOIN users u ON u.id = rg.id_user
       JOIN jadwal j ON j.id = rg.id_jadwal
       JOIN matakuliah m ON m.id = j.id_matakuliah
       ${whereClause}
       ORDER BY rg.printed_at DESC, rg.id DESC`,
      params
    );
    res.json({ success: true, data: rows });
  } catch (err) {
    next(err);
  }
}

/**
 * PUT /api/rekap/gaji/:id (FR-46 dynamic_fields update on archive)
 */
async function updateRekapArsip(req, res, next) {
  try {
    const id = validatePositiveInt(req.params.id, 'id');
    const dynamicFields = parseDynamicFields(req.body.dynamic_fields);
    const { rows: [updated] } = await pool.query(
      'UPDATE rekap_gaji SET dynamic_fields = $1::jsonb WHERE id = $2 RETURNING *',
      [dynamicFields ? JSON.stringify(dynamicFields) : null, id]
    );
    if (!updated) {
      throw new AppError(404, 'REKAP_NOT_FOUND', 'Arsip rekap gaji tidak ditemukan.');
    }
    res.json({ success: true, message: 'Arsip rekap gaji diperbarui.', data: updated });
  } catch (err) {
    next(err);
  }
}

/**
 * DELETE /api/rekap/gaji/:id (FR-46)
 */
async function deleteRekapArsip(req, res, next) {
  try {
    const id = validatePositiveInt(req.params.id, 'id');
    const { rows: [deleted] } = await pool.query('DELETE FROM rekap_gaji WHERE id = $1 RETURNING id', [id]);
    if (!deleted) {
      throw new AppError(404, 'REKAP_NOT_FOUND', 'Arsip rekap gaji tidak ditemukan.');
    }
    res.json({ success: true, message: 'Arsip rekap gaji berhasil dihapus.', data: deleted });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getRekapGaji,
  cetakRekapGaji,
  listRekapArsip,
  updateRekapArsip,
  deleteRekapArsip,
};
