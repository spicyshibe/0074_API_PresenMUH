/**
 * Recomputes deterministic 8-meeting assistant payroll for a given schedule
 * inside an active PostgreSQL client/transaction (BR-04, DR-04, NFR-12).
 */
async function recomputePayrollForSchedule(dbClient, jadwalId) {
  const { rows: [jadwal] } = await dbClient.query(
    'SELECT id, id_asisten, tarif_per_pertemuan FROM jadwal WHERE id = $1',
    [jadwalId]
  );
  if (!jadwal) return null;

  const { rows: [countRow] } = await dbClient.query(
    `SELECT COUNT(*)::int AS total_sesi
     FROM presensi
     WHERE id_jadwal = $1 AND id_asisten = $2`,
    [jadwal.id, jadwal.id_asisten]
  );

  const countedMeetings = Math.min(countRow ? countRow.total_sesi : 0, 8);
  const tarif = Number(jadwal.tarif_per_pertemuan);
  const totalGaji = countedMeetings * tarif;

  const { rows: [upserted] } = await dbClient.query(
    `INSERT INTO rekap_gaji (id_asisten, id_jadwal, jumlah_hadir, tarif_per_pertemuan, total_gaji)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (id_asisten, id_jadwal) DO UPDATE
     SET jumlah_hadir = EXCLUDED.jumlah_hadir,
         tarif_per_pertemuan = EXCLUDED.tarif_per_pertemuan,
         total_gaji = EXCLUDED.total_gaji
     RETURNING *`,
    [jadwal.id_asisten, jadwal.id, countedMeetings, tarif, totalGaji]
  );

  return upserted;
}

module.exports = { recomputePayrollForSchedule };
