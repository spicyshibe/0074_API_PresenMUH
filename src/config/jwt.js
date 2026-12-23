const crypto = require('crypto');
const jwt = require('jsonwebtoken');

const ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'dev_presenmuh_access_secret_change_in_prod';
const REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'dev_presenmuh_refresh_secret_change_in_prod';
const ACCESS_EXPIRES_IN = process.env.JWT_ACCESS_EXPIRES_IN || '15m';
const REFRESH_DAYS = Number(process.env.JWT_REFRESH_DAYS || 7);

/**
 * Signs a short-lived HMAC-SHA256 JWT Access Token (default 15m per FR-04).
 */
function signAccessToken(user) {
  return jwt.sign(
    {
      sub: String(user.id),
      username: user.username,
      role: user.role,
      status: user.status || null,
    },
    ACCESS_SECRET,
    {
      algorithm: 'HS256',
      expiresIn: ACCESS_EXPIRES_IN,
      issuer: 'presenmuh-api',
    }
  );
}

/**
 * Verifies an incoming JWT Access Token and returns its decoded payload.
 */
function verifyAccessToken(token) {
  return jwt.verify(token, ACCESS_SECRET, {
    algorithms: ['HS256'],
    issuer: 'presenmuh-api',
  });
}

/**
 * Generates a high-entropy opaque refresh token string (FR-04, FR-05).
 */
function generateRefreshToken() {
  return crypto.randomBytes(48).toString('hex');
}

/**
 * Computes deterministic SHA-256 hash using server pepper for DB storage & lookup.
 */
function hashRefreshToken(rawToken) {
  return crypto
    .createHmac('sha256', REFRESH_SECRET)
    .update(String(rawToken))
    .digest('hex');
}

function getRefreshExpiryDate() {
  return new Date(Date.now() + REFRESH_DAYS * 24 * 60 * 60 * 1000);
}

module.exports = {
  signAccessToken,
  verifyAccessToken,
  generateRefreshToken,
  hashRefreshToken,
  getRefreshExpiryDate,
};
