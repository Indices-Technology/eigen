import Provider from 'oidc-provider'
import { findAccount } from './accounts.ts'
import { assertProductionReady, type EigenConfig } from './config.ts'
import { pgAdapter } from './db/oidcAdapter.ts'
import { logoutPage, messagePage } from './pages.ts'

const DAY = 24 * 60 * 60

/**
 * Eigen's OIDC provider (ADR-0001). Every enabled feature is configured here.
 */
export function createProvider(config: EigenConfig) {
  // A real (https) deployment refuses to start with any dev fallback:
  // dev keys, memory storage, unsigned cookies, codes printed to the console.
  assertProductionReady(config)
  const { issuer, jwks, db, clients = [], cookieKeys } = config

  const provider = new Provider(issuer, {
    jwks,
    adapter: db ? pgAdapter(db) : undefined,
    clients,
    clientDefaults: {
      // The library defaults to RS256; our keys are ES256 (ADR-0006).
      id_token_signed_response_alg: 'ES256',
    },
    // Signs Eigen's cookies so they can't be forged; first key signs, all verify.
    cookies: cookieKeys?.length ? { keys: cookieKeys } : undefined,

    // Who the person is, for tokens and /userinfo. Disabled accounts are not
    // found, so they can't refresh tokens either.
    async findAccount(_ctx, id) {
      const account = db && (await findAccount(db, id))
      if (!account) return undefined
      return {
        accountId: account.id,
        async claims() {
          return {
            sub: account.id,
            email: account.email ?? undefined,
            email_verified: account.email ? Boolean(account.email_verified_at) : undefined,
            phone_number: account.phone ?? undefined,
            phone_number_verified: account.phone ? Boolean(account.phone_verified_at) : undefined,
          }
        },
      }
    },
    claims: {
      // amr: how the person signed in (pwd / otp / google), for apps that want
      // a stronger method for sensitive actions. Only claims a scope lists
      // reach the ID token, so it sits under openid.
      openid: ['sub', 'amr'],
      email: ['email', 'email_verified'],
      phone: ['phone_number', 'phone_number_verified'],
    },
    // Put the granted claims in the ID token too, not only /userinfo: apps
    // need email/phone at sign-in, and this saves every login a round trip.
    conformIdTokenClaims: false,

    // Refresh tokens keep people signed in past the 1-hour access token, for
    // apps that ask for offline_access. Rotated on every use: a stolen token
    // works once at most, and the library revokes the whole grant when an old
    // one is replayed (whoever used it second, thief or owner, is cut off).
    issueRefreshToken: async (_ctx, client, code) =>
      client.grantTypeAllowed('refresh_token') && code.scopes.has('offline_access'),
    rotateRefreshToken: true,

    // Lifetimes in seconds. Set here so they are a decision, not a default.
    ttl: {
      AuthorizationCode: 60, // exchanged within seconds by the app's server
      Interaction: 60 * 60, // time to finish signing in (OTP may be slow)
      Session: 30 * DAY, // stay signed in to Eigen for 30 days
      Grant: 30 * DAY,
      AccessToken: 60 * 60, // same as MarketX's access tokens today
      IdToken: 60 * 60,
      RefreshToken: 30 * DAY, // MarketX: 7 days; rotation makes 30 safe
    },

    // Our own screens (src/interactions.ts), not the library's dev ones.
    interactions: { url: (_ctx, interaction) => `/interaction/${interaction.uid}` },
    features: {
      devInteractions: { enabled: false },
      // Apps revoke tokens at sign-out so they stop working immediately.
      revocation: { enabled: true },
      rpInitiatedLogout: {
        enabled: true,
        async logoutSource(ctx, form) {
          ctx.body = logoutPage(form)
        },
        async postLogoutSuccessSource(ctx) {
          ctx.body = messagePage('Signed out', 'You are signed out of Indices on this device.')
        },
      },
    },
    async renderError(ctx, out) {
      ctx.type = 'html'
      ctx.body = messagePage('Something went wrong', `Go back to the app and try again. (${out.error})`)
    },

    // PKCE on every client, confidential ones too (OAuth 2.1, ADR-0005).
    pkce: { required: () => true },
  })
  // Railway ends HTTPS at its proxy and forwards plain http. Trust its
  // X-Forwarded-Proto/Host so endpoint URLs come out as https://accounts...
  provider.proxy = true
  // The library answers its own crashes with renderError and logs nothing;
  // without this a 500 inside the protocol would be invisible.
  provider.on('server_error', (_ctx, err) => console.error('[oidc]', err))
  return provider
}
