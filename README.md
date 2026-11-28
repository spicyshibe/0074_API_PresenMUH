# PresenMUH REST API (`PresenMUH_API`)

Backend REST API berbasis **Node.js + Express.js + PostgreSQL (Supabase)** yang siap di-deploy ke **Vercel Serverless** untuk sistem **PresenMUH (Sistem Presensi Asisten Dosen)** sesuai ketentuan PAM 2026.

## Prasyarat Lingkungan
- **Node.js** v18+ LTS (atau v20/v26+)
- **Database Cloud:** Akun & Project **Supabase** (PostgreSQL) — *atau PostgreSQL lokal*
- **Deployment:** **Vercel** (`vercel.json` + `/api/index.js`)

## Setup Awal
```bash
cd PresenMUH_API
npm install
cp -n .env.example .env
# Isi DATABASE_URL dari Supabase Dashboard (Connect -> Session/Transaction Pooler URI)
# dan isi JWT_ACCESS_SECRET + JWT_REFRESH_SECRET pada .env
```

## Progres Modul Backend
| No | Modul | Status | Referensi SRS |
| :---: | :--- | :---: | :--- |
| **1** | Inisialisasi Proyek, `pg` Driver & Konfigurasi Vercel | ✅ Selesai | Sec 2.4, Sec 4.3 |
| **2** | Pool PostgreSQL/Supabase (`db.js`) & Skema DDL PostgreSQL (9 Tabel) | 🔄 Migrasi ke Postgres | Fig B2, Sec 6.2 (`DR-01..05`) |
| **3** | Seeder Data Demo (`ADMIN`, `ASISTEN`, `SISWA`) | ⏳ Menunggu Migrasi `pg` | Sec 2.3 |
| **4** | Express App Entry (`src/app.js`, `api/index.js`) & `/api/health` | ⏳ Menunggu | Sec 4.4 (`NFR-03..05`) |
| **5** | JWT Config & RBAC Middleware | ⏳ Menunggu | Sec 3.1, Sec 5.3 (`NFR-13..16`) |
| **6** | Auth Controller (`register`, `login`, `refresh`, `logout`) | ⏳ Menunggu | `FR-01..09` |
| **7** | User CRUDS (Siswa & Asisten) | ⏳ Menunggu | `FR-10..15`, `FR-23..25` |
| **8** | Enrollment CRUDS (Default `NONAKTIF`) | ⏳ Menunggu | `FR-16..22`, `BR-01` |
| **9** | Jadwal & Materi 1–8 CRUDS | ⏳ Menunggu | `FR-26..37`, `BR-03` |
| **10** | Presensi ACID + Checklist + Payroll 8 Pertemuan + Siswa Portal | ⏳ Menunggu | `FR-38..49`, `FR-55..57`, `BR-04` |
