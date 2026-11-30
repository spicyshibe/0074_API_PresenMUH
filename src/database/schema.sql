-- PresenMUH PostgreSQL / Supabase Schema (Presensi & Penggajian Asisten Dosen)
-- Compatible with Supabase SQL Editor and PostgreSQL 15+

-- Remove legacy student/enrollment and separate materi tables if present
DROP TABLE IF EXISTS presensi_detail, enrollments, presensi_materi, materi CASCADE;

-- Shared trigger function to automatically maintain updated_at
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 1. USERS (ADMIN & ASISTEN DOSEN — CRUDS 1 by ADMIN)
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username VARCHAR(50) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  nama VARCHAR(100) NOT NULL,
  role VARCHAR(20) NOT NULL DEFAULT 'ASISTEN' CHECK (role IN ('ADMIN', 'ASISTEN')),
  nomor_induk VARCHAR(30) NOT NULL UNIQUE,
  email VARCHAR(100) NOT NULL UNIQUE,
  no_hp VARCHAR(20) NOT NULL,
  dynamic_fields JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_users_updated_at ON users;
CREATE TRIGGER trg_users_updated_at
  BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 2. REFRESH_TOKENS (JWT Refresh Token Rotation & Replay Protection)
CREATE TABLE IF NOT EXISTS refresh_tokens (
  id SERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash VARCHAR(255) NOT NULL UNIQUE,
  family_id VARCHAR(64) NOT NULL,
  revoked BOOLEAN NOT NULL DEFAULT FALSE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_refresh_user ON refresh_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_refresh_family ON refresh_tokens(family_id);

-- 3. JADWAL PERKULIAHAN (CRUDS 2 by ASISTEN & ADMIN)
CREATE TABLE IF NOT EXISTS jadwal (
  id SERIAL PRIMARY KEY,
  id_asisten INT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  matakuliah VARCHAR(100) NOT NULL,
  kelas VARCHAR(20) NOT NULL,
  hari VARCHAR(20) NOT NULL,
  jam_mulai TIME NOT NULL,
  jam_selesai TIME NOT NULL,
  ruangan VARCHAR(50) NOT NULL,
  target_pertemuan INT NOT NULL DEFAULT 16 CHECK (target_pertemuan BETWEEN 1 AND 16),
  tarif_per_pertemuan BIGINT NOT NULL DEFAULT 50000 CHECK (tarif_per_pertemuan >= 0),
  dynamic_fields JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_jadwal_jam CHECK (jam_selesai > jam_mulai)
);

DROP TRIGGER IF EXISTS trg_jadwal_updated_at ON jadwal;
CREATE TRIGGER trg_jadwal_updated_at
  BEFORE UPDATE ON jadwal
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 3B. JADWAL_PERTEMUAN (Unified Per-Meeting Schedule & Materi 1..16)
CREATE TABLE IF NOT EXISTS jadwal_pertemuan (
  id SERIAL PRIMARY KEY,
  id_jadwal INT NOT NULL REFERENCES jadwal(id) ON DELETE CASCADE,
  pertemuan_ke INT NOT NULL CHECK (pertemuan_ke BETWEEN 1 AND 16),
  hari VARCHAR(20) NOT NULL,
  tanggal_pertemuan DATE NOT NULL,
  jam_mulai TIME NOT NULL,
  jam_selesai TIME NOT NULL,
  ruangan VARCHAR(50) NOT NULL,
  judul_materi VARCHAR(150) NOT NULL DEFAULT '',
  deskripsi_materi TEXT NULL,
  catatan_perubahan TEXT NULL,
  dynamic_fields JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_pertemuan_jam CHECK (jam_selesai > jam_mulai),
  CONSTRAINT uq_jadwal_pertemuan_ke UNIQUE (id_jadwal, pertemuan_ke)
);

DROP TRIGGER IF EXISTS trg_jadwal_pertemuan_updated_at ON jadwal_pertemuan;
CREATE TRIGGER trg_jadwal_pertemuan_updated_at
  BEFORE UPDATE ON jadwal_pertemuan
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 4. PRESENSI KEHADIRAN ASISTEN DOSEN (Auto-synced per jadwal_pertemuan)
CREATE TABLE IF NOT EXISTS presensi (
  id SERIAL PRIMARY KEY,
  id_jadwal INT NOT NULL REFERENCES jadwal(id) ON DELETE CASCADE,
  id_asisten INT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  id_pertemuan INT NULL REFERENCES jadwal_pertemuan(id) ON DELETE CASCADE,
  pertemuan_ke INT NOT NULL CHECK (pertemuan_ke BETWEEN 1 AND 16),
  tanggal DATE NOT NULL,
  jam_masuk TIME NULL,
  jam_keluar TIME NULL,
  status_kehadiran VARCHAR(20) NOT NULL DEFAULT 'BELUM_ABSEN' CHECK (status_kehadiran IN ('BELUM_ABSEN', 'HADIR', 'IZIN', 'SAKIT')),
  catatan_kegiatan TEXT NULL,
  dynamic_fields JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_presensi_jam CHECK (jam_masuk IS NULL OR jam_keluar IS NULL OR jam_keluar > jam_masuk),
  CONSTRAINT uq_presensi_jadwal_pertemuan UNIQUE (id_jadwal, pertemuan_ke)
);

DROP TRIGGER IF EXISTS trg_presensi_updated_at ON presensi;
CREATE TRIGGER trg_presensi_updated_at
  BEFORE UPDATE ON presensi
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 7. REKAP_GAJI (CRUDS 5 by ADMIN; Automated 8-Meeting Cap IDR Payroll)
CREATE TABLE IF NOT EXISTS rekap_gaji (
  id SERIAL PRIMARY KEY,
  id_asisten INT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  id_jadwal INT NOT NULL REFERENCES jadwal(id) ON DELETE CASCADE,
  jumlah_hadir INT NOT NULL DEFAULT 0 CHECK (jumlah_hadir BETWEEN 0 AND 8),
  tarif_per_pertemuan BIGINT NOT NULL DEFAULT 50000 CHECK (tarif_per_pertemuan >= 0),
  bonus BIGINT NOT NULL DEFAULT 0 CHECK (bonus >= 0),
  potongan BIGINT NOT NULL DEFAULT 0 CHECK (potongan >= 0),
  total_gaji BIGINT NOT NULL DEFAULT 0 CHECK (total_gaji >= 0),
  periode VARCHAR(50) NOT NULL DEFAULT 'Semester Ganjil 2026',
  status_pembayaran VARCHAR(20) NOT NULL DEFAULT 'BELUM_DIBAYAR' CHECK (status_pembayaran IN ('BELUM_DIBAYAR', 'SUDAH_DIBAYAR')),
  catatan TEXT NULL,
  dynamic_fields JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_gaji_asisten_jadwal UNIQUE (id_asisten, id_jadwal)
);

DROP TRIGGER IF EXISTS trg_rekap_gaji_updated_at ON rekap_gaji;
CREATE TRIGGER trg_rekap_gaji_updated_at
  BEFORE UPDATE ON rekap_gaji
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
