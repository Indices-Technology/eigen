# ADR-0001: Eigen is an OpenID Connect provider built on `oidc-provider`

- **Status:** Accepted
- **Date:** 2026-10-30
- **Decision owners:** Joshua

## Context

MarketX, Dasah, Axioms, ScaleX and Posta all need to know who a user is, and
more apps will follow. Today MarketX issues its own tokens and runs a
hand-rolled OAuth server (`/api/oauth/*`) with one client, Dasah.

Eigen must be usable by apps that do not exist yet, written by people who
have never read Eigen's code. That means the contract between Eigen and an
app has to be a published standard, not something we invent.

## Decision drivers

- Any app connects with an off-the-shelf library, no Eigen-specific code
- Security: login protocols are full of subtle attacks (code interception,
  open redirects, token substitution). Standards already close them.
- We keep control of the login experience (WhatsApp OTP is our main method)
- Small team: low operational burden

## Options considered

### Option A: Keep extending MarketX's hand-rolled OAuth server

Advantages:
- Already exists, one client working.

Disadvantages:
- Not a standard: no discovery, no ID tokens, no PKCE. Every new app needs
  custom integration code.
- Every security property is ours to get right, forever.
- Lives inside MarketX, the opposite of the goal.

### Option B: Hosted or packaged identity product (Keycloak, Zitadel, Logto, Auth0)

Advantages:
- Full admin UI, many features out of the box.

Disadvantages:
- Keycloak: a JVM service to run and tune; heavy for 58 users.
- Zitadel/Logto: WhatsApp OTP needs custom connectors; user import is
  their format, not ours.
- Auth0 and similar: per-user pricing, data outside our control.
- You learn the product's admin screens, not how identity works.

### Option C: `oidc-provider` (panva) inside our own service

`oidc-provider` is a certified OpenID Connect server library for Node. It
implements the protocol: discovery, authorization code + PKCE, tokens,
JWKS, refresh-token rotation, logout. We supply the parts that are ours:
where accounts live, and the login screens ("interactions").

Advantages:
- OpenID Certified; widely used; same author as `jose` and `openid-client`.
- Clean split: library owns protocol correctness, we own users and UI.
- Any OIDC client library works against it.

Disadvantages:
- Built on Koa, Eigen is Express: we mount it as a sub-app.
- Its configuration surface is large; we must understand each option we turn on.
- No admin UI. We build only what we need.

## Decision

Option C. Eigen is an OpenID Connect provider built on `oidc-provider`
(v9, ESM). Apps are ordinary OIDC clients, MarketX included ("client zero").

Supported from the start: authorization code flow with PKCE, refresh tokens
with rotation, RP-initiated logout, discovery, JWKS. Not enabled until a
client needs it: dynamic client registration, device flow, client
credentials, CIBA.

## Consequences

### Positive
- An app integrates with `openid-client` (Node) or AppAuth (Flutter) and a
  client ID. Nothing else.
- MarketX's `/api/oauth/*` server retires once Dasah moves.

### Negative / trade-offs
- Login screens, account storage and the adapter for codes and sessions are
  ours to write and test.

### Risks and mitigations
- Misconfiguration (e.g. leaving a dev-only feature on). Mitigation: every
  enabled feature is listed in one config file with a comment, and production
  boot fails on dev keys or dev clients.

## Revisit triggers

- We need SAML, enterprise SSO, or an admin console for non-engineers.
- Maintaining the interaction screens costs more than a hosted product would.
