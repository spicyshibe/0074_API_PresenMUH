# PresenMUH REST API (`PresenMUH_API`)

Backend REST API berbasis **Node.js + Express.js + PostgreSQL (Supabase)** yang siap di-deploy ke **Vercel Serverless** untuk sistem **PresenMUH (Presensi & Penggajian Asisten Dosen)** — konsep absensi kehadiran asisten dosen (tanpa data mahasiswa).

## Prasyarat Lingkungan
- **Node.js** v18+ LTS
- **Supabase PostgreSQL** (atau PostgreSQL 15+ lokal)
- **Vercel CLI / Git Integration** untuk deployment

## Peran & Alur Fitur Utama
1. **`ASISTEN` (Asisten Dosen):**
   - Registrasi, login, refresh token otomatis, & logout.
   - Melihat **Jadwal Asistensi** mata kuliah yang telah di-*assign* oleh `ADMIN` (Asisten tidak dapat menambah/mengedit/menghapus mata kuliah atau tarif gaji sendiri).
   - Mengubah **Jadwal Tiap Pertemuan** (`GET/PUT /api/jadwal/:jadwalId/pertemuan`) pada mata kuliah miliknya (misal memundurkan jam pertemuan tertentu dari `08:50` ke `10:00` karena kendala lapangan).
   - **CRUDS Judul Materi Perkuliahan 1–8** (`/api/materi`) & **CRUDS Presensi Kehadiran Asisten** (`/api/presensi`) melalui jadwal yang diampu.
   - Melihat rekap kehadiran & estimasi gaji 8 pertemuan miliknya sendiri (read-only) + ekspor PDF/CSV.
2. **`ADMIN` (Pengelola Laboratorium):**
   - **CRUDS Akun Asisten** (`/api/users`) — tambah user baru asisten, ubah profil, hapus, & cari.
   - **CRUDS Mata Kuliah & Penugasan Jadwal Asistensi** (`/api/jadwal`) — menetapkan mata kuliah, asisten pengampu, target pertemuan, serta tarif gaji per pertemuan.
   - **CRUDS Rekap & Slip Gaji 8 Pertemuan** (`/api/rekap/gaji`) — sistem menghitung otomatis `MIN(COUNT(HADIR), 8) * tarif + bonus - potongan`, manajemen periode & status bayar (`BELUM_DIBAYAR`/`SUDAH_DIBAYAR`).

## Setup & Reset Database Supabase
1. Instal dependensi & pastikan `.env` mengarah ke **Connection Pooler URI Supabase** (`DB_SSL=true`):
   ```bash
   cd PresenMUH_API
   npm install
   cp -n .env.example .env
   ```
2. Jika sebelumnya pernah memakai skema lama (dengan tabel siswa/enrollment), jalankan reset skema + seed ulang:
   ```bash
   npm run db:reset
   npm run seed
   ```
   *(Untuk inisialisasi database kosong tanpa drop tabel, gunakan `npm run db:init` lalu `npm run seed`.)*
3. Jalankan server lokal untuk pengujian:
   ```bash
   npm run dev
   ```
   Cek kesehatan API: `GET http://localhost:3000/api/health`

## Akun Demo (Hasil `npm run seed`, Password: `password123`)
| Role | Username | NIM / ID | Keterangan |
| :--- | :--- | :--- | :--- |
| `ADMIN` | `admin1` | `ADM001` | Kelola Akun Asisten, Rekap Kehadiran & CRUDS Gaji 8 Pertemuan |
| `ASISTEN` | `asisten1` | `20220140166` | Mengampu Jadwal TI-A (2 sesi HADIR + 1 sesi IZIN) |
| `ASISTEN` | `asisten2` | `20220140100` | Mengampu Jadwal TI-B (1 sesi HADIR) |
| `ASISTEN` | `asisten3` | `20220140112` | Mengampu Jadwal TI-C (0 sesi) |

## Deploy / Redeploy ke Vercel
1. Commit dan push perubahan `PresenMUH_API` ke GitHub (`git push origin main`).
2. Di **Vercel Project Settings → Environment Variables**, pastikan seluruh variabel terisi (`NODE_ENV=production`, `DATABASE_URL`, `DB_SSL=require`, `DB_POOL_MAX=5`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `JWT_ACCESS_EXPIRES_IN=15m`, `JWT_REFRESH_DAYS=7`).
3. Vercel otomatis merutekan semua endpoint ke `api/index.js` lewat `vercel.json`.

## Ringkasan Endpoint API
- **Health:** `GET /api/health`
- **Auth (`ADMIN` & `ASISTEN`):** `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/refresh-token`, `POST /api/auth/logout`, `GET /api/auth/me`
- **CRUDS User Asisten (`ADMIN`):** `GET/POST /api/users`, `GET/PUT/DELETE /api/users/:id`
- **CRUDS Jadwal Asistensi (`ADMIN` CRUDS penuh, `ASISTEN` baca & atur tiap pertemuan):** `GET /api/jadwal`, `POST/PUT/DELETE /api/jadwal(/:id)` *(Admin)*, `GET /api/jadwal/:jadwalId/pertemuan`, `PUT /api/jadwal/:jadwalId/pertemuan/:pertemuanId` *(Asisten & Admin)*
- **CRUDS Materi 1–8 (`ASISTEN` & `ADMIN`):** `GET/POST /api/materi`, `GET/PUT/DELETE /api/materi/:id`
- **CRUDS Presensi Asisten (`ASISTEN` & `ADMIN`):** `GET /api/presensi/prepare/:jadwalId`, `GET/POST /api/presensi`, `GET/PUT/DELETE /api/presensi/:id`
- **Rekap & CRUDS Gaji 8 Pertemuan:** `GET /api/rekap/kehadiran`, `GET/POST /api/rekap/gaji`, `GET/PUT/DELETE /api/rekap/gaji/:id`, `PUT /api/rekap/gaji/:id/status`
