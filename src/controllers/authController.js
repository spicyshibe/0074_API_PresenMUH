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
const {
  AppError,
  VALID_ROLES,
  parseDynamicFields,
  requireNonEmpty,
  validateEmail,
} = require('../utils/validation');
const { withTransaction } = require('../utils/dbHelpers');

const SAFE_USER_COLUMNS =
  'id, username, nama, role, nomor_induk, email, no_hp, dynamic_fields, created_at, updated_at';

/**
 * Shared helper that issues a fresh JWT Access Token + rotated Refresh Token
 * and persists the hashed refresh token inside the active DB transaction.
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
 * POST /api/auth/register (FR-01, FR-03, FR-04)
 */
async function register(req, res, next) {
  try {
    const username = requireNonEmpty(req.body.username, 'username').toLowerCase();
    const password = requireNonEmpty(req.body.password, 'password');
    if (password.length < 6 || password.length > 200) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Password harus antara 6 hingga 200 karakter.');
    }
    const nama = requireNonEmpty(req.body.nama, 'nama');
    const nomorInduk = requireNonEmpty(req.body.nomor_induk, 'nomor_induk');
    const email = validateEmail(req.body.email);
    const noHp = requireNonEmpty(req.body.no_hp, 'no_hp');
    const role = String(req.body.role || 'SISWA').trim().toUpperCase();
    if (!VALID_ROLES.includes(role)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Role harus ADMIN, ASISTEN, atau SISWA.');
    }
    const dynamicFields = parseDynamicFields(req.body.dynamic_fields);
    const passwordHash = await bcrypt.hash(password, 10);

    const result = await withTransaction(async (client) => {
      const { rows: [created] } = await client.query(
        `INSERT INTO users
         (username, password_hash, nama, role, nomor_induk, email, no_hp, dynamic_fields)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
         RETURNING ${SAFE_USER_COLUMNS}`,
        [
          username,
          passwordHash,
          nama,
          role,
          nomorInduk,
          email,
          noHp,
          dynamicFields ? JSON.stringify(dynamicFields) : null,
        ]
      );
      const tokens = await issueSessionTokens(client, created);
      return { user: created, ...tokens };
    });

    res.status(201).json({
      success: true,
      message: 'Registrasi akun berhasil.',
      data: result,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/auth/login (FR-02, FR-03, FR-04, FR-05)
 */
async function login(req, res, next) {
  try {
    const identifier = requireNonEmpty(req.body.username, 'username').toLowerCase();
    const password = requireNonEmpty(req.body.password, 'password');

    const { rows: [user] } = await pool.query(
      `SELECT id, username, password_hash, nama, role, nomor_induk, email, no_hp, dynamic_fields, created_at, updated_at
       FROM users
       WHERE LOWER(username) = $1 OR LOWER(email) = $1`,
      [identifier]
    );

    // Perform constant-time bcrypt comparison even on unknown accounts
    const dummyHash = '$2a$10$CwTycUXWue0Thq9StjUM0uJ8uP2oJ6s8j5C7aV8bR8G.4B4B1wX9q';
    const isMatch = await bcrypt.compare(password, user ? user.password_hash : dummyHash);
    if (!user || !isMatch) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Username atau password salah.');
    }

    const tokens = await withTransaction(async (client) => {
      return issueSessionTokens(client, user);
    });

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
 * POST /api/auth/refresh-token (FR-05, FR-06, FR-08)
 * Rotates refresh token atomically; revokes entire session family on replay.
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
        // Replay detected: revoke the entire session family immediately (FR-06)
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

      await client.query(
        'UPDATE refresh_tokens SET revoked = TRUE WHERE id = $1',
        [tokenRow.id]
      );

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
 * POST /api/auth/logout (FR-09)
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
          // Ignore expired/invalid token on logout; client still clears local session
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

module.exports = { register, login, refreshToken, logout, me };
