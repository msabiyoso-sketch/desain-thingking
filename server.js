const { initDatabase } = require('./src/db');
const { seedDatabase } = require('./src/seed');
const { createApp } = require('./src/app');

const PORT = process.env.PORT || 3000;
const db = initDatabase();
seedDatabase(db);

const app = createApp(db);

app.listen(PORT, () => {
  console.log(`Wedangan Talok'an berjalan di http://localhost:${PORT}`);
  console.log(`Dashboard Kasir: http://localhost:${PORT}/kasir (login default: kasir / kasir123)`);
});
