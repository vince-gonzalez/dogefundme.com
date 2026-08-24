# Payment Identity Resolution

**Version 0.1.0 — draft**
Vince Gonzalez · F-Keys
Status: **Draft.** Not yet implemented by any party other than the author.

> The name *Payment Identity Resolution* (PIR) is a working title. It describes the
> mechanism and is deliberately boring. Substitute a real one before v1.0.

---

## 1. Abstract

This document specifies how a human-readable identity resolves to one or more
payment destinations across unrelated payment rails, using DNS.

A single identity — `vince@example.com` — resolves to a Bitcoin address, a
Lightning offer, an Ethereum address, a Dogecoin address, and a hosted payment
link, independently and in parallel, without any of those systems knowing about
each other.

The specification defines the record format, the resolution algorithm,
multi-rail conflict semantics, and the security obligations of a conforming
client. It defines **no** transport, **no** custody, and **no** settlement. It
answers one question: *given an identity, where does money go?*

---

## 2. Motivation

Name-to-address resolution is solved several times over, and each solution is
sealed inside one rail.

| System | Covers | Does not cover |
|---|---|---|
| ENS | EVM chains | Bitcoin, Lightning, Solana, hosted services |
| BIP-353 | Bitcoin / Lightning | Everything else |
| Lightning Address (LUD-16) | Lightning | Everything else |
| SNS | Solana | Everything else |

A person who accepts money on four rails today publishes four unrelated
identifiers and hopes the payer picks the right one. A payer holding the wrong
asset has no way to ask *"do you also take X?"* short of asking in prose.

The failure this produces is not inconvenience. **Sending to a correct address
on the wrong rail destroys the funds silently**, with no error and no recovery.
Cross-rail ambiguity is a safety problem, not an ergonomics problem.

Three properties are therefore required and are not jointly provided by any
existing system:

1. **Rail-agnostic.** Chains, layer-2 networks, and hosted payment services are
   all destinations. None is privileged.
2. **Publicly auditable.** The mapping is not a database an operator can alter
   silently. Whoever controls a payment mapping controls where money goes; that
   power must be observable.
3. **Explicitly ambiguous.** When an identity resolves on several rails, the
   protocol must say so rather than choosing for the payer.

### 2.1 Why DNS

DNS is not chosen for elegance. It is chosen because it is the only global
namespace that is already delegated, already cached, already federated, and
already owned by the party publishing the identity.

A registry held by one operator makes that operator a silent intermediary: a
change to a record is a change to where money goes, and nobody outside the
operator can see it. A DNS record is queryable by anyone, from anywhere,
without permission. It removes the operator from the trust path rather than
deepening their position in it.

This follows BIP-353, which established the pattern for Bitcoin. This
specification generalises it and is designed to be **compatible with, not a
replacement for**, BIP-353 (§4.4).

---

## 3. Terminology

The key words MUST, MUST NOT, REQUIRED, SHALL, SHALL NOT, SHOULD, SHOULD NOT,
RECOMMENDED, MAY, and OPTIONAL are to be interpreted as described in RFC 2119.

- **Identity** — a `local-part@domain` pair, e.g. `vince@example.com`.
- **Local part** — the portion before `@`.
- **Rail** — a payment network or service capable of receiving value, e.g.
  `bitcoin`, `lightning`, `ethereum`, `paypal`.
- **Destination** — a URI addressing a specific recipient on a rail.
- **Resolver** — software that turns an Identity into a set of Destinations.
- **Payer** — the party sending value. **Payee** — the party receiving it.
- **Conforming client** — an implementation satisfying §9.

---

## 4. Record format

### 4.1 Record name

For an Identity `local-part@domain` and a Rail `rail`, the record name is:

```
<local-part>.user._<rail>-payment.<domain>
```

Example, for `vince@example.com` on Dogecoin:

```
vince.user._doge-payment.example.com
```

The record MUST be a `TXT` record.

The `local-part` MUST be treated case-insensitively and MUST be lowercased
before the query is constructed. Implementations MUST NOT assume DNS
case-insensitivity is preserved by intermediate resolvers.

If the `local-part` is not a valid DNS label after lowercasing, resolution
MUST fail. It MUST NOT be transformed, truncated, or escaped to make it valid.

### 4.2 Record value

The value MUST be a single URI, optionally followed by parameters:

```
<uri>[ ;<key>=<value>]*
```

The URI scheme MUST correspond to the rail in the record name (§4.3). A record
whose URI scheme contradicts its rail label MUST be discarded, not reconciled.

Defined parameters:

| Key | Meaning | Default |
|---|---|---|
| `p` | Priority, integer, lower is preferred | `10` |
| `min` | Minimum accepted amount, decimal, in the rail's primary unit | none |
| `max` | Maximum accepted amount | none |
| `label` | Human-readable label for payer display, UTF-8 | none |
| `exp` | Expiry, RFC 3339 timestamp; the record MUST be ignored after this | none |

Unknown parameters MUST be ignored, not treated as an error. This is the
extension mechanism; a client that rejects unknown parameters will break on
every future revision.

A TXT record split into multiple character-strings MUST be reassembled by
concatenation with no separator, per RFC 1035 §3.3.14.

**Example:**

```
vince.user._doge-payment.example.com.  TXT  "dogecoin:D8x7f…3kq;p=20;label=Doge"
vince.user._bitcoin-payment.example.com. TXT "bitcoin:bc1q…;p=1"
vince.user._paypal-payment.example.com.  TXT "https://paypal.me/vince;p=30"
```

### 4.3 Rail registry

A rail identifier MUST be lowercase ASCII, `[a-z0-9-]{1,32}`.

Initial registry:

| Rail | URI scheme | Notes |
|---|---|---|
| `bitcoin` | `bitcoin:` | BIP-21. See §4.4 |
| `lightning` | `lightning:` | BOLT11 invoice, BOLT12 offer, or LNURL |
| `ethereum` | `ethereum:` | EIP-681. Chain ambiguity applies, see §6.3 |
| `doge` | `dogecoin:` | |
| `litecoin` | `litecoin:` | |
| `monero` | `monero:` | |
| `solana` | `solana:` | Solana Pay |
| `paypal` | `https:` | Hosted. Host MUST be `paypal.me` or `www.paypal.com` |
| `cashapp` | `https:` | Host MUST be `cash.app` |
| `kofi` | `https:` | Host MUST be `ko-fi.com` |

Rails not in this registry MAY be published and MUST be ignored by clients that
do not recognise them. Ignoring an unknown rail is not an error.

For hosted rails, a conforming client MUST verify the URI host against the
registry entry. Without this check, `_paypal-payment` becomes an open redirect
into any origin the publisher chooses, wearing PayPal's name.

### 4.4 Relationship to BIP-353

The `bitcoin` rail is **deliberately identical** to BIP-353. A conforming
resolver querying `_bitcoin-payment` will find and correctly interpret existing
BIP-353 records, and a BIP-353 client will correctly interpret records published
under this specification.

This specification MUST NOT redefine, extend, or constrain the `_bitcoin-payment`
namespace. Where this document and BIP-353 disagree about a Bitcoin record,
**BIP-353 wins.**

This is not politeness. A specification that quietly reinterprets another one's
namespace produces two incompatible readings of the same bytes, and the failure
appears as misdirected money.

---

## 5. Resolution

### 5.1 Algorithm

Given an Identity and a set of rails the payer can actually pay from:

1. Lowercase the local part. Reject if it is not a valid DNS label (§4.1).
2. For each rail, construct the record name (§4.1).
3. Issue the queries. Queries MUST be independent; a failure or absence on one
   rail MUST NOT affect any other. Queries SHOULD be issued in parallel.
4. For each response: reassemble (§4.2), parse, discard records that are
   malformed, scheme-mismatched (§4.2), host-mismatched (§4.3), or expired.
5. Collect surviving Destinations into a result set.

`NXDOMAIN` or `NODATA` for a rail means *this identity does not accept that
rail.* It is a normal, expected outcome and MUST NOT be surfaced as an error.

### 5.2 Ordering

The result set MUST be ordered by ascending `p`. Ties MUST be broken by rail
registry order (§4.3), then lexically by record name, so that two independent
implementations presented with identical DNS data produce identical ordering.

Ordering is a **presentation hint from the payee**. It is not an instruction.

### 5.3 Selection

A conforming client MUST NOT select a Destination on the payer's behalf when
more than one Destination survives resolution.

This is the central safety rule of this specification. When an identity resolves
on several rails, the choice belongs to the payer, who alone knows which asset
they hold, what fees they will accept, and what settlement time they need. A
client that silently picks the first result will, eventually, move someone's
money onto a rail they did not intend.

A client MAY pre-select a Destination as a default **provided the full set
remains visible and the selection is changeable before the payer commits.**

Where the client is not interactive (§9.2), it MUST return the ordered set to
its caller and MUST NOT act on it.

---

## 6. Multi-rail semantics

### 6.1 Multiple records for one rail

A rail MAY have several TXT records — for example a rotating set of addresses.
All valid records MUST be retained and MUST be presented as alternatives on the
same rail. A client MUST NOT concatenate, merge, or arbitrarily choose between
them without payer input.

### 6.2 Disagreement across rails

Rails are independent by construction. Two rails resolving to different
recipients is **not a conflict** and MUST NOT be reported as one. A payee may
legitimately route Bitcoin to self-custody and PayPal to a business account.

### 6.3 Chain ambiguity within a rail

The `ethereum` rail addresses an address format shared by many chains. A bare
`0x…` does not identify a chain, and value sent to the correct address on the
wrong chain is generally unrecoverable.

Therefore: an `ethereum` Destination that does not carry an explicit chain
identifier — via the EIP-681 `@chain_id` field or an equivalent — MUST be
presented to the payer as **chain-unspecified**, and a conforming client MUST
require explicit payer confirmation of the chain before use.

Clients SHOULD prefer records that carry an interoperable address format
(ERC-7930 / ERC-7828) where present.

### 6.4 Absence

An identity that resolves on no rail MUST be reported as *not published*, and
MUST be distinguishable in the client's API from *lookup failed*. Collapsing
these two states causes a payer to interpret a network outage as a deliberate
refusal to accept payment, or the reverse.

---

## 7. Security considerations

### 7.1 Threat model

The asset under attack is the mapping. An attacker who alters where an identity
resolves redirects payments **silently and irreversibly**, and the payer sees an
identity they trust rather than an address they would recognise as wrong. Every
requirement in this section follows from that single fact.

### 7.2 DNSSEC

A resolver SHOULD validate DNSSEC to the root.

A resolver that validates and finds a record in a **signed** zone whose
signature does not verify MUST fail. It MUST NOT fall back to the unsigned
answer. Downgrade-on-failure converts DNSSEC from a protection into a
formality.

A resolver that does **not** validate DNSSEC — the common case for software
using an operating system stub resolver — MUST NOT claim the result is
authenticated, and is subject to §7.3 without exception.

### 7.3 Payer confirmation

Before value is sent, a conforming interactive client MUST display the resolved
Destination in full — not truncated, not abbreviated — and MUST require an
affirmative payer action.

Truncated display (`D8x7…3kq`) is insufficient for confirmation. An attacker
who can alter a mapping can generally produce an address matching a short
prefix and suffix. Abbreviation is acceptable for *listing*; it is not
acceptable for *confirmation*.

### 7.4 Transport

Hosted-rail Destinations MUST use `https:`. A `http:` Destination MUST be
discarded, not upgraded.

### 7.5 Caching

Clients MUST honour DNS TTL and MUST NOT cache a Destination beyond it. A payee
rotating an address after a compromise depends on that expiry being respected.

Clients SHOULD treat a TTL above 86400 seconds as a warning worth surfacing:
a long TTL lengthens the window in which a compromised mapping stays live.

### 7.6 Enumeration

Publishing under this specification makes the mapping public **by design**, and
that is the property that makes the operator untrusted rather than trusted.

It also makes it enumerable. A published identity reveals which rails a person
uses, and for public-ledger rails, an address whose entire balance and history
anyone can read. Implementations MUST make this consequence explicit to a payee
at the moment of publication. A payee who did not understand that publishing an
identity publishes a financial history has not given meaningful consent.

### 7.7 Non-goals

This specification provides no confidentiality, no proof that the payee
controls the destination, no attestation of identity, and no recourse. It maps
a name to a destination. Systems requiring proof of control MUST layer it
above this document.

---

## 8. Publication

A payee publishes by creating TXT records under a domain they control (§4.1).

Publishers SHOULD sign the zone with DNSSEC. Publishers MUST NOT publish a
destination they do not control. Publishers SHOULD set a TTL between 300 and
3600 seconds — long enough to be cached usefully, short enough to rotate after
a compromise.

Where a third party publishes on a payee's behalf under a domain that third
party controls, that third party is a trusted intermediary in the sense of §7.1
and MUST disclose this to the payee. A hosted handle is a convenience, and the
convenience is that someone else can change where your money goes.

---

## 9. Conformance

### 9.1 Resolver

A conforming resolver MUST:

1. Construct record names per §4.1 and lowercase the local part.
2. Query rails independently and treat absence as a normal result (§5.1).
3. Reassemble multi-string TXT records (§4.2).
4. Discard scheme-mismatched (§4.2), host-mismatched (§4.3) and expired records.
5. Ignore unknown parameters and unknown rails without error.
6. Order results deterministically (§5.2).
7. Distinguish *not published* from *lookup failed* (§6.4).
8. Refuse to select among multiple Destinations (§5.3).
9. Discard non-`https:` hosted Destinations (§7.4).
10. Honour TTL (§7.5).

### 9.2 Interactive client

A conforming interactive client MUST satisfy §9.1 and additionally:

11. Display the full Destination and require affirmative confirmation (§7.3).
12. Require explicit chain confirmation for chain-unspecified EVM Destinations (§6.3).
13. Disclose the enumeration consequence at publication time (§7.6).

### 9.3 Non-interactive client

A non-interactive client — a library, an agent, an automated payer — MUST
satisfy §9.1 and MUST return the ordered result set to its caller without
acting on it. Requirements 11 and 12 transfer to whatever layer holds
authority to send.

A non-interactive client MUST NOT represent a resolution as confirmed.

### 9.4 Test vectors

Normative test vectors are **not yet defined.** A specification without them is
not testable, and conformance claims against this version are therefore
provisional. Publishing them is a prerequisite for v1.0.

---

## 10. Versioning

This document is versioned independently of any implementation.

Changes that alter the meaning of an existing valid record are **breaking** and
require a major version. Adding a rail, a parameter, or a conformance
requirement that only constrains clients is **additive** and requires a minor
version.

Records carry no version marker. Versioning lives in this document, and
compatibility is maintained by the rule that unknown rails and unknown
parameters are ignored (§4.2, §4.3). A record published against v0.1.0 must
remain readable by a v2 client, or this specification has failed.

---

## 11. Open questions

Named rather than hidden. Each is a gap a reviewer should attack.

1. **Test vectors** (§9.4). Required before v1.0.
2. **Rail registry governance.** Who adds a rail, and by what process? An
   unowned registry either ossifies or fragments.
3. **Proof of control.** Nothing here proves a payee controls a destination.
   Should a signature layer be specified, or deliberately left out?
4. **Wildcard and subdomain delegation.** Should `*.user._doge-payment` be
   permitted for services issuing many handles? It is convenient and it
   concentrates risk.
5. **Amount negotiation.** `min`/`max` are declarative only. Rails with
   invoice-based flows (Lightning) may need a request/response step this
   document does not define.
6. **Revocation.** TTL expiry is the only mechanism. That may be insufficient
   after a key compromise.
7. **Relationship to ENS and LUD-16.** Should a resolver fall back to those
   when no DNS record exists? Fallback increases coverage and enlarges the
   trust surface. Currently unspecified, deliberately.

---

## 12. References

**Normative**
- RFC 1035 — Domain Names, Implementation and Specification
- RFC 2119 — Key words for use in RFCs
- RFC 3339 — Date and Time on the Internet
- RFC 4033–4035 — DNS Security Extensions
- BIP-21 — Bitcoin URI scheme
- BIP-353 — DNS Payment Instructions
- EIP-681 — URL Format for Transaction Requests

**Informative**
- LUD-16 — Lightning Address
- BOLT 12 — Offers
- ERC-7828 / ERC-7930 — Interoperable Names and Addresses
- Solana Pay specification

---

## Appendix A — Worked example

Payee `vince@example.com` accepts Bitcoin, Dogecoin and PayPal.

```
vince.user._bitcoin-payment.example.com. 3600 IN TXT "bitcoin:bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kygt080;p=1"
vince.user._doge-payment.example.com.    3600 IN TXT "dogecoin:DH5yaieqoZN36fDVciNyRueRGvGLR3mr7L;p=20;label=Doge"
vince.user._paypal-payment.example.com.  3600 IN TXT "https://paypal.me/vince;p=30"
```

A payer holding only Dogecoin resolves and receives one usable Destination.
A payer holding several assets receives three, ordered `bitcoin`, `doge`,
`paypal`, and **chooses** (§5.3).

A payer holding Ethereum receives *not published* for that rail (§6.4) — an
answer, not a failure.

Verify from anywhere:

```
dig +short TXT vince.user._doge-payment.example.com
```

That command is the entire trust model. Anyone can run it, including the payee,
including a journalist, including the payer. Nothing about where this money goes
is private to the operator.

---

*This document is a draft with one implementation and no independent
implementers. It is published to be attacked. Sections 9.4 and 11 list what is
missing; nothing in it should be treated as settled until those close.*
