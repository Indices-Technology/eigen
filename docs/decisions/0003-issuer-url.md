# ADR-0003: Issuer is `https://accounts.indicestech.com`

- **Status:** Accepted
- **Date:** 2026-10-30
- **Decision owners:** Joshua

## Context

In OpenID Connect the **issuer** (`iss`) is the URL of the identity provider.
It appears in every ID token, and discovery lives at
`<issuer>/.well-known/openid-configuration`.

Apps identify a user by the pair (`iss`, `sub`), never `sub` alone, because
two providers could both have a user "123". So the issuer is part of every
user's identity in every app. Changing it later looks, to each app, like a
completely new provider with all-new users.

## Options considered

- `accounts.indicestech.com`: matches "Indices Account", the name users see.
- `id.indicestech.com` / `auth.indicestech.com`: common, but say nothing to users.
- A path on an app domain (e.g. `marketx.africa/auth`): ties identity to one
  app, the coupling we are removing.

## Decision

The production issuer is exactly `https://accounts.indicestech.com`: https,
no trailing slash, no path. Local development uses `http://localhost:4200`.
The issuer comes from the `ISSUER` env var and production boot fails if it is
anything else.

## Consequences

- DNS: `accounts` CNAME on Cloudflare to the Eigen Railway service.
- Google OAuth client redirect: `https://accounts.indicestech.com/callback/google`.
- Eigen's session cookie lives on `accounts.indicestech.com` only. Apps never
  see it; they get tokens.

## Revisit triggers

None expected. Treat as permanent.
