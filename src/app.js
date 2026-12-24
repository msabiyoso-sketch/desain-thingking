const path = require('node:path');
const express = require('express');
const QRCode = require('qrcode');
const {
  SESSION_COOKIE_NAME,
  hashPassword,
  verifyPassword,
  generateToken,
  createCashierSession,
  getCashierSession,
  deleteCashierSession,
  parseCookies
} = require('./security');
const { logTransaction } = require('./db');

const VALID_ITEM_PREP = ['Belum disiapkan', 'Sedang disiapkan', 'Sedang dibakar', 'Siap disajikan'];

function createApp(db) {
  const app = express();

  app.use(express.json({ limit: '3mb' }));

  // Security headers
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });

  app.use('/css', express.static(path.join(__dirname, '..', 'css')));
  app.use('/js', express.static(path.join(__dirname, '..', 'public', 'js')));

  // Halaman utama (tidak membocorkan dashboard kasir)
  app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
  });

  // Halaman pelanggan via QR Code unik meja
  app.get('/m/:qrToken', (req, res) => {
    res.sendFile(path.join(__dirname, '..', 'public', 'customer.html'));
  });

  // Halaman kasir (satu-satunya dashboard pengelolaan)
  app.get('/kasir', (req, res) => {
    res.sendFile(path.join(__dirname, '..', 'public', 'kasir.html'));
  });

  // ==================== AUTH MIDDLEWARE ====================
  function requireCashier(req, res, next) {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[SESSION_COOKIE_NAME];
    const session = getCashierSession(token);
    if (!session || session.role !== 'CASHIER') {
      return res.status(401).json({ error: 'Silakan login sebagai kasir terlebih dahulu.' });
    }
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const csrfHeader = req.headers['x-csrf-token'];
      if (!csrfHeader || csrfHeader !== session.csrfToken) {
        return res.status(403).json({ error: 'Token keamanan (CSRF) tidak valid.' });
      }
    }
    req.cashier = session;
    req.sessionToken = token;
    next();
  }

  // ==================== CUSTOMER PUBLIC API ====================
  app.get('/api/customer/table/:qrToken', (req, res) => {
    const { qrToken } = req.params;
    const table = db
      .prepare('SELECT id, table_number, display_name, qr_token, is_active FROM tables WHERE qr_token = ?')
      .get(qrToken);

    if (!table || table.is_active !== 1) {
      return res.status(404).json({ error: 'QR Code meja tidak valid atau meja sedang nonaktif.' });
    }

    const categories = db
      .prepare('SELECT id, name, sort_order FROM categories WHERE is_active = 1 ORDER BY sort_order ASC, id ASC')
      .all();

    const products = db
      .prepare(`
        SELECT p.id, p.category_id, c.name AS category_name, p.name, p.price,
               p.unit_label, p.prep_type, p.image_url, p.is_available
        FROM products p
        JOIN categories c ON c.id = p.category_id
        WHERE p.is_active = 1 AND c.is_active = 1
        ORDER BY c.sort_order ASC, p.id ASC
      `)
      .all();

    const activeSession = db
      .prepare(`
        SELECT id, session_token, status, total_bill, opened_at
        FROM table_sessions
        WHERE table_id = ? AND status = 'ACTIVE'
        ORDER BY id DESC LIMIT 1
      `)
      .get(table.id);

    let sessionOrders = [];
    if (activeSession) {
      const orders = db
        .prepare(`
          SELECT id, order_number, customer_name, notes, payment_method, payment_status, prep_status, total_amount, created_at
          FROM orders
          WHERE session_id = ?
          ORDER BY id DESC
        `)
        .all(activeSession.id);

      const getItems = db.prepare(`
        SELECT id, product_name, unit_price, unit_label, quantity, subtotal, prep_status
        FROM order_items WHERE order_id = ?
      `);
      sessionOrders = orders.map((o) => ({ ...o, items: getItems.all(o.id) }));
    }

    const businessNameRow = db.prepare("SELECT value FROM business_settings WHERE key = 'business_name'").get();
    const qrisImageRow = db.prepare("SELECT value FROM business_settings WHERE key = 'qris_image'").get();

    res.json({
      businessName: businessNameRow ? businessNameRow.value : "Wedangan Talok'an",
      qrisImage: qrisImageRow ? qrisImageRow.value : '',
      table: {
        id: table.id,
        tableNumber: table.table_number,
        displayName: table.display_name
      },
      session: activeSession
        ? {
            sessionToken: activeSession.session_token,
            totalBill: activeSession.total_bill,
            openedAt: activeSession.opened_at,
            orders: sessionOrders
          }
        : null,
      categories,
      products
    });
  });

  app.post('/api/customer/orders', (req, res) => {
    const { qrToken, items, customerName, notes, paymentMethod, idempotencyKey, sessionToken } = req.body || {};

    if (!qrToken || typeof qrToken !== 'string') {
      return res.status(400).json({ error: 'Identitas meja (QR Token) wajib ada.' });
    }
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'Keranjang pesanan tidak boleh kosong.' });
    }
    if (!['CASH', 'QRIS'].includes(paymentMethod)) {
      return res.status(400).json({ error: 'Metode pembayaran harus CASH atau QRIS.' });
    }
    const cleanIdempotency =
      typeof idempotencyKey === 'string' && idempotencyKey.trim().length >= 8
        ? idempotencyKey.trim()
        : generateToken(16);

    // Cek idempotensi agar tidak ada pesanan ganda
    const existingOrder = db
      .prepare('SELECT id, order_number, total_amount, payment_method, payment_status, prep_status FROM orders WHERE idempotency_key = ?')
      .get(cleanIdempotency);
    if (existingOrder) {
      return res.json({ duplicate: true, order: existingOrder });
    }

    const table = db
      .prepare('SELECT id, table_number, display_name, is_active FROM tables WHERE qr_token = ?')
      .get(qrToken);
    if (!table || table.is_active !== 1) {
      return res.status(404).json({ error: 'Meja tidak ditemukan atau sedang nonaktif.' });
    }

    const cleanNotes = String(notes || '').slice(0, 300).trim();
    const cleanCustomerName = String(customerName || '').slice(0, 60).trim();

    try {
      db.exec('BEGIN IMMEDIATE;');

      // Validasi produk & hitung total harga murni dari database
      let totalAmount = 0;
      const validatedItems = [];
      const getProd = db.prepare(`
        SELECT id, name, price, unit_label, prep_type, is_available, is_active
        FROM products WHERE id = ?
      `);

      for (const reqItem of items) {
        const productId = Number(reqItem.productId);
        const qty = Number(reqItem.quantity);
        if (!Number.isInteger(productId) || !Number.isInteger(qty) || qty <= 0 || qty > 500) {
          throw new Error('Jumlah pesanan tidak valid.');
        }
        const prod = getProd.get(productId);
        if (!prod || prod.is_active !== 1) {
          throw new Error('Menu tidak ditemukan atau sudah dinonaktifkan.');
        }
        if (prod.is_available !== 1) {
          throw new Error(`Menu "${prod.name}" sedang habis.`);
        }
        if (prod.price === null || prod.price === undefined || Number(prod.price) <= 0) {
          throw new Error(`Harga menu "${prod.name}" belum ditentukan oleh kasir.`);
        }
        const unitPrice = Number(prod.price);
        const subtotal = unitPrice * qty;
        totalAmount += subtotal;
        validatedItems.push({
          productId: prod.id,
          productName: prod.name,
          unitPrice,
          unitLabel: prod.unit_label || 'porsi',
          quantity: qty,
          subtotal,
          prepType: prod.prep_type || 'Kasir'
        });
      }

      // Cari sesi meja aktif atau buat sesi baru
      let session = db
        .prepare("SELECT id, session_token, total_bill FROM table_sessions WHERE table_id = ? AND status = 'ACTIVE' ORDER BY id DESC LIMIT 1")
        .get(table.id);

      if (session && sessionToken && session.session_token !== sessionToken) {
        // Tetap gunakan sesi aktif meja ini, namun tidak membocorkan sesi meja lain
      }

      if (!session) {
        const newSessionToken = generateToken(20);
        const sRes = db
          .prepare("INSERT INTO table_sessions (table_id, session_token, status, total_bill) VALUES (?, ?, 'ACTIVE', 0)")
          .run(table.id, newSessionToken);
        session = { id: Number(sRes.lastInsertRowid), session_token: newSessionToken, total_bill: 0 };
      }

      // Generate nomor order unik reset per hari (contoh: ORD-20261221-001)
      const nowLocal = new Date();
      const ymd = `${nowLocal.getFullYear()}${String(nowLocal.getMonth() + 1).padStart(2, '0')}${String(nowLocal.getDate()).padStart(2, '0')}`;
      const todayCount = db
        .prepare("SELECT COUNT(*) AS cnt FROM orders WHERE date(created_at, 'localtime') = date('now', 'localtime')")
        .get().cnt;
      const orderNumber = `ORD-${ymd}-${String(todayCount + 1).padStart(3, '0')}`;

      const oRes = db
        .prepare(`
          INSERT INTO orders (order_number, session_id, table_id, idempotency_key, customer_name, notes, payment_method, payment_status, prep_status, total_amount)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'UNPAID', 'MENUNGGU', ?)
        `)
        .run(orderNumber, session.id, table.id, cleanIdempotency, cleanCustomerName, cleanNotes, paymentMethod, totalAmount);
      const orderId = Number(oRes.lastInsertRowid);

      const insertItem = db.prepare(`
        INSERT INTO order_items (order_id, product_id, product_name, unit_price, unit_label, quantity, subtotal, prep_type, prep_status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Belum disiapkan')
      `);
      for (const vi of validatedItems) {
        insertItem.run(orderId, vi.productId, vi.productName, vi.unitPrice, vi.unitLabel, vi.quantity, vi.subtotal, vi.prepType);
      }

      db.prepare('UPDATE table_sessions SET total_bill = total_bill + ? WHERE id = ?').run(totalAmount, session.id);

      logTransaction(db, 'CUSTOMER', `MEJA_${table.table_number}`, 'CREATE_ORDER', 'ORDER', orderNumber, {
        tableId: table.id,
        sessionId: session.id,
        totalAmount,
        paymentMethod
      });

      db.exec('COMMIT;');

      return res.status(201).json({
        duplicate: false,
        sessionToken: session.session_token,
        order: {
          id: orderId,
          order_number: orderNumber,
          table_display_name: table.display_name,
          total_amount: totalAmount,
          payment_method: paymentMethod,
          payment_status: 'UNPAID',
          prep_status: 'MENUNGGU',
          items: validatedItems
        }
      });
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {}
      return res.status(400).json({ error: err.message || 'Gagal membuat pesanan.' });
    }
  });

  // ==================== CASHIER AUTH API ====================
  app.post('/api/kasir/login', (req, res) => {
    const { username, password } = req.body || {};
    if (!username || !password) {
      return res.status(400).json({ error: 'Username dan password wajib diisi.' });
    }
    const user = db.prepare('SELECT id, username, password_hash, role, full_name FROM users WHERE username = ?').get(String(username).trim());
    if (!user || user.role !== 'CASHIER' || !verifyPassword(password, user.password_hash)) {
      return res.status(401).json({ error: 'Username atau password salah.' });
    }

    const { token, csrfToken } = createCashierSession(user);
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${12 * 3600}`
    );
    logTransaction(db, 'CASHIER', user.id, 'LOGIN', 'USER', user.id, { username: user.username });

    res.json({
      user: { id: user.id, username: user.username, fullName: user.full_name, role: 'CASHIER' },
      csrfToken
    });
  });

  app.post('/api/kasir/logout', requireCashier, (req, res) => {
    deleteCashierSession(req.sessionToken);
    res.setHeader('Set-Cookie', `${SESSION_COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`);
    res.json({ ok: true });
  });

  // Hapus satu pesanan (untuk membersihkan data uji coba)
  app.delete('/api/kasir/orders/:orderId', requireCashier, (req, res) => {
    const orderId = Number(req.params.orderId);
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order) return res.status(404).json({ error: 'Pesanan tidak ditemukan.' });

    try {
      db.exec('BEGIN IMMEDIATE;');
      db.prepare('DELETE FROM payments WHERE order_id = ?').run(orderId);
      db.prepare('DELETE FROM order_items WHERE order_id = ?').run(orderId);
      db.prepare('DELETE FROM orders WHERE id = ?').run(orderId);
      db.prepare('UPDATE table_sessions SET total_bill = MAX(0, total_bill - ?) WHERE id = ?').run(order.total_amount, order.session_id);
      logTransaction(db, 'CASHIER', req.cashier.userId, 'DELETE_ORDER', 'ORDER', order.order_number, {});
      db.exec('COMMIT;');
      res.json({ ok: true });
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch {}
      res.status(400).json({ error: err.message || 'Gagal menghapus pesanan.' });
    }
  });

  // Reset semua data pembelian/pesanan uji coba (menu, meja, dan akun kasir tetap aman)
  app.post('/api/kasir/orders/reset-all', requireCashier, (req, res) => {
    try {
      db.exec('BEGIN IMMEDIATE;');
      db.exec('DELETE FROM payments;');
      db.exec('DELETE FROM order_items;');
      db.exec('DELETE FROM orders;');
      db.exec('DELETE FROM table_sessions;');
      logTransaction(db, 'CASHIER', req.cashier.userId, 'RESET_ALL_ORDERS', 'SYSTEM', 'ALL', {});
      db.exec('COMMIT;');
      res.json({ ok: true });
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch {}
      res.status(400).json({ error: err.message || 'Gagal mereset data pembelian.' });
    }
  });

  app.get('/api/kasir/me', (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    const session = getCashierSession(cookies[SESSION_COOKIE_NAME]);
    if (!session) return res.status(401).json({ error: 'Belum login.' });
    res.json({
      user: { id: session.userId, username: session.username, fullName: session.fullName, role: 'CASHIER' },
      csrfToken: session.csrfToken
    });
  });

  // ==================== CASHIER DASHBOARD & OPERATIONS ====================
  app.get('/api/kasir/dashboard', requireCashier, (req, res) => {
    const todayPaid = db
      .prepare(`
        SELECT COALESCE(SUM(o.total_amount), 0) AS omzet, COUNT(*) AS tx_count,
               COALESCE(SUM(CASE WHEN o.payment_method = 'CASH' THEN o.total_amount ELSE 0 END), 0) AS cash_total,
               COALESCE(SUM(CASE WHEN o.payment_method = 'QRIS' THEN o.total_amount ELSE 0 END), 0) AS qris_total
        FROM orders o
        JOIN payments p ON p.order_id = o.id
        WHERE o.payment_status = 'PAID' AND date(p.paid_at, 'localtime') = date('now', 'localtime')
      `)
      .get();

    const orderCounts = db
      .prepare(`
        SELECT
          SUM(CASE WHEN prep_status = 'MENUNGGU' THEN 1 ELSE 0 END) AS baru,
          SUM(CASE WHEN prep_status = 'DIPROSES' THEN 1 ELSE 0 END) AS disiapkan,
          SUM(CASE WHEN prep_status = 'SIAP_DIAMBIL' THEN 1 ELSE 0 END) AS siap_diambil
        FROM orders
      `)
      .get();

    const totalTables = db.prepare('SELECT COUNT(*) AS cnt FROM tables WHERE is_active = 1').get().cnt;
    const activeTables = db
      .prepare("SELECT COUNT(DISTINCT table_id) AS cnt FROM table_sessions WHERE status = 'ACTIVE'")
      .get().cnt;

    res.json({
      omzetHariIni: todayPaid.omzet || 0,
      jumlahTransaksi: todayPaid.tx_count || 0,
      cashHariIni: todayPaid.cash_total || 0,
      qrisHariIni: todayPaid.qris_total || 0,
      pesananBaru: orderCounts.baru || 0,
      sedangDisiapkan: orderCounts.disiapkan || 0,
      siapDiambil: orderCounts.siap_diambil || 0,
      mejaAktif: activeTables,
      mejaKosong: Math.max(0, totalTables - activeTables)
    });
  });

  app.get('/api/kasir/orders', requireCashier, (req, res) => {
    const filter = req.query.filter || 'all';
    let where = '1=1';
    if (filter === 'baru') where = "o.prep_status = 'MENUNGGU'";
    else if (filter === 'unpaid') where = "o.payment_status = 'UNPAID'";
    else if (filter === 'paid') where = "o.payment_status = 'PAID'";
    else if (filter === 'diproses') where = "o.prep_status = 'DIPROSES'";
    else if (filter === 'siap') where = "o.prep_status = 'SIAP_DIAMBIL'";
    else if (filter === 'selesai') where = "o.prep_status = 'SELESAI'";

    const orders = db
      .prepare(`
        SELECT o.*, t.table_number, t.display_name AS table_display_name,
               p.paid_at, p.cash_received, p.change_amount, u.username AS cashier_username
        FROM orders o
        JOIN tables t ON t.id = o.table_id
        LEFT JOIN payments p ON p.order_id = o.id
        LEFT JOIN users u ON u.id = p.cashier_id
        WHERE ${where}
        ORDER BY o.id DESC
        LIMIT 200
      `)
      .all();

    const getItems = db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id ASC');
    res.json({
      orders: orders.map((o) => ({ ...o, items: getItems.all(o.id) }))
    });
  });

  // Pembayaran CASH atau QRIS
  app.post('/api/kasir/orders/:orderId/pay', requireCashier, (req, res) => {
    const orderId = Number(req.params.orderId);
    const { method, cashReceived } = req.body || {};

    if (!['CASH', 'QRIS'].includes(method)) {
      return res.status(400).json({ error: 'Metode pembayaran harus CASH atau QRIS.' });
    }

    try {
      db.exec('BEGIN IMMEDIATE;');
      const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
      if (!order) {
        throw new Error('Pesanan tidak ditemukan.');
      }
      if (order.payment_status === 'PAID') {
        throw new Error('Pesanan ini sudah dibayar (tidak bisa dikonfirmasi dua kali).');
      }

      let received = null;
      let changeAmount = 0;

      if (method === 'CASH') {
        received = Number(cashReceived);
        if (!Number.isFinite(received) || received < order.total_amount) {
          throw new Error('Nominal uang diterima kurang dari total pembayaran.');
        }
        changeAmount = received - order.total_amount;
      }

      db.prepare(`
        INSERT INTO payments (order_id, session_id, method, amount_due, cash_received, change_amount, status, cashier_id)
        VALUES (?, ?, ?, ?, ?, ?, 'PAID', ?)
      `).run(order.id, order.session_id, method, order.total_amount, received, changeAmount, req.cashier.userId);

      db.prepare("UPDATE orders SET payment_status = 'PAID', payment_method = ? WHERE id = ?").run(method, order.id);

      logTransaction(db, 'CASHIER', req.cashier.userId, 'CONFIRM_PAYMENT', 'ORDER', order.order_number, {
        method,
        amountDue: order.total_amount,
        cashReceived: received,
        changeAmount
      });

      db.exec('COMMIT;');
      res.json({ ok: true, changeAmount, paymentStatus: 'PAID' });
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {}
      res.status(400).json({ error: err.message });
    }
  });

  // Pengaturan persiapan makanan per item
  app.patch('/api/kasir/order-items/:itemId/prep', requireCashier, (req, res) => {
    const itemId = Number(req.params.itemId);
    const { prepStatus } = req.body || {};

    if (!VALID_ITEM_PREP.includes(prepStatus)) {
      return res.status(400).json({ error: 'Status persiapan item tidak valid.' });
    }

    const item = db.prepare('SELECT * FROM order_items WHERE id = ?').get(itemId);
    if (!item) return res.status(404).json({ error: 'Item pesanan tidak ditemukan.' });

    db.prepare('UPDATE order_items SET prep_status = ? WHERE id = ?').run(prepStatus, itemId);

    const siblings = db.prepare('SELECT prep_status FROM order_items WHERE order_id = ?').all(item.order_id);
    const allReady = siblings.every((s) => s.prep_status === 'Siap disajikan');
    const anyStarted = siblings.some((s) => s.prep_status !== 'Belum disiapkan');

    const newOrderPrep = allReady ? 'SIAP_DIAMBIL' : anyStarted ? 'DIPROSES' : 'MENUNGGU';
    db.prepare("UPDATE orders SET prep_status = ? WHERE id = ? AND prep_status != 'SELESAI'").run(newOrderPrep, item.order_id);

    logTransaction(db, 'CASHIER', req.cashier.userId, 'UPDATE_ITEM_PREP', 'ORDER_ITEM', itemId, {
      prepStatus,
      orderPrepStatus: newOrderPrep
    });

    res.json({ ok: true, orderPrepStatus: newOrderPrep });
  });

  // Tandai semua item pada 1 order menjadi Siap disajikan
  app.post('/api/kasir/orders/:orderId/prep-all-ready', requireCashier, (req, res) => {
    const orderId = Number(req.params.orderId);
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order) return res.status(404).json({ error: 'Pesanan tidak ditemukan.' });

    db.prepare("UPDATE order_items SET prep_status = 'Siap disajikan' WHERE order_id = ?").run(orderId);
    db.prepare("UPDATE orders SET prep_status = 'SIAP_DIAMBIL' WHERE id = ? AND prep_status != 'SELESAI'").run(orderId);

    logTransaction(db, 'CASHIER', req.cashier.userId, 'PREP_ALL_READY', 'ORDER', order.order_number, {});
    res.json({ ok: true });
  });

  // Hapus satu pesanan (untuk membersihkan data uji coba)
  app.delete('/api/kasir/orders/:orderId', requireCashier, (req, res) => {
    const orderId = Number(req.params.orderId);
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order) return res.status(404).json({ error: 'Pesanan tidak ditemukan.' });

    try {
      db.exec('BEGIN IMMEDIATE;');
      db.prepare('DELETE FROM payments WHERE order_id = ?').run(orderId);
      db.prepare('DELETE FROM order_items WHERE order_id = ?').run(orderId);
      db.prepare('DELETE FROM orders WHERE id = ?').run(orderId);
      db.prepare('UPDATE table_sessions SET total_bill = MAX(0, total_bill - ?) WHERE id = ?').run(order.total_amount, order.session_id);
      logTransaction(db, 'CASHIER', req.cashier.userId, 'DELETE_ORDER', 'ORDER', order.order_number, {});
      db.exec('COMMIT;');
      res.json({ ok: true });
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch {}
      res.status(400).json({ error: err.message || 'Gagal menghapus pesanan.' });
    }
  });

  // Reset semua data pembelian/pesanan uji coba (menu, meja, dan akun kasir tetap aman)
  app.post('/api/kasir/orders/reset-all', requireCashier, (req, res) => {
    try {
      db.exec('BEGIN IMMEDIATE;');
      db.exec('DELETE FROM payments;');
      db.exec('DELETE FROM order_items;');
      db.exec('DELETE FROM orders;');
      db.exec('DELETE FROM table_sessions;');
      logTransaction(db, 'CASHIER', req.cashier.userId, 'RESET_ALL_ORDERS', 'SYSTEM', 'ALL', {});
      db.exec('COMMIT;');
      res.json({ ok: true });
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch {}
      res.status(400).json({ error: err.message || 'Gagal mereset data pembelian.' });
    }
  });

  // Pelanggan sudah mengambil pesanan -> SELESAI (sesi meja tetap aktif sampai ditutup kasir saat pelanggan pulang)
  app.post('/api/kasir/orders/:orderId/complete', requireCashier, (req, res) => {
    const orderId = Number(req.params.orderId);
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order) return res.status(404).json({ error: 'Pesanan tidak ditemukan.' });
    if (order.payment_status !== 'PAID') {
      return res.status(400).json({ error: 'Pesanan belum dibayar. Konfirmasi pembayaran terlebih dahulu.' });
    }

    db.prepare("UPDATE orders SET prep_status = 'SELESAI' WHERE id = ?").run(orderId);
    logTransaction(db, 'CASHIER', req.cashier.userId, 'COMPLETE_ORDER', 'ORDER', order.order_number, {});

    res.json({ ok: true });
  });

  // Hapus satu pesanan (untuk membersihkan data uji coba)
  app.delete('/api/kasir/orders/:orderId', requireCashier, (req, res) => {
    const orderId = Number(req.params.orderId);
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order) return res.status(404).json({ error: 'Pesanan tidak ditemukan.' });

    try {
      db.exec('BEGIN IMMEDIATE;');
      db.prepare('DELETE FROM payments WHERE order_id = ?').run(orderId);
      db.prepare('DELETE FROM order_items WHERE order_id = ?').run(orderId);
      db.prepare('DELETE FROM orders WHERE id = ?').run(orderId);
      db.prepare('UPDATE table_sessions SET total_bill = MAX(0, total_bill - ?) WHERE id = ?').run(order.total_amount, order.session_id);
      logTransaction(db, 'CASHIER', req.cashier.userId, 'DELETE_ORDER', 'ORDER', order.order_number, {});
      db.exec('COMMIT;');
      res.json({ ok: true });
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch {}
      res.status(400).json({ error: err.message || 'Gagal menghapus pesanan.' });
    }
  });

  // Reset semua data pembelian/pesanan uji coba (menu, meja, dan akun kasir tetap aman)
  app.post('/api/kasir/orders/reset-all', requireCashier, (req, res) => {
    try {
      db.exec('BEGIN IMMEDIATE;');
      db.exec('DELETE FROM payments;');
      db.exec('DELETE FROM order_items;');
      db.exec('DELETE FROM orders;');
      db.exec('DELETE FROM table_sessions;');
      logTransaction(db, 'CASHIER', req.cashier.userId, 'RESET_ALL_ORDERS', 'SYSTEM', 'ALL', {});
      db.exec('COMMIT;');
      res.json({ ok: true });
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch {}
      res.status(400).json({ error: err.message || 'Gagal mereset data pembelian.' });
    }
  });

  // ==================== MEJA & QR CODE ====================
  app.get('/api/kasir/tables', requireCashier, (req, res) => {
    const tables = db.prepare('SELECT * FROM tables ORDER BY table_number ASC').all();
    const getSession = db.prepare("SELECT * FROM table_sessions WHERE table_id = ? AND status = 'ACTIVE' ORDER BY id DESC LIMIT 1");
    const getOrders = db.prepare('SELECT * FROM orders WHERE session_id = ? ORDER BY id ASC');
    const getItems = db.prepare('SELECT * FROM order_items WHERE order_id = ?');

    const result = tables.map((t) => {
      const session = getSession.get(t.id);
      let status = 'Kosong';
      let orders = [];
      if (session) {
        orders = getOrders.all(session.id).map((o) => ({ ...o, items: getItems.all(o.id) }));
        const hasUnpaid = orders.some((o) => o.payment_status === 'UNPAID');
        const hasReady = orders.some((o) => o.prep_status === 'SIAP_DIAMBIL');
        const hasPrep = orders.some((o) => o.prep_status === 'MENUNGGU' || o.prep_status === 'DIPROSES');

        if (hasReady) status = 'Siap diambil';
        else if (hasUnpaid) status = 'Menunggu pembayaran';
        else if (hasPrep) status = 'Menunggu persiapan';
        else status = 'Aktif';
      }
      return {
        ...t,
        status,
        session: session ? { ...session, orders } : null
      };
    });

    res.json({ tables: result });
  });

  app.post('/api/kasir/tables', requireCashier, (req, res) => {
    const tableNumber = Number(req.body?.tableNumber);
    if (!Number.isInteger(tableNumber) || tableNumber <= 0) {
      return res.status(400).json({ error: 'Nomor meja harus berupa angka bulat positif.' });
    }
    const exists = db.prepare('SELECT id FROM tables WHERE table_number = ?').get(tableNumber);
    if (exists) return res.status(400).json({ error: 'Nomor meja sudah ada.' });

    const padded = String(tableNumber).padStart(2, '0');
    const qrToken = `wt-${padded}-${generateToken(8)}`;
    const info = db
      .prepare('INSERT INTO tables (table_number, display_name, qr_token, is_active) VALUES (?, ?, ?, 1)')
      .run(tableNumber, `MEJA ${padded}`, qrToken);

    res.status(201).json({ id: Number(info.lastInsertRowid), table_number: tableNumber, display_name: `MEJA ${padded}`, qr_token: qrToken });
  });

  app.patch('/api/kasir/tables/:id', requireCashier, (req, res) => {
    const id = Number(req.params.id);
    const { isActive } = req.body || {};
    const table = db.prepare('SELECT * FROM tables WHERE id = ?').get(id);
    if (!table) return res.status(404).json({ error: 'Meja tidak ditemukan.' });

    db.prepare('UPDATE tables SET is_active = ? WHERE id = ?').run(isActive ? 1 : 0, id);
    res.json({ ok: true });
  });

  // Hapus satu pesanan (untuk membersihkan data uji coba)
  app.delete('/api/kasir/orders/:orderId', requireCashier, (req, res) => {
    const orderId = Number(req.params.orderId);
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order) return res.status(404).json({ error: 'Pesanan tidak ditemukan.' });

    try {
      db.exec('BEGIN IMMEDIATE;');
      db.prepare('DELETE FROM payments WHERE order_id = ?').run(orderId);
      db.prepare('DELETE FROM order_items WHERE order_id = ?').run(orderId);
      db.prepare('DELETE FROM orders WHERE id = ?').run(orderId);
      db.prepare('UPDATE table_sessions SET total_bill = MAX(0, total_bill - ?) WHERE id = ?').run(order.total_amount, order.session_id);
      logTransaction(db, 'CASHIER', req.cashier.userId, 'DELETE_ORDER', 'ORDER', order.order_number, {});
      db.exec('COMMIT;');
      res.json({ ok: true });
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch {}
      res.status(400).json({ error: err.message || 'Gagal menghapus pesanan.' });
    }
  });

  // Reset semua data pembelian/pesanan uji coba (menu, meja, dan akun kasir tetap aman)
  app.post('/api/kasir/orders/reset-all', requireCashier, (req, res) => {
    try {
      db.exec('BEGIN IMMEDIATE;');
      db.exec('DELETE FROM payments;');
      db.exec('DELETE FROM order_items;');
      db.exec('DELETE FROM orders;');
      db.exec('DELETE FROM table_sessions;');
      logTransaction(db, 'CASHIER', req.cashier.userId, 'RESET_ALL_ORDERS', 'SYSTEM', 'ALL', {});
      db.exec('COMMIT;');
      res.json({ ok: true });
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch {}
      res.status(400).json({ error: err.message || 'Gagal mereset data pembelian.' });
    }
  });

  app.get('/api/kasir/tables/:id/qr', requireCashier, async (req, res) => {
    const id = Number(req.params.id);
    const table = db.prepare('SELECT * FROM tables WHERE id = ?').get(id);
    if (!table) return res.status(404).json({ error: 'Meja tidak ditemukan.' });

    const baseUrl = `${req.protocol}://${req.get('host')}`;
    const targetUrl = `${baseUrl}/m/${table.qr_token}`;
    const dataUrl = await QRCode.toDataURL(targetUrl, { width: 300, margin: 2, color: { dark: '#4A2C1D', light: '#FFFFFF' } });
    res.json({ table, targetUrl, dataUrl });
  });

  app.post('/api/kasir/sessions/:sessionId/close', requireCashier, (req, res) => {
    const sessionId = Number(req.params.sessionId);
    const session = db.prepare('SELECT * FROM table_sessions WHERE id = ?').get(sessionId);
    if (!session) return res.status(404).json({ error: 'Sesi meja tidak ditemukan.' });
    if (session.status === 'CLOSED') return res.json({ ok: true, alreadyClosed: true });

    const unpaid = db.prepare("SELECT COUNT(*) AS cnt FROM orders WHERE session_id = ? AND payment_status != 'PAID'").get(sessionId).cnt;
    if (unpaid > 0) {
      return res.status(400).json({ error: 'Masih ada pesanan yang belum dibayar pada sesi ini.' });
    }
    const notDone = db.prepare("SELECT COUNT(*) AS cnt FROM orders WHERE session_id = ? AND prep_status != 'SELESAI'").get(sessionId).cnt;
    if (notDone > 0) {
      return res.status(400).json({ error: 'Masih ada pesanan yang belum selesai diambil pada sesi ini.' });
    }

    db.prepare("UPDATE table_sessions SET status = 'CLOSED', closed_at = datetime('now') WHERE id = ?").run(sessionId);
    logTransaction(db, 'CASHIER', req.cashier.userId, 'CLOSE_SESSION', 'TABLE_SESSION', sessionId, { tableId: session.table_id });
    res.json({ ok: true });
  });

  // Hapus satu pesanan (untuk membersihkan data uji coba)
  app.delete('/api/kasir/orders/:orderId', requireCashier, (req, res) => {
    const orderId = Number(req.params.orderId);
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order) return res.status(404).json({ error: 'Pesanan tidak ditemukan.' });

    try {
      db.exec('BEGIN IMMEDIATE;');
      db.prepare('DELETE FROM payments WHERE order_id = ?').run(orderId);
      db.prepare('DELETE FROM order_items WHERE order_id = ?').run(orderId);
      db.prepare('DELETE FROM orders WHERE id = ?').run(orderId);
      db.prepare('UPDATE table_sessions SET total_bill = MAX(0, total_bill - ?) WHERE id = ?').run(order.total_amount, order.session_id);
      logTransaction(db, 'CASHIER', req.cashier.userId, 'DELETE_ORDER', 'ORDER', order.order_number, {});
      db.exec('COMMIT;');
      res.json({ ok: true });
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch {}
      res.status(400).json({ error: err.message || 'Gagal menghapus pesanan.' });
    }
  });

  // Reset semua data pembelian/pesanan uji coba (menu, meja, dan akun kasir tetap aman)
  app.post('/api/kasir/orders/reset-all', requireCashier, (req, res) => {
    try {
      db.exec('BEGIN IMMEDIATE;');
      db.exec('DELETE FROM payments;');
      db.exec('DELETE FROM order_items;');
      db.exec('DELETE FROM orders;');
      db.exec('DELETE FROM table_sessions;');
      logTransaction(db, 'CASHIER', req.cashier.userId, 'RESET_ALL_ORDERS', 'SYSTEM', 'ALL', {});
      db.exec('COMMIT;');
      res.json({ ok: true });
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch {}
      res.status(400).json({ error: err.message || 'Gagal mereset data pembelian.' });
    }
  });

  // ==================== MANAJEMEN MENU & KATEGORI ====================
  app.get('/api/kasir/categories', requireCashier, (req, res) => {
    const categories = db.prepare('SELECT * FROM categories ORDER BY sort_order ASC, id ASC').all();
    res.json({ categories });
  });

  app.post('/api/kasir/categories', requireCashier, (req, res) => {
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ error: 'Nama kategori wajib diisi.' });
    const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), 0) + 1 AS next_order FROM categories').get().next_order;
    const info = db.prepare('INSERT INTO categories (name, sort_order, is_active) VALUES (?, ?, 1)').run(name, maxOrder);
    res.status(201).json({ id: Number(info.lastInsertRowid), name });
  });

  app.get('/api/kasir/menu', requireCashier, (req, res) => {
    const products = db
      .prepare(`
        SELECT p.*, c.name AS category_name
        FROM products p
        JOIN categories c ON c.id = p.category_id
        ORDER BY c.sort_order ASC, p.id ASC
      `)
      .all();
    res.json({ products });
  });

  app.post('/api/kasir/menu', requireCashier, (req, res) => {
    const { categoryId, name, price, unitLabel, prepType, imageUrl } = req.body || {};
    if (!name || !categoryId) return res.status(400).json({ error: 'Nama menu dan kategori wajib diisi.' });
    const parsedPrice = price === null || price === '' || price === undefined ? null : Number(price);
    if (parsedPrice !== null && (!Number.isFinite(parsedPrice) || parsedPrice < 0)) {
      return res.status(400).json({ error: 'Harga tidak valid.' });
    }

    const info = db
      .prepare(`
        INSERT INTO products (category_id, name, price, unit_label, prep_type, image_url, is_available, is_active)
        VALUES (?, ?, ?, ?, ?, ?, 1, 1)
      `)
      .run(
        Number(categoryId),
        String(name).trim(),
        parsedPrice,
        String(unitLabel || 'porsi').trim(),
        String(prepType || 'Kasir').trim(),
        imageUrl || null
      );

    res.status(201).json({ id: Number(info.lastInsertRowid) });
  });

  app.patch('/api/kasir/menu/:id', requireCashier, (req, res) => {
    const id = Number(req.params.id);
    const prod = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
    if (!prod) return res.status(404).json({ error: 'Menu tidak ditemukan.' });

    const { categoryId, name, price, unitLabel, prepType, imageUrl, isAvailable, isActive } = req.body || {};
    const nextPrice =
      price === undefined ? prod.price : price === null || price === '' ? null : Number(price);

    if (nextPrice !== null && (!Number.isFinite(nextPrice) || nextPrice < 0)) {
      return res.status(400).json({ error: 'Harga tidak valid.' });
    }

    db.prepare(`
      UPDATE products
      SET category_id = ?, name = ?, price = ?, unit_label = ?, prep_type = ?,
          image_url = ?, is_available = ?, is_active = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(
      categoryId !== undefined ? Number(categoryId) : prod.category_id,
      name !== undefined ? String(name).trim() : prod.name,
      nextPrice,
      unitLabel !== undefined ? String(unitLabel).trim() : prod.unit_label,
      prepType !== undefined ? String(prepType).trim() : prod.prep_type,
      imageUrl !== undefined ? imageUrl : prod.image_url,
      isAvailable !== undefined ? (isAvailable ? 1 : 0) : prod.is_available,
      isActive !== undefined ? (isActive ? 1 : 0) : prod.is_active,
      id
    );

    res.json({ ok: true });
  });

  // Hapus satu pesanan (untuk membersihkan data uji coba)
  app.delete('/api/kasir/orders/:orderId', requireCashier, (req, res) => {
    const orderId = Number(req.params.orderId);
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order) return res.status(404).json({ error: 'Pesanan tidak ditemukan.' });

    try {
      db.exec('BEGIN IMMEDIATE;');
      db.prepare('DELETE FROM payments WHERE order_id = ?').run(orderId);
      db.prepare('DELETE FROM order_items WHERE order_id = ?').run(orderId);
      db.prepare('DELETE FROM orders WHERE id = ?').run(orderId);
      db.prepare('UPDATE table_sessions SET total_bill = MAX(0, total_bill - ?) WHERE id = ?').run(order.total_amount, order.session_id);
      logTransaction(db, 'CASHIER', req.cashier.userId, 'DELETE_ORDER', 'ORDER', order.order_number, {});
      db.exec('COMMIT;');
      res.json({ ok: true });
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch {}
      res.status(400).json({ error: err.message || 'Gagal menghapus pesanan.' });
    }
  });

  // Reset semua data pembelian/pesanan uji coba (menu, meja, dan akun kasir tetap aman)
  app.post('/api/kasir/orders/reset-all', requireCashier, (req, res) => {
    try {
      db.exec('BEGIN IMMEDIATE;');
      db.exec('DELETE FROM payments;');
      db.exec('DELETE FROM order_items;');
      db.exec('DELETE FROM orders;');
      db.exec('DELETE FROM table_sessions;');
      logTransaction(db, 'CASHIER', req.cashier.userId, 'RESET_ALL_ORDERS', 'SYSTEM', 'ALL', {});
      db.exec('COMMIT;');
      res.json({ ok: true });
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch {}
      res.status(400).json({ error: err.message || 'Gagal mereset data pembelian.' });
    }
  });

  // ==================== RIWAYAT & LAPORAN ====================
  app.get('/api/kasir/reports', requireCashier, (req, res) => {
    const period = req.query.period || 'daily';
    let dateFilter = "date(p.paid_at, 'localtime') = date('now', 'localtime')";
    if (period === 'weekly') dateFilter = "datetime(p.paid_at, 'localtime') >= datetime('now', 'localtime', '-7 days')";
    else if (period === 'monthly') dateFilter = "strftime('%Y-%m', p.paid_at, 'localtime') = strftime('%Y-%m', 'now', 'localtime')";

    const summary = db
      .prepare(`
        SELECT COALESCE(SUM(o.total_amount), 0) AS total_omzet,
               COUNT(*) AS total_transaksi,
               COALESCE(SUM(CASE WHEN o.payment_method = 'CASH' THEN o.total_amount ELSE 0 END), 0) AS total_cash,
               COALESCE(SUM(CASE WHEN o.payment_method = 'QRIS' THEN o.total_amount ELSE 0 END), 0) AS total_qris
        FROM orders o
        JOIN payments p ON p.order_id = o.id
        WHERE o.payment_status = 'PAID' AND ${dateFilter}
      `)
      .get();

    const byMenu = db
      .prepare(`
        SELECT oi.product_name, oi.unit_label, SUM(oi.quantity) AS total_qty, SUM(oi.subtotal) AS total_sales
        FROM order_items oi
        JOIN orders o ON o.id = oi.order_id
        JOIN payments p ON p.order_id = o.id
        WHERE o.payment_status = 'PAID' AND ${dateFilter}
        GROUP BY oi.product_name, oi.unit_label
        ORDER BY total_sales DESC
      `)
      .all();

    const history = db
      .prepare(`
        SELECT o.id, o.order_number, t.display_name AS table_display_name, o.total_amount,
               o.payment_method, o.payment_status, o.prep_status, o.created_at,
               p.paid_at, p.cash_received, p.change_amount, u.username AS cashier_username
        FROM orders o
        JOIN tables t ON t.id = o.table_id
        JOIN payments p ON p.order_id = o.id
        JOIN users u ON u.id = p.cashier_id
        WHERE o.payment_status = 'PAID' AND ${dateFilter}
        ORDER BY p.paid_at DESC
      `)
      .all();

    res.json({ period, summary, byMenu, history });
  });

  app.get('/api/kasir/reports/csv', requireCashier, (req, res) => {
    const rows = db
      .prepare(`
        SELECT o.order_number, t.display_name, o.total_amount, o.payment_method,
               p.cash_received, p.change_amount, p.paid_at, u.username AS cashier
        FROM orders o
        JOIN tables t ON t.id = o.table_id
        JOIN payments p ON p.order_id = o.id
        JOIN users u ON u.id = p.cashier_id
        WHERE o.payment_status = 'PAID'
        ORDER BY p.paid_at DESC
      `)
      .all();

    const esc = (v) =>
      String(v ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');

    const htmlRows = rows
      .map(
        (r) => `
      <tr>
        <td>${esc(r.order_number)}</td>
        <td>${esc(r.display_name)}</td>
        <td>${Number(r.total_amount || 0)}</td>
        <td>${esc(r.payment_method)}</td>
        <td>${r.cash_received !== null && r.cash_received !== undefined ? Number(r.cash_received) : '-'}</td>
        <td>${Number(r.change_amount || 0)}</td>
        <td>${esc(r.paid_at)}</td>
        <td>${esc(r.cashier)}</td>
      </tr>`
      )
      .join('');

    const html = `
      <html xmlns:x="urn:schemas-microsoft-com:office:excel">
      <head><meta charset="UTF-8"></head>
      <body>
        <table border="1" cellspacing="0" cellpadding="6" style="border-collapse:collapse; font-family:Arial,sans-serif;">
          <thead>
            <tr style="background:#4A2C1D; color:#FFFFFF; font-weight:bold;">
              <th>No Order</th>
              <th>Meja</th>
              <th>Total (Rp)</th>
              <th>Metode</th>
              <th>Uang Diterima (Rp)</th>
              <th>Kembalian (Rp)</th>
              <th>Waktu Bayar</th>
              <th>Kasir</th>
            </tr>
          </thead>
          <tbody>${htmlRows}</tbody>
        </table>
      </body>
      </html>`;

    res.setHeader('Content-Type', 'application/vnd.ms-excel; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="laporan-wedangan-talokan.xls"');
    res.send('\uFEFF' + html);
  });

  // ==================== PENGATURAN WEBSITE & AKUN KASIR ====================
  app.get('/api/kasir/settings', requireCashier, (req, res) => {
    const rows = db.prepare('SELECT key, value FROM business_settings').all();
    const settings = {};
    for (const r of rows) settings[r.key] = r.value;
    const cashiers = db.prepare('SELECT id, username, full_name, created_at FROM users ORDER BY id ASC').all();
    res.json({ settings, cashiers });
  });

  app.put('/api/kasir/settings', requireCashier, (req, res) => {
    const { businessName, qrisImage } = req.body || {};
    const upsert = db.prepare(`
      INSERT INTO business_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
    `);
    if (businessName !== undefined) upsert.run('business_name', String(businessName).trim() || "Wedangan Talok'an");
    if (qrisImage !== undefined) upsert.run('qris_image', String(qrisImage));
    res.json({ ok: true });
  });

  // Hapus satu pesanan (untuk membersihkan data uji coba)
  app.delete('/api/kasir/orders/:orderId', requireCashier, (req, res) => {
    const orderId = Number(req.params.orderId);
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order) return res.status(404).json({ error: 'Pesanan tidak ditemukan.' });

    try {
      db.exec('BEGIN IMMEDIATE;');
      db.prepare('DELETE FROM payments WHERE order_id = ?').run(orderId);
      db.prepare('DELETE FROM order_items WHERE order_id = ?').run(orderId);
      db.prepare('DELETE FROM orders WHERE id = ?').run(orderId);
      db.prepare('UPDATE table_sessions SET total_bill = MAX(0, total_bill - ?) WHERE id = ?').run(order.total_amount, order.session_id);
      logTransaction(db, 'CASHIER', req.cashier.userId, 'DELETE_ORDER', 'ORDER', order.order_number, {});
      db.exec('COMMIT;');
      res.json({ ok: true });
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch {}
      res.status(400).json({ error: err.message || 'Gagal menghapus pesanan.' });
    }
  });

  // Reset semua data pembelian/pesanan uji coba (menu, meja, dan akun kasir tetap aman)
  app.post('/api/kasir/orders/reset-all', requireCashier, (req, res) => {
    try {
      db.exec('BEGIN IMMEDIATE;');
      db.exec('DELETE FROM payments;');
      db.exec('DELETE FROM order_items;');
      db.exec('DELETE FROM orders;');
      db.exec('DELETE FROM table_sessions;');
      logTransaction(db, 'CASHIER', req.cashier.userId, 'RESET_ALL_ORDERS', 'SYSTEM', 'ALL', {});
      db.exec('COMMIT;');
      res.json({ ok: true });
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch {}
      res.status(400).json({ error: err.message || 'Gagal mereset data pembelian.' });
    }
  });

  app.post('/api/kasir/users', requireCashier, (req, res) => {
    const { username, password, fullName } = req.body || {};
    if (!username || !password || String(password).length < 6) {
      return res.status(400).json({ error: 'Username wajib diisi dan password minimal 6 karakter.' });
    }
    const cleanUser = String(username).trim();
    const exists = db.prepare('SELECT id FROM users WHERE username = ?').get(cleanUser);
    if (exists) return res.status(400).json({ error: 'Username kasir sudah digunakan.' });

    db.prepare("INSERT INTO users (username, password_hash, role, full_name) VALUES (?, ?, 'CASHIER', ?)").run(
      cleanUser,
      hashPassword(password),
      String(fullName || cleanUser).trim()
    );
    res.status(201).json({ ok: true });
  });

  app.delete('/api/kasir/users/:id', requireCashier, (req, res) => {
    const id = Number(req.params.id);
    const targetUser = db.prepare('SELECT id, username FROM users WHERE id = ?').get(id);
    if (!targetUser) {
      return res.status(404).json({ error: 'Akun kasir tidak ditemukan.' });
    }
    if (targetUser.username === 'kasir' || targetUser.id === 1) {
      return res.status(400).json({ error: 'Akun Kasir Utama bersifat permanen dan tidak bisa dihapus.' });
    }
    if (id === req.cashier.userId) {
      return res.status(400).json({ error: 'Tidak bisa menghapus akun yang sedang dipakai login.' });
    }
    const totalUsers = db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;
    if (totalUsers <= 1) {
      return res.status(400).json({ error: 'Minimal harus ada 1 akun kasir.' });
    }
    const hasPayments = db.prepare('SELECT COUNT(*) AS cnt FROM payments WHERE cashier_id = ?').get(id).cnt;
    if (hasPayments > 0) {
      return res.status(400).json({ error: 'Akun ini sudah memiliki riwayat transaksi dan tidak bisa dihapus.' });
    }
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
    res.json({ ok: true });
  });

  // Hapus satu pesanan (untuk membersihkan data uji coba)
  app.delete('/api/kasir/orders/:orderId', requireCashier, (req, res) => {
    const orderId = Number(req.params.orderId);
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order) return res.status(404).json({ error: 'Pesanan tidak ditemukan.' });

    try {
      db.exec('BEGIN IMMEDIATE;');
      db.prepare('DELETE FROM payments WHERE order_id = ?').run(orderId);
      db.prepare('DELETE FROM order_items WHERE order_id = ?').run(orderId);
      db.prepare('DELETE FROM orders WHERE id = ?').run(orderId);
      db.prepare('UPDATE table_sessions SET total_bill = MAX(0, total_bill - ?) WHERE id = ?').run(order.total_amount, order.session_id);
      logTransaction(db, 'CASHIER', req.cashier.userId, 'DELETE_ORDER', 'ORDER', order.order_number, {});
      db.exec('COMMIT;');
      res.json({ ok: true });
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch {}
      res.status(400).json({ error: err.message || 'Gagal menghapus pesanan.' });
    }
  });

  // Reset semua data pembelian/pesanan uji coba (menu, meja, dan akun kasir tetap aman)
  app.post('/api/kasir/orders/reset-all', requireCashier, (req, res) => {
    try {
      db.exec('BEGIN IMMEDIATE;');
      db.exec('DELETE FROM payments;');
      db.exec('DELETE FROM order_items;');
      db.exec('DELETE FROM orders;');
      db.exec('DELETE FROM table_sessions;');
      logTransaction(db, 'CASHIER', req.cashier.userId, 'RESET_ALL_ORDERS', 'SYSTEM', 'ALL', {});
      db.exec('COMMIT;');
      res.json({ ok: true });
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch {}
      res.status(400).json({ error: err.message || 'Gagal mereset data pembelian.' });
    }
  });

  return app;
}

module.exports = { createApp };
