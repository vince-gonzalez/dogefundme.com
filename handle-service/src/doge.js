/* ============================================================
 * doge.js — Dogecoin address validation, Web Crypto edition
 *
 * A port of the CLI's validator to the Workers runtime, which has no
 * node:crypto. The logic is deliberately identical: a real base58check,
 * not a regex.
 *
 * A regex accepts an address with a typo in the middle. Dogecoin is
 * irreversible, so publishing a mistyped address under a handle sends
 * every future payment for that handle into a hole. This has already
 * caught two bad addresses in practice, so it stays.
 * ============================================================ */

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const P2PKH = 0x1e;   // 'D...'
const P2SH  = 0x16;   // '9...' or 'A...'

function base58Decode(str) {
  const bytes = [0];
  for (const ch of str) {
    const value = ALPHABET.indexOf(ch);
    if (value === -1) return null;
    let carry = value;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) { bytes.push(carry & 0xff); carry >>= 8; }
  }
  for (let k = 0; k < str.length && str[k] === '1'; k++) bytes.push(0);
  return new Uint8Array(bytes.reverse());
}

async function sha256(bytes) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

export async function validateAddress(addr) {
  if (typeof addr !== 'string' || addr.length < 26 || addr.length > 35)
    return { ok: false, error: 'wrong length for a Dogecoin address' };

  const raw = base58Decode(addr);
  if (!raw) return { ok: false, error: 'contains characters that are not base58' };
  if (raw.length !== 25) return { ok: false, error: 'decodes to the wrong size' };

  const payload  = raw.subarray(0, 21);
  const checksum = raw.subarray(21);
  const expected = (await sha256(await sha256(payload))).subarray(0, 4);
  for (let i = 0; i < 4; i++)
    if (checksum[i] !== expected[i])
      return { ok: false, error: 'checksum does not match — likely a typo' };

  const version = payload[0];
  if (version === P2PKH) return { ok: true, type: 'p2pkh' };
  if (version === P2SH)  return { ok: true, type: 'p2sh' };
  return { ok: false, error: 'not a Dogecoin mainnet address (wrong version byte)' };
}

/** Name the chain when someone pastes an address from the wrong one. */
export function wrongChain(s) {
  if (/^(1|3)[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(s)) return 'Bitcoin';
  if (/^bc1[a-z0-9]{20,}$/i.test(s))                return 'Bitcoin (bech32)';
  if (/^0x[0-9a-fA-F]{40}$/.test(s))                return 'Ethereum';
  if (/^L[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(s))     return 'Litecoin';
  return null;
}
