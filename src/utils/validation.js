class AppError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

const VALID_ROLES = ['ADMIN', 'ASDOS_INSTRUKTUR'];
const VALID_TEACHER_STATUS = ['INSTRUKTUR', 'ASISTEN'];
const VALID_HARI = ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu'];

/**
 * Validates and normalizes DR-02 dynamic_fields JSON object:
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
    throw new AppError(400, 'DYNAMIC_FIELDS_LIMIT', 'Maksimal 5 pasangan field dinamis per entitas (DR-02).');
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
    throw new AppError(400, 'DYNAMIC_FIELDS_SIZE', 'Ukuran dynamic_fields maksimal 1 KB (DR-02).');
  }

  return Object.keys(normalized).length === 0 ? null : normalized;
}

function requireNonEmpty(value, fieldName) {
  if (value === undefined || value === null || String(value).trim() === '') {
    throw new AppError(400, 'VALIDATION_ERROR', `Field '${fieldName}' wajib diisi.`);
  }
  return String(value).trim();
}

function validateIntInRange(val, fieldName, min, max) {
  const num = Number(val);
  if (!Number.isInteger(num) || num < min || num > max) {
    throw new AppError(400, 'VALIDATION_ERROR', `Field '${fieldName}' harus berupa bilangan bulat antara ${min} sampai ${max}.`);
  }
  return num;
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
  const [hh, mm] = clean.split(':').map(Number);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    throw new AppError(400, 'VALIDATION_ERROR', `Jam atau menit pada '${fieldName}' tidak valid.`);
  }
  return clean.length === 5 ? `${clean}:00` : clean;
}

function validateDateString(dateStr, fieldName) {
  const clean = requireNonEmpty(dateStr, fieldName);
  // Accept YYYY-MM-DD or dd/MM/yyyy and normalize to YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    return clean;
  }
  const dmyMatch = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(clean);
  if (dmyMatch) {
    return `${dmyMatch[3]}-${dmyMatch[2]}-${dmyMatch[1]}`;
  }
  throw new AppError(400, 'VALIDATION_ERROR', `Format tanggal '${fieldName}' harus YYYY-MM-DD atau dd/mm/yyyy.`);
}

function validateYearMonth(ymStr, fieldName) {
  const clean = requireNonEmpty(ymStr, fieldName);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(clean)) {
    throw new AppError(400, 'VALIDATION_ERROR', `Format '${fieldName}' harus YYYY-MM (contoh 2026-10).`);
  }
  return clean;
}

function getMonthEndDate(ymStr) {
  const [year, month] = ymStr.split('-').map(Number);
  const lastDay = new Date(year, month, 0).getDate();
  return `${ymStr}-${String(lastDay).padStart(2, '0')}`;
}

function normalizeHari(hariStr) {
  const clean = requireNonEmpty(hariStr, 'hari');
  const match = VALID_HARI.find((h) => h.toLowerCase() === clean.toLowerCase());
  if (!match) {
    throw new AppError(400, 'VALIDATION_ERROR', `Hari harus salah satu dari: ${VALID_HARI.join(', ')}.`);
  }
  return match;
}

function normalizeTelegramId(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return null;
  }
  const clean = String(raw).trim();
  const formatted = clean.startsWith('@') ? clean : `@${clean}`;
  if (formatted.length > 64) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Telegram ID maksimal 64 karakter.');
  }
  return formatted;
}

function parsePagination(query) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 50));
  const offset = (page - 1) * limit;
  return { page, limit, offset };
}

function timeToMinutes(hhmmss) {
  const [h, m] = String(hhmmss || '00:00').split(':').map(Number);
  return h * 60 + m;
}

const WEEKDAY_EN_TO_ID = {
  Monday: 'Senin',
  Tuesday: 'Selasa',
  Wednesday: 'Rabu',
  Thursday: 'Kamis',
  Friday: 'Jumat',
  Saturday: 'Sabtu',
  Sunday: 'Minggu',
};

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
  const dayEn = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Jakarta',
    weekday: 'long',
  }).format(now);

  const tanggal = dateFmt.format(now);
  return {
    tanggal,
    jam_masuk: timeFmt.format(now),
    hari: WEEKDAY_EN_TO_ID[dayEn] || dayEn,
    currentMonth: tanggal.slice(0, 7),
  };
}

module.exports = {
  AppError,
  VALID_ROLES,
  VALID_TEACHER_STATUS,
  VALID_HARI,
  parseDynamicFields,
  requireNonEmpty,
  validateIntInRange,
  validatePositiveInt,
  validateNonNegativeInt,
  normalizeTime,
  validateDateString,
  validateYearMonth,
  getMonthEndDate,
  normalizeHari,
  normalizeTelegramId,
  parsePagination,
  timeToMinutes,
  getWibNow,
};
