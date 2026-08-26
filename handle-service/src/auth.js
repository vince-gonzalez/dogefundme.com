/* ============================================================
 * auth.js — PIN handling and lockout
 *
 * Written against what TipStreams' auth had to be rebuilt into after an
 * audit, rather than repeating the same mistakes and fixing them later:
 *
 *   - PBKDF2 with a per-user salt, not HMAC. HMAC is built to be FAST,
 *     which is the opposite of what a low-entropy secret needs. Unsalted
 *     also means identical PINs produce identical hashes, so the table
 *     leaks which accounts share one.
 *   - Lockout, because unlimited guesses against a 4-digit PIN is not a
 *     credential, it is a delay.
 *   - Constant-time comparison.
 *   - Fail closed when the secret is absent. A default in readable
 *     source is not a secret.
 * ============================================================ */

export const PBKDF2_ITERATIONS = 210000;   // OWASP guidance for PBKDF2-SHA256
export const MAX_FAILURES      = 5;
export const LOCK_MS           = 15 * 60 * 1000;
export const SOURCE_WINDOW_MS  = 15 * 60 * 1000;
export const SOURCE_MAX_FAILS  = 20;

const enc = new TextEncoder();
const toHex = (buf) =>
  Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');

export function randomSaltHex() {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return toHex(b.buffer);
}

export async function hashPin(pin, saltHex, iterations, secret) {
  const salt = Uint8Array.from(saltHex.match(/.{2}/g).map(h => parseInt(h, 16)));
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(pin + secret), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, key, 256);
  return toHex(bits);
}

/** Comparison that does not leak how much of the value matched. */
export function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Identify a caller without storing an IP. A salted digest is enough to
 * count failures from one source and cannot be read back as an address.
 */
export async function sourceHash(request, secret) {
  const ip = request.headers.get('cf-connecting-ip')
    ?? request.headers.get('x-forwarded-for')?.split(',')[0].trim()
    ?? 'unknown';
  const d = await crypto.subtle.digest('SHA-256', enc.encode(ip + '|' + secret));
  return toHex(d).slice(0, 32);
}

/** Has this source failed too often lately, across every handle? */
export async function sourceThrottled(db, src, now) {
  const since = now - SOURCE_WINDOW_MS;
  const row = await db.prepare(
    'select count(*) as n from attempts where source_hash = ? and succeeded = 0 and at >= ?'
  ).bind(src, since).first();
  return (row?.n ?? 0) >= SOURCE_MAX_FAILS;
}

export async function recordAttempt(db, handle, src, succeeded, now) {
  await db.prepare(
    'insert into attempts (handle, source_hash, succeeded, at) values (?, ?, ?, ?)'
  ).bind(handle, src, succeeded ? 1 : 0, now).run();
}

/**
 * Verify a PIN against a stored row, applying and updating lockout.
 * Returns { ok } or { ok:false, status, error }.
 */
export async function verifyAndCount(db, row, pin, secret, now) {
  if (row.locked_until && row.locked_until > now) {
    const mins = Math.ceil((row.locked_until - now) / 60000);
    return { ok: false, status: 429, error: `Too many failed attempts. Locked for ${mins} more minute(s).` };
  }

  const attempt = await hashPin(pin, row.pin_salt, row.pin_iterations, secret);
  if (timingSafeEqual(row.pin_hash, attempt)) {
    await db.prepare(
      'update handles set failed_attempts = 0, locked_until = null where handle = ?'
    ).bind(row.handle).run();
    return { ok: true };
  }

  const fails = (row.failed_attempts ?? 0) + 1;
  const lock  = fails >= MAX_FAILURES ? now + LOCK_MS : null;
  await db.prepare(
    'update handles set failed_attempts = ?, locked_until = ? where handle = ?'
  ).bind(fails, lock, row.handle).run();

  if (lock) return { ok: false, status: 429, error: `Too many failed attempts. Locked for ${LOCK_MS / 60000} minutes.` };
  return { ok: false, status: 401, error: 'Incorrect handle or PIN' };
}
