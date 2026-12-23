const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { pool } = require('../config/db');
const {
  signAccessToken,
  verifyAccessToken,
  generateRefreshToken,
  hashRefreshToken,
  getRefreshExpiryDate,
} = require('../config/jwt');
const { AppError, requireNonEmpty } = require('../utils/validation');
const { withTransaction } = require('../utils/dbHelpers');

const SAFE_USER_COLUMNS =
  'id, username, nama, role, status, telegram_id, foto_profil_url, is_profile_completed, dynamic_fields, created_at, updated_at';

/**
 * Issues a fresh JWT Access Token + rotated Refresh Token inside an active DB transaction.
 */
async function issueSessionTokens(dbClient, user, familyId = crypto.randomUUID()) {
  const accessToken = signAccessToken(user);
  const refreshToken = generateRefreshToken();
  const tokenHash = hashRefreshToken(refreshToken);
  const expiresAt = getRefreshExpiryDate();

  await dbClient.query(
    `INSERT INTO refresh_tokens (user_id, token_hash, family_id, revoked, expires_at)
     VALUES ($1, $2, $3, FALSE, $4)`,
    [user.id, tokenHash, familyId, expiresAt]
  );

  return { accessToken, refreshToken };
}

function sanitizeUser(userRow) {
  if (!userRow) return null;
  const { password_hash, ...safe } = userRow;
  return safe;
}

/**
 * POST /api/auth/login (FR-02, FR-03) — Admin & ASDOS_INSTRUKTUR only (no self-register).
 */
async function login(req, res, next) {
  try {
    const identifier = requireNonEmpty(req.body.username, 'username').toLowerCase();
    const password = requireNonEmpty(req.body.password, 'password');

    const { rows: [user] } = await pool.query(
      `SELECT id, username, password_hash, nama, role, status, telegram_id, foto_profil_url,
              is_profile_completed, dynamic_fields, created_at, updated_at
       FROM users
       WHERE LOWER(username) = $1`,
      [identifier]
    );

    const dummyHash = '$2a$10$CwTycUXWue0Thq9StjUM0uJ8uP2oJ6s8j5C7aV8bR8G.4B4B1wX9q';
    const isMatch = await bcrypt.compare(password, user ? user.password_hash : dummyHash);
    if (!user || !isMatch) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Username atau password salah.');
    }

    const tokens = await withTransaction(async (client) => issueSessionTokens(client, user));

    res.json({
      success: true,
      message: 'Login berhasil.',
      data: {
        user: sanitizeUser(user),
        ...tokens,
      },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/auth/refresh-token (FR-03, FR-04)
 */
async function refreshToken(req, res, next) {
  try {
    const rawToken = requireNonEmpty(req.body.refreshToken, 'refreshToken');
    const tokenHash = hashRefreshToken(rawToken);

    const result = await withTransaction(async (client) => {
      const { rows: [tokenRow] } = await client.query(
        'SELECT * FROM refresh_tokens WHERE token_hash = $1 FOR UPDATE',
        [tokenHash]
      );

      if (!tokenRow) {
        throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token tidak valid.');
      }

      if (tokenRow.revoked) {
        await client.query(
          'UPDATE refresh_tokens SET revoked = TRUE WHERE family_id = $1',
          [tokenRow.family_id]
        );
        throw new AppError(401, 'TOKEN_REPLAY_DETECTED', 'Terdeteksi penggunaan ulang token. Silakan login kembali.');
      }

      if (new Date(tokenRow.expires_at) <= new Date()) {
        await client.query(
          'UPDATE refresh_tokens SET revoked = TRUE WHERE id = $1',
          [tokenRow.id]
        );
        throw new AppError(401, 'REFRESH_TOKEN_EXPIRED', 'Refresh token telah kadaluarsa. Silakan login kembali.');
      }

      const { rows: [user] } = await client.query(
        `SELECT ${SAFE_USER_COLUMNS} FROM users WHERE id = $1`,
        [tokenRow.user_id]
      );
      if (!user) {
        throw new AppError(401, 'UNAUTHORIZED', 'Akun pengguna tidak ditemukan.');
      }

      await client.query('UPDATE refresh_tokens SET revoked = TRUE WHERE id = $1', [tokenRow.id]);

      const newTokens = await issueSessionTokens(client, user, tokenRow.family_id);
      return { user, ...newTokens };
    });

    res.json({
      success: true,
      message: 'Token berhasil diperbarui.',
      data: result,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/auth/logout (FR-06)
 */
async function logout(req, res, next) {
  try {
    const rawToken = req.body && req.body.refreshToken;
    if (rawToken) {
      const tokenHash = hashRefreshToken(rawToken);
      const { rows: [row] } = await pool.query(
        'SELECT family_id FROM refresh_tokens WHERE token_hash = $1',
        [tokenHash]
      );
      if (row) {
        await pool.query(
          'UPDATE refresh_tokens SET revoked = TRUE WHERE family_id = $1',
          [row.family_id]
        );
      }
    } else {
      const authHeader = req.headers.authorization || '';
      if (authHeader.startsWith('Bearer ')) {
        try {
          const decoded = verifyAccessToken(authHeader.slice(7).trim());
          await pool.query(
            'UPDATE refresh_tokens SET revoked = TRUE WHERE user_id = $1',
            [Number(decoded.sub)]
          );
        } catch {
          // Ignore expired/invalid token on logout; client clears local session
        }
      }
    }

    res.json({
      success: true,
      message: 'Logout berhasil. Sesi telah dicabut.',
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/auth/me
 */
async function me(req, res) {
  res.json({
    success: true,
    data: req.user,
  });
}

module.exports = { login, refreshToken, logout, me };
