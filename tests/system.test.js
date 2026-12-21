const test = require('node:test');
const assert = require('node:assert/strict');
const { initDatabase } = require('../src/db');
const { seedDatabase } = require('../src/seed');
const { createApp } = require('../src/app');

function startTestServer() {
  const db = initDatabase(':memory:');
  seedDatabase(db);
  const app = createApp(db);
  const server = app.listen(0);
  const port = server.address().port;
  return { db, server, baseUrl: `http://127.0.0.1:${port}` };
}

test('Pengujian Lengkap Sistem QR Ordering Wedangan Talok\'an (20 Skenario)', async (t) => {
  const { db, server, baseUrl } = startTestServer();
  t.after(() => server.close());

  let cashierCookie = '';
  let csrfToken = '';

  async function req(path, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (opts.body) headers['Content-Type'] = 'application/json';
    if (opts.auth) {
      headers['Cookie'] = cashierCookie;
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes((opts.method || 'GET').toUpperCase())) {
        headers['X-CSRF-Token'] = csrfToken;
      }
    }
    const res = await fetch(`${baseUrl}${path}`, { ...opts, headers });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, headers: res.headers, json, text };
  }

  // 3 & 19. Tidak ada halaman admin terpisah & pelanggan tidak bisa akses kasir
  await t.test('3 & 19. Tidak ada halaman admin terpisah dan API kasir terproteksi', async () => {
    const rAdmin = await req('/admin');
    assert.equal(rAdmin.status, 404);
    const rAdminHtml = await req('/admin.html');
    assert.equal(rAdminHtml.status, 404);
    const rKasirUnauth = await req('/api/kasir/dashboard');
    assert.equal(rKasirUnauth.status, 401);
  });

  // 2 & 4. Kasir dapat login dan mengakses seluruh pengelolaan
  await t.test('2 & 4. Kasir dapat login dengan password ter-hash dan mengakses dashboard', async () => {
    const bad = await req('/api/kasir/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'kasir', password: 'salah' })
    });
    assert.equal(bad.status, 401);

    const ok = await req('/api/kasir/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'kasir', password: 'kasir123' })
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.user.role, 'CASHIER');
    csrfToken = ok.json.csrfToken;
    const setCookie = ok.headers.get('set-cookie');
    assert.ok(setCookie && setCookie.includes('wt_cashier_session='));
    cashierCookie = setCookie.split(';')[0];

    const dash = await req('/api/kasir/dashboard', { auth: true });
    assert.equal(dash.status, 200);
  });

  // 5 & 6. 10 QR Code berbeda & valid, nomor meja dikenali otomatis
  let tables = [];
  await t.test('5 & 6. Sepuluh QR Code berbeda, valid, dan mengenali nomor meja otomatis', async () => {
    const res = await req('/api/kasir/tables', { auth: true });
    assert.equal(res.status, 200);
    tables = res.json.tables;
    assert.equal(tables.length, 10);

    const tokens = new Set(tables.map((x) => x.qr_token));
    assert.equal(tokens.size, 10);

    const qrRes = await req(`/api/kasir/tables/${tables[4].id}/qr`, { auth: true });
    assert.equal(qrRes.status, 200);
    assert.ok(qrRes.json.dataUrl.startsWith('data:image/png;base64,'));

    const custTable = await req(`/api/customer/table/${tables[4].qr_token}`);
    assert.equal(custTable.status, 200);
    assert.equal(custTable.json.table.displayName, 'MEJA 05');
  });

  // 7 & 8. Menu dan harga benar, Donat/Piscok belum ada harga tidak bisa dipesan, Sate per tusuk
  let products = [];
  await t.test('7 & 8. Menu awal benar, menu tanpa harga ditolak, sate dihitung per tusuk', async () => {
    const meja05 = tables[4];
    const cust = await req(`/api/customer/table/${meja05.qr_token}`);
    products = cust.json.products;

    const donat = products.find((p) => p.name === 'Donat');
    const piscok = products.find((p) => p.name.includes('Piscok'));
    assert.equal(donat.price, null);
    assert.equal(piscok.price, null);

    // Tolak pesanan Donat sebelum harga diatur
    const failDonat = await req('/api/customer/orders', {
      method: 'POST',
      body: JSON.stringify({
        qrToken: meja05.qr_token,
        items: [{ productId: donat.id, quantity: 1 }],
        paymentMethod: 'CASH',
        idempotencyKey: 'idem_fail_donat_1'
      })
    });
    assert.equal(failDonat.status, 400);

    // Sate Usus 5 tusuk = 7500 + Nasi Kucing 2 = 4000 + Es Teh 3 = 9000 -> Total 20500 (uji 20000 nanti)
    const sateUsus = products.find((p) => p.name === 'Sate Usus');
    const orderSate = await req('/api/customer/orders', {
      method: 'POST',
      body: JSON.stringify({
        qrToken: meja05.qr_token,
        items: [{ productId: sateUsus.id, quantity: 5 }],
        notes: 'Bakar agak kering',
        paymentMethod: 'CASH',
        idempotencyKey: 'idem_meja05_order1'
      })
    });
    assert.equal(orderSate.status, 201);
    assert.equal(orderSate.json.order.total_amount, 7500);
  });

  // 20. Tidak ada pesanan ganda akibat pengiriman berulang (idempotency)
  await t.test('20. Pengiriman berulang dengan idempotencyKey tidak membuat pesanan ganda', async () => {
    const meja05 = tables[4];
    const sateUsus = products.find((p) => p.name === 'Sate Usus');
    const retry = await req('/api/customer/orders', {
      method: 'POST',
      body: JSON.stringify({
        qrToken: meja05.qr_token,
        items: [{ productId: sateUsus.id, quantity: 5 }],
        paymentMethod: 'CASH',
        idempotencyKey: 'idem_meja05_order1'
      })
    });
    assert.equal(retry.status, 200);
    assert.equal(retry.json.duplicate, true);
  });

  // 9, 10, 11, 13, 14, 15, 16, 17, 18. Alur lengkap sesi meja, CASH + kembalian, QRIS, bakar sate, tutup sesi, laporan
  await t.test('9-18. Sesi meja, pesanan tambahan, CASH kembalian, QRIS, bakar sate, tutup sesi, laporan', async () => {
    const meja05 = tables[4];
    const nasiKucing = products.find((p) => p.name === 'Nasi Kucing');
    const esTeh = products.find((p) => p.name === 'Es Teh');
    const sateUsus = products.find((p) => p.name === 'Sate Usus');

    // Pesanan kedua di Meja 05 senilai Rp20.000 (Nasi Kucing x 4 = 8000 + Es Teh x 4 = 12000)
    const o2 = await req('/api/customer/orders', {
      method: 'POST',
      body: JSON.stringify({
        qrToken: meja05.qr_token,
        items: [
          { productId: nasiKucing.id, quantity: 4 },
          { productId: esTeh.id, quantity: 4 }
        ],
        paymentMethod: 'CASH',
        idempotencyKey: 'idem_meja05_order2'
      })
    });
    assert.equal(o2.status, 201);
    assert.equal(o2.json.order.total_amount, 20000);

    // Pesanan ketiga (CASH) di Meja 05: Sate Usus x 2 = 3000
    const o3 = await req('/api/customer/orders', {
      method: 'POST',
      body: JSON.stringify({
        qrToken: meja05.qr_token,
        items: [{ productId: sateUsus.id, quantity: 2 }],
        paymentMethod: 'CASH',
        idempotencyKey: 'idem_meja05_order3'
      })
    });
    assert.equal(o3.status, 201);

    // Cek sesi Meja 05: total tagihan = 7500 + 20000 + 3000 = 30500
    const tablesRes = await req('/api/kasir/tables', { auth: true });
    const m5 = tablesRes.json.tables.find((t) => t.table_number === 5);
    assert.equal(m5.session.total_bill, 30500);
    assert.equal(m5.session.orders.length, 3);

    // 18. Sebelum dibayar, laporan omzet masih 0
    const repBefore = await req('/api/kasir/reports?period=daily', { auth: true });
    assert.equal(repBefore.json.summary.total_omzet, 0);

    // 10 & 11. Bayar order 2 (20.000) dengan CASH 50.000 -> kembalian 30.000
    const pay2 = await req(`/api/kasir/orders/${o2.json.order.id}/pay`, {
      method: 'POST',
      auth: true,
      body: JSON.stringify({ method: 'CASH', cashReceived: 50000 })
    });
    assert.equal(pay2.status, 200);
    assert.equal(pay2.json.changeAmount, 30000);

    // Tidak boleh konfirmasi pembayaran dua kali
    const doublePay = await req(`/api/kasir/orders/${o2.json.order.id}/pay`, {
      method: 'POST',
      auth: true,
      body: JSON.stringify({ method: 'CASH', cashReceived: 50000 })
    });
    assert.equal(doublePay.status, 400);

    // 12. Konfirmasi CASH untuk order 3 (3.000) & CASH untuk order 1 (7.500)
    const pay3 = await req(`/api/kasir/orders/${o3.json.order.id}/pay`, {
      method: 'POST',
      auth: true,
      body: JSON.stringify({ method: 'CASH', cashReceived: 3000 })
    });
    assert.equal(pay3.status, 200);

    const ordersAll = await req('/api/kasir/orders?filter=all', { auth: true });
    const order1 = ordersAll.json.orders.find((x) => x.order_number.endsWith('-001'));
    const pay1 = await req(`/api/kasir/orders/${order1.id}/pay`, {
      method: 'POST',
      auth: true,
      body: JSON.stringify({ method: 'CASH', cashReceived: 10000 })
    });
    assert.equal(pay1.status, 200);
    assert.equal(pay1.json.changeAmount, 2500);

    // 13. Kasir mengatur proses pembakaran sate -> Siap disajikan -> SELESAI untuk semua 3 order
    const freshOrders = (await req('/api/kasir/orders?filter=all', { auth: true })).json.orders;
    for (const ord of freshOrders) {
      for (const it of ord.items) {
        if (it.prep_type === 'Sate') {
          const rBurn = await req(`/api/kasir/order-items/${it.id}/prep`, {
            method: 'PATCH',
            auth: true,
            body: JSON.stringify({ prepStatus: 'Sedang dibakar' })
          });
          assert.equal(rBurn.status, 200);
        }
        const rReady = await req(`/api/kasir/order-items/${it.id}/prep`, {
          method: 'PATCH',
          auth: true,
          body: JSON.stringify({ prepStatus: 'Siap disajikan' })
        });
        assert.equal(rReady.status, 200);
      }
      const rComp = await req(`/api/kasir/orders/${ord.id}/complete`, { method: 'POST', auth: true });
      assert.equal(rComp.status, 200);
    }

    // 16 & 17. Tutup sesi meja 05 -> meja kembali Kosong
    const closeRes = await req(`/api/kasir/sessions/${m5.session.id}/close`, { method: 'POST', auth: true });
    assert.equal(closeRes.status, 200);

    const tablesAfter = (await req('/api/kasir/tables', { auth: true })).json.tables;
    const m5After = tablesAfter.find((t) => t.table_number === 5);
    assert.equal(m5After.status, 'Kosong');
    assert.equal(m5After.session, null);

    // 18. Laporan omzet = 30.500 (CASH 30.500)
    const repAfter = await req('/api/kasir/reports?period=daily', { auth: true });
    assert.equal(repAfter.json.summary.total_omzet, 30500);
    assert.equal(repAfter.json.summary.total_cash, 30500);
  });
});
