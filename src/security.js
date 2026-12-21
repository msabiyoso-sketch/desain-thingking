const crypto = require('node:crypto');

const SESSION_COOKIE_NAME = 'wt_cashier_session';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 jam

// In-memory session store (cukup untuk single-server operasional warung)
const cashierSessions = new Map();

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(String(password), salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

function generateToken(bytes = 16) {
  return crypto.randomBytes(bytes).toString('hex');
}

function createCashierSession(user) {
  const token = generateToken(24);
  const csrfToken = generateToken(16);
  cashierSessions.set(token, {
    userId: user.id,
    username: user.username,
    fullName: user.full_name,
    role: 'CASHIER',
    csrfToken,
    expiresAt: Date.now() + SESSION_TTL_MS
  });
  return { token, csrfToken };
}

function getCashierSession(token) {
  if (!token) return null;
  const session = cashierSessions.get(token);
  if (!session) return null;
  if (Date.now() > session.expiresAt) {
    cashierSessions.delete(token);
    return null;
  }
  return session;
}

function deleteCashierSession(token) {
  if (token) cashierSessions.delete(token);
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    out[k] = decodeURIComponent(v);
  }
  return out;
}

module.exports = {
  SESSION_COOKIE_NAME,
  hashPassword,
  verifyPassword,
  generateToken,
  createCashierSession,
  getCashierSession,
  deleteCashierSession,
  parseCookies
};
