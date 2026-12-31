# ADR-0008: Access tokens addressed to one API, checked locally by each app

- **Status:** Proposed
- **Date:** 2026-12-29
- **Decision owners:** Joshua

## Context

Eigen answers "who is this person?" for every Indices app. It does that today
with **ID tokens**: after sign-in, an app gets a signed ID token, reads the
user's id, and starts **its own** session. MarketX then issues its own tokens,
ScaleX sets its own cookie, and Posta asks MarketX who owns a MarketX token.

That is enough for a person using one app in a browser. It is not enough for
one app (or Axioms, on the person's behalf) to **call another app's API as that
person**. Today the only token every API accepts is a MarketX token. That
makes MarketX the de-facto identity service, which is the job Eigen was built
to take over, and ScaleX has no way to accept a person's call at all.

Eigen does issue access tokens already, but they are **opaque**: random strings
that only Eigen can look up, valid only at Eigen's own `/userinfo`. No other
app can check them.

Two kinds of token, because they answer different questions:

| | ID token | Access token |
|---|---|---|
| Question it answers | "Who just signed in?" | "May this caller use this API, as this person?" |
| Who reads it | the app that asked for sign-in | the API being called |
| `aud` (audience) | the app's `client_id` | the API's identifier |
| Sent to other APIs? | **Never** | Yes, as `Authorization: Bearer` |

Using an ID token as an API credential is a known mistake: it was addressed to
someone else, and any app that received it could replay it.

## Decision drivers

- Every Indices API (MarketX, Posta, ScaleX, Axioms) must accept the **same
  kind** of token, issued by Eigen, not by MarketX.
- A token stolen from one API must not work at another.
- An API must not need to call Eigen on every request (speed, and Eigen being
  briefly down must not take every app down).
- Standard protocols only, which `oidc-provider` already implements.
- Small team: no new service, no new library in Eigen.

## Options considered

### 1. Keep the MarketX token as the shared credential (do nothing)

Every API keeps asking MarketX "who owns this token?".

- Works today for MarketX, Posta and Dasah.
- Every API depends on MarketX being up, and on MarketX's token format.
- Breaks the Axioms rule that MarketX is a provider, not the identity layer.
- ScaleX still can't take a person's call.

### 2. Opaque tokens + introspection (RFC 7662)

The API sends each token to Eigen's `/token/introspection` and Eigen says
whether it is valid.

- A revoked token stops working **immediately**.
- One extra network call on every request; if Eigen is down, every API is down.
- Each API needs its own client credentials to call introspection.

### 3. One JWT that every API accepts

Eigen signs a JWT access token with no audience, or with all audiences.

- Simple. But a token leaked by any one API (logs, a bug, a compromised
  server) works at **every** API. One weak app weakens all of them.

### 4. JWT access tokens addressed to one API (RFC 8707 + RFC 9068) ← chosen

The app asks for a token **for a specific API**, by naming it in the `resource`
parameter (RFC 8707, "Resource Indicators"). Eigen signs a JWT (RFC 9068,
"JWT Profile for OAuth 2.0 Access Tokens") with `aud` set to that API. The API
checks the signature with Eigen's public keys (ADR-0006) and accepts only
tokens addressed to itself.

- No call to Eigen per request: the check is maths on the token.
- A token stolen from Posta is useless at MarketX: wrong `aud`.
- `oidc-provider` implements both RFCs (`features.resourceIndicators`, on by
  default in v9). No new library.
- Cost: a revoked token keeps working until it expires. See Consequences.

## Decision

**Option 4.** Concretely:

### Step 1. Each API gets a permanent identifier

| API | Resource identifier (`aud`) |
|---|---|
| MarketX | `https://marketx.africa` |
| Posta | `https://posta.indicestech.com` |
| ScaleX | `https://scalex.indicestech.com` |
| Axioms | `https://axioms.indicestech.com` |

*Why URLs:* RFC 8707 requires an absolute URI. A URL we own can't collide with
anyone else's. *Why permanent:* every token and every API checks this exact
string, like the issuer (ADR-0003). It is a **name**, not an address: if an API
moves to another host, the identifier stays.

### Step 2. Eigen describes each API (`getResourceServerInfo`)

Eigen holds a list of known APIs. For each:

- `audience`: the identifier above.
- `accessTokenFormat: 'jwt'`: signed, so the API can check it alone.
- `jwt.sign.alg: 'ES256'`: same key as ID tokens (ADR-0006).
- `accessTokenTTL: 900`: **15 minutes** (see Consequences for why shorter than
  today's 1 hour).
- `scope: 'api'`: one coarse scope for now. It means "act as this person,
  within what this API already allows them". Fine-grained scopes
  (`orders:read`) wait for the first third-party client, when a person needs
  to grant *part* of their access. Roles stay inside each app (ADR-0001 scope).

An unknown `resource` is refused (`invalid_target`). Eigen never mints a token
for an API it doesn't know.

### Step 3. Each client may ask only for APIs it is allowed

Each `CLIENTS` entry gets a `resources` list, e.g. `posta-web` →
`["https://posta.indicestech.com"]`. A client asking for an API not on its list
is refused. *Why:* without this, any registered app could get a token for any
API, and the audience check would protect nothing.

### Step 4. Requests without `resource` behave as today

No `resource` → opaque token, `/userinfo` only. Existing sign-ins (MarketX web
and mobile, ScaleX) keep working unchanged and adopt API tokens when they need
them.

### Step 5. Every API checks tokens the same way

Every API runs the same check, using `jose` (`createRemoteJWKSet` +
`jwtVerify`):

1. **Signature** against Eigen's keys from `https://accounts.indicestech.com/jwks`,
   cached by `jose` and refetched when an unknown `kid` appears (rotation, ADR-0006).
2. **Algorithm** is exactly `ES256`. Never let the token choose: the classic
   attack is a token saying `alg: none` or HS256-with-the-public-key.
3. **Type header** is `at+jwt`. This rejects an ID token presented as an access
   token, even though Eigen signed both with the same key.
4. **`iss`** is exactly `https://accounts.indicestech.com`.
5. **`aud`** is exactly this API's own identifier.
6. **`exp`** is in the future, with at most 30 seconds' clock tolerance.

Then the API maps `sub` to its own user (same id everywhere, ADR-0002) and
applies **its own** rules: account suspended, store owner, role. A valid token
says who is calling; it never says what they may do.

## Consequences

### Positive
- Eigen, not MarketX, is the identity every API trusts.
- APIs keep working through a short Eigen outage (keys are cached).
- Blast radius of a leaked token: one API, 15 minutes.
- Gives Axioms what it needs to act for a person: token exchange (RFC 8693)
  trades the person's token for one addressed to the target API and marked
  "Axioms acting for this person". That needs this ADR first.
- Matches the MCP authorization spec (OAuth 2.1, resource indicators,
  audience-bound tokens), so outside AI agents can connect the standard way.

### Negative / trade-offs
- **A revoked token works until it expires.** Signing out, or suspending an
  account in Eigen, takes up to 15 minutes to reach APIs. That is why the TTL
  drops from 1 hour. Each app still checks its own account status on every
  request, so a MarketX suspension is immediate in MarketX.
- Apps that call APIs need refresh tokens (`offline_access`) to get a new
  access token every 15 minutes.
- One more contract to keep stable: the identifiers in step 1.

### Risks and mitigations
- *An API skips a check* (most commonly `aud`). Mitigation: one shared verify
  function, copied verbatim into each API, with a test that feeds it a token
  for another API, an ID token, an expired token and an HS256 token, and
  expects all four refused.
- *Money moves on a token that was revoked 10 minutes ago.* Mitigation:
  `financial` actions re-check with Eigen (introspection) before running. This
  matches the Axioms risk classes.

## Rollout

1. Eigen: resource list, client allow-lists, 15-minute JWTs. Tests: right
   `aud`, unknown resource refused, client not allowed refused, no `resource`
   still opaque.
2. Shared verify function + its refusal tests.
3. Posta: sign in through Eigen (as ScaleX does) and accept Eigen tokens. This
   must happen **before** MarketX turns on `EIGEN_ONLY`, which ends the
   MarketX password login Posta uses today.
4. ScaleX: accept Eigen tokens for people, alongside its per-business API keys.
5. MarketX: accept Eigen tokens alongside its own while apps move over.
6. Axioms: token exchange (RFC 8693), its own ADR. Axioms must **not** forward
   the person's token: a token addressed to Axioms fails the `aud` check at
   MarketX (correct), and passing on a token addressed to MarketX hides that
   an agent is calling ("token passthrough", forbidden by the MCP
   authorization spec). Axioms trades the person's token for one addressed to
   the target API that records `act: axioms`. `oidc-provider` has no built-in
   token exchange; it is added with `registerGrantType`.

## Revisit triggers

- A third-party client needs only part of a person's access → fine-grained
  scopes.
- Revocation within 15 minutes is not fast enough for some action → introspect
  for that action, or shorten its API's TTL.
- An API cannot use `jose` (another language) → any library that enforces the
  six checks in step 5 is acceptable.

## References

- RFC 8707, Resource Indicators for OAuth 2.0
- RFC 9068, JWT Profile for OAuth 2.0 Access Tokens
- RFC 7662, Token Introspection (rejected as default, kept for `financial`)
- RFC 8693, Token Exchange (future, Axioms delegation)
- `axioms/docs/security/identity-and-authorization.md`, token contract direction
