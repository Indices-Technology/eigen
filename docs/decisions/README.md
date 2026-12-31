# Architecture Decision Records (ADRs)

An ADR records a decision that is costly to reverse: what we chose, what we
rejected, and what would make us change our mind. They are written for a reader
who joins later and asks "why is it like this?". Format follows
`axioms/docs/decisions/0000-template.md`.

| ADR | Decision | Status |
|---|---|---|
| [0001](0001-oidc-provider.md) | Eigen is an OpenID Connect provider built on `oidc-provider` | Accepted |
| [0002](0002-eigen-owns-its-data.md) | Eigen owns its own Postgres; same user IDs; plain SQL | Accepted |
| [0003](0003-issuer-url.md) | Issuer is `https://accounts.indicestech.com` | Accepted |
| [0004](0004-sign-in-methods.md) | Password, sign-in codes (WhatsApp or email), Google. Facebook and TikTok dropped | Accepted |
| [0005](0005-native-apps.md) | Native apps sign in through the system browser with PKCE | Accepted |
| [0006](0006-signing-keys.md) | ES256 signing keys, held in the `JWKS` environment secret | Accepted |
| [0007](0007-abuse-controls.md) | Rate limits in Postgres, strict headers, sign-up may reveal an email exists | Accepted |
| [0008](0008-api-access-tokens.md) | API access tokens: JWTs addressed to one API, checked locally | Proposed |
