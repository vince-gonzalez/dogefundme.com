/* ============================================================
 * dogefundme handle service
 *
 * Lets someone claim @name under dogefundme.com and publish a Dogecoin
 * address to it, without owning a domain.
 *
 * WHAT THIS MAKES US, SAID PLAINLY: a trusted intermediary. The Payment
 * Identity Resolution draft §8 puts it this way -- "a hosted handle is a
 * convenience, and the convenience is that someone else can change where
 * your money goes." Anyone who owns a domain should publish their own
 * record instead and trust nobody. This exists for people who do not.
 *
 * What limits the damage:
 *   - The record is public DNS. We cannot change where a handle points
 *     without it being visible to anyone who looks.
 *   - We never hold funds, keys, or the ability to spend anything.
 *   - Addresses are checksum-validated before they are ever published.
 *
 * Endpoints
 *   GET  /check/:handle   is it available
 *   GET  /resolve/:handle what does it point at (reads our copy; DNS is truth)
 *   POST /claim           { handle, pin, address }
 *   POST /update          { handle, pin, address }
 *   POST /release         { handle, pin }
 * ============================================================ */

import { validateAddress, wrongChain } from './doge.js';
import { publish, remove, findRecord, recordName } from './dns.js';
import {
  PBKDF2_ITERATIONS, randomSaltHex, hashPin, verifyAndCount,
  sourceHash, sourceThrottled, recordAttempt
} from './auth.js';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json',
};
const json = (b, s = 200) => new Response(JSON.stringify(b, null, 2), { status: s, headers: CORS });

const HANDLE_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;

function normalizeHandle(h) {
  return String(h ?? '').toLowerCase().trim().replace(/^@/, '');
}

async function isReserved(db, handle) {
  const r = await db.prepare('select handle from reserved where handle = ?').bind(handle).first();
  return !!r;
}

/** Shared validation for anything that publishes an address. */
async function checkAddress(address) {
  const a = String(address ?? '').trim();
  const chain = wrongChain(a);
  if (chain) return { ok: false, error: `that is a ${chain} address — this publishes Dogecoin` };
  const v = await validateAddress(a);
  if (!v.ok) return { ok: false, error: v.error };
  return { ok: true, address: a };
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });

    // Fail closed rather than run with a guessable secret.
    if (!env.PIN_SECRET || !env.CF_API_TOKEN || !env.CF_ZONE_ID || !env.ZONE_NAME) {
      console.error('handle-service: missing configuration');
      return json({ ok: false, error: 'Service is misconfigured' }, 500);
    }
    // A token that is not a Cloudflare token fails only at the moment of
    // a DNS write, which is long after the person who set it walked away.
    // Say so at the door instead.
    if (env.CF_API_TOKEN === env.PIN_SECRET || env.CF_ZONE_ID === 'PASTE_ZONE_ID_HERE') {
      console.error('handle-service: CF_API_TOKEN or CF_ZONE_ID looks wrong');
      return json({ ok: false, error: 'Service is misconfigured' }, 500);
    }

    const url = new URL(request.url);
    // The worker is mounted at /h/*, so requests arrive as /h/check/x.
    // Strip the mount prefix so routes are written once and stay valid
    // whether this is served under /h or at a root of its own.
    const path = url.pathname
      .replace(/^\/h(?=\/|$)/, '')
      .replace(/\/+$/, '');
    const db = env.DB;
    const now = Date.now();

    try {
      // ---------------------------------------------------------- GET
      if (request.method === 'GET') {
        const check = path.match(/^\/check\/(.+)$/);
        if (check) {
          const handle = normalizeHandle(decodeURIComponent(check[1]));
          if (!HANDLE_RE.test(handle))
            return json({ ok: false, available: false, error: '2-32 characters, letters, numbers and hyphens, starting with a letter or number' }, 400);
          if (await isReserved(db, handle))
            return json({ ok: true, handle, available: false, reason: 'reserved' });
          const row = await db.prepare('select handle from handles where handle = ?').bind(handle).first();
          return json({ ok: true, handle, available: !row, reason: row ? 'taken' : null });
        }

        const res = path.match(/^\/resolve\/(.+)$/);
        if (res) {
          const handle = normalizeHandle(decodeURIComponent(res[1]));
          const row = await db.prepare('select handle, address, updated_at from handles where handle = ?').bind(handle).first();
          if (!row) return json({ ok: false, error: 'not published' }, 404);
          return json({
            ok: true,
            handle: row.handle,
            address: row.address,
            record: recordName(row.handle, env.ZONE_NAME),
            updated_at: row.updated_at,
            note: 'DNS is authoritative. Verify with a TXT lookup of the record above.',
          });
        }

        // Read-only self-check. A misconfigured token otherwise surfaces
        // only as a generic failure at claim time, with the real reason
        // buried in logs nobody can reach mid-setup. Reports Cloudflare's
        // own message, which never contains the token.
        if (path === '/diag') {
          const out = {
            ok: true,
            zone_name: env.ZONE_NAME,
            zone_id_set: !!env.CF_ZONE_ID && env.CF_ZONE_ID !== 'PASTE_ZONE_ID_HERE',
            pin_secret_set: !!env.PIN_SECRET,
            token_set: !!env.CF_API_TOKEN,
            token_is_pin_secret: env.CF_API_TOKEN === env.PIN_SECRET,
          };
          // READ first, then WRITE. Testing only the read is how a
          // diagnostic reports healthy while every claim fails: a
          // Zone:DNS:Read token passes the read probe and cannot
          // publish anything. Check the capability the work needs.
          try {
            await findRecord(env, 'diag-probe-does-not-exist');
            out.dns_read = 'ok';
          } catch (e) {
            out.ok = false;
            out.dns_read = 'FAILED';
            out.dns_error = String(e?.message ?? e);
            out.hint = 'Token cannot read the zone. Check the zone id and that the token is scoped to this zone.';
            return json(out, 500);
          }

          const probe = 'diag-probe';
          try {
            const id = await publish(env, probe, 'DH5yaieqoZN36fDVciNyRueRGvGLR3mr7L', null);
            await remove(env, id);
            out.dns_write = 'ok — token can publish and delete records';
          } catch (e) {
            out.ok = false;
            out.dns_write = 'FAILED';
            out.dns_error = String(e?.message ?? e);
            out.hint = 'Token can READ but not WRITE. It needs Zone → DNS → Edit, '
                     + 'not Zone → DNS → Read. Recreate it with Edit and set it again.';
          }
          return json(out, out.ok ? 200 : 500);
        }

        if (path === '' || path === '/')
          return json({
            ok: true,
            service: 'dogefundme handle service',
            zone: env.ZONE_NAME,
            endpoints: ['GET /check/:handle', 'GET /resolve/:handle', 'GET /diag', 'POST /claim', 'POST /update', 'POST /release'],
            note: 'Hosted handles mean this service can change where your money goes. Own a domain and publish your own record if you would rather trust nobody.',
          });

        return json({ ok: false, error: 'Not found' }, 404);
      }

      if (request.method !== 'POST') return json({ ok: false, error: 'Method not allowed' }, 405);

      let body;
      try { body = await request.json(); }
      catch { return json({ ok: false, error: 'Invalid JSON' }, 400); }

      const handle = normalizeHandle(body.handle);
      const pin = String(body.pin ?? '');
      if (!HANDLE_RE.test(handle))
        return json({ ok: false, error: '2-32 characters, letters, numbers and hyphens, starting with a letter or number' }, 400);
      if (pin.length < 6 || pin.length > 64)
        return json({ ok: false, error: 'PIN must be 6-64 characters' }, 400);

      const src = await sourceHash(request, env.PIN_SECRET);
      if (await sourceThrottled(db, src, now))
        return json({ ok: false, error: 'Too many attempts. Try again later.' }, 429);

      const existing = await db.prepare('select * from handles where handle = ?').bind(handle).first();

      // ------------------------------------------------------- /claim
      if (path === '/claim') {
        if (await isReserved(db, handle)) return json({ ok: false, error: 'Handle not available' }, 403);
        if (existing) return json({ ok: false, error: 'Handle not available' }, 409);

        const addr = await checkAddress(body.address);
        if (!addr.ok) return json({ ok: false, error: addr.error }, 400);

        const salt = randomSaltHex();
        const hash = await hashPin(pin, salt, PBKDF2_ITERATIONS, env.PIN_SECRET);

        // Publish first: if DNS fails there is no half-claimed row to
        // reconcile, and a row without a record is a handle that
        // resolves to nothing while looking claimed.
        const recordId = await publish(env, handle, addr.address, null);

        await db.prepare(
          `insert into handles (handle, address, dns_record_id, pin_hash, pin_salt,
                                pin_iterations, created_at, updated_at)
           values (?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(handle, addr.address, recordId, hash, salt, PBKDF2_ITERATIONS, now, now).run();

        await recordAttempt(db, handle, src, true, now);
        return json({
          ok: true, handle, address: addr.address,
          record: recordName(handle, env.ZONE_NAME),
          verify: `dig +short TXT ${recordName(handle, env.ZONE_NAME)}`,
          note: 'Public by design. Anyone can read this record, including the balance of the address it names.',
        }, 201);
      }

      // ------------------------------------------------ /update, /release
      if (path === '/update' || path === '/release') {
        // Same response whether the handle is missing or the PIN is
        // wrong, so this cannot be used to enumerate claimed handles.
        if (!existing) {
          await hashPin(pin, randomSaltHex(), PBKDF2_ITERATIONS, env.PIN_SECRET); // equalise timing
          await recordAttempt(db, handle, src, false, now);
          return json({ ok: false, error: 'Incorrect handle or PIN' }, 401);
        }

        const auth = await verifyAndCount(db, existing, pin, env.PIN_SECRET, now);
        if (!auth.ok) {
          await recordAttempt(db, handle, src, false, now);
          return json({ ok: false, error: auth.error }, auth.status);
        }
        await recordAttempt(db, handle, src, true, now);

        if (path === '/release') {
          await remove(env, existing.dns_record_id);
          await db.prepare('delete from handles where handle = ?').bind(handle).run();
          return json({ ok: true, handle, released: true });
        }

        const addr = await checkAddress(body.address);
        if (!addr.ok) return json({ ok: false, error: addr.error }, 400);

        // The record may have been changed or removed outside this
        // service; re-find rather than trusting a stored id.
        let recordId = existing.dns_record_id;
        if (!recordId) {
          const found = await findRecord(env, handle);
          recordId = found?.id ?? null;
        }
        recordId = await publish(env, handle, addr.address, recordId);

        await db.prepare(
          'update handles set address = ?, dns_record_id = ?, updated_at = ? where handle = ?'
        ).bind(addr.address, recordId, now, handle).run();

        return json({
          ok: true, handle, address: addr.address,
          record: recordName(handle, env.ZONE_NAME),
          note: 'DNS caches may serve the previous address until the TTL expires.',
        });
      }

      return json({ ok: false, error: 'Not found' }, 404);

    } catch (err) {
      console.error('handle-service:', err?.message ?? err);
      // Never surface Cloudflare's internals to a caller.
      return json({ ok: false, error: 'Request failed' }, 500);
    }
  },
};
