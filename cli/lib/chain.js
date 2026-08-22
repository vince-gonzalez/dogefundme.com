/* ============================================================
 * chain.js — read the public Dogecoin ledger
 *
 * Read-only, and that is the entire security story. Looking up what
 * arrived at an address needs no key, no auth and no permission,
 * because the ledger is public. There is nothing here to steal.
 *
 * Uses BlockCypher's free tier. No token needed at this volume; the
 * documented anonymous limits are ~3 requests/second and 100/hour, and
 * the poll interval below stays well inside that.
 * ============================================================ */
'use strict';

var API = 'https://api.blockcypher.com/v1/doge/main/addrs/';
var KOINU = 1e8;              // 1 DOGE = 100,000,000 koinu
var POLL_MS = 15000;          // polite, and well under the hourly cap

function fromKoinu(n) {
  return (Number(n) || 0) / KOINU;
}

/** Format a DOGE amount without exponent notation or trailing noise. */
function fmt(doge) {
  var s = doge.toFixed(8).replace(/0+$/, '').replace(/\.$/, '');
  var parts = s.split('.');
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return parts.join('.');
}

async function fetchAddress(address, opts) {
  opts = opts || {};
  var url = API + encodeURIComponent(address) + '?limit=' + (opts.limit || 20);
  var res;
  try {
    res = await fetch(url, { headers: { 'Accept': 'application/json' } });
  } catch (e) {
    return { ok: false, error: 'could not reach the explorer (' + e.message + ')' };
  }
  if (res.status === 429)
    return { ok: false, error: 'explorer rate limit reached — try again in a minute' };
  if (!res.ok)
    return { ok: false, error: 'explorer returned HTTP ' + res.status };

  var data;
  try { data = await res.json(); }
  catch (e) { return { ok: false, error: 'explorer returned unreadable data' }; }

  // Incoming transactions only: a txref with a positive value that this
  // address received. BlockCypher marks spends with tx_input_n > -1.
  var refs = []
    .concat(data.txrefs || [])
    .concat(data.unconfirmed_txrefs || []);

  var incoming = refs
    .filter(function (t) { return t && t.tx_input_n === -1 && Number(t.value) > 0; })
    .map(function (t) {
      return {
        txid: t.tx_hash,
        doge: fromKoinu(t.value),
        confirmations: Number(t.confirmations) || 0,
        block: t.block_height && t.block_height > 0 ? t.block_height : null,
        at: t.confirmed || t.received || null
      };
    });

  return {
    ok: true,
    address: data.address || address,
    balance: fromKoinu(data.final_balance),
    received: fromKoinu(data.total_received),
    txCount: Number(data.n_tx) || 0,
    incoming: incoming
  };
}

/**
 * Watch for a NEW incoming payment. Seeds with what is already there so
 * an existing balance never reads as an arrival, then polls.
 * onTick(elapsedSeconds) is called between polls so a caller can animate.
 */
async function watchForPayment(address, opts) {
  opts = opts || {};
  var timeoutMs = opts.timeoutMs || 15 * 60 * 1000;
  var expect = opts.expect || null;      // DOGE amount, optional
  var onTick = opts.onTick || function () {};

  var seed = await fetchAddress(address);
  if (!seed.ok) return seed;
  var seen = {};
  seed.incoming.forEach(function (t) { seen[t.txid] = true; });

  var started = Date.now();
  while (Date.now() - started < timeoutMs) {
    await new Promise(function (r) { setTimeout(r, POLL_MS); });
    onTick(Math.round((Date.now() - started) / 1000));

    var now = await fetchAddress(address);
    if (!now.ok) continue;               // transient; keep waiting

    var fresh = now.incoming.filter(function (t) { return !seen[t.txid]; });
    if (!fresh.length) continue;

    var match = expect
      ? fresh.find(function (t) { return Math.abs(t.doge - expect) < 1e-8; })
      : fresh[0];
    if (match) return { ok: true, payment: match, balance: now.balance };

    // Something arrived, but not the amount we were told to expect.
    return { ok: true, payment: fresh[0], balance: now.balance, mismatch: !!expect };
  }
  return { ok: false, error: 'timeout', timedOut: true };
}

module.exports = {
  fetchAddress: fetchAddress,
  watchForPayment: watchForPayment,
  fmt: fmt,
  fromKoinu: fromKoinu,
  POLL_MS: POLL_MS
};
