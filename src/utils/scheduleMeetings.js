/**
 * Ensures meeting slots 1..target_pertemuan exist in jadwal_pertemuan for a schedule,
 * preserving any assistant-rescheduled meetings (ON CONFLICT DO NOTHING).
 */
async function syncMeetingSlotsForJadwal(dbClient, jadwal) {
  if (!jadwal || !jadwal.id) return;
  const total = Math.min(Math.max(Number(jadwal.target_pertemuan || 8), 1), 16);
  for (let ke = 1; ke <= total; ke++) {
    await dbClient.query(
      `INSERT INTO jadwal_pertemuan
         (id_jadwal, pertemuan_ke, hari, jam_mulai, jam_selesai, ruangan)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (id_jadwal, pertemuan_ke) DO NOTHING`,
      [jadwal.id, ke, jadwal.hari, jadwal.jam_mulai, jadwal.jam_selesai, jadwal.ruangan]
    );
  }
}

module.exports = { syncMeetingSlotsForJadwal };
