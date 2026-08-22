/* ============================================================
 * doge.js — address validation and URI building for Dogecoin
 *
 * The validation here is a real base58check, not a regex. A regex will
 * happily pass an address with a typo in the middle, and Dogecoin is
 * irreversible: a QR pointing at a mistyped address sends real money
 * into a hole. The checksum is the only thing that catches that, and it
 * is thirty lines, so there is no excuse for guessing.
 * ============================================================ */
'use strict';

var crypto = require('crypto');

var ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

// Dogecoin mainnet version bytes
var P2PKH = 0x1e;   // 'D...' — ordinary addresses
var P2SH  = 0x16;   // '9...' or 'A...' — multisig / script

var DUST = 0.01;            // below this most nodes will not relay
var MAX_SUPPLY_ISH = 1e12;  // sanity ceiling, not a consensus rule


function base58Decode(str) {
  var bytes = [0];
  for (var i = 0; i < str.length; i++) {
    var value = ALPHABET.indexOf(str[i]);
    if (value === -1) return null;              // not base58
    var carry = value;
    for (var j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) { bytes.push(carry & 0xff); carry >>= 8; }
  }
  // leading '1's are leading zero bytes
  for (var k = 0; k < str.length && str[k] === '1'; k++) bytes.push(0);
  return Buffer.from(bytes.reverse());
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest();
}

/**
 * Validate a Dogecoin address. Returns { ok, type } or { ok:false, error }.
 */
function validateAddress(addr) {
  if (typeof addr !== 'string' || addr.length < 26 || addr.length > 35)
    return { ok: false, error: 'wrong length for a Dogecoin address' };

  var raw = base58Decode(addr);
  if (!raw) return { ok: false, error: 'contains characters that are not base58' };
  if (raw.length !== 25) return { ok: false, error: 'decodes to the wrong size' };

  var payload = raw.subarray(0, 21);
  var checksum = raw.subarray(21);
  var expected = sha256(sha256(payload)).subarray(0, 4);
  if (!checksum.equals(expected))
    return { ok: false, error: 'checksum does not match — likely a typo' };

  var version = payload[0];
  if (version === P2PKH) return { ok: true, type: 'p2pkh' };
  if (version === P2SH)  return { ok: true, type: 'p2sh' };
  return { ok: false, error: 'not a Dogecoin mainnet address (wrong version byte)' };
}

function looksLikeAddress(s) {
  return typeof s === 'string' && /^[D9A][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(s);
}

/**
 * Parse an amount. Dogecoin has 8 decimals; more than that is a mistake,
 * not a rounding problem, so it is rejected rather than silently trimmed.
 */
function parseAmount(input) {
  if (input === undefined || input === null || input === '') return { ok: true, amount: null };
  var s = String(input).trim().replace(/,/g, '');
  if (!/^\d+(\.\d+)?$/.test(s)) return { ok: false, error: 'amount must be a positive number' };
  var decimals = (s.split('.')[1] || '').length;
  if (decimals > 8) return { ok: false, error: 'Dogecoin has 8 decimal places; that has ' + decimals };
  var n = Number(s);
  if (!isFinite(n) || n <= 0) return { ok: false, error: 'amount must be greater than zero' };
  if (n < DUST) return { ok: false, error: 'below the ' + DUST + ' DOGE dust limit — most nodes will not relay it' };
  if (n > MAX_SUPPLY_ISH) return { ok: false, error: 'that is more Dogecoin than exists' };
  return { ok: true, amount: n, text: s };
}

/**
 * Build a BIP-21 style dogecoin: URI. Amount and message are optional.
 */
function buildURI(address, amount, message) {
  var uri = 'dogecoin:' + address;
  var params = [];
  if (amount) params.push('amount=' + amount);
  if (message) params.push('message=' + encodeURIComponent(message));
  if (params.length) uri += '?' + params.join('&');
  return uri;
}

/** Abbreviate for display without hiding the ends, which is what people check. */
function shorten(addr) {
  if (!addr || addr.length < 16) return addr;
  return addr.slice(0, 8) + '…' + addr.slice(-6);
}

module.exports = {
  validateAddress: validateAddress,
  looksLikeAddress: looksLikeAddress,
  parseAmount: parseAmount,
  buildURI: buildURI,
  shorten: shorten,
  DUST: DUST
};
