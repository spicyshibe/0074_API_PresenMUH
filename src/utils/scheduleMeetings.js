const { getWibNow } = require('./validation');

const DAY_INDEX = {
  minggu: 0,
  senin: 1,
  selasa: 2,
  rabu: 3,
  kamis: 4,
  jumat: 5,
  sabtu: 6,
};

/**
 * Computes a deterministic YYYY-MM-DD date string for meeting N aligned to WIB week.
 */
function computeMeetingDate(hari, pertemuanKe) {
  const todayStr = getWibNow().tanggal;
  const [y, m, d] = todayStr.split('-').map(Number);
  const anchor = new Date(Date.UTC(y, m - 1, d));

  const targetDay = DAY_INDEX[String(hari || 'Senin').trim().toLowerCase()] ?? 1;
  const currentIso = (anchor.getUTCDay() + 6) % 7;
  const targetIso = (targetDay + 6) % 7;
  const offsetDays = (targetIso - currentIso) + ((Math.max(Number(pertemuanKe || 1), 1) - 1) * 7);

  anchor.setUTCDate(anchor.getUTCDate() + offsetDays);
  return anchor.toISOString().slice(0, 10);
}

/**
 * Ensures meeting slots 1..target_pertemuan exist in jadwal_pertemuan and every meeting
 * has a synchronized presensi row (default BELUM_ABSEN with matching tanggal).
 */
async function syncMeetingAndPresensiSlots(dbClient, jadwal) {
  if (!jadwal || !jadwal.id) return;
  const total = Math.min(Math.max(Number(jadwal.target_pertemuan || 16), 1), 16);

  for (let ke = 1; ke <= total; ke++) {
    const tanggal = computeMeetingDate(jadwal.hari, ke);
    const defaultJudul = `Materi Pertemuan ${ke}`;
    await dbClient.query(
      `INSERT INTO jadwal_pertemuan
         (id_jadwal, pertemuan_ke, hari, tanggal_pertemuan, jam_mulai, jam_selesai, ruangan, judul_materi)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (id_jadwal, pertemuan_ke) DO NOTHING`,
      [jadwal.id, ke, jadwal.hari, tanggal, jadwal.jam_mulai, jadwal.jam_selesai, jadwal.ruangan, defaultJudul]
    );
  }

  const { rows: meetings } = await dbClient.query(
    `SELECT id, pertemuan_ke, tanggal_pertemuan
     FROM jadwal_pertemuan
     WHERE id_jadwal = $1
     ORDER BY pertemuan_ke ASC`,
    [jadwal.id]
  );

  for (const jp of meetings) {
    await dbClient.query(
      `INSERT INTO presensi
         (id_jadwal, id_asisten, id_pertemuan, pertemuan_ke, tanggal, jam_masuk, jam_keluar, status_kehadiran)
       VALUES ($1, $2, $3, $4, $5, NULL, NULL, 'BELUM_ABSEN')
       ON CONFLICT (id_jadwal, pertemuan_ke) DO UPDATE
       SET id_pertemuan = EXCLUDED.id_pertemuan,
           id_asisten = EXCLUDED.id_asisten,
           tanggal = EXCLUDED.tanggal`,
      [jadwal.id, jadwal.id_asisten, jp.id, jp.pertemuan_ke, jp.tanggal_pertemuan]
    );
  }
}

module.exports = {
  computeMeetingDate,
  syncMeetingAndPresensiSlots,
  syncMeetingSlotsForJadwal: syncMeetingAndPresensiSlots,
};
