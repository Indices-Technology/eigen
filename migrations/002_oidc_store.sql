-- 002: storage for oidc-provider's short-lived protocol state.
-- ADR-0001.
--
-- oidc-provider persists ~a dozen kinds of record (Session, Interaction,
-- AuthorizationCode, AccessToken, RefreshToken, Grant, ...). It talks to
-- storage through an "adapter" with a fixed interface: upsert, find,
-- findByUid, findByUserCode, consume, destroy, revokeByGrantId. It never
-- queries by anything else, so one generic table covers every kind.
-- The adapter that uses this table is written at the provider step.

create table oidc_payloads (
  -- Which kind of record ("Session", "AuthorizationCode", ...).
  kind        text not null,
  id          text not null,

  -- The record itself. Opaque to us; the library owns its shape.
  payload     jsonb not null,

  -- Lookup keys the adapter interface needs:
  grant_id    text,        -- revokeByGrantId: logout kills every token of a grant
  uid         text,        -- findByUid: sessions are found by their cookie uid
  user_code   text,        -- findByUserCode: device flow (unused for now)

  -- Set when a one-time record is used. An authorization code presented
  -- twice means it was stolen; the library then revokes the whole grant.
  consumed_at timestamptz,
  expires_at  timestamptz,

  primary key (kind, id)
);

create index oidc_payloads_grant_id on oidc_payloads (grant_id) where grant_id is not null;
create unique index oidc_payloads_uid on oidc_payloads (uid) where uid is not null;
create index oidc_payloads_expires_at on oidc_payloads (expires_at);
