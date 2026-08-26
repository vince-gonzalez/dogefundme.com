-- ============================================================
-- dogefundme handle service — D1 schema
--
-- DNS is the datastore. This table holds only the thing DNS cannot:
-- WHO is allowed to change a record. Everything a payer reads comes
-- from the TXT record, not from here.
--
-- The auth columns mirror what tipstreams' ts-login had to be rebuilt
-- into, and for the same reason: whoever controls a handle controls
-- where the money goes, and the credential is a PIN, so brute force is
-- the attack that matters.
-- ============================================================

create table if not exists handles (
  handle          text primary key,
  address         text    not null,
  dns_record_id   text,                       -- Cloudflare record id, for updates
  pin_hash        text    not null,
  pin_salt        text    not null,
  pin_iterations  integer not null,
  failed_attempts integer not null default 0,
  locked_until    integer,                    -- epoch ms
  created_at      integer not null,
  updated_at      integer not null
);

-- Per-source failure tracking, so one attacker sweeping many handles is
-- throttled without letting them lock a victim out of their own handle.
create table if not exists attempts (
  id          integer primary key autoincrement,
  handle      text    not null,
  source_hash text    not null,
  succeeded   integer not null default 0,
  at          integer not null
);

create index if not exists attempts_source_at on attempts (source_hash, at desc);
create index if not exists attempts_handle_at on attempts (handle, at desc);

-- Names that must never be claimable: they would let someone pose as
-- the service itself, which is the one impersonation that matters when
-- the thing being impersonated tells people where to send money.
create table if not exists reserved (
  handle text primary key,
  reason text not null default 'reserved'
);

insert or ignore into reserved (handle, reason) values
  ('www','infrastructure'), ('mail','infrastructure'), ('ns','infrastructure'),
  ('api','infrastructure'), ('admin','impersonation'), ('root','impersonation'),
  ('support','impersonation'), ('help','impersonation'), ('security','impersonation'),
  ('billing','impersonation'), ('payments','impersonation'), ('official','impersonation'),
  ('dogefundme','impersonation'), ('fkeys','impersonation'), ('f-keys','impersonation'),
  ('tipstreams','impersonation'), ('dogecoin','impersonation'), ('doge','impersonation'),
  ('wallet','impersonation'), ('donate','impersonation'), ('refund','impersonation'),
  ('verify','impersonation'), ('claim','impersonation'), ('abuse','infrastructure'),
  ('postmaster','infrastructure'), ('hostmaster','infrastructure'), ('webmaster','infrastructure');
