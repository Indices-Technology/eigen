# ADR-0004: Password, WhatsApp OTP, Google. Facebook and TikTok dropped

- **Status:** Accepted
- **Date:** 2026-10-30
- **Decision owners:** Joshua

## Context

MarketX offers email + password, WhatsApp phone OTP, Google, Facebook and
TikTok. Usage on 2026-10-29 (58 accounts): Google 25, Facebook 1, TikTok 1,
verified phone 12.

MarketX does not store which provider a user signed in with. Social login
looks the user up by the email the provider returns ("account linking by
verified email"). A social user is just an email account with an unknown
random password.

## Decision

Eigen supports three methods:

1. **Email + password.** argon2id, same parameters as MarketX, so copied
   hashes verify unchanged. Includes password reset by email: it is the
   recovery path for anyone whose provider we dropped.
2. **WhatsApp OTP** to a phone number, through Eigen's own token on the
   existing WhatsApp Business Account (send-only; MarketX's app keeps the
   webhook).
3. **Google.** Eigen's own OAuth client in an "Indices Account" Google
   Cloud project.

Facebook and TikTok login are not carried over.

**Update 2026-12-10.** Point 2 became **sign-in codes to a phone or an
email**: one screen, the code goes by WhatsApp to a phone and by email to an
email address (MarketX also signed people in with emailed checkout codes).
Codes are 6 digits from `crypto.randomInt`, stored only as a SHA-256 hash,
valid 10 minutes, dead after 5 wrong tries or when a newer one is sent.
Confirming a code for an unknown phone or email creates the account, as
MarketX did. Password rules are MarketX's: 12+ characters, upper, lower,
digit, symbol, not a common password.

### Pre-account hijacking

An attacker could sign up with a victim's email (never confirming it) and set
a password, then wait for the victim to arrive by Google or a code and share
the account. So when someone proves an email or phone (Google with a verified
email, or a confirmed code) that sits on an account where it was never
verified, Eigen first removes the password and the account's other,
unverified identifier, and signs out every session. If the other identifier
*is* verified, two real people claim one account: Eigen refuses and points
to support.

### Account linking rules

- A provider identity is stored as (`provider`, `subject`) in `identities`,
  where `subject` is the provider's permanent user ID, not the email. Emails
  change; Google's `sub` does not.
- On a Google sign-in with no stored identity, link to the account with the
  same email **only if Google says the email is verified**. Otherwise anyone
  could create a Google account holding a victim's address and sign in as them.
- After the link exists, sign-in matches on `subject`, never email again.

## Consequences

### Positive
- Two external integrations to maintain instead of four.
- The 25 Google users need nothing: first Eigen sign-in links by email.

### Negative / trade-offs
- The Facebook user and the TikTok user lose that button. Facebook user has
  a real email: Google (if same address), password reset, or WhatsApp OTP.
  TikTok user has a placeholder email and no phone: handled manually.
- The Meta app stays: it also powers Instagram/Page publishing. Only the
  Facebook Login use case is removed.

## Revisit triggers

- A market where Facebook or Apple login is expected (Apple sign-in is
  mandatory on iOS if any other social login is offered in the app; check
  when the iOS app moves to Eigen).
