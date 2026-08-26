/* ============================================================
 * dns.js — write the TXT record through the Cloudflare API
 *
 * This is the only part of the service that actually publishes
 * anything. Everything a payer reads comes from the record written
 * here; the database only decides who is allowed to write it.
 *
 * The record shape follows the Payment Identity Resolution draft, which
 * follows BIP-353:
 *     <handle>.user._doge-payment.<zone>   TXT   "dogecoin:D8x…"
 * ============================================================ */

const API = 'https://api.cloudflare.com/client/v4';

function recordName(handle, zone) {
  return `${handle}.user._doge-payment.${zone}`;
}

async function cf(env, path, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    headers: {
      Authorization: `Bearer ${env.CF_API_TOKEN}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });
  let body;
  try { body = await res.json(); } catch { body = null; }
  if (!res.ok || !body?.success) {
    const msg = body?.errors?.[0]?.message ?? `HTTP ${res.status}`;
    throw Object.assign(new Error(`Cloudflare DNS: ${msg}`), { cfStatus: res.status });
  }
  return body.result;
}

/** Find an existing record for this handle, if any. */
export async function findRecord(env, handle) {
  const name = recordName(handle, env.ZONE_NAME);
  const list = await cf(env, `/zones/${env.CF_ZONE_ID}/dns_records?type=TXT&name=${encodeURIComponent(name)}`);
  return list?.[0] ?? null;
}

/**
 * Publish or update the record. Returns the record id.
 *
 * TTL is deliberately short. A long TTL is how long a stale answer can
 * outlive a correction, and a stale payment address is money sent to
 * whoever held the old one. Observed in practice within hours of this
 * system existing.
 */
export async function publish(env, handle, address, existingId) {
  const name = recordName(handle, env.ZONE_NAME);
  // No `comment` field. Cloudflare validates it, and a rejected comment
  // fails the whole write while reads keep working -- which looks like a
  // permissions problem and is not one. Nothing decorative goes in a
  // request that publishes a payment address.
  const body = JSON.stringify({
    type: 'TXT',
    name,
    content: `dogecoin:${address}`,
    ttl: 300,
  });

  if (existingId) {
    const r = await cf(env, `/zones/${env.CF_ZONE_ID}/dns_records/${existingId}`, { method: 'PUT', body });
    return r.id;
  }
  const r = await cf(env, `/zones/${env.CF_ZONE_ID}/dns_records`, { method: 'POST', body });
  return r.id;
}

export async function remove(env, recordId) {
  if (!recordId) return;
  await cf(env, `/zones/${env.CF_ZONE_ID}/dns_records/${recordId}`, { method: 'DELETE' });
}

export { recordName };
