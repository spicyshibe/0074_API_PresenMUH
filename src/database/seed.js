const bcrypt = require('bcryptjs');
const { pool } = require('../config/db');

/**
 * Idempotent PostgreSQL / Supabase demo data seeder for PresenMUH v3.0
 * matching the 8-table SRS schema and Figma prototype examples.
 */
async function seed() {
  let client;
  let inTx = false;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    inTx = true;

    const demoPassword = process.env.SEED_DEMO_PASSWORD || 'password123';
    const defaultHash = await bcrypt.hash(demoPassword, 10);

    const demoUsers = [
      ['admin1', defaultHash, 'Admin Lab TI', 'ADMIN', null, null, null, true, JSON.stringify({ Unit: 'Lab TI', Jabatan: 'Koordinator Lab' })],
      ['instruktur1', defaultHash, 'Dosen Instruktur A', 'ASDOS_INSTRUKTUR', 'INSTRUKTUR', '@instruktur_ti', null, true, JSON.stringify({ Lab: 'Lab Basis Data', Homebase: 'TI UMY' })],
      ['asisten1', defaultHash, 'Rafie Rasydan', 'ASDOS_INSTRUKTUR', 'ASISTEN', '@rafie_asdos', null, true, JSON.stringify({ Lab: 'Lab Basis Data', Angkatan: '2024' })],
      ['asisten2', defaultHash, 'Budi Santoso', 'ASDOS_INSTRUKTUR', 'ASISTEN', '@budi_asdos', null, true, JSON.stringify({ Lab: 'Lab Jaringan', Angkatan: '2023' })],
      ['asistenbaru', defaultHash, 'Siti Rahma', 'ASDOS_INSTRUKTUR', 'ASISTEN', null, null, false, JSON.stringify({ StatusAkun: 'Akun Baru' })],
    ];

    for (const u of demoUsers) {
      await client.query(
        `INSERT INTO users
         (username, password_hash, nama, role, status, telegram_id, foto_profil_url, is_profile_completed, dynamic_fields)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
         ON CONFLICT (username) DO NOTHING`,
        u
      );
    }

    const { rows: [admin1] } = await client.query("SELECT id FROM users WHERE username = 'admin1'");
    const { rows: [instruktur1] } = await client.query("SELECT id FROM users WHERE username = 'instruktur1'");
    const { rows: [asisten1] } = await client.query("SELECT id FROM users WHERE username = 'asisten1'");
    const { rows: [asisten2] } = await client.query("SELECT id FROM users WHERE username = 'asisten2'");
    const { rows: [asistenbaru] } = await client.query("SELECT id FROM users WHERE username = 'asistenbaru'");

    // Global payroll rates matching Figma (Instruktur = 100.000, Asisten = 75.000)
    await client.query(
      `INSERT INTO tarif_gaji (status_pengajar, nominal_per_pertemuan, updated_by)
       VALUES ('INSTRUKTUR', 100000, $1), ('ASISTEN', 75000, $1)
       ON CONFLICT (status_pengajar) DO NOTHING`,
      [admin1.id]
    );

    const { rows: [mkCount] } = await client.query('SELECT COUNT(*)::int AS cnt FROM matakuliah');
    if (mkCount.cnt === 0) {
      const { rows: [mk1] } = await client.query(
        `INSERT INTO matakuliah (nama_matakuliah, semester, tahun_ajaran, sks, dynamic_fields)
         VALUES ($1, $2, $3, $4, $5::jsonb) RETURNING *`,
        ['Implementasi Basis Data', 3, '2025/2026', 3, JSON.stringify({ Kurikulum: '2025' })]
      );
      const { rows: [mk2] } = await client.query(
        `INSERT INTO matakuliah (nama_matakuliah, semester, tahun_ajaran, sks, dynamic_fields)
         VALUES ($1, $2, $3, $4, $5::jsonb) RETURNING *`,
        ['Teknologi Server', 5, '2025/2026', 3, JSON.stringify({ Kurikulum: '2025' })]
      );
      const { rows: [mk3] } = await client.query(
        `INSERT INTO matakuliah (nama_matakuliah, semester, tahun_ajaran, sks, dynamic_fields)
         VALUES ($1, $2, $3, $4, $5::jsonb) RETURNING *`,
        ['Pengembangan Aplikasi Mobile', 5, '2025/2026', 3, JSON.stringify({ Stack: 'Jetpack Compose' })]
      );

      const { rows: [j1] } = await client.query(
        `INSERT INTO jadwal (id_matakuliah, hari, jam_masuk, jam_keluar, kelas, ruangan, dynamic_fields)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb) RETURNING *`,
        [mk1.id, 'Senin', '08:50:00', '10:30:00', 'TI-A', 'Lab Komputer 1', JSON.stringify({ Gedung: 'Lab Terpadu' })]
      );
      const { rows: [j2] } = await client.query(
        `INSERT INTO jadwal (id_matakuliah, hari, jam_masuk, jam_keluar, kelas, ruangan, dynamic_fields)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb) RETURNING *`,
        [mk2.id, 'Rabu', '13:00:00', '15:00:00', 'TI-B', 'Lab Komputer 2', JSON.stringify({ Gedung: 'Lab Terpadu' })]
      );
      const { rows: [j3] } = await client.query(
        `INSERT INTO jadwal (id_matakuliah, hari, jam_masuk, jam_keluar, kelas, ruangan, dynamic_fields)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb) RETURNING *`,
        [mk3.id, 'Jumat', '09:00:00', '11:00:00', 'TI-C', 'Lab Komputer 3', JSON.stringify({ Gedung: 'Lab Terpadu' })]
      );

      const pengampuPairs = [
        [j1.id, instruktur1.id, 'INSTRUKTUR'],
        [j1.id, asisten1.id, 'ASISTEN'],
        [j2.id, instruktur1.id, 'INSTRUKTUR'],
        [j2.id, asisten2.id, 'ASISTEN'],
        [j2.id, asistenbaru.id, 'ASISTEN'],
        [j3.id, instruktur1.id, 'INSTRUKTUR'],
        [j3.id, asisten1.id, 'ASISTEN'],
      ];
      for (const pair of pengampuPairs) {
        await client.query(
          `INSERT INTO jadwal_pengampu (id_jadwal, id_user, peran_di_kelas)
           VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
          pair
        );
      }

      // Sample attendance across 2026-10..2026-12 (10 sessions for asisten1 on j1 to prove no 8-cap)
      const presensiRows = [
        [j1.id, asisten1.id, '2026-10-05', 'Normalisasi & DDL PostgreSQL', '08:50:00', '10:30:00'],
        [j1.id, asisten1.id, '2026-10-12', 'Join, Indexing & Query Plan', '08:52:00', '10:30:00'],
        [j1.id, asisten1.id, '2026-10-19', 'Stored Procedure & Trigger', '08:55:00', '10:35:00'],
        [j1.id, asisten1.id, '2026-10-26', 'Transaksi ACID & Locking', '08:50:00', '10:30:00'],
        [j1.id, asisten1.id, '2026-11-02', 'Views & Materialized Views', '08:50:00', '10:30:00'],
        [j1.id, asisten1.id, '2026-11-09', 'Partitioning Tabel Besar', '08:51:00', '10:30:00'],
        [j1.id, asisten1.id, '2026-11-16', 'Full-Text Search PostgreSQL', '08:50:00', '10:30:00'],
        [j1.id, asisten1.id, '2026-11-23', 'JSONB & Semi-Structured Data', '08:54:00', '10:30:00'],
        [j1.id, asisten1.id, '2026-12-07', 'Row-Level Security (RLS)', '08:50:00', '10:32:00'],
        [j1.id, asisten1.id, '2026-12-14', 'Backup, Restore & PITR', '08:50:00', '10:30:00'],
        [j1.id, instruktur1.id, '2026-10-05', 'Pengantar Basis Data Lanjut', '08:50:00', '10:30:00'],
        [j1.id, instruktur1.id, '2026-10-12', 'Indexing & Optimasi Query', '08:50:00', '10:30:00'],
        [j1.id, instruktur1.id, '2026-11-02', 'Trigger & Transaksi PostgreSQL', '08:50:00', '10:30:00'],
        [j2.id, asisten2.id, '2026-11-04', 'Setup Nginx Reverse Proxy', '13:05:00', '15:00:00'],
        [j2.id, asisten2.id, '2026-11-11', 'SSL/TLS & Let’s Encrypt', '13:00:00', '15:00:00'],
        [j2.id, asisten2.id, '2026-12-02', 'Docker Compose Multi-Service', '13:00:00', '15:00:00'],
      ];
      for (const p of presensiRows) {
        await client.query(
          `INSERT INTO presensi (id_jadwal, id_user, tanggal, materi, jam_masuk, jam_keluar, dynamic_fields)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb) ON CONFLICT DO NOTHING`,
          [...p, JSON.stringify({ Mode: 'Luring' })]
        );
      }

      // Sample printed payroll snapshot in rekap_gaji
      await client.query(
        `INSERT INTO rekap_gaji
         (id_user, id_jadwal, status_pengajar, bulan_awal, bulan_akhir, tanggal_rekap, total_kehadiran, tarif_saat_cetak, total_gaji, dynamic_fields)
         VALUES
           ($1, $2, 'ASISTEN', '2026-10', '2026-12', '2026-12-15', 10, 75000, 750000, $5::jsonb),
           ($3, $4, 'ASISTEN', '2026-10', '2026-12', '2026-12-15', 3, 75000, 225000, $5::jsonb)`,
        [asisten1.id, j1.id, asisten2.id, j2.id, JSON.stringify({ Keterangan: 'Arsip Seed v3.0' })]
      );
    }

    await client.query('COMMIT');
    console.log(`PostgreSQL v3.0 seed completed! Demo password: ${demoPassword}`);
  } catch (err) {
    if (client && inTx) {
      await client.query('ROLLBACK').catch(() => {});
    }
    console.error('Seed failed:', err.code || err.message);
    process.exitCode = 1;
  } finally {
    if (client) client.release();
    await pool.end();
  }
}

seed();
