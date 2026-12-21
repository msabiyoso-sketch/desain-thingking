const qrToken = window.location.pathname.split('/').filter(Boolean).pop();
const sessionKey = `wt_session_${qrToken}`;

const state = {
  table: null,
  qrisImage: '',
  categories: [],
  products: [],
  session: null,
  selectedCategory: 'ALL',
  cart: {}, // { productId: qty }
  paymentMethod: 'CASH',
  pendingIdempotencyKey: null
};

function formatRp(n) {
  return 'Rp' + Number(n || 0).toLocaleString('id-ID');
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

async function loadTableData() {
  const res = await fetch(`/api/customer/table/${encodeURIComponent(qrToken)}`);
  const data = await res.json();
  if (!res.ok) {
    document.body.innerHTML = `
      <div style="max-width:440px;margin:60px auto;padding:16px;">
        <div class="card" style="text-align:center;">
          <h2 style="color:var(--danger);">QR Code Tidak Valid</h2>
          <p style="margin-top:8px;color:var(--muted);">${escapeHtml(data.error || 'Meja tidak ditemukan.')}</p>
        </div>
      </div>`;
    return;
  }

  document.getElementById('biz-name').textContent = data.businessName;
  document.getElementById('table-display').textContent = data.table.displayName;
  state.qrisImage = data.qrisImage || '';
  state.table = data.table;
  state.categories = data.categories;
  state.products = data.products;
  state.session = data.session;

  if (data.session?.sessionToken) {
    localStorage.setItem(sessionKey, data.session.sessionToken);
  } else {
    localStorage.removeItem(sessionKey);
  }

  renderCategories();
  renderMenu();
  renderSessionBox();
  renderCartBar();
}

function renderCategories() {
  const bar = document.getElementById('cat-bar');
  const btns = [
    `<button class="cat-btn ${state.selectedCategory === 'ALL' ? 'active' : ''}" data-cat="ALL">Semua</button>`,
    ...state.categories.map(
      (c) => `<button class="cat-btn ${state.selectedCategory === String(c.id) ? 'active' : ''}" data-cat="${c.id}">${escapeHtml(c.name)}</button>`
    )
  ];
  bar.innerHTML = btns.join('');
  bar.querySelectorAll('.cat-btn').forEach((b) => {
    b.addEventListener('click', () => {
      state.selectedCategory = b.dataset.cat;
      renderCategories();
      renderMenu();
    });
  });
}

function renderMenu() {
  const list = document.getElementById('menu-list');
  const items = state.products.filter(
    (p) => state.selectedCategory === 'ALL' || String(p.category_id) === state.selectedCategory
  );

  list.innerHTML = items
    .map((p) => {
      const hasPrice = p.price !== null && p.price !== undefined && Number(p.price) > 0;
      const available = p.is_available === 1;
      const canOrder = hasPrice && available;
      const qty = state.cart[p.id] || 0;
      const unitText = p.unit_label === 'tusuk' ? '/tusuk' : `/${p.unit_label || 'porsi'}`;

      return `
      <div class="menu-card ${!canOrder ? 'disabled' : ''}">
        <div style="display:flex; gap:12px; align-items:center;">
          ${p.image_url ? `<img src="${escapeHtml(p.image_url)}" class="menu-thumb" alt="${escapeHtml(p.name)}" />` : ''}
          <div>
            <div class="menu-name">${escapeHtml(p.name)}</div>
            <div class="menu-meta">${escapeHtml(p.category_name)}</div>
            <div class="menu-price">
              ${
                !hasPrice
                  ? '<span class="badge badge-warning">Harga belum ditentukan</span>'
                  : `${formatRp(p.price)} <span style="font-weight:400; color:var(--muted); font-size:0.78rem;">${escapeHtml(unitText)}</span>`
              }
              ${!available ? ' <span class="badge badge-danger">Habis</span>' : ''}
            </div>
          </div>
        </div>
        <div class="qty-box">
          ${
            !canOrder
              ? '<span style="font-size:0.78rem; color:var(--muted); font-weight:600;">Tidak tersedia</span>'
              : qty === 0
              ? `<button class="btn btn-accent btn-sm" onclick="changeQty(${p.id}, 1)">+ Tambah</button>`
              : `
                <button class="qty-btn" onclick="changeQty(${p.id}, -1)">-</button>
                <span class="qty-val">${qty}</span>
                <button class="qty-btn plus" onclick="changeQty(${p.id}, 1)">+</button>
              `
          }
        </div>
      </div>`;
    })
    .join('');
}

window.changeQty = function (productId, delta) {
  const next = (state.cart[productId] || 0) + delta;
  if (next <= 0) delete state.cart[productId];
  else state.cart[productId] = next;
  state.pendingIdempotencyKey = null;
  renderMenu();
  renderCartBar();
  if (!document.getElementById('cart-modal').classList.contains('hidden')) {
    renderCartModal();
  }
};

function getCartItems() {
  const items = [];
  let total = 0;
  let count = 0;
  for (const [idStr, qty] of Object.entries(state.cart)) {
    const p = state.products.find((x) => x.id === Number(idStr));
    if (p && qty > 0 && p.price) {
      const subtotal = p.price * qty;
      items.push({ productId: p.id, name: p.name, unitPrice: p.price, unitLabel: p.unit_label, quantity: qty, subtotal });
      total += subtotal;
      count += qty;
    }
  }
  return { items, total, count };
}

function renderCartBar() {
  const { total, count } = getCartItems();
  const bar = document.getElementById('cart-bar');
  if (count === 0) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  document.getElementById('cart-summary-count').textContent = `${count} item di keranjang`;
  document.getElementById('cart-summary-total').textContent = formatRp(total);
}

function renderCartModal() {
  const { items, total } = getCartItems();
  if (items.length === 0) {
    document.getElementById('cart-modal').classList.add('hidden');
    return;
  }
  document.getElementById('confirm-table-name').textContent = state.table.displayName;
  document.getElementById('confirm-total').textContent = formatRp(total);
  document.getElementById('cart-items-container').innerHTML = items
    .map(
      (it) => `
      <div style="display:flex; justify-content:space-between; align-items:center; padding:8px 0; border-bottom:1px dashed var(--border);">
        <div>
          <div style="font-weight:700;">${escapeHtml(it.name)}</div>
          <div style="font-size:0.78rem; color:var(--muted);">${formatRp(it.unitPrice)} / ${escapeHtml(it.unitLabel)}</div>
        </div>
        <div style="display:flex; align-items:center; gap:8px;">
          <button class="qty-btn" style="width:28px;height:28px;" onclick="changeQty(${it.productId}, -1)">-</button>
          <span style="font-weight:700;">${it.quantity}</span>
          <button class="qty-btn plus" style="width:28px;height:28px;" onclick="changeQty(${it.productId}, 1)">+</button>
          <strong style="min-width:68px; text-align:right;">${formatRp(it.subtotal)}</strong>
        </div>
      </div>`
    )
    .join('');
}

function renderSessionBox() {
  const box = document.getElementById('session-box');
  box.classList.add('hidden');
}

document.getElementById('open-cart-btn').addEventListener('click', () => {
  renderCartModal();
  document.getElementById('cart-modal').classList.remove('hidden');
});

document.getElementById('close-cart-btn').addEventListener('click', () => {
  document.getElementById('cart-modal').classList.add('hidden');
});

document.querySelectorAll('.pay-card').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.pay-card').forEach((b) => b.classList.remove('selected'));
    btn.classList.add('selected');
    state.paymentMethod = btn.dataset.method;
  });
});

document.getElementById('submit-order-btn').addEventListener('click', async () => {
  const { items } = getCartItems();
  if (items.length === 0) return;

  if (!state.pendingIdempotencyKey) {
    state.pendingIdempotencyKey = `idem_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  }

  const btn = document.getElementById('submit-order-btn');
  btn.disabled = true;
  btn.textContent = 'Mengirim...';

  try {
    const res = await fetch('/api/customer/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        qrToken,
        sessionToken: localStorage.getItem(sessionKey),
        items: items.map((i) => ({ productId: i.productId, quantity: i.quantity })),
        customerName: document.getElementById('customer-name').value.trim(),
        notes: document.getElementById('order-notes').value.trim(),
        paymentMethod: state.paymentMethod,
        idempotencyKey: state.pendingIdempotencyKey
      })
    });
    const data = await res.json();
    if (!res.ok) {
      toast(data.error || 'Gagal mengirim pesanan.', 'error');
      return;
    }

    if (data.sessionToken) {
      localStorage.setItem(sessionKey, data.sessionToken);
    }

    state.cart = {};
    state.pendingIdempotencyKey = null;
    document.getElementById('customer-name').value = '';
    document.getElementById('order-notes').value = '';
    document.getElementById('cart-modal').classList.add('hidden');

    document.getElementById('success-order-num').textContent = data.order.order_number;
    document.getElementById('success-instruction').innerHTML =
      `Silakan tunggu di meja Anda sampai pesanan selesai disiapkan. Setelah jadi, Anda akan <strong>dipanggil sesuai nomor meja</strong> untuk membayar tunai (CASH) di kasir sebesar <strong>${formatRp(data.order.total_amount)}</strong> sekaligus mengambil makanan/minuman.`;
    document.getElementById('success-modal').classList.remove('hidden');

    await loadTableData();
  } finally {
    btn.disabled = false;
    btn.textContent = 'KONFIRMASI & KIRIM PESANAN';
  }
});

document.getElementById('close-success-btn').addEventListener('click', () => {
  document.getElementById('success-modal').classList.add('hidden');
});

loadTableData();
setInterval(loadTableData, 10000);
