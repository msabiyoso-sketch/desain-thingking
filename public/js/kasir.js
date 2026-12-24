const kasirState = {
  user: null,
  csrfToken: null,
  activeTab: 'orders',
  orderFilter: 'all',
  reportPeriod: 'daily',
  categories: [],
  menu: [],
  tables: [],
  settings: {},
  lastBaruCount: 0
};

function formatRp(n) {
  return 'Rp' + Number(n || 0).toLocaleString('id-ID');
}

function formatTanggalIndo(dtStr) {
  if (!dtStr) return '-';
  const iso = dtStr.includes('T') ? dtStr : dtStr.replace(' ', 'T') + 'Z';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return dtStr;
  const tgl = d.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const jam = d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  return `${tgl} • ${jam}`;
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function toast(msg, type = 'default') {
  let c = document.getElementById('toast-container');
  if (!c) {
    c = document.createElement('div');
    c.id = 'toast-container';
    c.className = 'toast-container';
    document.body.appendChild(c);
  }
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  c.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

async function api(url, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (opts.body && !(opts.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }
  if (kasirState.csrfToken && ['POST', 'PUT', 'PATCH', 'DELETE'].includes((opts.method || 'GET').toUpperCase())) {
    headers['X-CSRF-Token'] = kasirState.csrfToken;
  }
  const res = await fetch(url, { ...opts, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// ==================== AUTH ====================
async function checkAuth() {
  try {
    const data = await api('/api/kasir/me');
    kasirState.user = data.user;
    kasirState.csrfToken = data.csrfToken;
    showDashboard();
  } catch {
    document.getElementById('login-view').classList.remove('hidden');
    document.getElementById('kasir-app').classList.add('hidden');
  }
}

document.getElementById('login-btn').addEventListener('click', async () => {
  const username = document.getElementById('login-username').value.trim();
  const password = document.getElementById('login-password').value;
  try {
    const data = await api('/api/kasir/login', {
      method: 'POST',
      body: JSON.stringify({ username, password })
    });
    kasirState.user = data.user;
    kasirState.csrfToken = data.csrfToken;
    showDashboard();
  } catch (err) {
    toast(err.message, 'error');
  }
});

document.getElementById('logout-btn').addEventListener('click', async () => {
  await api('/api/kasir/logout', { method: 'POST' });
  location.reload();
});

async function showDashboard() {
  document.getElementById('login-view').classList.add('hidden');
  document.getElementById('kasir-app').classList.remove('hidden');
  document.getElementById('kasir-user-label').textContent = `Kasir: ${kasirState.user.fullName}`;
  await refreshCurrentTab();
  setInterval(pollDashboardBadge, 8000);
}

// ==================== NAVIGATION ====================
const TAB_TITLES = {
  orders: 'Pesanan Masuk',
  prep: 'Pengaturan Persiapan Makanan',
  tables: 'Meja & QR Code',
  menu: 'Manajemen Menu & Kategori',
  history: 'Riwayat Transaksi',
  reports: 'Laporan Penjualan',
  settings: 'Pengaturan Website'
};

document.querySelectorAll('.nav-btn[data-tab]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.nav-btn[data-tab]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    kasirState.activeTab = btn.dataset.tab;
    document.getElementById('tab-title').textContent = TAB_TITLES[kasirState.activeTab];
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.add('hidden'));
    document.getElementById(`tab-${kasirState.activeTab}`).classList.remove('hidden');
    refreshCurrentTab();
  });
});

document.getElementById('refresh-btn').addEventListener('click', () => refreshCurrentTab());

async function pollDashboardBadge() {
  if (!kasirState.user) return;
  try {
    const d = await api('/api/kasir/dashboard');
    const badge = document.getElementById('nav-badge-new');
    if (d.pesananBaru > 0) {
      badge.textContent = d.pesananBaru;
      badge.classList.remove('hidden');
      if (d.pesananBaru > kasirState.lastBaruCount) {
        toast(`Ada ${d.pesananBaru} pesanan baru!`, 'success');
      }
    } else {
      badge.classList.add('hidden');
    }
    kasirState.lastBaruCount = d.pesananBaru;
    if (['orders', 'prep', 'tables'].includes(kasirState.activeTab)) {
      await refreshCurrentTab();
    }
  } catch {}
}

async function refreshCurrentTab() {
  const t = kasirState.activeTab;
  if (t === 'orders') await loadOrders();
  else if (t === 'prep') await loadPrep();
  else if (t === 'tables') await loadTables();
  else if (t === 'menu') await loadMenuAdmin();
  else if (t === 'history') await loadHistory();
  else if (t === 'reports') await loadReports();
  else if (t === 'settings') await loadSettings();
}

// ==================== 1. DASHBOARD ====================
async function loadDashboard() {
  const d = await api('/api/kasir/dashboard');
  document.getElementById('dashboard-stats').innerHTML = `
    <div class="stat-box"><div class="stat-label">Omzet Hari Ini (Lunas)</div><div class="stat-val">${formatRp(d.omzetHariIni)}</div></div>
    <div class="stat-box"><div class="stat-label">Jumlah Transaksi</div><div class="stat-val">${d.jumlahTransaksi}</div></div>
    <div class="stat-box"><div class="stat-label">Pesanan Baru</div><div class="stat-val" style="color:var(--danger);">${d.pesananBaru}</div></div>
    <div class="stat-box"><div class="stat-label">Sedang Disiapkan</div><div class="stat-val" style="color:var(--warning);">${d.sedangDisiapkan}</div></div>
    <div class="stat-box"><div class="stat-label">Siap Diambil</div><div class="stat-val" style="color:var(--info);">${d.siapDiambil}</div></div>
    <div class="stat-box"><div class="stat-label">Meja Aktif / Kosong</div><div class="stat-val">${d.mejaAktif} / ${d.mejaKosong}</div></div>
    <div class="stat-box"><div class="stat-label">Pembayaran CASH</div><div class="stat-val">${formatRp(d.cashHariIni)}</div></div>
  `;
}

// ==================== 2. PESANAN MASUK ====================
document.querySelectorAll('#order-filters button').forEach((b) => {
  b.addEventListener('click', () => {
    document.querySelectorAll('#order-filters button').forEach((x) => (x.className = 'btn btn-outline btn-sm'));
    b.className = 'btn btn-primary btn-sm';
    kasirState.orderFilter = b.dataset.filter;
    loadOrders();
  });
});

async function loadOrders() {
  const { orders } = await api(`/api/kasir/orders?filter=${encodeURIComponent(kasirState.orderFilter)}`);
  const wrap = document.getElementById('orders-list');
  if (orders.length === 0) {
    wrap.innerHTML = `<div class="card" style="text-align:center;color:var(--muted);">Belum ada pesanan pada filter ini.</div>`;
    return;
  }
  wrap.innerHTML = orders
    .map(
      (o) => `
    <div class="card">
      <div style="display:flex; justify-content:space-between; flex-wrap:wrap; gap:8px;">
        <div>
          <strong>${escapeHtml(o.order_number)} — ${escapeHtml(o.table_display_name)}${o.customer_name ? ` (a.n. ${escapeHtml(o.customer_name)})` : ''}</strong>
          <div style="font-size:0.78rem; color:var(--muted);">${escapeHtml(formatTanggalIndo(o.created_at))}</div>
        </div>
        <div>
          <span class="badge ${o.payment_status === 'PAID' ? 'badge-success' : 'badge-warning'}">${o.payment_method} • ${o.payment_status === 'PAID' ? 'LUNAS' : 'BELUM BAYAR'}</span>
          <span class="badge badge-info">${escapeHtml(o.prep_status)}</span>
        </div>
      </div>
      <div style="margin:10px 0; padding:8px 0; border-top:1px dashed var(--border); border-bottom:1px dashed var(--border); font-size:0.88rem;">
        ${o.items.map((it) => `<div>${escapeHtml(it.product_name)} × ${it.quantity} (${escapeHtml(it.prep_status)}) <span style="float:right;">${formatRp(it.subtotal)}</span></div>`).join('')}
      </div>
      ${o.notes ? `<div style="font-size:0.82rem; background:var(--warning-bg); padding:6px 10px; border-radius:6px; margin-bottom:8px;">Catatan: ${escapeHtml(o.notes)}</div>` : ''}
      <div style="display:flex; justify-content:space-between; align-items:center;">
        <strong>Total: ${formatRp(o.total_amount)}</strong>
        <div style="display:flex; gap:6px; flex-wrap:wrap;">
          <button class="btn btn-outline btn-sm" onclick="showOrderDetail(${o.id})">Detail Rincian</button>
          ${o.payment_status === 'UNPAID' ? `<button class="btn btn-accent btn-sm" onclick="openPayModal(${o.id})">Proses Bayar</button>` : ''}
          ${o.payment_status === 'PAID' && o.prep_status === 'SIAP_DIAMBIL' ? `<button class="btn btn-success btn-sm" onclick="completeOrder(${o.id})">Selesai Diambil</button>` : ''}
          <button class="btn btn-danger-outline btn-sm" onclick="deleteSingleOrder(${o.id}, '${escapeHtml(o.order_number)}')">Hapus</button>
        </div>
      </div>
    </div>`
    )
    .join('');
}

// ==================== 3. PEMBAYARAN ====================
async function loadPayments() {
  const { orders } = await api('/api/kasir/orders?filter=unpaid');
  const wrap = document.getElementById('unpaid-orders-list');
  if (orders.length === 0) {
    wrap.innerHTML = `<div class="card" style="text-align:center;color:var(--muted);">Semua pesanan sudah dibayar.</div>`;
    return;
  }
  wrap.innerHTML = orders
    .map(
      (o) => `
    <div class="card" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
      <div>
        <strong>${escapeHtml(o.order_number)} — ${escapeHtml(o.table_display_name)}</strong>
        <div style="font-size:0.82rem; color:var(--muted);">Pilihan pelanggan: ${o.payment_method} • Total: <strong>${formatRp(o.total_amount)}</strong></div>
      </div>
      <button class="btn btn-primary btn-sm" onclick="openPayModal(${o.id})">Konfirmasi Pembayaran</button>
    </div>`
    )
    .join('');
}

document.getElementById('reset-all-orders-btn').addEventListener('click', async () => {
  if (!confirm('Hapus SEMUA data pembelian/pesanan uji coba? Data menu, meja, dan akun kasir tetap aman.')) return;
  try {
    await api('/api/kasir/orders/reset-all', { method: 'POST' });
    toast('Semua data pembelian berhasil direset.', 'success');
    refreshCurrentTab();
  } catch (err) {
    toast(err.message, 'error');
  }
});

window.deleteSingleOrder = async function (orderId, orderNumber) {
  if (!confirm(`Hapus pesanan ${orderNumber}?`)) return;
  try {
    await api(`/api/kasir/orders/${orderId}`, { method: 'DELETE' });
    toast(`Pesanan ${orderNumber} dihapus.`, 'success');
    refreshCurrentTab();
  } catch (err) {
    toast(err.message, 'error');
  }
};

window.showOrderDetail = async function (orderId) {
  const { orders } = await api('/api/kasir/orders?filter=all');
  const o = orders.find((x) => x.id === orderId);
  if (!o) return;

  const modal = document.getElementById('pay-modal');
  modal.querySelector('.modal-head h3').textContent = `Detail Rincian — ${o.order_number}`;
  document.getElementById('pay-modal-body').innerHTML = `
    <div style="font-size:0.86rem; margin-bottom:10px; line-height:1.6;">
      <div><strong>Meja:</strong> ${escapeHtml(o.table_display_name)}${o.customer_name ? ` (a.n. ${escapeHtml(o.customer_name)})` : ''}</div>
      <div><strong>Waktu:</strong> ${escapeHtml(formatTanggalIndo(o.created_at))}</div>
      <div><strong>Status:</strong> ${o.payment_status === 'PAID' ? 'LUNAS' : 'BELUM BAYAR'} • ${escapeHtml(o.prep_status)}</div>
      ${o.notes ? `<div><strong>Catatan:</strong> ${escapeHtml(o.notes)}</div>` : ''}
    </div>
    <table class="data-table" style="margin-bottom:10px;">
      <thead><tr><th>Menu</th><th>Qty</th><th>Harga</th><th>Subtotal</th></tr></thead>
      <tbody>
        ${o.items
          .map(
            (it) => `
          <tr>
            <td>${escapeHtml(it.product_name)}</td>
            <td>${it.quantity} ${escapeHtml(it.unit_label)}</td>
            <td>${formatRp(it.unit_price)}</td>
            <td><strong>${formatRp(it.subtotal)}</strong></td>
          </tr>`
          )
          .join('')}
      </tbody>
    </table>
    <div style="background:var(--secondary); padding:10px 12px; border-radius:8px; font-size:0.88rem; line-height:1.6;">
      <div style="display:flex; justify-content:space-between;"><strong>Total Tagihan</strong><strong>${formatRp(o.total_amount)}</strong></div>
      ${
        o.payment_status === 'PAID'
          ? `
        <div style="display:flex; justify-content:space-between;"><span>Uang Diterima</span><span>${formatRp(o.cash_received)}</span></div>
        <div style="display:flex; justify-content:space-between;"><span>Kembalian</span><span>${formatRp(o.change_amount)}</span></div>`
          : ''
      }
    </div>
    <div style="display:flex; gap:8px; margin-top:12px;">
      ${o.payment_status === 'PAID' ? `<button class="btn btn-primary btn-sm" onclick="closePayModal(); printOrderReceipt(${o.id})">🖨️ Cetak Struk</button>` : ''}
      <button class="btn btn-outline btn-sm" style="margin-left:auto;" onclick="closePayModal()">Tutup</button>
    </div>
  `;
  modal.classList.remove('hidden');
};

window.openPayModal = async function (orderId) {
  const { orders } = await api('/api/kasir/orders?filter=all');
  const order = orders.find((o) => o.id === orderId);
  if (!order) return;
  document.getElementById('pay-modal').querySelector('.modal-head h3').textContent = 'Konfirmasi Pembayaran';

  const body = document.getElementById('pay-modal-body');
  body.innerHTML = `
    <div style="margin-bottom:10px;">
      <strong>${escapeHtml(order.order_number)} — ${escapeHtml(order.table_display_name)}</strong>
      <div style="font-size:1.15rem; font-weight:800; color:var(--accent); margin-top:4px;">Total: ${formatRp(order.total_amount)}</div>
    </div>
    <div id="pay-cash-area">
      <label style="font-size:0.82rem; font-weight:700;">Uang Diterima (Rp)</label>
      <input type="number" id="pay-cash-input" class="input" placeholder="${order.total_amount}" min="${order.total_amount}" />
      <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:8px;">
        <button type="button" class="btn btn-outline btn-sm" onclick="setPayCash(${order.total_amount})">Uang Pas</button>
        <button type="button" class="btn btn-outline btn-sm" onclick="setPayCash(10000)">10rb</button>
        <button type="button" class="btn btn-outline btn-sm" onclick="setPayCash(20000)">20rb</button>
        <button type="button" class="btn btn-outline btn-sm" onclick="setPayCash(50000)">50rb</button>
        <button type="button" class="btn btn-outline btn-sm" onclick="setPayCash(100000)">100rb</button>
      </div>
      <div style="margin-top:8px; font-size:0.92rem;">Kembalian: <strong id="pay-change-label" style="color:var(--success);">Rp0</strong></div>
    </div>
    <button id="confirm-pay-btn" class="btn btn-success btn-block" style="margin-top:14px;">Konfirmasi LUNAS (CASH)</button>
  `;

  const cashInput = document.getElementById('pay-cash-input');
  window.setPayCash = function (amount) {
    cashInput.value = amount;
    const chg = Math.max(0, amount - order.total_amount);
    document.getElementById('pay-change-label').textContent = formatRp(chg);
  };

  cashInput.addEventListener('input', () => {
    const val = Number(cashInput.value || 0);
    const chg = Math.max(0, val - order.total_amount);
    document.getElementById('pay-change-label').textContent = formatRp(chg);
  });

  document.getElementById('confirm-pay-btn').addEventListener('click', async () => {
    try {
      const cashReceived = Number(cashInput.value || 0);
      const res = await api(`/api/kasir/orders/${order.id}/pay`, {
        method: 'POST',
        body: JSON.stringify({ method: 'CASH', cashReceived })
      });
      toast(`Pembayaran LUNAS! Kembalian: ${formatRp(res.changeAmount)}`, 'success');
      closePayModal();
      refreshCurrentTab();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.getElementById('pay-modal').classList.remove('hidden');
};

window.closePayModal = function () {
  document.getElementById('pay-modal').classList.add('hidden');
};

// ==================== 4. PERSIAPAN MAKANAN ====================
async function loadPrep() {
  const { orders } = await api('/api/kasir/orders?filter=all');
  const active = orders.filter((o) => o.prep_status !== 'SELESAI');
  const wrap = document.getElementById('prep-orders-list');
  if (active.length === 0) {
    wrap.innerHTML = `<div class="card" style="text-align:center;color:var(--muted);">Tidak ada pesanan yang perlu disiapkan.</div>`;
    return;
  }

  const statuses = ['Belum disiapkan', 'Siap disajikan'];
  wrap.innerHTML = active
    .map(
      (o) => `
    <div class="card">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px; gap:8px; flex-wrap:wrap;">
        <div>
          <strong>${escapeHtml(o.order_number)} — ${escapeHtml(o.table_display_name)}${o.customer_name ? ` (a.n. ${escapeHtml(o.customer_name)})` : ''}</strong>
          <span class="badge badge-info">${escapeHtml(o.prep_status)}</span>
        </div>
        ${o.prep_status !== 'SIAP_DIAMBIL' ? `<button class="btn btn-accent btn-sm" onclick="setOrderAllReady(${o.id})">✓ Semua Siap</button>` : ''}
      </div>
      ${o.items
        .map(
          (it) => `
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; padding:8px 0; border-top:1px dashed var(--border);">
          <div>
            <strong>${escapeHtml(it.product_name)} × ${it.quantity}</strong>
            <span class="badge badge-neutral">${escapeHtml(it.prep_type)}</span>
          </div>
          <div style="display:flex; gap:4px; flex-wrap:wrap;">
            ${statuses
              .map(
                (st) => `
              <button class="btn btn-sm ${it.prep_status === st ? 'btn-accent' : 'btn-outline'}" onclick="setItemPrep(${it.id}, '${st}')">${st}</button>
            `
              )
              .join('')}
          </div>
        </div>`
        )
        .join('')}
      ${
        o.prep_status === 'SIAP_DIAMBIL'
          ? `<div style="margin-top:12px; text-align:right;"><button class="btn btn-success btn-sm" onclick="completeOrder(${o.id})">SELESAI (Sudah Diambil Pelanggan)</button></div>`
          : ''
      }
    </div>`
    )
    .join('');
}

window.setItemPrep = async function (itemId, prepStatus) {
  try {
    await api(`/api/kasir/order-items/${itemId}/prep`, {
      method: 'PATCH',
      body: JSON.stringify({ prepStatus })
    });
    loadPrep();
  } catch (err) {
    toast(err.message, 'error');
  }
};

window.setOrderAllReady = async function (orderId) {
  try {
    await api(`/api/kasir/orders/${orderId}/prep-all-ready`, { method: 'POST' });
    toast('Semua item ditandai Siap disajikan.', 'success');
    loadPrep();
  } catch (err) {
    toast(err.message, 'error');
  }
};

window.completeOrder = async function (orderId) {
  try {
    await api(`/api/kasir/orders/${orderId}/complete`, { method: 'POST' });
    toast('Pesanan sudah diambil (SELESAI). Sesi meja tetap aktif.', 'success');
    refreshCurrentTab();
  } catch (err) {
    toast(err.message, 'error');
  }
};

// ==================== 5. MEJA & QR CODE ====================
document.getElementById('add-table-btn').addEventListener('click', async () => {
  const num = Number(document.getElementById('new-table-num').value);
  try {
    await api('/api/kasir/tables', { method: 'POST', body: JSON.stringify({ tableNumber: num }) });
    document.getElementById('new-table-num').value = '';
    toast('Meja ditambahkan.', 'success');
    loadTables();
  } catch (err) {
    toast(err.message, 'error');
  }
});

document.getElementById('print-all-qr-btn').addEventListener('click', async () => {
  const qrs = await Promise.all(kasirState.tables.map((t) => api(`/api/kasir/tables/${t.id}/qr`)));
  document.getElementById('qr-print-sheet').innerHTML = `
    <div style="display:grid; grid-template-columns:repeat(2, 1fr); gap:16px;">
      ${qrs
        .map(
          (q) => `
        <div style="border:2px solid #4A2C1D; border-radius:12px; padding:16px; text-align:center; page-break-inside:avoid;">
          <h2 style="color:#4A2C1D;">Wedangan Talok'an</h2>
          <img src="${q.dataUrl}" style="width:170px; margin:8px auto;" />
          <div style="font-size:1.2rem; font-weight:800; color:#4A2C1D;">${escapeHtml(q.table.display_name)}</div>
          <div style="font-size:0.9rem; color:#C86D2D; font-weight:700; margin-top:4px;">Scan untuk Memesan</div>
        </div>`
        )
        .join('')}
    </div>`;
  window.print();
});

async function loadTables() {
  const { tables } = await api('/api/kasir/tables');
  kasirState.tables = tables;
  document.getElementById('tables-grid').innerHTML = tables
    .map(
      (t) => `
    <div class="table-tile">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
        <strong>${escapeHtml(t.display_name)}</strong>
        <span class="badge badge-neutral">QR Siap</span>
      </div>
      <button class="btn btn-outline btn-sm btn-block" onclick="downloadSingleQR(${t.id})">⬇ Unduh QR PNG</button>
    </div>`
    )
    .join('');
  document.getElementById('table-session-detail').classList.add('hidden');
}

window.viewTableSession = function (tableId) {
  const t = kasirState.tables.find((x) => x.id === tableId);
  const box = document.getElementById('table-session-detail');
  if (!t || !t.session) {
    box.classList.remove('hidden');
    box.innerHTML = `<strong>${escapeHtml(t?.display_name || '')}</strong>: Meja sedang kosong (belum ada sesi aktif).`;
    return;
  }
  box.classList.remove('hidden');
  box.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
      <h3>Sesi Aktif ${escapeHtml(t.display_name)} — Total: ${formatRp(t.session.total_bill)}</h3>
      <button class="btn btn-success btn-sm" onclick="closeTableSession(${t.session.id})">Tutup Sesi Meja</button>
    </div>
    ${t.session.orders
      .map(
        (o) => `
      <div style="padding:8px 0; border-top:1px dashed var(--border); font-size:0.86rem;">
        <strong>${escapeHtml(o.order_number)}</strong> (${formatRp(o.total_amount)}) — ${o.payment_status} / ${o.prep_status}
        <div style="color:var(--muted);">${o.items.map((it) => `${escapeHtml(it.product_name)} × ${it.quantity}`).join(', ')}</div>
      </div>`
      )
      .join('')}
  `;
};

window.closeTableSession = async function (sessionId) {
  try {
    await api(`/api/kasir/sessions/${sessionId}/close`, { method: 'POST' });
    toast('Sesi meja ditutup. Meja kembali kosong.', 'success');
    document.getElementById('table-session-detail').classList.add('hidden');
    loadTables();
  } catch (err) {
    toast(err.message, 'error');
  }
};

window.downloadSingleQR = async function (tableId) {
  const q = await api(`/api/kasir/tables/${tableId}/qr`);
  const a = document.createElement('a');
  a.href = q.dataUrl;
  a.download = `QR-${q.table.display_name.replace(/\s+/g, '-')}.png`;
  a.click();
};

window.toggleTableActive = async function (tableId, isActive) {
  await api(`/api/kasir/tables/${tableId}`, { method: 'PATCH', body: JSON.stringify({ isActive }) });
  loadTables();
};

// ==================== 6. MANAJEMEN MENU ====================
document.getElementById('add-cat-btn').addEventListener('click', async () => {
  const name = document.getElementById('new-cat-name').value.trim();
  if (!name) return;
  try {
    await api('/api/kasir/categories', { method: 'POST', body: JSON.stringify({ name }) });
    document.getElementById('new-cat-name').value = '';
    toast('Kategori ditambahkan.', 'success');
    loadMenuAdmin();
  } catch (err) {
    toast(err.message, 'error');
  }
});

document.getElementById('add-prod-btn').addEventListener('click', async () => {
  try {
    await api('/api/kasir/menu', {
      method: 'POST',
      body: JSON.stringify({
        name: document.getElementById('new-prod-name').value.trim(),
        categoryId: document.getElementById('new-prod-cat').value,
        price: document.getElementById('new-prod-price').value,
        unitLabel: document.getElementById('new-prod-unit').value.trim(),
        prepType: document.getElementById('new-prod-prep').value
      })
    });
    document.getElementById('new-prod-name').value = '';
    document.getElementById('new-prod-price').value = '';
    toast('Menu ditambahkan.', 'success');
    loadMenuAdmin();
  } catch (err) {
    toast(err.message, 'error');
  }
});

async function loadMenuAdmin() {
  const [{ categories }, { products }] = await Promise.all([api('/api/kasir/categories'), api('/api/kasir/menu')]);
  kasirState.categories = categories;
  kasirState.menu = products;

  document.getElementById('new-prod-cat').innerHTML = categories
    .map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`)
    .join('');

  document.getElementById('menu-admin-table').innerHTML = `
    <table class="data-table">
      <thead>
        <tr><th>Menu</th><th>Kategori</th><th>Harga (Rp)</th><th>Persiapan</th><th>Status</th><th>Aksi</th></tr>
      </thead>
      <tbody>
        ${products
          .map(
            (p) => `
          <tr>
            <td><input type="text" id="m-name-${p.id}" class="input" value="${escapeHtml(p.name)}" /></td>
            <td>
              <select id="m-cat-${p.id}" class="select">
                ${categories.map((c) => `<option value="${c.id}" ${c.id === p.category_id ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}
              </select>
            </td>
            <td><input type="number" id="m-price-${p.id}" class="input" value="${p.price ?? ''}" placeholder="Belum diatur" /></td>
            <td>
              <select id="m-prep-${p.id}" class="select">
                ${['Minuman', 'Nasi', 'Sate', 'Camilan'].map((pt) => `<option value="${pt}" ${p.prep_type === pt ? 'selected' : ''}>${pt}</option>`).join('')}
              </select>
            </td>
            <td>
              <span class="badge ${p.is_available ? 'badge-success' : 'badge-danger'}">${p.is_available ? 'Tersedia' : 'Habis'}</span>
            </td>
            <td style="display:flex; gap:6px; flex-wrap:wrap;">
              <button class="btn btn-primary btn-sm" onclick="saveMenu(${p.id})">Simpan</button>
              <button class="btn btn-outline btn-sm" onclick="toggleMenuAvail(${p.id}, ${p.is_available ? 'false' : 'true'})">${p.is_available ? 'Tandai Habis' : 'Tersedia'}</button>
              <button class="btn btn-danger-outline btn-sm" onclick="toggleMenuActive(${p.id}, ${p.is_active ? 'false' : 'true'})">${p.is_active ? 'Nonaktifkan' : 'Aktifkan'}</button>
            </td>
          </tr>`
          )
          .join('')}
      </tbody>
    </table>`;
}

window.saveMenu = async function (id) {
  try {
    await api(`/api/kasir/menu/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        name: document.getElementById(`m-name-${id}`).value.trim(),
        categoryId: document.getElementById(`m-cat-${id}`).value,
        price: document.getElementById(`m-price-${id}`).value,
        prepType: document.getElementById(`m-prep-${id}`).value
      })
    });
    toast('Menu diperbarui.', 'success');
    loadMenuAdmin();
  } catch (err) {
    toast(err.message, 'error');
  }
};

window.toggleMenuAvail = async function (id, isAvailable) {
  await api(`/api/kasir/menu/${id}`, { method: 'PATCH', body: JSON.stringify({ isAvailable }) });
  loadMenuAdmin();
};

window.toggleMenuActive = async function (id, isActive) {
  await api(`/api/kasir/menu/${id}`, { method: 'PATCH', body: JSON.stringify({ isActive }) });
  loadMenuAdmin();
};

// ==================== 7. RIWAYAT & 8. LAPORAN ====================
async function loadHistory() {
  const data = await api('/api/kasir/reports?period=monthly');
  document.getElementById('history-table-wrap').innerHTML = `
    <table class="data-table">
      <thead><tr><th>No Order</th><th>Meja</th><th>Total</th><th>Metode</th><th>Waktu Bayar</th><th>Struk</th></tr></thead>
      <tbody>
        ${data.history
          .map(
            (h) => `
          <tr>
            <td><strong>${escapeHtml(h.order_number)}</strong></td>
            <td>${escapeHtml(h.table_display_name)}</td>
            <td>${formatRp(h.total_amount)}</td>
            <td>${h.payment_method}</td>
            <td>${escapeHtml(formatTanggalIndo(h.paid_at))}</td>
            <td><button class="btn btn-outline btn-sm" onclick="printOrderReceipt(${h.id})">🖨️ Struk</button></td>
          </tr>`
          )
          .join('')}
      </tbody>
    </table>`;
}

window.printOrderReceipt = async function (orderId) {
  const { orders } = await api('/api/kasir/orders?filter=all');
  const o = orders.find((x) => x.id === orderId);
  if (!o) return;
  document.getElementById('receipt-area').innerHTML = `
    <div style="text-align:center; border-bottom:1px dashed #000; padding-bottom:6px; margin-bottom:6px;">
      <strong>WEDANGAN TALOK'AN</strong><br/>
      <span>${escapeHtml(o.order_number)} • ${escapeHtml(o.table_display_name)}</span><br/>
      <span>${escapeHtml(formatTanggalIndo(o.paid_at || o.created_at))}</span>
    </div>
    ${o.items.map((i) => `<div>${escapeHtml(i.product_name)} × ${i.quantity} <span style="float:right;">${formatRp(i.subtotal)}</span></div>`).join('')}
    <div style="border-top:1px dashed #000; margin-top:6px; padding-top:6px;">
      <strong>TOTAL <span style="float:right;">${formatRp(o.total_amount)}</span></strong><br/>
      <span>Metode: ${o.payment_method} (LUNAS)</span>
    </div>`;
  document.body.classList.add('printing-receipt');
  window.print();
  setTimeout(() => document.body.classList.remove('printing-receipt'), 500);
};

document.querySelectorAll('#report-period-btns button').forEach((b) => {
  b.addEventListener('click', () => {
    document.querySelectorAll('#report-period-btns button').forEach((x) => (x.className = 'btn btn-outline btn-sm'));
    b.className = 'btn btn-primary btn-sm';
    kasirState.reportPeriod = b.dataset.period;
    loadReports();
  });
});

async function loadReports() {
  const data = await api(`/api/kasir/reports?period=${kasirState.reportPeriod}`);
  document.getElementById('report-summary-cards').innerHTML = `
    <div class="stat-box"><div class="stat-label">Total Omzet (Lunas)</div><div class="stat-val">${formatRp(data.summary.total_omzet)}</div></div>
    <div class="stat-box"><div class="stat-label">Total Transaksi</div><div class="stat-val">${data.summary.total_transaksi}</div></div>
    <div class="stat-box"><div class="stat-label">Total CASH</div><div class="stat-val">${formatRp(data.summary.total_cash)}</div></div>
  `;
  document.getElementById('report-by-menu').innerHTML = `
    <table class="data-table">
      <thead><tr><th>Menu</th><th>Terjual</th><th>Total Penjualan</th></tr></thead>
      <tbody>
        ${data.byMenu.map((m) => `<tr><td>${escapeHtml(m.product_name)}</td><td>${m.total_qty} ${escapeHtml(m.unit_label)}</td><td>${formatRp(m.total_sales)}</td></tr>`).join('')}
      </tbody>
    </table>`;
}

// ==================== 9. PENGATURAN ====================
document.getElementById('save-settings-btn').addEventListener('click', async () => {
  await api('/api/kasir/settings', {
    method: 'PUT',
    body: JSON.stringify({
      businessName: document.getElementById('set-biz-name').value.trim()
    })
  });
  toast('Pengaturan disimpan.', 'success');
  loadSettings();
});

document.getElementById('add-kasir-btn').addEventListener('click', async () => {
  try {
    await api('/api/kasir/users', {
      method: 'POST',
      body: JSON.stringify({
        username: document.getElementById('new-kasir-user').value.trim(),
        fullName: document.getElementById('new-kasir-name').value.trim(),
        password: document.getElementById('new-kasir-pass').value
      })
    });
    document.getElementById('new-kasir-user').value = '';
    document.getElementById('new-kasir-name').value = '';
    document.getElementById('new-kasir-pass').value = '';
    toast('Akun kasir ditambahkan.', 'success');
    loadSettings();
  } catch (err) {
    toast(err.message, 'error');
  }
});

async function loadSettings() {
  const { settings, cashiers } = await api('/api/kasir/settings');
  document.getElementById('set-biz-name').value = settings.business_name || "Wedangan Talok'an";
  document.getElementById('cashier-users-list').innerHTML = cashiers
    .map(
      (u) => `
      <div style="display:flex; justify-content:space-between; align-items:center; padding:6px 0; border-bottom:1px dashed var(--border); max-width:540px;">
        <span>• <strong>${escapeHtml(u.username)}</strong> (${escapeHtml(u.full_name)})</span>
        ${
          u.username === 'kasir' || u.id === 1
            ? '<span class="badge badge-neutral">Kasir Utama (Permanen)</span>'
            : u.id !== kasirState.user?.id
            ? `<button class="btn btn-danger-outline btn-sm" onclick="deleteCashierUser(${u.id}, '${escapeHtml(u.username)}')">Hapus</button>`
            : '<span class="badge badge-neutral">Sedang Login</span>'
        }
      </div>`
    )
    .join('');
}

window.deleteCashierUser = async function (id, username) {
  if (!confirm(`Hapus akun kasir "${username}"?`)) return;
  try {
    await api(`/api/kasir/users/${id}`, { method: 'DELETE' });
    toast(`Akun "${username}" dihapus.`, 'success');
    loadSettings();
  } catch (err) {
    toast(err.message, 'error');
  }
};

checkAuth();
