-- PresenMUH PostgreSQL / Supabase Schema (SRS v1.0 Section 6.2 & Appendix B2)
-- Compatible with Supabase SQL Editor and PostgreSQL 15+

-- Shared trigger function to automatically maintain updated_at in UTC/WIB
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 1. USERS (ADMIN, ASISTEN, SISWA)
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username VARCHAR(50) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  nama VARCHAR(100) NOT NULL,
  role VARCHAR(20) NOT NULL CHECK (role IN ('ADMIN', 'ASISTEN', 'SISWA')),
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

-- 2. REFRESH_TOKENS (Rotation & Replay Detection per FR-05, FR-06)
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

-- 3. JADWAL PERKULIAHAN (CRUDS 3)
CREATE TABLE IF NOT EXISTS jadwal (
  id SERIAL PRIMARY KEY,
  id_asisten INT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  matakuliah VARCHAR(100) NOT NULL,
  kelas VARCHAR(20) NOT NULL,
  hari VARCHAR(20) NOT NULL,
  jam_mulai TIME NOT NULL,
  jam_selesai TIME NOT NULL,
  ruangan VARCHAR(50) NOT NULL,
  target_pertemuan INT NOT NULL DEFAULT 8 CHECK (target_pertemuan BETWEEN 1 AND 16),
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

-- 4. ENROLLMENTS (M:N SISWA <-> JADWAL, Default NONAKTIF per BR-01 & FR-17)
CREATE TABLE IF NOT EXISTS enrollments (
  id SERIAL PRIMARY KEY,
  id_siswa INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id_jadwal INT NOT NULL REFERENCES jadwal(id) ON DELETE CASCADE,
  tanggal_enroll DATE NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date,
  status VARCHAR(20) NOT NULL DEFAULT 'NONAKTIF' CHECK (status IN ('NONAKTIF', 'AKTIF')),
  catatan_enroll VARCHAR(255) NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_siswa_jadwal UNIQUE (id_siswa, id_jadwal)
);

DROP TRIGGER IF EXISTS trg_enrollments_updated_at ON enrollments;
CREATE TRIGGER trg_enrollments_updated_at
  BEFORE UPDATE ON enrollments
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 5. MATERI PERKULIAHAN 1..8 (CRUDS 4)
CREATE TABLE IF NOT EXISTS materi (
  id SERIAL PRIMARY KEY,
  id_jadwal INT NOT NULL REFERENCES jadwal(id) ON DELETE CASCADE,
  pertemuan_ke INT NOT NULL CHECK (pertemuan_ke BETWEEN 1 AND 8),
  judul_materi VARCHAR(150) NOT NULL,
  deskripsi TEXT NULL,
  dynamic_fields JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_materi_updated_at ON materi;
CREATE TRIGGER trg_materi_updated_at
  BEFORE UPDATE ON materi
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 6. PRESENSI SESI PERKULIAHAN (CRUDS 5 Header)
CREATE TABLE IF NOT EXISTS presensi (
  id SERIAL PRIMARY KEY,
  id_jadwal INT NOT NULL REFERENCES jadwal(id) ON DELETE CASCADE,
  id_asisten INT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  pertemuan_ke INT NOT NULL CHECK (pertemuan_ke >= 1),
  tanggal DATE NOT NULL,
  jam_masuk TIME NOT NULL,
  catatan_kegiatan TEXT NULL,
  dynamic_fields JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_presensi_updated_at ON presensi;
CREATE TRIGGER trg_presensi_updated_at
  BEFORE UPDATE ON presensi
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 7. PRESENSI_MATERI (M:N Junction per BR-03)
CREATE TABLE IF NOT EXISTS presensi_materi (
  id SERIAL PRIMARY KEY,
  id_presensi INT NOT NULL REFERENCES presensi(id) ON DELETE CASCADE,
  id_materi INT NOT NULL REFERENCES materi(id) ON DELETE CASCADE,
  CONSTRAINT uq_presensi_materi UNIQUE (id_presensi, id_materi)
);

-- 8. PRESENSI_DETAIL (Checklist Kehadiran Siswa AKTIF)
CREATE TABLE IF NOT EXISTS presensi_detail (
  id SERIAL PRIMARY KEY,
  id_presensi INT NOT NULL REFERENCES presensi(id) ON DELETE CASCADE,
  id_siswa INT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  status_kehadiran VARCHAR(20) NOT NULL DEFAULT 'HADIR' CHECK (status_kehadiran IN ('HADIR', 'IZIN', 'SAKIT', 'ALPA')),
  keterangan VARCHAR(255) NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_presensi_siswa UNIQUE (id_presensi, id_siswa)
);

DROP TRIGGER IF EXISTS trg_presensi_detail_updated_at ON presensi_detail;
CREATE TRIGGER trg_presensi_detail_updated_at
  BEFORE UPDATE ON presensi_detail
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 9. REKAP_GAJI (Automated 8-Meeting Cap IDR Payroll per BR-04 & DR-04)
CREATE TABLE IF NOT EXISTS rekap_gaji (
  id SERIAL PRIMARY KEY,
  id_asisten INT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  id_jadwal INT NOT NULL REFERENCES jadwal(id) ON DELETE CASCADE,
  jumlah_hadir INT NOT NULL DEFAULT 0 CHECK (jumlah_hadir BETWEEN 0 AND 8),
  tarif_per_pertemuan BIGINT NOT NULL DEFAULT 50000 CHECK (tarif_per_pertemuan >= 0),
  total_gaji BIGINT NOT NULL DEFAULT 0 CHECK (total_gaji >= 0),
  periode VARCHAR(50) NOT NULL DEFAULT 'Semester Ganjil 2026',
  status_pembayaran VARCHAR(20) NOT NULL DEFAULT 'BELUM_DIBAYAR' CHECK (status_pembayaran IN ('BELUM_DIBAYAR', 'SUDAH_DIBAYAR')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_gaji_asisten_jadwal UNIQUE (id_asisten, id_jadwal)
);

DROP TRIGGER IF EXISTS trg_rekap_gaji_updated_at ON rekap_gaji;
CREATE TRIGGER trg_rekap_gaji_updated_at
  BEFORE UPDATE ON rekap_gaji
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
