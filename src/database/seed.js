const bcrypt = require('bcryptjs');
const { pool } = require('../config/db');

/**
 * Idempotent PostgreSQL / Supabase demo data seeder aligned with SRS v1.0.
 * Creates ADMIN, ASISTEN, and SISWA demo users, schedules, lesson topics,
 * enrollments (including NONAKTIF per BR-01 and multi-class M:N),
 * one sample attendance session, and rekap_gaji records.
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
      ['admin1', defaultHash, 'Admin Lab TI', 'ADMIN', 'ADM001', 'admin@presenmuh.ac.id', '081111111001', JSON.stringify({ Unit: 'Lab TI' })],
      ['asisten1', defaultHash, 'Rafie Rasydan', 'ASISTEN', '20220140166', 'rafie@presenmuh.ac.id', '081234567001', JSON.stringify({ Lab: 'Lab RPL', Angkatan: '2022' })],
      ['asisten2', defaultHash, 'Budi Santoso', 'ASISTEN', '20220140100', 'budi@presenmuh.ac.id', '081234567002', JSON.stringify({ Lab: 'Lab Jaringan' })],
      ['siswa1', defaultHash, 'Andi Wijaya', 'SISWA', '20230140001', 'andi@student.ac.id', '081300000001', JSON.stringify({ Kelas: 'TI-A', Semester: '5' })],
      ['siswa2', defaultHash, 'Siti Rahma', 'SISWA', '20230140002', 'siti@student.ac.id', '081300000002', JSON.stringify({ Kelas: 'TI-A', Semester: '5' })],
      ['siswa3', defaultHash, 'Dina Putri', 'SISWA', '20230140003', 'dina@student.ac.id', '081300000003', JSON.stringify({ Kelas: 'TI-B', Semester: '5' })],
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
    const { rows: [siswa1] } = await client.query("SELECT id FROM users WHERE username = 'siswa1'");
    const { rows: [siswa2] } = await client.query("SELECT id FROM users WHERE username = 'siswa2'");
    const { rows: [siswa3] } = await client.query("SELECT id FROM users WHERE username = 'siswa3'");

    const { rows: [jadwalCount] } = await client.query('SELECT COUNT(*)::int AS cnt FROM jadwal');
    if (jadwalCount.cnt === 0) {
      const { rows: [j1] } = await client.query(
        `INSERT INTO jadwal
         (id_asisten, matakuliah, kelas, hari, jam_mulai, jam_selesai, ruangan, target_pertemuan, tarif_per_pertemuan, dynamic_fields)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
         RETURNING id`,
        [asisten1.id, 'Pengembangan Aplikasi Mobile', 'TI-A', 'Senin', '08:00:00', '10:00:00', 'Lab Komputer 1', 8, 50000, JSON.stringify({ Kurikulum: '2026' })]
      );
      const { rows: [j2] } = await client.query(
        `INSERT INTO jadwal
         (id_asisten, matakuliah, kelas, hari, jam_mulai, jam_selesai, ruangan, target_pertemuan, tarif_per_pertemuan, dynamic_fields)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
         RETURNING id`,
        [asisten2.id, 'Pemrograman Web Lanjut', 'TI-B', 'Rabu', '13:00:00', '15:00:00', 'Lab Komputer 2', 8, 50000, JSON.stringify({ Stack: 'Express' })]
      );

      // Seed Materi 1..3 for Jadwal 1
      const { rows: [m1] } = await client.query(
        `INSERT INTO materi (id_jadwal, pertemuan_ke, judul_materi, deskripsi, dynamic_fields)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         RETURNING id`,
        [j1.id, 1, 'Pengenalan Kotlin & Jetpack Compose', 'Dasar UI deklaratif, Row, Column, dan Box.', JSON.stringify({ Modul: 'Pertemuan 1' })]
      );
      await client.query(
        `INSERT INTO materi (id_jadwal, pertemuan_ke, judul_materi, deskripsi, dynamic_fields)
         VALUES ($1, $2, $3, $4, $5::jsonb)`,
        [j1.id, 2, 'State Management & Validasi Form', 'State hoisting, remember, dan input form Material 3.', JSON.stringify({ Modul: 'Pertemuan 2' })]
      );
      await client.query(
        `INSERT INTO materi (id_jadwal, pertemuan_ke, judul_materi, deskripsi, dynamic_fields)
         VALUES ($1, $2, $3, $4, $5::jsonb)`,
        [j1.id, 3, 'Navigation Compose & Arsitektur MVVM', 'NavHost, StateFlow, ViewModel, dan ContainerApp.', JSON.stringify({ Modul: 'Pertemuan 3' })]
      );

      // Seed Enrollments (M:N demo + NONAKTIF demo per BR-01)
      await client.query(
        `INSERT INTO enrollments (id_siswa, id_jadwal, tanggal_enroll, status, catatan_enroll)
         VALUES ($1, $2, '2026-10-01', 'AKTIF', 'Terverifikasi Admin'),
                ($3, $2, '2026-10-01', 'AKTIF', 'Terverifikasi Admin'),
                ($4, $2, '2026-10-02', 'NONAKTIF', 'Menunggu aktivasi Admin'),
                ($1, $5, '2026-10-01', 'AKTIF', 'Enrolled multi-kelas')`,
        [siswa1.id, j1.id, siswa2.id, siswa3.id, j2.id]
      );

      // Seed 1 sample attendance session for Jadwal 1 (Meeting 1)
      const { rows: [p1] } = await client.query(
        `INSERT INTO presensi (id_jadwal, id_asisten, pertemuan_ke, tanggal, jam_masuk, catatan_kegiatan, dynamic_fields)
         VALUES ($1, $2, 1, '2026-10-05', '08:02:00', 'Praktikum pengenalan Compose berjalan lancar.', $3::jsonb)
         RETURNING id`,
        [j1.id, asisten1.id, JSON.stringify({ Ruangan: 'Lab 1' })]
      );

      await client.query(
        'INSERT INTO presensi_materi (id_presensi, id_materi) VALUES ($1, $2)',
        [p1.id, m1.id]
      );

      await client.query(
        `INSERT INTO presensi_detail (id_presensi, id_siswa, status_kehadiran, keterangan)
         VALUES ($1, $2, 'HADIR', NULL),
                ($1, $3, 'IZIN', 'Izin kegiatan himpunan')`,
        [p1.id, siswa1.id, siswa2.id]
      );

      await client.query(
        `INSERT INTO rekap_gaji (id_asisten, id_jadwal, jumlah_hadir, tarif_per_pertemuan, total_gaji, status_pembayaran)
         VALUES ($1, $2, 1, 50000, 50000, 'BELUM_DIBAYAR'),
                ($3, $4, 0, 50000, 0, 'BELUM_DIBAYAR')`,
        [asisten1.id, j1.id, asisten2.id, j2.id]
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
