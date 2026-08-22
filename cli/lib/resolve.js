/* ============================================================
 * resolve.js — turn @handle into a Dogecoin address
 *
 * The mapping lives in public DNS, following the shape BIP-353 defined
 * for Bitcoin:
 *
 *     vince.user._doge-payment.dogefundme.com  TXT  "dogecoin:D8x…"
 *
 * DNS rather than a database on purpose. A database mapping is a SECRET
 * one operator controls, and whoever controls it controls where the
 * money goes -- silently. A DNS record is public: anyone can dig it,
 * anyone can mirror it, and a change is visible to the world. It removes
 * the operator as a thing you have to trust rather than asking you to
 * trust them more.
 *
 * HONEST LIMITATION: BIP-353 requires DNSSEC validation to the root, and
 * Node's stub resolver does not validate DNSSEC. So this trusts the
 * resolver it was given. That is why the CLI always prints the resolved
 * address before rendering a QR -- the human is the last check.
 * ============================================================ */
'use strict';

var dns = require('dns').promises;
var doge = require('./doge.js');

var DEFAULT_DOMAIN = 'dogefundme.com';

function recordName(handle, domain) {
  return handle + '.user._doge-payment.' + domain;
}

/**
 * Resolve an input to an address.
 * Accepts: a raw address, @handle, handle, or handle@domain.
 * Returns { ok, address, via, record } or { ok:false, error }.
 */
async function resolve(input, opts) {
  opts = opts || {};
  var raw = String(input || '').trim();
  if (!raw) return { ok: false, error: 'nothing to resolve' };

  // 1. A raw address needs no lookup.
  if (doge.looksLikeAddress(raw)) {
    var v = doge.validateAddress(raw);
    if (!v.ok) return { ok: false, error: v.error };
    return { ok: true, address: raw, via: 'address' };
  }

  // 1b. Address-shaped but not Dogecoin. Say so plainly rather than
  //     letting it fall through and complain about handle syntax --
  //     someone pasting a BTC address needs to know it is a BTC address.
  if (/^[13bc1a-zA-Z0-9]{26,62}$/.test(raw) && !/^@/.test(raw) && raw.indexOf('.') === -1) {
    if (/^(1|3)[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(raw))
      return { ok: false, error: 'that is a Bitcoin address — this sends Dogecoin, and they are not interchangeable' };
    if (/^bc1[a-z0-9]{20,}$/i.test(raw))
      return { ok: false, error: 'that is a Bitcoin bech32 address — this sends Dogecoin' };
    if (/^0x[0-9a-fA-F]{40}$/.test(raw))
      return { ok: false, error: 'that is an Ethereum address — this sends Dogecoin' };
    if (/^L[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(raw))
      return { ok: false, error: 'that looks like a Litecoin address — this sends Dogecoin' };
  }

  // 2. Otherwise treat it as a handle.
  var handle = raw.replace(/^@/, '');
  var domain = opts.domain || DEFAULT_DOMAIN;
  if (handle.indexOf('@') > -1) {
    var parts = handle.split('@');
    handle = parts[0];
    domain = parts[1];
  }
  if (!/^[a-z0-9-]{1,32}$/i.test(handle))
    return { ok: false, error: '"' + raw + '" is neither a Dogecoin address nor a valid handle' };

  var name = recordName(handle.toLowerCase(), domain);
  var records;
  try {
    records = await dns.resolveTxt(name);
  } catch (e) {
    if (e.code === 'ENOTFOUND' || e.code === 'ENODATA')
      return { ok: false, error: 'no payment record published for @' + handle + ' at ' + domain };
    return { ok: false, error: 'DNS lookup failed: ' + (e.code || e.message) };
  }

  // TXT records arrive as arrays of chunks; rejoin each.
  var joined = (records || []).map(function (chunks) { return chunks.join(''); });
  var uri = joined.find(function (t) { return /^dogecoin:/i.test(t); });
  if (!uri)
    return { ok: false, error: 'record found but it contains no dogecoin: URI' };

  var address = uri.replace(/^dogecoin:/i, '').split('?')[0].trim();
  var valid = doge.validateAddress(address);
  if (!valid.ok)
    return { ok: false, error: 'published address is invalid (' + valid.error + ')' };

  return { ok: true, address: address, via: 'dns', record: name, handle: handle, domain: domain };
}

module.exports = { resolve: resolve, recordName: recordName, DEFAULT_DOMAIN: DEFAULT_DOMAIN };
