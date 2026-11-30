/**
 * Recomputes deterministic 8-meeting assistant payroll for a given schedule
 * inside an active PostgreSQL client/transaction. Only 'HADIR' attendance logs
 * count toward the 8-meeting cap, while bonus/potongan adjustments are preserved.
 */
async function recomputePayrollForSchedule(dbClient, jadwalId, overrides = null) {
  const { rows: [jadwal] } = await dbClient.query(
    'SELECT id, id_asisten, tarif_per_pertemuan, target_pertemuan FROM jadwal WHERE id = $1',
    [jadwalId]
  );
  if (!jadwal) return null;

  const { rows: [countRow] } = await dbClient.query(
    `SELECT COUNT(CASE WHEN status_kehadiran = 'HADIR' THEN 1 END)::int AS total_hadir
     FROM presensi
     WHERE id_jadwal = $1 AND id_asisten = $2`,
    [jadwal.id, jadwal.id_asisten]
  );

  const { rows: [existing] } = await dbClient.query(
    'SELECT * FROM rekap_gaji WHERE id_asisten = $1 AND id_jadwal = $2',
    [jadwal.id_asisten, jadwal.id]
  );

  const maxMeetings = Math.min(Number(jadwal.target_pertemuan || 8), 8);
  const countedMeetings = Math.min(countRow ? countRow.total_hadir : 0, maxMeetings);
  const tarif = Number(jadwal.tarif_per_pertemuan);

  const bonus = overrides?.bonus !== undefined ? Number(overrides.bonus) : Number(existing?.bonus || 0);
  const potongan = overrides?.potongan !== undefined ? Number(overrides.potongan) : Number(existing?.potongan || 0);
  const totalGaji = Math.max(0, countedMeetings * tarif + bonus - potongan);

  const periode = overrides?.periode !== undefined ? overrides.periode : (existing?.periode || 'Semester Ganjil 2026');
  const statusPembayaran = overrides?.status_pembayaran !== undefined
    ? overrides.status_pembayaran
    : (existing?.status_pembayaran || 'BELUM_DIBAYAR');
  const catatan = overrides?.catatan !== undefined ? overrides.catatan : (existing?.catatan ?? null);
  const dynamicFields = overrides?.dynamic_fields !== undefined
    ? overrides.dynamic_fields
    : (existing?.dynamic_fields ?? null);

  const { rows: [upserted] } = await dbClient.query(
    `INSERT INTO rekap_gaji
       (id_asisten, id_jadwal, jumlah_hadir, tarif_per_pertemuan, bonus, potongan, total_gaji, periode, status_pembayaran, catatan, dynamic_fields)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
     ON CONFLICT (id_asisten, id_jadwal) DO UPDATE
     SET jumlah_hadir = EXCLUDED.jumlah_hadir,
         tarif_per_pertemuan = EXCLUDED.tarif_per_pertemuan,
         bonus = EXCLUDED.bonus,
         potongan = EXCLUDED.potongan,
         total_gaji = EXCLUDED.total_gaji,
         periode = EXCLUDED.periode,
         status_pembayaran = EXCLUDED.status_pembayaran,
         catatan = EXCLUDED.catatan,
         dynamic_fields = EXCLUDED.dynamic_fields
     RETURNING *`,
    [
      jadwal.id_asisten,
      jadwal.id,
      countedMeetings,
      tarif,
      bonus,
      potongan,
      totalGaji,
      periode,
      statusPembayaran,
      catatan,
      dynamicFields ? JSON.stringify(dynamicFields) : null,
    ]
  );

  return upserted;
}

module.exports = { recomputePayrollForSchedule };
