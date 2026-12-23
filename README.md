# PresenMUH REST API v3.0 (`PresenMUH_API`)

Backend REST API berbasis **Node.js + Express.js + PostgreSQL (Supabase)** yang siap di-deploy ke **Vercel Serverless** untuk sistem **PresenMUH v3.0** (Presensi & Penggajian Instruktur / Asisten Dosen) selaras SRS v3.0 dan prototype Figma.

## Prasyarat Lingkungan
- **Node.js** v20+ LTS
- **Supabase PostgreSQL** (8 tabel terhubung) & **Supabase Storage** (foto profil)
- **Vercel Git Integration / CLI** untuk deployment

## Peran & Alur Fitur Utama v3.0
1. **`ASDOS_INSTRUKTUR` (`status`: `INSTRUKTUR` | `ASISTEN`):**
   - Login menggunakan kredensial yang dibuat oleh Admin (tanpa self-register publik), JWT Access Token (15m) + Refresh Token Rotation (7d), & Log Out.
   - **Dashboard Asdos/Instruktur (`GET /api/dashboard/asdos`)**: tabel Jadwal Asistensi pribadi & **Kartu Pengingat 2-Kondisi** (`is_profile_completed = FALSE` -> Profile; jadwal H-1 jam WIB -> Attendance).
   - **Profil (`GET/PUT /api/profile`)**: melihat dan mengubah Nama, Password, Telegram ID (`@username` display-only), serta mengunggah Foto Profil ke Supabase Storage.
   - **Manage Presensi (`/api/presensi`)**: CRUDS catatan presensi pribadi (Tanggal, MK/Jadwal, Materi, Jam masuk, Jam keluar) dengan validasi `jam_masuk >= jadwal.jam_masuk` & `jam_keluar > jam_masuk`.
2. **`ADMIN` (Pengelola Laboratorium):**
   - **Dashboard Admin & Tarif Gaji (`/api/dashboard/admin`, `/api/tarif-gaji`)**: ringkasan total kehadiran pengajar & penetapan nominal gaji global per status (`INSTRUKTUR` & `ASISTEN`).
   - **Manage Pengguna + CSV (`/api/users`, `/api/users/import-csv`)**: CRUDS pengguna, generasi kredensial default (tampil sekali saat pembuatan), detail Telegram ID, & impor batch CSV transaksi ACID.
   - **Manage Matakuliah + CSV (`/api/matakuliah`, `/api/matakuliah/import-csv`)**: CRUDS matakuliah (Nama, Semester/SMT, Tahun Ajaran, SKS) & impor batch CSV.
   - **Manage Jadwal + CSV (`/api/jadwal`, `/api/jadwal/import-csv`)**: CRUDS jadwal (Hari, MK, Jam Masuk & Jam Keluar, Ruangan, Kelas opsional, penugasan N:M `jadwal_pengampu` Instruktur & Asisten) & impor batch CSV.
   - **Pantau Presensi & Cetak Rekap Gaji Rentang Bulan (`/api/presensi`, `/api/rekap/gaji`)**: pantau semua log presensi, filter rentang `bulanAwal`–`bulanAkhir` (`Total Kehadiran * Tarif Status`, tanpa cap 8 pertemuan), simpan arsip cetak (`rekap_gaji`), & hapus/cari arsip.

## Setup, Migrasi 8 Tabel, & Seed Database
```bash
cd PresenMUH_API
npm install
cp -n .env.example .env
npm run db:reset
npm run seed
```
Jalankan unit/smoke test (hermetic tanpa DB aktif):
```bash
npm test
```

## Akun Demo (Hasil `npm run seed`, Password: `password123`)
| Role | Status | Username | Keterangan |
| :--- | :--- | :--- | :--- |
| `ADMIN` | — | `admin1` | Admin Dashboard, Tarif Gaji, Pengguna, Matakuliah, Jadwal, & Cetak Gaji |
| `ASDOS_INSTRUKTUR` | `INSTRUKTUR` | `instruktur1` | Dosen Instruktur A (`@instruktur_ti`) |
| `ASDOS_INSTRUKTUR` | `ASISTEN` | `asisten1` | Rafie Rasydan (`@rafie_asdos`, 10 presensi di `Implementasi Basis Data`) |
| `ASDOS_INSTRUKTUR` | `ASISTEN` | `asisten2` | Budi Santoso (`@budi_asdos`) |
| `ASDOS_INSTRUKTUR` | `ASISTEN` | `asistenbaru` | Akun baru (`is_profile_completed = FALSE`) untuk uji Kartu Pengingat ke Profil |

## Variabel Environment Vercel / Produksi
Tambahkan pada Vercel Project Settings & `.env`:
- `NODE_ENV=production`
- `DATABASE_URL`, `DB_SSL=require`, `DB_POOL_MAX=5`
- `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `JWT_ACCESS_EXPIRES_IN=15m`, `JWT_REFRESH_DAYS=7`
- `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_STORAGE_BUCKET=profile-photos`
- `DEFAULT_USER_PASSWORD=Presenmuh@2026`
