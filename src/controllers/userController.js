const bcrypt = require('bcryptjs');
const { pool } = require('../config/db');
const {
  AppError,
  VALID_ROLES,
  parseDynamicFields,
  requireNonEmpty,
  validateEmail,
  validatePositiveInt,
  parsePagination,
} = require('../utils/validation');

const SAFE_USER_COLS =
  'id, username, nama, role, nomor_induk, email, no_hp, dynamic_fields, created_at, updated_at';

/**
 * GET /api/users?role=SISWA|ASISTEN&q=... (FR-12, FR-15, FR-24)
 */
async function listUsers(req, res, next) {
  try {
    const { limit, offset, page } = parsePagination(req.query);
    const conditions = [];
    const params = [];

    if (req.query.role) {
      const role = String(req.query.role).trim().toUpperCase();
      if (!VALID_ROLES.includes(role)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Filter role tidak valid.');
      }
      params.push(role);
      conditions.push(`role = $${params.length}`);
    }

    if (req.query.q && String(req.query.q).trim() !== '') {
      const q = `%${String(req.query.q).trim()}%`;
      params.push(q);
      const idx = params.length;
      conditions.push(`(nama ILIKE $${idx} OR nomor_induk ILIKE $${idx} OR username ILIKE $${idx} OR email ILIKE $${idx})`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countQuery = `SELECT COUNT(*)::int AS total FROM users ${whereClause}`;
    const { rows: [countRow] } = await pool.query(countQuery, params);

    params.push(limit, offset);
    const listQuery = `
      SELECT ${SAFE_USER_COLS}
      FROM users
      ${whereClause}
      ORDER BY id DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}
    `;
    const { rows } = await pool.query(listQuery, params);

    res.json({
      success: true,
      data: rows,
      meta: {
        page,
        limit,
        total: countRow.total,
      },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/users/:id (FR-12)
 */
async function getUserById(req, res, next) {
  try {
    const userId = validatePositiveInt(req.params.id, 'id');
    const { rows: [user] } = await pool.query(
      `SELECT ${SAFE_USER_COLS} FROM users WHERE id = $1`,
      [userId]
    );
    if (!user) {
      throw new AppError(404, 'USER_NOT_FOUND', 'Pengguna tidak ditemukan.');
    }
    res.json({ success: true, data: user });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/users (FR-10, FR-11, FR-23)
 */
async function createUser(req, res, next) {
  try {
    const username = requireNonEmpty(req.body.username, 'username').toLowerCase();
    const password = requireNonEmpty(req.body.password, 'password');
    if (password.length < 6 || password.length > 200) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Password harus antara 6 hingga 200 karakter.');
    }
    const nama = requireNonEmpty(req.body.nama, 'nama');
    const role = String(req.body.role || 'SISWA').trim().toUpperCase();
    if (!VALID_ROLES.includes(role)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Role harus ADMIN, ASISTEN, atau SISWA.');
    }
    const nomorInduk = requireNonEmpty(req.body.nomor_induk, 'nomor_induk');
    const email = validateEmail(req.body.email);
    const noHp = requireNonEmpty(req.body.no_hp, 'no_hp');
    const dynamicFields = parseDynamicFields(req.body.dynamic_fields);
    const passwordHash = await bcrypt.hash(password, 10);

    const { rows: [created] } = await pool.query(
      `INSERT INTO users
       (username, password_hash, nama, role, nomor_induk, email, no_hp, dynamic_fields)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
       RETURNING ${SAFE_USER_COLS}`,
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

    res.status(201).json({
      success: true,
      message: `Akun ${role} berhasil ditambahkan.`,
      data: created,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * PUT /api/users/:id (FR-13)
 */
async function updateUser(req, res, next) {
  try {
    const userId = validatePositiveInt(req.params.id, 'id');
    const { rows: [existing] } = await pool.query('SELECT * FROM users WHERE id = $1', [userId]);
    if (!existing) {
      throw new AppError(404, 'USER_NOT_FOUND', 'Pengguna tidak ditemukan.');
    }

    const nama = req.body.nama !== undefined ? requireNonEmpty(req.body.nama, 'nama') : existing.nama;
    const nomorInduk = req.body.nomor_induk !== undefined ? requireNonEmpty(req.body.nomor_induk, 'nomor_induk') : existing.nomor_induk;
    const email = req.body.email !== undefined ? validateEmail(req.body.email) : existing.email;
    const noHp = req.body.no_hp !== undefined ? requireNonEmpty(req.body.no_hp, 'no_hp') : existing.no_hp;

    let passwordHash = existing.password_hash;
    if (req.body.password !== undefined && String(req.body.password).trim() !== '') {
      const pw = String(req.body.password);
      if (pw.length < 6 || pw.length > 200) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Password baru harus antara 6 hingga 200 karakter.');
      }
      passwordHash = await bcrypt.hash(pw, 10);
    }

    const dynamicFields =
      req.body.dynamic_fields !== undefined
        ? parseDynamicFields(req.body.dynamic_fields)
        : existing.dynamic_fields;

    const { rows: [updated] } = await pool.query(
      `UPDATE users
       SET nama = $1, nomor_induk = $2, email = $3, no_hp = $4, password_hash = $5, dynamic_fields = $6::jsonb
       WHERE id = $7
       RETURNING ${SAFE_USER_COLS}`,
      [
        nama,
        nomorInduk,
        email,
        noHp,
        passwordHash,
        dynamicFields ? JSON.stringify(dynamicFields) : null,
        userId,
      ]
    );

    res.json({
      success: true,
      message: 'Data pengguna berhasil diperbarui.',
      data: updated,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * DELETE /api/users/:id (FR-14)
 */
async function deleteUser(req, res, next) {
  try {
    const userId = validatePositiveInt(req.params.id, 'id');
    if (userId === req.user.id) {
      throw new AppError(400, 'SELF_DELETE_FORBIDDEN', 'Anda tidak dapat menghapus akun Anda sendiri.');
    }

    const { rows: [deleted] } = await pool.query(
      'DELETE FROM users WHERE id = $1 RETURNING id, username, role',
      [userId]
    );
    if (!deleted) {
      throw new AppError(404, 'USER_NOT_FOUND', 'Pengguna tidak ditemukan.');
    }

    res.json({
      success: true,
      message: `Akun ${deleted.username} berhasil dihapus.`,
      data: deleted,
    });
  } catch (err) {
    next(err);
  }
}

module.exports = { listUsers, getUserById, createUser, updateUser, deleteUser };
