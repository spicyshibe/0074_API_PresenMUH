const express = require('express');
const cors = require('cors');
require('dotenv').config();

const { testConnection } = require('./config/db');
const { getWibNow } = require('./utils/validation');
const { notFoundHandler, errorHandler } = require('./middleware/errorMiddleware');

const authRoutes = require('./routes/authRoutes');
const userRoutes = require('./routes/userRoutes');
const jadwalRoutes = require('./routes/jadwalRoutes');
const materiRoutes = require('./routes/materiRoutes');
const enrollmentRoutes = require('./routes/enrollmentRoutes');
const presensiRoutes = require('./routes/presensiRoutes');
const rekapRoutes = require('./routes/rekapRoutes');
const siswaRoutes = require('./routes/siswaRoutes');

const app = express();

app.use(cors());
app.use(express.json({ limit: '256kb' }));

// Redacted safe request logger per NFR-16 (no tokens or payloads logged)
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
    version: '1.0.0',
    database: 'PostgreSQL (Supabase)',
    health: '/api/health',
  });
});

app.get('/api/health', async (_req, res) => {
  try {
    await testConnection();
    const wib = getWibNow();
    res.json({
      success: true,
      status: 'ok',
      database: 'connected',
      timezone: 'Asia/Jakarta',
      server_date: wib.tanggal,
      server_time: wib.jam_masuk,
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
app.use('/api/users', userRoutes);
app.use('/api/jadwal', jadwalRoutes);
app.use('/api/materi', materiRoutes);
app.use('/api/enrollments', enrollmentRoutes);
app.use('/api/presensi', presensiRoutes);
app.use('/api/rekap', rekapRoutes);
app.use('/api/siswa', siswaRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
