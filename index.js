const app = require('./src/app');
const { testConnection } = require('./src/config/db');

const PORT = Number(process.env.PORT || 3000);

async function startServer() {
  try {
    await testConnection();
    console.log('Connected to PostgreSQL (Supabase) successfully.');
  } catch (err) {
    console.warn('Warning: PostgreSQL check failed at startup:', err.code || err.message);
  }

  app.listen(PORT, () => {
    console.log(`PresenMUH API server running locally on http://localhost:${PORT}`);
  });
}

startServer();
