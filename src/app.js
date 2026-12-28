const express = require('express');
const cors = require('cors');
require('dotenv').config();

const { testConnection, verifySchemaReady } = require('./config/db');
const { getWibNow } = require('./utils/validation');
const { notFoundHandler, errorHandler } = require('./middleware/errorMiddleware');

const authRoutes = require('./routes/authRoutes');
const profileRoutes = require('./routes/profileRoutes');
const dashboardRoutes = require('./routes/dashboardRoutes');
const tarifRoutes = require('./routes/tarifRoutes');
const userRoutes = require('./routes/userRoutes');
const matakuliahRoutes = require('./routes/matakuliahRoutes');
const jadwalRoutes = require('./routes/jadwalRoutes');
const presensiRoutes = require('./routes/presensiRoutes');
const rekapRoutes = require('./routes/rekapRoutes');

const app = express();

app.use(cors());
app.use(express.json({ limit: '512kb' }));

// Redacted safe request logger (no tokens or payloads logged)
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - start;
    console.log(`${req.method} ${req.originalUrl} -> ${res.statusCode} (${ms}ms)`);
  });
  next();
});

app.get('/', (_req, res) => {
  res.json({
    success: true,
    service: 'PresenMUH REST API',
    version: '3.0.0',
    database: 'PostgreSQL (Supabase)',
    health: '/api/health',
  });
});

app.get('/api/health', async (_req, res) => {
  try {
    await testConnection();
    const schemaReady = await verifySchemaReady();
    if (!schemaReady) {
      return res.status(503).json({
        success: false,
        status: 'schema_outdated',
        database: 'connected',
        schema: 'outdated',
        message: 'Skema database belum dimigrasi ke versi 3.0. Jalankan npm run db:reset && npm run seed.',
      });
    }
    const wib = getWibNow();
    res.json({
      success: true,
      status: 'ok',
      database: 'connected',
      schema: 'v3.0-ready',
      timezone: 'Asia/Jakarta',
      server_date: wib.tanggal,
      server_time: wib.jam_masuk,
      server_day: wib.hari,
    });
  } catch (err) {
    res.status(503).json({
      success: false,
      status: 'unavailable',
      database: 'disconnected',
      message: 'Koneksi ke PostgreSQL gagal.',
    });
  }
});

app.use('/api/auth', authRoutes);
app.use('/api/profile', profileRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/tarif-gaji', tarifRoutes);
app.use('/api/users', userRoutes);
app.use('/api/matakuliah', matakuliahRoutes);
app.use('/api/jadwal', jadwalRoutes);
app.use('/api/presensi', presensiRoutes);
app.use('/api/rekap', rekapRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
