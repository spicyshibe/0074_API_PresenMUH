const bcrypt = require('bcryptjs');
const { pool } = require('../config/db');
const { syncMeetingAndPresensiSlots } = require('../utils/scheduleMeetings');

const MATERI_SEED = {
  j1: [
    ['Normalisasi & DDL PostgreSQL', 'Merancang skema relasional 3NF dan constraint tabel.'],
    ['Join, Indexing & Query Plan', 'Optimasi query multi-tabel dengan EXPLAIN ANALYZE.'],
    ['Stored Procedure & Trigger', 'Implementasi fungsi PL/pgSQL dan trigger otomatisasi.'],
    ['Transaksi ACID & Locking', 'Pengendalian konkurensi BEGIN, COMMIT, dan ROLLBACK.'],
    ['Views & Materialized Views', 'Penyajian abstraksi data analitik dan refresh periodik.'],
    ['Partitioning Tabel Besar', 'Range dan list partitioning untuk performa query tinggi.'],
    ['Full-Text Search PostgreSQL', 'Pengindeksan tsvector dan tsquery untuk pencarian cepat.'],
    ['Evaluasi Tengah Semester (UTS)', 'Ujian praktik perancangan dan optimasi skema database.'],
    ['Replikasi Streaming & Failover', 'Konsep primary-standby replication pada PostgreSQL.'],
    ['Connection Pooling & PgBouncer', 'Manajemen pool koneksi pada arsitektur serverless.'],
    ['JSONB & Data Semi-Terstruktur', 'Indexing GIN dan query operator path JSONB.'],
    ['Row-Level Security (RLS)', 'Kebijakan otorisasi baris data pada tingkat database.'],
    ['Backup, Restore & PITR', 'Strategi pg_dump dan point-in-time recovery.'],
    ['Auditing & Query Monitoring', 'Pelacakan query lambat via pg_stat_statements.'],
    ['Migrasi Skema Tanpa Downtime', 'Penerapan expand-contract migration pattern.'],
    ['Evaluasi Akhir Semester (UAS)', 'Presentasi proyek implementasi basis data produksi.'],
  ],
  j2: [
    ['Arsitektur Linux & Shell Server', 'Pengelolaan proses, systemd, dan permission server.'],
    ['Reverse Proxy Nginx', 'Konfigurasi upstream, load balancing, dan virtual host.'],
    ['SSL/TLS & Sertifikat HTTPS', 'Otomatisasi HTTPS dengan Let’s Encrypt & header keamanan.'],
    ['Process Manager PM2 & Systemd', 'Menjaga layanan Node.js tetap hidup dan zero-downtime reload.'],
    ['Firewall & Hardening SSH', 'Konfigurasi UFW, key authentication, dan fail2ban.'],
    ['Containerization Docker Dasar', 'Menulis Dockerfile multi-stage yang ringkas dan aman.'],
    ['Docker Compose Multi-Service', 'Orkestrasi container API, database, dan cache.'],
    ['Evaluasi Tengah Semester (UTS)', 'Praktik deployment aplikasi Node.js di VPS.'],
    ['Serverless Functions Architecture', 'Konsep cold start, stateless handler, dan Vercel deployment.'],
    ['Caching & Redis Dasar', 'Penerapan TTL cache dan rate limiting terdistribusi.'],
    ['Observability & Structured Logging', 'Sentralisasi log request dan metrik latensi API.'],
    ['CI/CD Pipeline GitHub Actions', 'Otomatisasi linting, testing, dan deploy berkelanjutan.'],
    ['Secrets & Environment Management', 'Pengelolaan kredensial aman antar lingkungan dev/prod.'],
    ['Load Testing & Profiling', 'Mengukur throughput endpoint dan bottleneck CPU/IO.'],
    ['Disaster Recovery & Auto-Scaling', 'Strategi ketahanan layanan saat lonjakan trafik.'],
    ['Evaluasi Akhir Semester (UAS)', 'Audit performa dan keandalan infrastruktur server.'],
  ],
  j3: [
    ['Pengenalan Kotlin & Compose', 'Dasar UI deklaratif Row, Column, Box, dan Modifier.'],
    ['State Management & StateFlow', 'Hoisting state dan lifecycle-aware state collection.'],
    ['MVVM & ViewModel Factory', 'Pemisahan logika bisnis melalui ContainerApp DI.'],
    ['Navigation Compose Multi-Page', 'Routing berparameter dan manajemen back stack.'],
    ['Material 3 Theme & Komponen', 'Scaffold, TopAppBar, Card, Dialog, dan FilterChip.'],
    ['Networking Retrofit2 & OkHttp', 'Parsing JSON envelope dan penanganan error jaringan.'],
    ['Keamanan JWT & Interceptor', 'TokenAuthenticator dengan refresh token otomatis.'],
    ['Evaluasi Tengah Semester (UTS)', 'Uji coba alur otentikasi dan navigasi Compose.'],
    ['EncryptedSharedPreferences', 'Penyimpanan aman kredensial di Android Keystore.'],
    ['Validasi Form & UX Responsif', 'Umpan balik loading, error banner, dan konfirmasi hapus.'],
    ['FileProvider & Dokumen Lokal', 'Membuat laporan PDF dengan PdfDocument dan ekspor CSV.'],
    ['Coroutines & Async Concurrency', 'Penanganan scope dan pembatalan job yang bersih.'],
    ['Optimasi LazyColumn & Recomposition', 'Penggunaan key stabil dan minimisasi recomposition.'],
    ['Pengujian Unit & Static Check', 'Verifikasi logika ViewModel dan dependensi build.'],
    ['Signing & Rilis APK Produksi', 'Konfigurasi ProGuard/R8 dan BuildConfig environment.'],
    ['Evaluasi Akhir Semester (UAS)', 'Demo menyeluruh aplikasi mobile PresenMUH.'],
  ],
};

async function populateTopics(client, jadwalId, topics) {
  for (let i = 0; i < topics.length; i++) {
    const [judul, deskripsi] = topics[i];
    await client.query(
      `UPDATE jadwal_pertemuan
       SET judul_materi = $1,
           deskripsi_materi = $2,
           dynamic_fields = $3::jsonb
       WHERE id_jadwal = $4 AND pertemuan_ke = $5`,
      [judul, deskripsi, JSON.stringify({ Pertemuan: `P${i + 1}` }), jadwalId, i + 1]
    );
  }
}

/**
 * Idempotent PostgreSQL / Supabase demo data seeder for PresenMUH
 * with unified 16-meeting schedule/topics and auto-synced attendance rows.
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
        [asisten1.id, 'Implementasi Basis Data', 'TI-A', 'Senin', '08:50:00', '10:30:00', 'Lab Komputer 1', 16, 50000, JSON.stringify({ Kurikulum: '2026', Semester: 'Ganjil' })]
      );
      const { rows: [j2] } = await client.query(
        `INSERT INTO jadwal
         (id_asisten, matakuliah, kelas, hari, jam_mulai, jam_selesai, ruangan, target_pertemuan, tarif_per_pertemuan, dynamic_fields)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
         RETURNING *`,
        [asisten2.id, 'Teknologi Server', 'TI-B', 'Rabu', '13:00:00', '15:00:00', 'Lab Komputer 2', 16, 50000, JSON.stringify({ Engine: 'Linux & Nginx' })]
      );
      const { rows: [j3] } = await client.query(
        `INSERT INTO jadwal
         (id_asisten, matakuliah, kelas, hari, jam_mulai, jam_selesai, ruangan, target_pertemuan, tarif_per_pertemuan, dynamic_fields)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
         RETURNING *`,
        [asisten3.id, 'Pengembangan Aplikasi Mobile', 'TI-C', 'Jumat', '09:00:00', '11:00:00', 'Lab Komputer 3', 16, 55000, JSON.stringify({ Stack: 'Jetpack Compose' })]
      );

      await syncMeetingAndPresensiSlots(client, j1);
      await syncMeetingAndPresensiSlots(client, j2);
      await syncMeetingAndPresensiSlots(client, j3);

      await populateTopics(client, j1.id, MATERI_SEED.j1);
      await populateTopics(client, j2.id, MATERI_SEED.j2);
      await populateTopics(client, j3.id, MATERI_SEED.j3);

      await client.query(
        `UPDATE jadwal_pertemuan
         SET jam_mulai = '10:00:00',
             jam_selesai = '11:40:00',
             catatan_perubahan = 'Dosen terjebak macet, jadwal diundur dari 08:50 ke 10:00 WIB.'
         WHERE id_jadwal = $1 AND pertemuan_ke = 3`,
        [j1.id]
      );

      // Update sample auto-created presensi rows (Pertemuan 1..2 HADIR for j1, Pertemuan 1 HADIR for j2)
      await client.query(
        `UPDATE presensi
         SET status_kehadiran = 'HADIR',
             jam_masuk = '08:48:00',
             jam_keluar = '10:32:00',
             catatan_kegiatan = 'Membimbing praktik DDL PostgreSQL dan relasi FK.'
         WHERE id_jadwal = $1 AND pertemuan_ke = 1`,
        [j1.id]
      );
      await client.query(
        `UPDATE presensi
         SET status_kehadiran = 'HADIR',
             jam_masuk = '08:50:00',
             jam_keluar = '10:35:00',
             catatan_kegiatan = 'Praktik optimasi index dan multi-join.'
         WHERE id_jadwal = $1 AND pertemuan_ke = 2`,
        [j1.id]
      );
      await client.query(
        `UPDATE presensi
         SET status_kehadiran = 'HADIR',
             jam_masuk = '12:55:00',
             jam_keluar = '15:00:00',
             catatan_kegiatan = 'Setup Nginx reverse proxy server praktikum.'
         WHERE id_jadwal = $1 AND pertemuan_ke = 1`,
        [j2.id]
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
