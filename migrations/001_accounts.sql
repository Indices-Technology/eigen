-- 001: who a person is, and the outside identities that prove it.
-- ADR-0002 (Eigen owns its data), ADR-0004 (sign-in methods, linking rules).

-- One row per person. Deliberately thin: no username, avatar or roles.
-- Those belong to each app (ADR-0002).
create table accounts (
  -- Copied accounts keep their MarketX Profile.id, so `sub` matches what every
  -- app already stores. New accounts get a random UUID.
  id                uuid primary key default gen_random_uuid(),

  -- Nullable: a phone-only account has no email. MarketX filled these with
  -- placeholders like phone_234...@phone.marketx.africa; the import turns those
  -- back into NULL. Stored lowercased so the unique index means "same mailbox".
  email             text unique check (email = lower(email)),
  email_verified_at timestamptz,

  -- E.164 (+2348012345678). The check is a shape test, not full validation.
  phone             text unique check (phone ~ '^\+[1-9][0-9]{6,14}$'),
  phone_verified_at timestamptz,

  -- NULL means "no password set", e.g. a Google-only user. MarketX stored a
  -- random hash instead, which hides that fact. argon2id, PHC string format.
  password_hash     text,

  -- Account-wide stop (compromise, legal request). App-level bans stay in apps.
  disabled_at       timestamptz,

  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),

  -- An account nobody can be contacted on is an account nobody can recover.
  constraint accounts_contactable check (email is not null or phone is not null)
);

-- A provider's proof that it knows this person (Google today).
create table identities (
  id           uuid primary key default gen_random_uuid(),
  account_id   uuid not null references accounts (id) on delete cascade,

  -- Widening this list is a migration, which is the point: adding a provider
  -- is a decision (ADR), not a config tweak.
  provider     text not null check (provider in ('google')),

  -- The provider's permanent user ID (Google's `sub`). Never the email:
  -- emails change and can be reassigned, `sub` does not.
  subject      text not null,

  -- Email the provider reported when linked. Audit only, never used to match.
  email        text,

  created_at   timestamptz not null default now(),
  last_used_at timestamptz,

  -- One Google account maps to exactly one Eigen account.
  unique (provider, subject)
);

-- "Which providers is this account linked to?" (account settings, unlinking).
create index identities_account_id on identities (account_id);
