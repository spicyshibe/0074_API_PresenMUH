const bcrypt = require('bcryptjs');
const { pool } = require('../config/db');
const {
  AppError,
  requireNonEmpty,
  normalizeTelegramId,
  parseDynamicFields,
} = require('../utils/validation');
const { uploadProfilePhoto } = require('../utils/supabaseStorage');

const SAFE_PROFILE_COLS =
  'id, username, nama, role, status, telegram_id, foto_profil_url, is_profile_completed, dynamic_fields, created_at, updated_at';

/**
 * GET /api/profile (FR-10, Activity Diagram 2C)
 */
async function getProfile(req, res, next) {
  try {
    const { rows: [user] } = await pool.query(
      `SELECT ${SAFE_PROFILE_COLS} FROM users WHERE id = $1`,
      [req.user.id]
    );
    if (!user) {
      throw new AppError(404, 'USER_NOT_FOUND', 'Profil pengguna tidak ditemukan.');
    }
    res.json({
      success: true,
      data: user,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * PUT /api/profile (FR-11, FR-12, Activity Diagram 2D)
 * Supports multipart/form-data (optional photo field 'foto') and application/json.
 */
async function updateProfile(req, res, next) {
  try {
    const { rows: [existing] } = await pool.query('SELECT * FROM users WHERE id = $1', [req.user.id]);
    if (!existing) {
      throw new AppError(404, 'USER_NOT_FOUND', 'Profil pengguna tidak ditemukan.');
    }

    const nama = req.body.nama !== undefined && String(req.body.nama).trim() !== ''
      ? requireNonEmpty(req.body.nama, 'nama')
      : existing.nama;

    const telegramId = req.body.telegram_id !== undefined
      ? normalizeTelegramId(req.body.telegram_id)
      : existing.telegram_id;

    let passwordHash = existing.password_hash;
    if (req.body.password !== undefined && String(req.body.password).trim() !== '') {
      const pw = String(req.body.password);
      if (pw.length < 6 || pw.length > 200) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Password harus antara 6 hingga 200 karakter.');
      }
      passwordHash = await bcrypt.hash(pw, 10);
    }

    let fotoProfilUrl = existing.foto_profil_url;
    let storageMode = 'unchanged';
    if (req.file) {
      const uploadRes = await uploadProfilePhoto(req.file, req.user.id);
      fotoProfilUrl = uploadRes.url;
      storageMode = uploadRes.storageMode;
    } else if (req.body.foto_profil_url !== undefined) {
      const rawUrl = String(req.body.foto_profil_url || '').trim();
      fotoProfilUrl = rawUrl === '' ? null : rawUrl;
    }

    const dynamicFields =
      req.body.dynamic_fields !== undefined
        ? parseDynamicFields(req.body.dynamic_fields)
        : existing.dynamic_fields;

    const { rows: [updated] } = await pool.query(
      `UPDATE users
       SET nama = $1,
           telegram_id = $2,
           password_hash = $3,
           foto_profil_url = $4,
           is_profile_completed = TRUE,
           dynamic_fields = $5::jsonb
       WHERE id = $6
       RETURNING ${SAFE_PROFILE_COLS}`,
      [
        nama,
        telegramId,
        passwordHash,
        fotoProfilUrl,
        dynamicFields ? JSON.stringify(dynamicFields) : null,
        req.user.id,
      ]
    );

    res.json({
      success: true,
      message: 'Profil berhasil diperbarui.',
      data: updated,
      meta: { storage_mode: storageMode },
    });
  } catch (err) {
    next(err);
  }
}

module.exports = { getProfile, updateProfile };
