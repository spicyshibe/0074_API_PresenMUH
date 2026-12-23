const { pool } = require('../config/db');
const {
  AppError,
  parseDynamicFields,
  requireNonEmpty,
  validatePositiveInt,
  normalizeTime,
  normalizeHari,
  parsePagination,
} = require('../utils/validation');
const { withTransaction, assertScheduleMemberAccess } = require('../utils/dbHelpers');
const { parseCsvInput } = require('../utils/csvHelper');

async function enrichJadwalList(db, jadwalRows) {
  if (!jadwalRows || jadwalRows.length === 0) return jadwalRows;
  const ids = jadwalRows.map((j) => j.id);
  const { rows: pengampuRows } = await db.query(
    `SELECT jp.id_jadwal, jp.id_user, jp.peran_di_kelas, u.nama, u.username
     FROM jadwal_pengampu jp
     JOIN users u ON u.id = jp.id_user
     WHERE jp.id_jadwal = ANY($1::int[])
     ORDER BY CASE WHEN jp.peran_di_kelas = 'INSTRUKTUR' THEN 1 ELSE 2 END, u.nama ASC`,
    [ids]
  );

  const byJadwal = new Map();
  for (const row of pengampuRows) {
    if (!byJadwal.has(row.id_jadwal)) byJadwal.set(row.id_jadwal, []);
    byJadwal.get(row.id_jadwal).push(row);
  }

  return jadwalRows.map((j) => {
    const members = byJadwal.get(j.id) || [];
    const instruktur = members.find((m) => m.peran_di_kelas === 'INSTRUKTUR') || null;
    const asistenList = members.filter((m) => m.peran_di_kelas === 'ASISTEN');
    return {
      ...j,
      id_instruktur: instruktur ? instruktur.id_user : null,
      nama_instruktur: instruktur ? instruktur.nama : null,
      asisten_ids: asistenList.map((a) => a.id_user),
      nama_asisten: asistenList.map((a) => a.nama).join(', '),
      asisten_list: asistenList.map((a) => ({ id: a.id_user, nama: a.nama, username: a.username })),
    };
  });
}

async function replaceScheduleTeachers(client, jadwalId, instrukturId, asistenIds) {
  await client.query('DELETE FROM jadwal_pengampu WHERE id_jadwal = $1', [jadwalId]);

  if (instrukturId) {
    const instIdNum = validatePositiveInt(instrukturId, 'id_instruktur');
    const { rows: [u] } = await client.query('SELECT id FROM users WHERE id = $1', [instIdNum]);
    if (!u) {
      throw new AppError(404, 'USER_NOT_FOUND', `Instruktur dengan id ${instIdNum} tidak ditemukan.`);
    }
    await client.query(
      `INSERT INTO jadwal_pengampu (id_jadwal, id_user, peran_di_kelas)
       VALUES ($1, $2, 'INSTRUKTUR')
       ON CONFLICT (id_jadwal, id_user) DO UPDATE SET peran_di_kelas = 'INSTRUKTUR'`,
      [jadwalId, instIdNum]
    );
  }

  if (Array.isArray(asistenIds)) {
    const cleanIds = [...new Set(asistenIds.map((x) => Number(x)).filter((x) => Number.isInteger(x) && x > 0))];
    for (const aId of cleanIds) {
      if (instrukturId && Number(instrukturId) === aId) continue;
      const { rows: [u] } = await client.query('SELECT id FROM users WHERE id = $1', [aId]);
      if (!u) {
        throw new AppError(404, 'USER_NOT_FOUND', `Asisten dengan id ${aId} tidak ditemukan.`);
      }
      await client.query(
        `INSERT INTO jadwal_pengampu (id_jadwal, id_user, peran_di_kelas)
         VALUES ($1, $2, 'ASISTEN')
         ON CONFLICT (id_jadwal, id_user) DO UPDATE SET peran_di_kelas = 'ASISTEN'`,
        [jadwalId, aId]
      );
    }
  }
}

/**
 * GET /api/jadwal?q=...&userId=...
 */
async function listJadwal(req, res, next) {
  try {
    const { limit, offset, page } = parsePagination(req.query);
    const conditions = [];
    const params = [];

    if (req.user.role !== 'ADMIN') {
      params.push(req.user.id);
      conditions.push(`EXISTS (SELECT 1 FROM jadwal_pengampu jp WHERE jp.id_jadwal = j.id AND jp.id_user = $${params.length})`);
    } else if (req.query.userId || req.query.asistenId) {
      const uid = validatePositiveInt(req.query.userId || req.query.asistenId, 'userId');
      params.push(uid);
      conditions.push(`EXISTS (SELECT 1 FROM jadwal_pengampu jp WHERE jp.id_jadwal = j.id AND jp.id_user = $${params.length})`);
    }

    if (req.query.q && String(req.query.q).trim() !== '') {
      const q = `%${String(req.query.q).trim()}%`;
      params.push(q);
      const idx = params.length;
      conditions.push(
        `(m.nama_matakuliah ILIKE $${idx} OR j.hari ILIKE $${idx} OR COALESCE(j.kelas, '') ILIKE $${idx} OR j.ruangan ILIKE $${idx}
          OR EXISTS (SELECT 1 FROM jadwal_pengampu jp JOIN users u ON u.id = jp.id_user WHERE jp.id_jadwal = j.id AND u.nama ILIKE $${idx}))`
      );
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows: [countRow] } = await pool.query(
      `SELECT COUNT(*)::int AS total
       FROM jadwal j
       JOIN matakuliah m ON m.id = j.id_matakuliah
       ${whereClause}`,
      params
    );

    params.push(limit, offset);
    const { rows } = await pool.query(
      `SELECT j.*, m.nama_matakuliah AS matakuliah, m.semester, m.tahun_ajaran, m.sks
       FROM jadwal j
       JOIN matakuliah m ON m.id = j.id_matakuliah
       ${whereClause}
       ORDER BY j.id DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    const enriched = await enrichJadwalList(pool, rows);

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
 * GET /api/jadwal/:id (FR-34)
 */
async function getJadwalById(req, res, next) {
  try {
    const jadwalId = validatePositiveInt(req.params.id, 'id');
    const jadwal = await assertScheduleMemberAccess(pool, jadwalId, req.user);
    const [enriched] = await enrichJadwalList(pool, [{
      ...jadwal,
      matakuliah: jadwal.nama_matakuliah,
    }]);
    res.json({ success: true, data: enriched });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/jadwal (FR-32, FR-33)
 */
async function createJadwal(req, res, next) {
  try {
    const idMatakuliah = validatePositiveInt(req.body.id_matakuliah, 'id_matakuliah');
    const hari = normalizeHari(req.body.hari);
    const jamMasuk = normalizeTime(req.body.jam_masuk, 'jam_masuk');
    const jamKeluar = normalizeTime(req.body.jam_keluar, 'jam_keluar');
    if (jamKeluar <= jamMasuk) {
      throw new AppError(400, 'INVALID_TIME_RANGE', 'Jam keluar harus lebih besar dari Jam masuk.');
    }
    const ruangan = requireNonEmpty(req.body.ruangan, 'ruangan');
    const kelas = req.body.kelas && String(req.body.kelas).trim() !== '' ? String(req.body.kelas).trim() : null;
    const dynamicFields = parseDynamicFields(req.body.dynamic_fields);

    const instrukturId = req.body.id_instruktur || req.body.instruktur_id || null;
    const asistenIds = Array.isArray(req.body.asisten_ids) ? req.body.asisten_ids : [];

    const createdId = await withTransaction(async (client) => {
      const { rows: [mk] } = await client.query('SELECT id FROM matakuliah WHERE id = $1', [idMatakuliah]);
      if (!mk) {
        throw new AppError(404, 'MATAKULIAH_NOT_FOUND', 'Matakuliah yang dipilih tidak ditemukan.');
      }

      const { rows: [inserted] } = await client.query(
        `INSERT INTO jadwal (id_matakuliah, hari, jam_masuk, jam_keluar, kelas, ruangan, dynamic_fields)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
         RETURNING id`,
        [idMatakuliah, hari, jamMasuk, jamKeluar, kelas, ruangan, dynamicFields ? JSON.stringify(dynamicFields) : null]
      );

      await replaceScheduleTeachers(client, inserted.id, instrukturId, asistenIds);
      return inserted.id;
    });

    const { rows: [row] } = await pool.query(
      `SELECT j.*, m.nama_matakuliah AS matakuliah, m.semester, m.tahun_ajaran, m.sks
       FROM jadwal j JOIN matakuliah m ON m.id = j.id_matakuliah WHERE j.id = $1`,
      [createdId]
    );
    const [enriched] = await enrichJadwalList(pool, [row]);

    res.status(201).json({
      success: true,
      message: 'Jadwal mengajar berhasil dibuat.',
      data: enriched,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * PUT /api/jadwal/:id
 */
async function updateJadwal(req, res, next) {
  try {
    const jadwalId = validatePositiveInt(req.params.id, 'id');

    await withTransaction(async (client) => {
      const { rows: [existing] } = await client.query('SELECT * FROM jadwal WHERE id = $1', [jadwalId]);
      if (!existing) {
        throw new AppError(404, 'JADWAL_NOT_FOUND', 'Jadwal mengajar tidak ditemukan.');
      }

      const idMatakuliah =
        req.body.id_matakuliah !== undefined
          ? validatePositiveInt(req.body.id_matakuliah, 'id_matakuliah')
          : existing.id_matakuliah;

      const hari = req.body.hari !== undefined ? normalizeHari(req.body.hari) : existing.hari;
      const jamMasuk = req.body.jam_masuk !== undefined ? normalizeTime(req.body.jam_masuk, 'jam_masuk') : existing.jam_masuk;
      const jamKeluar = req.body.jam_keluar !== undefined ? normalizeTime(req.body.jam_keluar, 'jam_keluar') : existing.jam_keluar;
      if (jamKeluar <= jamMasuk) {
        throw new AppError(400, 'INVALID_TIME_RANGE', 'Jam keluar harus lebih besar dari Jam masuk.');
      }

      const ruangan = req.body.ruangan !== undefined ? requireNonEmpty(req.body.ruangan, 'ruangan') : existing.ruangan;
      const kelas =
        req.body.kelas !== undefined
          ? String(req.body.kelas || '').trim() || null
          : existing.kelas;

      const dynamicFields =
        req.body.dynamic_fields !== undefined ? parseDynamicFields(req.body.dynamic_fields) : existing.dynamic_fields;

      await client.query(
        `UPDATE jadwal
         SET id_matakuliah = $1, hari = $2, jam_masuk = $3, jam_keluar = $4,
             kelas = $5, ruangan = $6, dynamic_fields = $7::jsonb
         WHERE id = $8`,
        [idMatakuliah, hari, jamMasuk, jamKeluar, kelas, ruangan, dynamicFields ? JSON.stringify(dynamicFields) : null, jadwalId]
      );

      if (
        req.body.id_instruktur !== undefined ||
        req.body.instruktur_id !== undefined ||
        Array.isArray(req.body.asisten_ids)
      ) {
        const instId = req.body.id_instruktur !== undefined ? req.body.id_instruktur : req.body.instruktur_id;
        const asisIds = Array.isArray(req.body.asisten_ids) ? req.body.asisten_ids : [];
        await replaceScheduleTeachers(client, jadwalId, instId, asisIds);
      }
    });

    const { rows: [row] } = await pool.query(
      `SELECT j.*, m.nama_matakuliah AS matakuliah, m.semester, m.tahun_ajaran, m.sks
       FROM jadwal j JOIN matakuliah m ON m.id = j.id_matakuliah WHERE j.id = $1`,
      [jadwalId]
    );
    const [enriched] = await enrichJadwalList(pool, [row]);

    res.json({
      success: true,
      message: 'Jadwal mengajar berhasil diperbarui.',
      data: enriched,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * DELETE /api/jadwal/:id (FR-36)
 */
async function deleteJadwal(req, res, next) {
  try {
    const jadwalId = validatePositiveInt(req.params.id, 'id');
    const { rows: [deleted] } = await pool.query('DELETE FROM jadwal WHERE id = $1 RETURNING id', [jadwalId]);
    if (!deleted) {
      throw new AppError(404, 'JADWAL_NOT_FOUND', 'Jadwal mengajar tidak ditemukan.');
    }
    res.json({
      success: true,
      message: 'Jadwal mengajar berhasil dihapus.',
      data: deleted,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/jadwal/import-csv (FR-35, NFR-04 ACID Batch)
 * Supported CSV columns: hari, matakuliah, jam_masuk, jam_keluar, ruangan, optional kelas, instruktur, asisten (pipe '|'-separated)
 */
async function importJadwalCsv(req, res, next) {
  try {
    const records = parseCsvInput(req, 'CSV Jadwal');

    const createdIds = await withTransaction(async (client) => {
      const ids = [];
      for (let idx = 0; idx < records.length; idx++) {
        const rowNum = idx + 2;
        const row = records[idx];
        const hari = normalizeHari(row.hari);
        const mkName = String(row.matakuliah || row.nama_matakuliah || '').trim();
        if (!mkName) {
          throw new AppError(400, 'CSV_ROW_INVALID', `Baris ${rowNum}: Kolom 'matakuliah' wajib diisi.`);
        }
        const { rows: [mk] } = await client.query(
          'SELECT id FROM matakuliah WHERE LOWER(nama_matakuliah) = LOWER($1)',
          [mkName]
        );
        if (!mk) {
          throw new AppError(400, 'CSV_ROW_INVALID', `Baris ${rowNum}: Matakuliah '${mkName}' belum terdaftar.`);
        }

        const jamMasuk = normalizeTime(row.jam_masuk, `Baris ${rowNum} jam_masuk`);
        const jamKeluar = normalizeTime(row.jam_keluar, `Baris ${rowNum} jam_keluar`);
        if (jamKeluar <= jamMasuk) {
          throw new AppError(400, 'CSV_ROW_INVALID', `Baris ${rowNum}: jam_keluar harus lebih besar dari jam_masuk.`);
        }
        const ruangan = requireNonEmpty(row.ruangan, `Baris ${rowNum} ruangan`);
        const kelas = row.kelas && String(row.kelas).trim() !== '' ? String(row.kelas).trim() : null;

        const { rows: [inserted] } = await client.query(
          `INSERT INTO jadwal (id_matakuliah, hari, jam_masuk, jam_keluar, kelas, ruangan)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [mk.id, hari, jamMasuk, jamKeluar, kelas, ruangan]
        );

        let instrukturId = null;
        const rawInst = String(row.instruktur || row.nama_instruktur || '').trim();
        if (rawInst) {
          const { rows: [uInst] } = await client.query(
            'SELECT id FROM users WHERE LOWER(nama) = LOWER($1) OR LOWER(username) = LOWER($1) LIMIT 1',
            [rawInst]
          );
          if (!uInst) {
            throw new AppError(400, 'CSV_ROW_INVALID', `Baris ${rowNum}: Instruktur '${rawInst}' tidak ditemukan.`);
          }
          instrukturId = uInst.id;
        }

        const asistenIds = [];
        const rawAsisten = String(row.asisten || row.nama_asisten || '').trim();
        if (rawAsisten) {
          for (const token of rawAsisten.split('|').map((s) => s.trim()).filter(Boolean)) {
            const { rows: [uAsis] } = await client.query(
              'SELECT id FROM users WHERE LOWER(nama) = LOWER($1) OR LOWER(username) = LOWER($1) LIMIT 1',
              [token]
            );
            if (!uAsis) {
              throw new AppError(400, 'CSV_ROW_INVALID', `Baris ${rowNum}: Asisten '${token}' tidak ditemukan.`);
            }
            asistenIds.push(uAsis.id);
          }
        }

        await replaceScheduleTeachers(client, inserted.id, instrukturId, asistenIds);
        ids.push(inserted.id);
      }
      return ids;
    });

    const { rows } = await pool.query(
      `SELECT j.*, m.nama_matakuliah AS matakuliah, m.semester, m.tahun_ajaran, m.sks
       FROM jadwal j JOIN matakuliah m ON m.id = j.id_matakuliah
       WHERE j.id = ANY($1::int[]) ORDER BY j.id ASC`,
      [createdIds]
    );
    const enriched = await enrichJadwalList(pool, rows);

    res.status(201).json({
      success: true,
      message: `${enriched.length} jadwal berhasil diimpor dari CSV.`,
      data: enriched,
      meta: { count: enriched.length },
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
  importJadwalCsv,
};
