-- 003: what sign-in needs beyond accounts: one-time codes, rate limits, audit.
-- ADR-0004 (sign-in methods), ADR-0007 (abuse controls).

-- Sign-in codes (WhatsApp or email) and emailed links (verify email, reset password).
-- Only a SHA-256 of the secret is stored: a database leak must not hand out
-- working codes or reset links. MarketX kept reset tokens in plain text.
create table one_time_codes (
  id          uuid primary key default gen_random_uuid(),
  purpose     text not null check (purpose in ('signin', 'verify_email', 'reset_password')),
  -- Who it was sent to: E.164 phone or lowercased email.
  target      text not null,
  -- Known only when the target already had an account at send time.
  account_id  uuid references accounts (id) on delete cascade,
  secret_hash bytea not null,
  -- Wrong guesses against THIS code. At the limit the code is dead, so a
  -- 6-digit code can't be brute-forced however many IPs are used.
  attempts    int not null default 0,
  expires_at  timestamptz not null,
  consumed_at timestamptz,
  created_at  timestamptz not null default now()
);

-- "The live code for this phone or email": newest first.
create index one_time_codes_target on one_time_codes (purpose, target, created_at desc);
-- Emailed links are looked up by their hash.
create unique index one_time_codes_secret on one_time_codes (secret_hash);
create index one_time_codes_expires_at on one_time_codes (expires_at);

-- Fixed-window counters with lockout, shared by every Eigen instance.
-- Postgres, not Redis: Eigen has no Redis, and MarketX's Upstash quota already
-- ran out once (2026-08-30). One row per key, e.g. "login:id:+234..." or
-- "otp-send:ip:1.2.3.4".
create table rate_limits (
  key          text primary key,
  count        int not null,
  window_start timestamptz not null,
  locked_until timestamptz
);
create index rate_limits_window_start on rate_limits (window_start);

-- Append-only record of security events, for support ("why can't I log
-- in?") and for spotting attacks. Never holds passwords, codes or tokens.
create table audit_events (
  id          bigint generated always as identity primary key,
  event       text not null,           -- e.g. 'login_failed', 'otp_sent', 'google_linked'
  account_id  uuid references accounts (id) on delete set null,
  identifier  text,                    -- what was typed (email/phone), may match no account
  ip          text,
  user_agent  text,
  detail      text,
  created_at  timestamptz not null default now()
);
create index audit_events_account on audit_events (account_id, created_at desc);
create index audit_events_created_at on audit_events (created_at);
