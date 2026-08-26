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
 * money goes -- silently. A DNS record is public: anyone can query it,
 * anyone can mirror it, and a change is visible to the world.
 *
 * HONEST LIMITATIONS:
 *   - BIP-353 requires DNSSEC validation to the root. Node's stub
 *     resolver does not validate DNSSEC, and neither does this. That is
 *     why the CLI always prints the resolved address before the QR --
 *     the human is the last check.
 *   - The system resolver can serve a STALE answer long after a record
 *     is corrected. Observed within hours of this tool existing: an ISP
 *     cache returned a superseded address while 1.1.1.1 and 8.8.8.8 both
 *     returned the current one. For a payment tool that is a real
 *     hazard, so --dns exists to go around it.
 * ============================================================ */
'use strict';

var dns = require('dns').promises;
var doge = require('./doge.js');

var DEFAULT_DOMAIN = 'dogefundme.com';

// A TTL at or above this is worth surfacing: it is how long a stale
// answer can outlive a correction. Mirrors the spec's §7.5 advice.
var LONG_TTL = 86400;

var DOH = {
  cloudflare: 'https://cloudflare-dns.com/dns-query',
  google: 'https://dns.google/resolve'
};

function recordName(handle, domain) {
  return handle + '.user._doge-payment.' + domain;
}

/**
 * Query TXT over DNS-over-HTTPS.
 *
 * Two things the system resolver cannot give us: a TTL (Node drops it
 * for TXT -- resolveTxt discards it, the {ttl:true} option is ignored
 * for TXT, and resolveAny returns ENOTIMP), and a guarantee of freshness.
 * DoH provides both, at the cost of telling a third party what we looked
 * up. That trade is the user's to make, so it is opt-in.
 */
async function queryDoH(name, provider) {
  var base = DOH[provider];
  var url = base + '?name=' + encodeURIComponent(name) + '&type=TXT';
  var res = await fetch(url, { headers: { Accept: 'application/dns-json' } });
  if (!res.ok) throw Object.assign(new Error('DoH HTTP ' + res.status), { code: 'EDOH' });
  var j = await res.json();
  if (j.Status === 3) return { records: [], ttl: null };      // NXDOMAIN
  if (j.Status !== 0) throw Object.assign(new Error('DoH status ' + j.Status), { code: 'EDOH' });

  var answers = (j.Answer || []).filter(function (a) { return a.type === 16; });
  var records = answers.map(function (a) {
    // Cloudflare wraps the value in quotes; Google does not. A long TXT
    // arrives as several quoted strings that must be concatenated.
    var d = String(a.data);
    var parts = d.match(/"([^"]*)"/g);
    return parts ? [parts.map(function (p) { return p.slice(1, -1); }).join('')] : [d];
  });
  var ttl = answers.length ? answers[0].TTL : null;
  return { records: records, ttl: ttl };
}

/** Query TXT through the system resolver, or a named server. */
async function querySystem(name, server) {
  if (!server) return { records: await dns.resolveTxt(name), ttl: null };
  var r = new dns.Resolver();
  r.setServers([server]);
  return { records: await r.resolveTxt(name), ttl: null };
}

/**
 * Resolve an input to an address.
 * Accepts: a raw address, @handle, handle, or handle@domain.
 * opts.dns — 'cloudflare' | 'google' | an IP address | undefined (system)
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
  //     letting it fall through and complain about handle syntax.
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
  var srv = opts.dns;
  var answer;
  try {
    answer = DOH[srv] ? await queryDoH(name, srv) : await querySystem(name, srv);
  } catch (e) {
    if (e.code === 'ENOTFOUND' || e.code === 'ENODATA')
      return { ok: false, error: 'no payment record published for @' + handle + ' at ' + domain };
    return { ok: false, error: 'DNS lookup failed: ' + (e.code || e.message) };
  }

  var joined = (answer.records || []).map(function (chunks) { return chunks.join(''); });
  if (!joined.length)
    return { ok: false, error: 'no payment record published for @' + handle + ' at ' + domain };

  var uri = joined.find(function (t) { return /^dogecoin:/i.test(t); });
  if (!uri)
    return { ok: false, error: 'record found but it contains no dogecoin: URI' };

  var address = uri.replace(/^dogecoin:/i, '').split('?')[0].trim();
  var valid = doge.validateAddress(address);
  if (!valid.ok) {
    // The most common cause of a bad address from a record that was
    // right a moment ago is a resolver still holding the old copy.
    var hint = srv ? '' :
      '\n    if this record was corrected recently, your resolver may be' +
      '\n    serving a cached copy — retry with  --dns cloudflare';
    return { ok: false, error: 'published address is invalid (' + valid.error + ')' + hint };
  }

  return {
    ok: true,
    address: address,
    via: 'dns',
    record: name,
    handle: handle,
    domain: domain,
    ttl: answer.ttl,
    longTtl: answer.ttl !== null && answer.ttl >= LONG_TTL,
    source: DOH[srv] ? srv : (srv || 'system')
  };
}

module.exports = {
  resolve: resolve,
  recordName: recordName,
  DEFAULT_DOMAIN: DEFAULT_DOMAIN,
  LONG_TTL: LONG_TTL,
  providers: Object.keys(DOH)
};
