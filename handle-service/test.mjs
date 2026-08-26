/* ============================================================
 * test.mjs — exercise the worker without touching real DNS
 *
 * Stubs D1 with an in-memory SQL-ish shim and intercepts fetch so the
 * Cloudflare API is never called. Everything else is the real code
 * path, including the real PBKDF2 and the real address validation.
 *
 *   node test.mjs
 * ============================================================ */
import worker from './src/index.js';

const REAL_ADDR  = 'DSAQHCp2SagQx2yj374tatqeWFaDvVsZ5M';
const OTHER_ADDR = 'DH5yaieqoZN36fDVciNyRueRGvGLR3mr7L';
const TYPO_ADDR  = 'DSAQHCp2SagQx2yj374tatqeWFaDvVsZ5m';
const BTC_ADDR   = '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa';

// ---- in-memory D1 shim -------------------------------------------------
function makeDB() {
  const handles = new Map();
  const attempts = [];
  const reserved = new Set(['admin', 'dogefundme', 'support', 'www']);

  const stmt = (sql) => {
    let args = [];
    const api = {
      bind(...a) { args = a; return api; },
      async first() {
        if (/from reserved/.test(sql)) return reserved.has(args[0]) ? { handle: args[0] } : null;
        if (/count\(\*\) as n from attempts/.test(sql)) {
          const [src, since] = args;
          return { n: attempts.filter(a => a.source_hash === src && !a.succeeded && a.at >= since).length };
        }
        if (/from handles/.test(sql)) return handles.get(args[0]) ?? null;
        return null;
      },
      async run() {
        if (/^insert into attempts/.test(sql)) {
          attempts.push({ handle: args[0], source_hash: args[1], succeeded: !!args[2], at: args[3] });
        } else if (/^insert into handles/.test(sql)) {
          const [handle, address, dns_record_id, pin_hash, pin_salt, pin_iterations, created_at, updated_at] = args;
          handles.set(handle, { handle, address, dns_record_id, pin_hash, pin_salt, pin_iterations,
                                failed_attempts: 0, locked_until: null, created_at, updated_at });
        } else if (/^update handles set failed_attempts = 0/.test(sql)) {
          const r = handles.get(args[0]); if (r) { r.failed_attempts = 0; r.locked_until = null; }
        } else if (/^update handles set failed_attempts = \?/.test(sql)) {
          const r = handles.get(args[2]); if (r) { r.failed_attempts = args[0]; r.locked_until = args[1]; }
        } else if (/^update handles set address/.test(sql)) {
          const r = handles.get(args[3]); if (r) { r.address = args[0]; r.dns_record_id = args[1]; r.updated_at = args[2]; }
        } else if (/^delete from handles/.test(sql)) {
          handles.delete(args[0]);
        }
        return { success: true };
      },
    };
    return api;
  };
  return { prepare: stmt, _handles: handles, _attempts: attempts };
}

// ---- stub the Cloudflare API ------------------------------------------
let dnsCalls = [];
globalThis.fetch = async (url, init = {}) => {
  dnsCalls.push({ url: String(url), method: init.method ?? 'GET' });
  const id = 'rec_' + (dnsCalls.length);
  if (String(url).includes('/dns_records?')) {
    return new Response(JSON.stringify({ success: true, result: [] }), { status: 200 });
  }
  return new Response(JSON.stringify({ success: true, result: { id } }), { status: 200 });
};

const env = {
  DB: makeDB(),
  PIN_SECRET: 'test-secret',
  CF_API_TOKEN: 'test-token',
  CF_ZONE_ID: 'test-zone',
  ZONE_NAME: 'dogefundme.com',
};

// Exercise the REAL mount point: the worker is routed at /h/*, so every
// request arrives with that prefix. Testing bare paths hid a bug where
// every endpoint 404'd in production.
const call = async (method, path, body) => {
  const res = await worker.fetch(new Request('https://dogefundme.com/h' + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.9' },
    body: body ? JSON.stringify(body) : undefined,
  }), env);
  return { status: res.status, body: await res.json() };
};

let pass = 0, fail = 0;
function check(label, cond, detail) {
  if (cond) { pass++; console.log('  PASS  ' + label); }
  else { fail++; console.log('  FAIL  ' + label + (detail ? '  → ' + JSON.stringify(detail) : '')); }
}

console.log('\n— availability —');
check('unclaimed handle is available', (await call('GET', '/check/vince')).body.available === true);
check('reserved handle is not', (await call('GET', '/check/admin')).body.available === false);
check('bad format rejected', (await call('GET', '/check/-nope')).status === 400);

console.log('\n— claim —');
let r = await call('POST', '/claim', { handle: 'vince', pin: 'correct-horse', address: REAL_ADDR });
check('claim succeeds', r.status === 201 && r.body.ok === true, r.body);
check('record name is the spec shape', r.body.record === 'vince.user._doge-payment.dogefundme.com', r.body.record);
check('DNS write was issued', dnsCalls.some(c => c.method === 'POST'));
check('handle now unavailable', (await call('GET', '/check/vince')).body.available === false);

r = await call('POST', '/claim', { handle: 'vince', pin: 'x'.repeat(8), address: OTHER_ADDR });
check('cannot claim a taken handle', r.status === 409, r.body);

r = await call('POST', '/claim', { handle: 'admin', pin: 'x'.repeat(8), address: REAL_ADDR });
check('cannot claim a reserved handle', r.status === 403, r.body);

console.log('\n— address validation happens BEFORE any DNS write —');
const before = dnsCalls.length;
r = await call('POST', '/claim', { handle: 'typo', pin: 'x'.repeat(8), address: TYPO_ADDR });
check('typo address refused', r.status === 400 && /checksum/.test(r.body.error), r.body);
r = await call('POST', '/claim', { handle: 'btc', pin: 'x'.repeat(8), address: BTC_ADDR });
check('bitcoin address refused by name', r.status === 400 && /Bitcoin/.test(r.body.error), r.body);
check('no DNS call made for invalid addresses', dnsCalls.length === before, dnsCalls.length - before);

console.log('\n— update —');
r = await call('POST', '/update', { handle: 'vince', pin: 'correct-horse', address: OTHER_ADDR });
check('update with correct PIN', r.status === 200 && r.body.address === OTHER_ADDR, r.body);
r = await call('POST', '/update', { handle: 'vince', pin: 'wrong-pin-here', address: REAL_ADDR });
check('update with wrong PIN refused', r.status === 401, r.body);
check('address unchanged after failed update', env.DB._handles.get('vince').address === OTHER_ADDR);

console.log('\n— enumeration —');
const missing = await call('POST', '/update', { handle: 'nobodyhere', pin: 'wrong-pin-here', address: REAL_ADDR });
const wrongpin = await call('POST', '/update', { handle: 'vince', pin: 'wrong-pin-here', address: REAL_ADDR });
check('unknown handle and wrong PIN are indistinguishable',
  missing.status === wrongpin.status && missing.body.error === wrongpin.body.error,
  { missing: missing.body, wrongpin: wrongpin.body });

console.log('\n— lockout —');
for (let i = 0; i < 5; i++) await call('POST', '/update', { handle: 'vince', pin: 'nope-nope-nope', address: REAL_ADDR });
r = await call('POST', '/update', { handle: 'vince', pin: 'correct-horse', address: REAL_ADDR });
check('correct PIN refused while locked', r.status === 429, r.body);

console.log('\n— release —');
env.DB._handles.get('vince').locked_until = null;
env.DB._handles.get('vince').failed_attempts = 0;
r = await call('POST', '/release', { handle: 'vince', pin: 'correct-horse' });
check('release succeeds', r.status === 200 && r.body.released === true, r.body);
check('DNS record deleted', dnsCalls.some(c => c.method === 'DELETE'));
check('handle available again', (await call('GET', '/check/vince')).body.available === true);

console.log('\n— misconfiguration —');
const bad = await worker.fetch(new Request('https://dogefundme.com/check/x'), { DB: env.DB, ZONE_NAME: 'x' });
check('fails closed without secrets', bad.status === 500);

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
