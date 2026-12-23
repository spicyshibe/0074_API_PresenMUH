const { pool } = require('../config/db');
const { verifyAccessToken } = require('../config/jwt');
const { AppError } = require('../utils/validation');

/**
 * Verifies Bearer JWT Access Token on every protected endpoint independently
 * and attaches the live database user record to req.user (FR-01, FR-02).
 */
async function authMiddleware(req, res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
      throw new AppError(401, 'UNAUTHORIZED', 'Token otentikasi tidak ditemukan.');
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      throw new AppError(401, 'UNAUTHORIZED', 'Token otentikasi kosong.');
    }

    let decoded;
    try {
      decoded = verifyAccessToken(token);
    } catch (jwtErr) {
      const code = jwtErr.name === 'TokenExpiredError' ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN';
      throw new AppError(401, code, 'Sesi token tidak valid atau telah kadaluarsa.');
    }

    const userId = Number(decoded.sub);
    const { rows: [user] } = await pool.query(
      `SELECT id, username, nama, role, status, telegram_id, foto_profil_url,
              is_profile_completed, dynamic_fields, created_at, updated_at
       FROM users WHERE id = $1`,
      [userId]
    );

    if (!user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Akun pengguna tidak ditemukan atau telah dihapus.');
    }

    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

module.exports = authMiddleware;
