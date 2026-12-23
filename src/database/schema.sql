-- PresenMUH v3.0 PostgreSQL / Supabase Schema (8 Connected Tables)
-- Aligned with SRS v3.0 ERD & Kamus Data (Tables 6.2.1 - 6.2.8)
-- Compatible with Supabase SQL Editor and PostgreSQL 15+

-- Remove legacy v1/v2 tables cleanly
DROP TABLE IF EXISTS
  presensi_detail,
  enrollments,
  presensi_materi,
  materi,
  jadwal_pertemuan,
  rekap_gaji,
  presensi,
  jadwal_pengampu,
  jadwal,
  matakuliah,
  tarif_gaji,
  refresh_tokens,
  users
CASCADE;

-- Shared trigger function to automatically maintain updated_at
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 1. USERS (Tabel 6.2.1: ADMIN & ASDOS_INSTRUKTUR [INSTRUKTUR | ASISTEN])
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username VARCHAR(50) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  nama VARCHAR(100) NOT NULL,
  role VARCHAR(20) NOT NULL DEFAULT 'ASDOS_INSTRUKTUR'
    CHECK (role IN ('ADMIN', 'ASDOS_INSTRUKTUR')),
  status VARCHAR(20) NULL
    CHECK (status IN ('INSTRUKTUR', 'ASISTEN')),
  telegram_id VARCHAR(64) NULL,
  foto_profil_url TEXT NULL,
  is_profile_completed BOOLEAN NOT NULL DEFAULT FALSE,
  dynamic_fields JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_users_updated_at ON users;
CREATE TRIGGER trg_users_updated_at
  BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 2. REFRESH_TOKENS (Tabel 6.2.2: JWT Refresh Token Rotation & Replay Protection)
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

-- 3. TARIF_GAJI (Tabel 6.2.3: Global Rate per Status [INSTRUKTUR | ASISTEN])
CREATE TABLE IF NOT EXISTS tarif_gaji (
  id SERIAL PRIMARY KEY,
  status_pengajar VARCHAR(20) NOT NULL UNIQUE
    CHECK (status_pengajar IN ('INSTRUKTUR', 'ASISTEN')),
  nominal_per_pertemuan BIGINT NOT NULL CHECK (nominal_per_pertemuan >= 0),
  updated_by INT NULL REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_tarif_gaji_updated_at ON tarif_gaji;
CREATE TRIGGER trg_tarif_gaji_updated_at
  BEFORE UPDATE ON tarif_gaji
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 4. MATAKULIAH (Tabel 6.2.4: Course Master with Semester, Tahun Ajaran, SKS)
CREATE TABLE IF NOT EXISTS matakuliah (
  id SERIAL PRIMARY KEY,
  nama_matakuliah VARCHAR(120) NOT NULL UNIQUE,
  semester INT NOT NULL CHECK (semester BETWEEN 1 AND 14),
  tahun_ajaran VARCHAR(20) NOT NULL,
  sks INT NOT NULL CHECK (sks BETWEEN 1 AND 6),
  dynamic_fields JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_matakuliah_updated_at ON matakuliah;
CREATE TRIGGER trg_matakuliah_updated_at
  BEFORE UPDATE ON matakuliah
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 5. JADWAL (Tabel 6.2.5: Class Schedule Slots linked to matakuliah)
CREATE TABLE IF NOT EXISTS jadwal (
  id SERIAL PRIMARY KEY,
  id_matakuliah INT NOT NULL REFERENCES matakuliah(id) ON DELETE RESTRICT,
  hari VARCHAR(20) NOT NULL,
  jam_masuk TIME NOT NULL,
  jam_keluar TIME NOT NULL,
  kelas VARCHAR(20) NULL,
  ruangan VARCHAR(50) NOT NULL,
  dynamic_fields JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_jadwal_jam CHECK (jam_keluar > jam_masuk)
);

CREATE INDEX IF NOT EXISTS idx_jadwal_matakuliah ON jadwal(id_matakuliah);

DROP TRIGGER IF EXISTS trg_jadwal_updated_at ON jadwal;
CREATE TRIGGER trg_jadwal_updated_at
  BEFORE UPDATE ON jadwal
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 6. JADWAL_PENGAMPU (Tabel 6.2.6: N:M Relation Schedule <-> Teachers)
CREATE TABLE IF NOT EXISTS jadwal_pengampu (
  id SERIAL PRIMARY KEY,
  id_jadwal INT NOT NULL REFERENCES jadwal(id) ON DELETE CASCADE,
  id_user INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  peran_di_kelas VARCHAR(20) NOT NULL CHECK (peran_di_kelas IN ('INSTRUKTUR', 'ASISTEN')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_jadwal_pengampu UNIQUE (id_jadwal, id_user)
);

CREATE INDEX IF NOT EXISTS idx_jp_user ON jadwal_pengampu(id_user);

-- 7. PRESENSI (Tabel 6.2.7: Attendance Records)
CREATE TABLE IF NOT EXISTS presensi (
  id SERIAL PRIMARY KEY,
  id_jadwal INT NOT NULL REFERENCES jadwal(id) ON DELETE RESTRICT,
  id_user INT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  tanggal DATE NOT NULL,
  materi TEXT NOT NULL,
  jam_masuk TIME NOT NULL,
  jam_keluar TIME NOT NULL,
  dynamic_fields JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_presensi_jam CHECK (jam_keluar > jam_masuk),
  CONSTRAINT uq_presensi_jadwal_user_tanggal UNIQUE (id_jadwal, id_user, tanggal)
);

CREATE INDEX IF NOT EXISTS idx_presensi_user_tanggal ON presensi(id_user, tanggal);

DROP TRIGGER IF EXISTS trg_presensi_updated_at ON presensi;
CREATE TRIGGER trg_presensi_updated_at
  BEFORE UPDATE ON presensi
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 8. REKAP_GAJI (Tabel 6.2.8: Printed Month-Range Payroll Archive without 8-cap)
CREATE TABLE IF NOT EXISTS rekap_gaji (
  id SERIAL PRIMARY KEY,
  id_user INT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  id_jadwal INT NOT NULL REFERENCES jadwal(id) ON DELETE CASCADE,
  status_pengajar VARCHAR(20) NOT NULL CHECK (status_pengajar IN ('INSTRUKTUR', 'ASISTEN')),
  bulan_awal VARCHAR(7) NOT NULL,
  bulan_akhir VARCHAR(7) NOT NULL,
  tanggal_rekap DATE NOT NULL DEFAULT CURRENT_DATE,
  total_kehadiran INT NOT NULL CHECK (total_kehadiran >= 0),
  tarif_saat_cetak BIGINT NOT NULL CHECK (tarif_saat_cetak >= 0),
  total_gaji BIGINT NOT NULL CHECK (total_gaji >= 0),
  dynamic_fields JSONB NULL,
  printed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rekap_gaji_bulan ON rekap_gaji(bulan_awal, bulan_akhir);
