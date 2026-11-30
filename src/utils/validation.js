class AppError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

const VALID_ROLES = ['ADMIN', 'ASISTEN'];
const VALID_ATTENDANCE_STATUS = ['BELUM_ABSEN', 'HADIR', 'IZIN', 'SAKIT'];
const VALID_PAYMENT_STATUS = ['BELUM_DIBAYAR', 'SUDAH_DIBAYAR'];

/**
 * Validates and normalizes DR-05 dynamic_fields JSON object:
 * max 5 key/value pairs and max 1024 bytes serialized.
 */
function parseDynamicFields(raw) {
  if (raw === undefined || raw === null || raw === '') {
    return null;
  }
  let parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new AppError(400, 'INVALID_DYNAMIC_FIELDS', 'dynamic_fields harus berupa objek JSON yang valid.');
    }
  }
  if (typeof parsed !== 'object' || Array.isArray(parsed) || parsed === null) {
    throw new AppError(400, 'INVALID_DYNAMIC_FIELDS', 'dynamic_fields harus berupa objek key/value.');
  }

  const entries = Object.entries(parsed);
  if (entries.length > 5) {
    throw new AppError(400, 'DYNAMIC_FIELDS_LIMIT', 'Maksimal 5 pasangan field dinamis per entitas (DR-05).');
  }

  const normalized = {};
  for (const [k, v] of entries) {
    const key = String(k).trim();
    if (!key) {
      throw new AppError(400, 'INVALID_DYNAMIC_FIELDS', 'Nama key field dinamis tidak boleh kosong.');
    }
    if (v !== null && typeof v === 'object') {
      throw new AppError(400, 'INVALID_DYNAMIC_FIELDS', 'Nilai field dinamis hanya boleh teks, angka, atau boolean.');
    }
    normalized[key] = v === null ? '' : String(v);
  }

  const serialized = JSON.stringify(normalized);
  if (Buffer.byteLength(serialized, 'utf8') > 1024) {
    throw new AppError(400, 'DYNAMIC_FIELDS_SIZE', 'Ukuran dynamic_fields maksimal 1 KB (DR-05).');
  }

  return Object.keys(normalized).length === 0 ? null : normalized;
}

function requireNonEmpty(value, fieldName) {
  if (value === undefined || value === null || String(value).trim() === '') {
    throw new AppError(400, 'VALIDATION_ERROR', `Field '${fieldName}' wajib diisi.`);
  }
  return String(value).trim();
}

function validateEmail(email) {
  const clean = requireNonEmpty(email, 'email');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Format email tidak valid.');
  }
  return clean.toLowerCase();
}

function validatePositiveInt(val, fieldName) {
  const num = Number(val);
  if (!Number.isInteger(num) || num <= 0) {
    throw new AppError(400, 'VALIDATION_ERROR', `Field '${fieldName}' harus berupa bilangan bulat positif.`);
  }
  return num;
}

function validateNonNegativeInt(val, fieldName) {
  const num = Number(val);
  if (!Number.isInteger(num) || num < 0) {
    throw new AppError(400, 'VALIDATION_ERROR', `Field '${fieldName}' harus berupa bilangan bulat >= 0.`);
  }
  return num;
}

function normalizeTime(timeStr, fieldName) {
  const clean = requireNonEmpty(timeStr, fieldName);
  if (!/^\d{2}:\d{2}(:\d{2})?$/.test(clean)) {
    throw new AppError(400, 'VALIDATION_ERROR', `Format waktu '${fieldName}' harus HH:MM atau HH:MM:SS.`);
  }
  return clean.length === 5 ? `${clean}:00` : clean;
}

function validateDateString(dateStr, fieldName) {
  const clean = requireNonEmpty(dateStr, fieldName);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    throw new AppError(400, 'VALIDATION_ERROR', `Format tanggal '${fieldName}' harus YYYY-MM-DD.`);
  }
  return clean;
}

function parsePagination(query) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 50));
  const offset = (page - 1) * limit;
  return { page, limit, offset };
}

function getWibNow() {
  const now = new Date();
  const dateFmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const timeFmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  return {
    tanggal: dateFmt.format(now),
    jam_masuk: timeFmt.format(now),
  };
}

module.exports = {
  AppError,
  VALID_ROLES,
  VALID_ATTENDANCE_STATUS,
  VALID_PAYMENT_STATUS,
  parseDynamicFields,
  requireNonEmpty,
  validateEmail,
  validatePositiveInt,
  validateNonNegativeInt,
  normalizeTime,
  validateDateString,
  parsePagination,
  getWibNow,
};
