const { AppError } = require('../utils/validation');

/**
 * Role-Based Access Control middleware restricting routes to specific roles (FR-15, FR-57, NFR-15).
 */
function requireRoles(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return next(new AppError(401, 'UNAUTHORIZED', 'Otentikasi diperlukan.'));
    }
    if (!allowedRoles.includes(req.user.role)) {
      return next(new AppError(403, 'FORBIDDEN', 'Peran akun Anda tidak diizinkan mengakses fitur ini.'));
    }
    next();
  };
}

module.exports = { requireRoles };
