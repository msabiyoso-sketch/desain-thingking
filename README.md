# Wedangan Talok'an — Sistem Pemesanan QR Code & Kasir

Website operasional warung berbasis QR Code untuk **Wedangan Talok'an** menggunakan **Node.js**, **Express**, dan database relasional **SQLite** (`node:sqlite`).

## Fitur Utama
- **Hanya 2 Akses**: `CUSTOMER` (tanpa login, akses via QR Code meja `/m/:qrToken`) dan `KASIR` (login di `/kasir` dengan hak pengelolaan penuh). Tidak ada halaman admin terpisah.
- **10 QR Code Unik Permanen**: `MEJA 01` – `MEJA 10` menggunakan token kriptografis unik yang tersimpan di database.
- **Sistem Sesi Meja (Table Session)**: Pesanan tambahan dari meja yang sama otomatis masuk ke sesi aktif hingga tagihan dibayar lunas dan sesi ditutup oleh kasir.
- **Validasi Backend Ketat**: Harga selalu dihitung di server, menu tanpa harga (misal `Donat` & `Piscok`) tidak bisa dipesan sebelum kasir mengatur harga, serta proteksi terhadap pesanan ganda (*idempotency*), SQL injection, XSS, dan CSRF.
- **Pembayaran CASH & QRIS + Persiapan Per Item**: Hitung kembalian otomatis, konfirmasi QRIS kasir, dan pelacakan status persiapan per item (`Sedang dibakar` khusus sate, `Siap disajikan`, hingga `SELESAI`).

---

## Cara Instalasi & Menjalankan

1. **Install dependensi** (pastikan Node.js v22+ atau v24+ terpasang):
   ```bash
   npm install
   ```

2. **Jalankan server**:
   ```bash
   npm start
   ```
   Database SQLite akan otomatis dibuat di `database/wedangan.db` lengkap dengan tabel relasional, 4 kategori, 13 menu awal, dan 10 meja QR Code.

3. **Login Kasir Pertama**:
   - Buka browser: `http://localhost:3000/kasir`
   - Username default: **`kasir`**
   - Password default: **`kasir123`**
   - Anda dapat menambah akun kasir baru di tab **Pengaturan** pada dashboard kasir.

4. **Mengatur Harga Menu Camilan & Mencetak QR Code**:
   - Masuk ke tab **Manajemen Menu** untuk mengisi harga `Donat` dan `Piscok (Pisang Cokelat)`.
   - Masuk ke tab **Meja & QR Code**, lalu klik **Cetak / Simpan PDF Semua QR** (atau **QR PNG** per meja) untuk ditempel di masing-masing meja.

---

## Pengujian Otomatis
Jalankan seluruh 20 skenario pengujian terintegrasi:
```bash
npm test
```
