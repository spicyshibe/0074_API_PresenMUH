# PresenMUH REST API (`PresenMUH_API`)

Backend REST API berbasis **Node.js + Express.js + PostgreSQL (Supabase)** yang siap di-deploy ke **Vercel Serverless** untuk sistem **PresenMUH (Sistem Presensi Asisten Dosen)** sesuai spesifikasi `SRS v1.0`.

## Prasyarat Lingkungan
- **Node.js** v18+ LTS (diuji pada Node.js v26)
- **Supabase PostgreSQL** (atau PostgreSQL 15+ lokal)
- **Vercel CLI / Git Integration** untuk deployment

## Setup Database Supabase & Lokal
1. Instal dependensi:
   ```bash
   cd PresenMUH_API
   npm install
   cp -n .env.example .env
   ```
2. Isi `PresenMUH_API/.env`:
   - Buka Dashboard **Supabase → Connect → Transaction Pooler / Session Pooler URI**.
   - Salin ke `DATABASE_URL=...`, pastikan `DB_SSL=true`.
   - Ganti `JWT_ACCESS_SECRET` dan `JWT_REFRESH_SECRET` dengan string acak yang kuat.
3. Inisialisasi 9 tabel skema PostgreSQL & jalankan seeder data demo:
   ```bash
   npm run db:init
   npm run seed
   ```
   *(Alternatif: salin isi `src/database/schema.sql` ke **Supabase SQL Editor** lalu klik **Run**, kemudian jalankan `npm run seed`.)*
4. Jalankan server lokal:
   ```bash
   npm run dev
   ```
   Cek kesehatan API: `GET http://localhost:3000/api/health`

## Akun Demo (Hasil `npm run seed`, Password: `password123`)
| Role | Username | NIM / ID | Keterangan |
| :--- | :--- | :--- | :--- |
| `ADMIN` | `admin1` | `ADM001` | Kelola Siswa, Enrollment, Asisten, Rekap & Status Gaji |
| `ASISTEN` | `asisten1` | `20220140166` | Mengampu Jadwal TI-A (1 sesi sudah terisi) |
| `ASISTEN` | `asisten2` | `20220140100` | Mengampu Jadwal TI-B |
| `SISWA` | `siswa1` | `20230140001` | Status `AKTIF` di TI-A dan TI-B (uji relasi M:N) |
| `SISWA` | `siswa2` | `20230140002` | Status `AKTIF` di TI-A |
| `SISWA` | `siswa3` | `20230140003` | Status `NONAKTIF` di TI-A (`BR-01`) |

## Deploy ke Vercel
1. Hubungkan repositori `PresenMUH_API` ke Vercel (atau jalankan `vercel` CLI).
2. Tambahkan seluruh Environment Variables dari `.env` (`DATABASE_URL`, `DB_SSL=true`, `DB_POOL_MAX=5`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `JWT_ACCESS_EXPIRES_IN=15m`, `JWT_REFRESH_DAYS=7`) di **Vercel Project Settings → Environment Variables**.
3. `vercel.json` otomatis merutekan semua endpoint ke serverless entrypoint `api/index.js`.

## Ringkasan Endpoint API
- **Health:** `GET /api/health`
- **Auth:** `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/refresh-token`, `POST /api/auth/logout`, `GET /api/auth/me`
- **Users CRUDS (Admin):** `GET/POST /api/users`, `GET/PUT/DELETE /api/users/:id`
- **Enrollment CRUDS (Admin, default `NONAKTIF`):** `GET /api/enrollments`, `POST/PUT/DELETE /api/enrollments(/:id)`
- **Jadwal CRUDS (Asisten/Admin):** `GET/POST /api/jadwal`, `GET/PUT/DELETE /api/jadwal/:id`
- **Materi 1–8 CRUDS (Asisten/Admin):** `GET/POST /api/materi`, `GET/PUT/DELETE /api/materi/:id`
- **Presensi & Checklist CRUDS (Asisten/Admin):** `GET /api/presensi/prepare/:jadwalId`, `GET/POST /api/presensi`, `GET/PUT/DELETE /api/presensi/:id`
- **Rekap & Gaji 8 Pertemuan:** `GET /api/rekap/kehadiran`, `GET /api/rekap/gaji`, `PUT /api/rekap/gaji/:id/status`
- **Portal Siswa (Read-Only):** `GET /api/siswa/jadwal`, `GET /api/siswa/presensi`

## Progres Modul Backend
| No | Modul | Status | Referensi SRS |
| :---: | :--- | :---: | :--- |
| **1** | Inisialisasi Proyek, `pg` Driver & Konfigurasi Vercel | ✅ Selesai | Sec 2.4, Sec 4.3 |
| **2** | Pool PostgreSQL/Supabase (`db.js`) & Skema DDL (9 Tabel) | ✅ Selesai | Fig B2, Sec 6.2 (`DR-01..05`) |
| **3** | Seeder Idempoten (`seed.js`) & Runner Skema (`initDb.js`) | ✅ Selesai | Sec 2.3 |
| **4** | Express App Entry (`src/app.js`, `api/index.js`) & `/api/health` | ✅ Selesai | Sec 4.4 (`NFR-03..05`) |
| **5** | JWT Config, Replay Protection & RBAC Middleware | ✅ Selesai | Sec 3.1, Sec 5.3 (`NFR-13..16`) |
| **6** | Auth Controller (`register`, `login`, `refresh-token`, `logout`, `me`) | ✅ Selesai | `FR-01..09` |
| **7** | User CRUDS (Siswa & Asisten) | ✅ Selesai | `FR-10..15`, `FR-23..25` |
| **8** | Enrollment CRUDS (Default `NONAKTIF`) | ✅ Selesai | `FR-16..22`, `BR-01` |
| **9** | Jadwal & Materi 1–8 CRUDS | ✅ Selesai | `FR-26..37`, `BR-03` |
| **10** | Presensi ACID + Checklist + Payroll 8 Pertemuan + Siswa Portal | ✅ Selesai | `FR-38..49`, `FR-55..57`, `BR-04` |
