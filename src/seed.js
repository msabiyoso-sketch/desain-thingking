const { hashPassword, generateToken } = require('./security');

function seedDatabase(db) {
  // 1. Akun kasir pertama (hanya role CASHIER)
  const userCount = db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;
  if (userCount === 0) {
    db.prepare(`
      INSERT INTO users (username, password_hash, role, full_name)
      VALUES (?, ?, 'CASHIER', ?)
    `).run('kasir', hashPassword('kasir123'), 'Kasir Utama');
  }

  // 2. Kategori awal (4 kategori wajib)
  const categories = [
    { name: 'Minuman', sort_order: 1 },
    { name: 'Nasi', sort_order: 2 },
    { name: 'Sate', sort_order: 3 },
    { name: 'Camilan', sort_order: 4 }
  ];

  const insertCat = db.prepare(`
    INSERT OR IGNORE INTO categories (name, sort_order, is_active) VALUES (?, ?, 1)
  `);
  for (const c of categories) {
    insertCat.run(c.name, c.sort_order);
  }

  // 3. Produk awal sesuai spesifikasi
  const prodCount = db.prepare('SELECT COUNT(*) AS cnt FROM products').get().cnt;
  if (prodCount === 0) {
    const getCatId = (name) => db.prepare('SELECT id FROM categories WHERE name = ?').get(name).id;
    const catMinuman = getCatId('Minuman');
    const catNasi = getCatId('Nasi');
    const catSate = getCatId('Sate');
    const catCamilan = getCatId('Camilan');

    const initialProducts = [
      // MINUMAN
      { category_id: catMinuman, name: 'Air Es', price: 1000, unit_label: 'gelas', prep_type: 'Minuman' },
      { category_id: catMinuman, name: 'Es Teh', price: 3000, unit_label: 'gelas', prep_type: 'Minuman' },
      // NASI
      { category_id: catNasi, name: 'Nasi Kucing', price: 2000, unit_label: 'bungkus', prep_type: 'Nasi' },
      { category_id: catNasi, name: 'Nasi Oreng', price: 2000, unit_label: 'bungkus', prep_type: 'Nasi' },
      { category_id: catNasi, name: 'Nasi Telur', price: 2000, unit_label: 'bungkus', prep_type: 'Nasi' },
      // SATE
      { category_id: catSate, name: 'Sate Jantung', price: 1500, unit_label: 'tusuk', prep_type: 'Sate' },
      { category_id: catSate, name: 'Sate Kulit', price: 1500, unit_label: 'tusuk', prep_type: 'Sate' },
      { category_id: catSate, name: 'Sate Rempela', price: 1500, unit_label: 'tusuk', prep_type: 'Sate' },
      { category_id: catSate, name: 'Sate Sosis', price: 1500, unit_label: 'tusuk', prep_type: 'Sate' },
      { category_id: catSate, name: 'Sate Tahu', price: 1500, unit_label: 'tusuk', prep_type: 'Sate' },
      { category_id: catSate, name: 'Sate Usus', price: 1500, unit_label: 'tusuk', prep_type: 'Sate' },
      // CAMILAN (harga belum ditentukan -> null)
      { category_id: catCamilan, name: 'Donat', price: null, unit_label: 'buah', prep_type: 'Camilan' },
      { category_id: catCamilan, name: 'Piscok (Pisang Cokelat)', price: null, unit_label: 'buah', prep_type: 'Camilan' }
    ];

    const insertProd = db.prepare(`
      INSERT INTO products (category_id, name, price, unit_label, prep_type, is_available, is_active)
      VALUES (?, ?, ?, ?, ?, 1, 1)
    `);
    for (const p of initialProducts) {
      insertProd.run(p.category_id, p.name, p.price, p.unit_label, p.prep_type);
    }
  }

  // 4. 10 Meja permanen (MEJA 01 .. MEJA 10) dengan QR token unik
  const tableCount = db.prepare('SELECT COUNT(*) AS cnt FROM tables').get().cnt;
  if (tableCount === 0) {
    const insertTable = db.prepare(`
      INSERT INTO tables (table_number, display_name, qr_token, is_active)
      VALUES (?, ?, ?, 1)
    `);
    for (let i = 1; i <= 10; i++) {
      const padded = String(i).padStart(2, '0');
      insertTable.run(i, `MEJA ${padded}`, `wt-${padded}-${generateToken(8)}`);
    }
  }

  // 5. Pengaturan awal usaha
  const insertSetting = db.prepare(`
    INSERT OR IGNORE INTO business_settings (key, value) VALUES (?, ?)
  `);
  insertSetting.run('business_name', "Wedangan Talok'an");
  insertSetting.run('qris_image', '');
  insertSetting.run('qris_gateway_mode', 'MANUAL_KASIR');
}

module.exports = { seedDatabase };
