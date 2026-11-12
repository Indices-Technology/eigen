# ADR-0006: ES256 signing keys, held in an environment secret

- **Status:** Accepted
- **Date:** 2026-11-12
- **Decision owners:** Joshua

## Context

Eigen signs every ID token. Apps check that signature with Eigen's public
keys, fetched from `/jwks`. Whoever holds the private key can mint a valid
login for any user in any Indices app, so it is the most sensitive secret
Eigen has.

Two questions: which algorithm, and where the private key lives.

## Decision drivers

- Every OIDC client library must be able to verify our tokens
- Small tokens and small keys (mobile apps, WhatsApp-era bandwidth)
- The key must survive restarts and be the same on every instance
- Rotation must be possible without logging everyone out
- Small team: no key-management service to operate yet

## Options considered

### Algorithm

- **RS256** (RSA). The library's default and the most widely supported.
  2048-bit keys, ~256-byte signatures.
- **ES256** (ECDSA P-256). Supported by every maintained OIDC client
  (`openid-client`, AppAuth, `jose`). 64-byte signatures, small keys.
- **EdDSA** (Ed25519). Fast and modern, but still missing from some client
  libraries and cloud verifiers.

### Storage

- **Environment secret** (`JWKS` on Railway, `.env` locally).
- **Database row**, encrypted. Needs its own encryption key, which then has
  to live somewhere: the same problem one level down.
- **Cloud KMS** (key never leaves the vault; Eigen asks it to sign). Strongest,
  but a new provider, latency on every login, and `externalSigningSupport`
  in oidc-provider.

## Decision

**ES256**, with the private key set as a JSON Web Key Set in the `JWKS`
environment variable. `npm run keygen` makes a key. The `kid` is the RFC 7638
thumbprint, derived by oidc-provider.

An `https` issuer refuses to start without `JWKS`: otherwise it would sign
with the library's dev keys, which are published in its source code.

### Rotation (procedure, to be exercised in plan step 6)

1. Generate a new key and put it **first** in `keys`, keeping the old one.
   New tokens are signed with the new key; `/jwks` still publishes the old
   public key, so tokens signed before the switch keep verifying.
2. Wait at least the longest token lifetime, plus clients' JWKS cache time.
3. Remove the old key.

Emergency (key leaked): skip step 2. Every outstanding token stops verifying,
which is the point.

## Consequences

### Positive
- Same key on every instance and across restarts.
- Signatures are a quarter of RS256's size.

### Negative / trade-offs
- Anyone with Railway access to Eigen's variables can read the key. Railway
  access is therefore as sensitive as the key itself: 2FA, few people.
- The private key sits in process memory; a remote-code-execution bug in
  Eigen would expose it. KMS would prevent that.

### Risks and mitigations
- Key pasted into chat/logs: `server.ts` never echoes the value, even on a
  parse error. If it leaks anyway, rotate as an emergency.

## Revisit triggers

- More than a handful of people need Railway access to Eigen.
- A partner or regulator requires keys in an HSM/KMS.
- A client we must support cannot verify ES256.
