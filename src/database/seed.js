const bcrypt = require('bcryptjs');
const { pool } = require('../config/db');
const { syncMeetingSlotsForJadwal } = require('../utils/scheduleMeetings');

/**
 * Idempotent PostgreSQL / Supabase demo data seeder for PresenMUH
 * (Teaching Assistant Attendance & Payroll System).
 */
async function seed() {
  let client;
  let inTx = false;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    inTx = true;

    const defaultHash = await bcrypt.hash('password123', 10);

    const demoUsers = [
      ['admin1', defaultHash, 'Admin Lab TI', 'ADMIN', 'ADM001', 'admin@presenmuh.ac.id', '081111111001', JSON.stringify({ Unit: 'Lab TI', Jabatan: 'Koordinator Lab' })],
      ['asisten1', defaultHash, 'Rafie Rasydan', 'ASISTEN', '20220140166', 'rafie@presenmuh.ac.id', '081234567001', JSON.stringify({ Lab: 'Lab Basis Data', Angkatan: '2022' })],
      ['asisten2', defaultHash, 'Budi Santoso', 'ASISTEN', '20220140100', 'budi@presenmuh.ac.id', '081234567002', JSON.stringify({ Lab: 'Lab Jaringan', Angkatan: '2022' })],
      ['asisten3', defaultHash, 'Siti Rahma', 'ASISTEN', '20220140112', 'siti@presenmuh.ac.id', '081234567003', JSON.stringify({ Lab: 'Lab RPL', Angkatan: '2022' })],
    ];

    for (const u of demoUsers) {
      await client.query(
        `INSERT INTO users
         (username, password_hash, nama, role, nomor_induk, email, no_hp, dynamic_fields)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
         ON CONFLICT DO NOTHING`,
        u
      );
    }

    const { rows: [asisten1] } = await client.query("SELECT id FROM users WHERE username = 'asisten1'");
    const { rows: [asisten2] } = await client.query("SELECT id FROM users WHERE username = 'asisten2'");
    const { rows: [asisten3] } = await client.query("SELECT id FROM users WHERE username = 'asisten3'");

    const { rows: [jadwalCount] } = await client.query('SELECT COUNT(*)::int AS cnt FROM jadwal');
    if (jadwalCount.cnt === 0) {
      const { rows: [j1] } = await client.query(
        `INSERT INTO jadwal
         (id_asisten, matakuliah, kelas, hari, jam_mulai, jam_selesai, ruangan, target_pertemuan, tarif_per_pertemuan, dynamic_fields)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
         RETURNING *`,
        [asisten1.id, 'Implementasi Basis Data', 'TI-A', 'Senin', '08:50:00', '10:30:00', 'Lab Komputer 1', 8, 50000, JSON.stringify({ Kurikulum: '2026', Semester: 'Ganjil' })]
      );
      const { rows: [j2] } = await client.query(
        `INSERT INTO jadwal
         (id_asisten, matakuliah, kelas, hari, jam_mulai, jam_selesai, ruangan, target_pertemuan, tarif_per_pertemuan, dynamic_fields)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
         RETURNING *`,
        [asisten2.id, 'Teknologi Server', 'TI-B', 'Rabu', '13:00:00', '15:00:00', 'Lab Komputer 2', 8, 50000, JSON.stringify({ Engine: 'Linux & Nginx' })]
      );
      const { rows: [j3] } = await client.query(
        `INSERT INTO jadwal
         (id_asisten, matakuliah, kelas, hari, jam_mulai, jam_selesai, ruangan, target_pertemuan, tarif_per_pertemuan, dynamic_fields)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
         RETURNING *`,
        [asisten3.id, 'Pengembangan Aplikasi Mobile', 'TI-C', 'Jumat', '09:00:00', '11:00:00', 'Lab Komputer 3', 8, 55000, JSON.stringify({ Stack: 'Jetpack Compose' })]
      );

      // Initialize per-meeting schedule slots 1..8 and demonstrate rescheduling Pertemuan 3 (08:50 -> 10:00)
      await syncMeetingSlotsForJadwal(client, j1);
      await syncMeetingSlotsForJadwal(client, j2);
      await syncMeetingSlotsForJadwal(client, j3);

      await client.query(
        `UPDATE jadwal_pertemuan
         SET jam_mulai = '10:00:00',
             jam_selesai = '11:40:00',
             catatan_perubahan = 'Dosen terjebak macet, jadwal diundur dari 08:50 ke 10:00 WIB.',
             dynamic_fields = $1::jsonb
         WHERE id_jadwal = $2 AND pertemuan_ke = 3`,
        [JSON.stringify({ Alasan: 'Dosen terjebak macet' }), j1.id]
      );

      // Seed Materi for Jadwal 1, 2, 3
      const { rows: [j1m1] } = await client.query(
        `INSERT INTO materi (id_jadwal, pertemuan_ke, judul_materi, deskripsi, dynamic_fields)
         VALUES ($1, 1, 'Normalisasi & DDL PostgreSQL', 'Merancang skema relasional 3NF dan constraint.', $2::jsonb)
         RETURNING id`,
        [j1.id, JSON.stringify({ Modul: 'Pertemuan 1' })]
      );
      const { rows: [j1m2] } = await client.query(
        `INSERT INTO materi (id_jadwal, pertemuan_ke, judul_materi, deskripsi, dynamic_fields)
         VALUES ($1, 2, 'Join, Indexing & Query Plan', 'Optimasi query multi-tabel dengan EXPLAIN ANALYZE.', $2::jsonb)
         RETURNING id`,
        [j1.id, JSON.stringify({ Modul: 'Pertemuan 2' })]
      );
      await client.query(
        `INSERT INTO materi (id_jadwal, pertemuan_ke, judul_materi, deskripsi, dynamic_fields)
         VALUES ($1, 3, 'Stored Procedure, Trigger & Transaksi ACID', 'Implementasi PL/pgSQL trigger dan rollback.', $2::jsonb)`,
        [j1.id, JSON.stringify({ Modul: 'Pertemuan 3' })]
      );

      const { rows: [j2m1] } = await client.query(
        `INSERT INTO materi (id_jadwal, pertemuan_ke, judul_materi, deskripsi, dynamic_fields)
         VALUES ($1, 1, 'Reverse Proxy Nginx & Process Manager', 'Konfigurasi server produksi Node.js.', $2::jsonb)
         RETURNING id`,
        [j2.id, JSON.stringify({ Modul: 'Pertemuan 1' })]
      );
      await client.query(
        `INSERT INTO materi (id_jadwal, pertemuan_ke, judul_materi, deskripsi, dynamic_fields)
         VALUES ($1, 1, 'Jetpack Compose & Navigation', 'Dasar UI deklaratif Material 3.', $2::jsonb)`,
        [j3.id, JSON.stringify({ Modul: 'Pertemuan 1' })]
      );

      // Seed assistant attendance sessions
      const { rows: [p1] } = await client.query(
        `INSERT INTO presensi
         (id_jadwal, id_asisten, pertemuan_ke, tanggal, jam_masuk, jam_keluar, status_kehadiran, catatan_kegiatan, dynamic_fields)
         VALUES ($1, $2, 1, '2026-11-16', '08:48:00', '10:32:00', 'HADIR', 'Membimbing praktik DDL PostgreSQL dan relasi FK.', $3::jsonb)
         RETURNING id`,
        [j1.id, asisten1.id, JSON.stringify({ Metode: 'Luring', Ruangan: 'Lab Komputer 1' })]
      );
      const { rows: [p2] } = await client.query(
        `INSERT INTO presensi
         (id_jadwal, id_asisten, pertemuan_ke, tanggal, jam_masuk, jam_keluar, status_kehadiran, catatan_kegiatan, dynamic_fields)
         VALUES ($1, $2, 2, '2026-11-23', '08:50:00', '10:35:00', 'HADIR', 'Praktik optimasi index dan multi-join.', $3::jsonb)
         RETURNING id`,
        [j1.id, asisten1.id, JSON.stringify({ Metode: 'Luring', Ruangan: 'Lab Komputer 1' })]
      );

      await client.query(
        'INSERT INTO presensi_materi (id_presensi, id_materi) VALUES ($1, $2), ($3, $4)',
        [p1.id, j1m1.id, p2.id, j1m2.id]
      );

      const { rows: [p3] } = await client.query(
        `INSERT INTO presensi
         (id_jadwal, id_asisten, pertemuan_ke, tanggal, jam_masuk, jam_keluar, status_kehadiran, catatan_kegiatan, dynamic_fields)
         VALUES ($1, $2, 1, '2026-11-18', '12:55:00', '15:00:00', 'HADIR', 'Setup Nginx reverse proxy server praktikum.', $3::jsonb)
         RETURNING id`,
        [j2.id, asisten2.id, JSON.stringify({ Metode: 'Luring', Ruangan: 'Lab Komputer 2' })]
      );
      await client.query(
        'INSERT INTO presensi_materi (id_presensi, id_materi) VALUES ($1, $2)',
        [p3.id, j2m1.id]
      );

      await client.query(
        `INSERT INTO rekap_gaji
         (id_asisten, id_jadwal, jumlah_hadir, tarif_per_pertemuan, bonus, potongan, total_gaji, periode, status_pembayaran, catatan, dynamic_fields)
         VALUES
           ($1, $2, 2, 50000, 0, 0, 100000, 'Semester Ganjil 2026', 'BELUM_DIBAYAR', 'Terhitung dari 2 sesi HADIR.', $7::jsonb),
           ($3, $4, 1, 50000, 0, 0, 50000, 'Semester Ganjil 2026', 'BELUM_DIBAYAR', 'Terhitung dari 1 sesi HADIR.', $7::jsonb),
           ($5, $6, 0, 55000, 0, 0, 0, 'Semester Ganjil 2026', 'BELUM_DIBAYAR', 'Belum ada sesi HADIR.', $7::jsonb)`,
        [asisten1.id, j1.id, asisten2.id, j2.id, asisten3.id, j3.id, JSON.stringify({ Bank: 'BSI', Batch: 'Tahap 1' })]
      );
    }

    await client.query('COMMIT');
    console.log('PostgreSQL seed completed successfully! Default demo password: password123');
  } catch (err) {
    if (client && inTx) {
      await client.query('ROLLBACK').catch(() => {});
    }
    console.error('Seed failed:', err.code || err.message);
    if (err.code === 'ECONNREFUSED' || err.code === 'ENOTFOUND') {
      console.error('Hint: Pastikan DATABASE_URL Supabase di .env sudah diisi dengan benar.');
    }
    process.exitCode = 1;
  } finally {
    if (client) client.release();
    await pool.end();
  }
}

seed();
