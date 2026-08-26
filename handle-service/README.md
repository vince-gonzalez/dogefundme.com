# dogefundme handle service

Lets someone claim `@name` under `dogefundme.com` and publish a Dogecoin address to it, without owning a domain.

```
POST /h/claim    { handle, pin, address }
POST /h/update   { handle, pin, address }
POST /h/release  { handle, pin }
GET  /h/check/:handle
GET  /h/resolve/:handle
```

A claim writes a public DNS TXT record:

```
vince.user._doge-payment.dogefundme.com   TXT   "dogecoin:D8x…"
```

That record is what `npx dogefundme @vince` reads. **DNS is the datastore.** The D1 table holds only the thing DNS cannot: who is allowed to change a record.

---

## What this makes us, said plainly

**A trusted intermediary.** The [Payment Identity Resolution draft](../spec/payment-identity-resolution.md) §8 puts it this way: *a hosted handle is a convenience, and the convenience is that someone else can change where your money goes.*

If you own a domain, **publish your own record instead and trust nobody.** `npx dogefundme setup @you <address>` prints exactly what to add. This service exists for people who don't own a domain, and they should know what they're accepting.

Three things limit the damage:

- **The record is public DNS.** We cannot change where a handle points without it being visible to anyone who looks. That is the whole reason for DNS over a private database.
- **We never hold funds, keys, or the ability to spend anything.**
- **Addresses are checksum-validated before publication** — and validated *before* any DNS write, so a bad address never reaches the zone.

---

## Security

Built against what TipStreams' auth had to be rebuilt into after an audit, rather than repeating those mistakes and fixing them later.

| | |
|---|---|
| PIN storage | PBKDF2-SHA256, **210,000 iterations**, 16-byte per-user salt |
| Lockout | 5 failures → 15 minutes |
| Source throttle | 20 failures in 15 minutes, across *all* handles, so one attacker cannot sweep |
| Comparison | constant-time |
| Unknown handle | **byte-identical response to a wrong PIN** — no enumeration |
| Missing config | fails closed |
| Source tracking | salted digest of the IP, never the IP |

Per-handle lockout is deliberately paired with a per-source throttle: locking on handle alone would let anyone lock a victim out of their own handle by failing on purpose.

Reserved handles (`admin`, `support`, `dogefundme`, `wallet`, `verify`…) are unclaimable. Impersonating the service is the one impersonation that matters when the thing being impersonated tells people where to send money.

---

## Deploy

```bash
cd handle-service
npm run db:create          # note the database_id it prints
```

Put that id in `wrangler.toml`, then:

```bash
npm run db:init            # create tables on the remote D1
```

**CF_ZONE_ID is not a secret.** Paste it straight into `wrangler.toml` under
`[vars]`. Find it at Cloudflare → dogefundme.com → Overview → right sidebar
→ Zone ID.

Then exactly **two** secrets. Run them one at a time and read the label
before pasting — they take completely different values:

```bash
npx wrangler secret put PIN_SECRET
```
A random 64-char hex string you generate yourself:
`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`

```bash
npx wrangler secret put CF_API_TOKEN
```
A token from Cloudflare → My Profile → API Tokens → *Edit zone DNS*,
restricted to `dogefundme.com`. **Not** the PIN_SECRET value.

```bash
npm run deploy
```

The worker refuses to serve if `CF_API_TOKEN` equals `PIN_SECRET` or the
zone id is still the placeholder, so a mixup fails loudly at the first
request instead of silently at the first DNS write.

**The API token must be scoped to `Zone:DNS:Edit` on `dogefundme.com` and nothing else.** This worker is internet-facing; a global key here would put every zone on the account behind a PIN.

Rotating `PIN_SECRET` invalidates every existing PIN. There is no recovery path by design — we hold no email, so there is nobody to send a reset to.

---

## Test

```bash
npm test
```

21 checks against an in-memory D1 and a stubbed Cloudflare API: claim, update, release, reserved handles, address validation, enumeration resistance, lockout, and fail-closed configuration. No network, no real DNS.

---

MIT © [F-Keys](https://f-keys.com)
