# PresenMUH REST API (`PresenMUH_API`)

Backend REST API berbasis **Node.js + Express.js + MySQL 8.0** untuk sistem **PresenMUH (Sistem Presensi Asisten Dosen)** sesuai kontrak spesifikasi `SRS v1.0`.

## Prasyarat Lingkungan (macOS Homebrew)
Pastikan `node`, `npm`, dan `mysql` sudah terpasang sebelum menjalankan server:
```bash
brew install node mysql
brew services start mysql
```

## Setup Awal
```bash
npm install
cp .env.example .env
# Sesuaikan DB_PASSWORD dan JWT secret pada .env
```

## Progres Modul Backend
| No | Modul | Status | Referensi SRS |
| :---: | :--- | :---: | :--- |
| **1** | Inisialisasi Proyek & Konfigurasi | ✅ Selesai | Sec 2.4, Sec 4.3 |
| **2** | Skema DDL MySQL (9 Tabel) & Pool `db.js` | ⏳ Berikutnya | Fig B2, Sec 6.2 (`DR-01..05`) |
| **3** | Seeder Data Demo (`ADMIN`, `ASISTEN`, `SISWA`) | ⏳ Menunggu | Sec 2.3 |
| **4** | Express App Entry & `/api/health` | ⏳ Menunggu | Sec 4.4 (`NFR-03..05`) |
| **5** | JWT Config & RBAC Middleware | ⏳ Menunggu | Sec 3.1, Sec 5.3 (`NFR-13..16`) |
| **6** | Auth Controller (`register`, `login`, `refresh`, `logout`) | ⏳ Menunggu | `FR-01..09` |
| **7** | User CRUDS (Siswa & Asisten) | ⏳ Menunggu | `FR-10..15`, `FR-23..25` |
| **8** | Enrollment CRUDS (Default `NONAKTIF`) | ⏳ Menunggu | `FR-16..22`, `BR-01` |
| **9** | Jadwal & Materi 1–8 CRUDS | ⏳ Menunggu | `FR-26..37`, `BR-03` |
| **10** | Presensi ACID + Checklist + Payroll 8 Pertemuan + Siswa Portal | ⏳ Menunggu | `FR-38..49`, `FR-55..57`, `BR-04` |
