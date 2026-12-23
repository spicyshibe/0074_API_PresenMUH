const path = require('path');
const { AppError } = require('./validation');

const MAX_PHOTO_BYTES = 2 * 1024 * 1024; // 2 MB per NFR-03
const ALLOWED_MIME = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);

/**
 * Uploads profile photo to Supabase Storage bucket when SUPABASE_URL &
 * SUPABASE_SERVICE_ROLE_KEY are configured; otherwise falls back safely to a
 * bounded base64 data URI so development/testing still functions cleanly.
 */
async function uploadProfilePhoto(file, userId) {
  if (!file || !file.buffer) {
    return { url: null, storageMode: 'none' };
  }

  const mime = String(file.mimetype || '').toLowerCase();
  if (!ALLOWED_MIME.has(mime)) {
    throw new AppError(400, 'INVALID_IMAGE_TYPE', 'Format foto profil harus JPEG, PNG, atau WebP.');
  }

  if (file.size > MAX_PHOTO_BYTES) {
    throw new AppError(400, 'FILE_TOO_LARGE', 'Ukuran foto profil maksimal 2 MB.');
  }

  const supabaseUrl = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const bucket = (process.env.SUPABASE_STORAGE_BUCKET || 'profile-photos').trim();

  if (supabaseUrl && serviceKey) {
    const ext = mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : path.extname(file.originalname || '') || '.jpg';
    const objectPath = `users/user_${userId}_${Date.now()}${ext}`;
    const uploadEndpoint = `${supabaseUrl}/storage/v1/object/${encodeURIComponent(bucket)}/${objectPath}`;

    const resp = await fetch(uploadEndpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${serviceKey}`,
        apikey: serviceKey,
        'Content-Type': mime,
        'x-upsert': 'true',
      },
      body: file.buffer,
    });

    if (!resp.ok) {
      const errBody = await resp.text().catch(() => '');
      throw new AppError(
        502,
        'STORAGE_UPLOAD_FAILED',
        `Gagal mengunggah foto ke Supabase Storage (HTTP ${resp.status}): ${errBody.slice(0, 140)}`
      );
    }

    const publicUrl = `${supabaseUrl}/storage/v1/object/public/${encodeURIComponent(bucket)}/${objectPath}`;
    return { url: publicUrl, storageMode: 'supabase' };
  }

  // Safe local/unconfigured fallback when SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY aren't set yet
  if (file.size > 350 * 1024) {
    throw new AppError(
      400,
      'STORAGE_NOT_CONFIGURED',
      'Supabase Storage belum dikonfigurasi (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY). Gunakan foto <= 350 KB untuk mode fallback atau isi kredensial Supabase Storage.'
    );
  }

  const dataUri = `data:${mime};base64,${file.buffer.toString('base64')}`;
  return { url: dataUri, storageMode: 'fallback' };
}

module.exports = { uploadProfilePhoto, MAX_PHOTO_BYTES };
