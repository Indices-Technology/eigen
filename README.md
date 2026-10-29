# Eigen

**Eigen is the Indices identity service: one account, one sign-in, for every Indices app.**

Users see it as **Indices Account** / **Sign in with Indices**. MarketX, Dasah, Axioms, ScaleX and Posta are all *clients* of Eigen. None of them stores passwords or issues login tokens of its own.

*Eigen* is German for "own, self". An eigenvector keeps its direction under a transformation; your identity stays the same across every app.

> **Status:** skeleton. Auth still lives in MarketX (`server/utils/auth/`) and moves here in the steps below.

## Scope

**Eigen owns:** who you are. Credentials (password hashes, OTPs, social-login links), sessions, and token issuance over OpenID Connect (OIDC).

**Eigen does not own:** what you may do. Roles like seller, support_agent and admin stay in each app.

## Decisions

1. **Standard protocol, not hand-rolled.** OIDC via [`oidc-provider`](https://github.com/panva/node-oidc-provider). We keep our own login UI and methods: email+password (argon2id), WhatsApp/phone OTP, Google, Facebook.
2. **Same user IDs.** A token's `sub` is the existing MarketX userId. No ID migration in any app.
3. **Asymmetric tokens.** ES256, public keys at `/.well-known/jwks.json`. Apps verify tokens without sharing a secret.
4. **Every app is an ordinary client**, MarketX included ("client zero").

## Plan

1. **ES256 + JWKS inside MarketX.** Accept old HS256 tokens during cutover, then drop them. *Code done 2026-10-27 (MarketX + Dasah); rollout runbook in MarketX `docs/AUTHENTICATION.md` §8.*
2. **Isolate MarketX auth code** behind one boundary.
3. **Stand up Eigen** with `oidc-provider`. MarketX and Dasah become clients; MarketX's hand-rolled `/api/oauth/*` server is retired.
4. **Move credential tables** into Eigen's own database. Profile data stays in each app.

## Run

```bash
npm install
npm run dev     # :4200
npm test
```
