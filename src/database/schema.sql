-- PresenMUH MySQL 8.0 Schema (SRS v1.0 Section 6.2 & Appendix B2)
-- Engine: InnoDB | Timezone: Asia/Jakarta (+07:00)

CREATE DATABASE IF NOT EXISTS presenmuh_db
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE presenmuh_db;

-- 1. USERS (ADMIN, ASISTEN, SISWA)
CREATE TABLE IF NOT EXISTS users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(50) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  nama VARCHAR(100) NOT NULL,
  role ENUM('ADMIN', 'ASISTEN', 'SISWA') NOT NULL,
  nomor_induk VARCHAR(30) NOT NULL UNIQUE,
  email VARCHAR(100) NOT NULL UNIQUE,
  no_hp VARCHAR(20) NOT NULL,
  dynamic_fields JSON NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- 2. REFRESH_TOKENS (Rotation & Replay Detection per FR-05, FR-06)
CREATE TABLE IF NOT EXISTS refresh_tokens (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  token_hash VARCHAR(255) NOT NULL UNIQUE,
  family_id VARCHAR(64) NOT NULL,
  revoked TINYINT(1) NOT NULL DEFAULT 0,
  expires_at DATETIME NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_refresh_user (user_id),
  INDEX idx_refresh_family (family_id),
  CONSTRAINT fk_refresh_user
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 3. JADWAL PERKULIAHAN (CRUDS 3)
CREATE TABLE IF NOT EXISTS jadwal (
  id INT AUTO_INCREMENT PRIMARY KEY,
  id_asisten INT NOT NULL,
  matakuliah VARCHAR(100) NOT NULL,
  kelas VARCHAR(20) NOT NULL,
  hari VARCHAR(20) NOT NULL,
  jam_mulai TIME NOT NULL,
  jam_selesai TIME NOT NULL,
  ruangan VARCHAR(50) NOT NULL,
  target_pertemuan INT NOT NULL DEFAULT 8,
  tarif_per_pertemuan BIGINT NOT NULL DEFAULT 50000,
  dynamic_fields JSON NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_jadwal_asisten
    FOREIGN KEY (id_asisten) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- 4. ENROLLMENTS (M:N SISWA <-> JADWAL, Default NONAKTIF per BR-01 & FR-17)
CREATE TABLE IF NOT EXISTS enrollments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  id_siswa INT NOT NULL,
  id_jadwal INT NOT NULL,
  tanggal_enroll DATE NOT NULL DEFAULT (CURRENT_DATE),
  status ENUM('NONAKTIF', 'AKTIF') NOT NULL DEFAULT 'NONAKTIF',
  catatan_enroll VARCHAR(255) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_siswa_jadwal (id_siswa, id_jadwal),
  CONSTRAINT fk_enroll_siswa
    FOREIGN KEY (id_siswa) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_enroll_jadwal
    FOREIGN KEY (id_jadwal) REFERENCES jadwal(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 5. MATERI PERKULIAHAN 1..8 (CRUDS 4)
CREATE TABLE IF NOT EXISTS materi (
  id INT AUTO_INCREMENT PRIMARY KEY,
  id_jadwal INT NOT NULL,
  pertemuan_ke INT NOT NULL,
  judul_materi VARCHAR(150) NOT NULL,
  deskripsi TEXT NULL,
  dynamic_fields JSON NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT chk_materi_pertemuan CHECK (pertemuan_ke BETWEEN 1 AND 8),
  CONSTRAINT fk_materi_jadwal
    FOREIGN KEY (id_jadwal) REFERENCES jadwal(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 6. PRESENSI SESI PERKULIAHAN (CRUDS 5 Header)
CREATE TABLE IF NOT EXISTS presensi (
  id INT AUTO_INCREMENT PRIMARY KEY,
  id_jadwal INT NOT NULL,
  id_asisten INT NOT NULL,
  pertemuan_ke INT NOT NULL,
  tanggal DATE NOT NULL,
  jam_masuk TIME NOT NULL,
  catatan_kegiatan TEXT NULL,
  dynamic_fields JSON NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_presensi_jadwal
    FOREIGN KEY (id_jadwal) REFERENCES jadwal(id) ON DELETE CASCADE,
  CONSTRAINT fk_presensi_asisten
    FOREIGN KEY (id_asisten) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- 7. PRESENSI_MATERI (M:N Junction per BR-03)
CREATE TABLE IF NOT EXISTS presensi_materi (
  id INT AUTO_INCREMENT PRIMARY KEY,
  id_presensi INT NOT NULL,
  id_materi INT NOT NULL,
  UNIQUE KEY uq_presensi_materi (id_presensi, id_materi),
  CONSTRAINT fk_pm_presensi
    FOREIGN KEY (id_presensi) REFERENCES presensi(id) ON DELETE CASCADE,
  CONSTRAINT fk_pm_materi
    FOREIGN KEY (id_materi) REFERENCES materi(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 8. PRESENSI_DETAIL (Checklist Kehadiran Siswa AKTIF)
CREATE TABLE IF NOT EXISTS presensi_detail (
  id INT AUTO_INCREMENT PRIMARY KEY,
  id_presensi INT NOT NULL,
  id_siswa INT NOT NULL,
  status_kehadiran ENUM('HADIR', 'IZIN', 'SAKIT', 'ALPA') NOT NULL DEFAULT 'HADIR',
  keterangan VARCHAR(255) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_presensi_siswa (id_presensi, id_siswa),
  CONSTRAINT fk_pd_presensi
    FOREIGN KEY (id_presensi) REFERENCES presensi(id) ON DELETE CASCADE,
  CONSTRAINT fk_pd_siswa
    FOREIGN KEY (id_siswa) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- 9. REKAP_GAJI (Automated 8-Meeting Cap IDR Payroll per BR-04 & DR-04)
CREATE TABLE IF NOT EXISTS rekap_gaji (
  id INT AUTO_INCREMENT PRIMARY KEY,
  id_asisten INT NOT NULL,
  id_jadwal INT NOT NULL,
  jumlah_hadir INT NOT NULL DEFAULT 0,
  tarif_per_pertemuan BIGINT NOT NULL DEFAULT 50000,
  total_gaji BIGINT NOT NULL DEFAULT 0,
  periode VARCHAR(50) NOT NULL DEFAULT 'Semester Ganjil 2026',
  status_pembayaran ENUM('BELUM_DIBAYAR', 'SUDAH_DIBAYAR') NOT NULL DEFAULT 'BELUM_DIBAYAR',
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_gaji_asisten_jadwal (id_asisten, id_jadwal),
  CONSTRAINT fk_gaji_asisten
    FOREIGN KEY (id_asisten) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_gaji_jadwal
    FOREIGN KEY (id_jadwal) REFERENCES jadwal(id) ON DELETE CASCADE
) ENGINE=InnoDB;
