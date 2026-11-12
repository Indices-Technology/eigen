import Provider, { type JWKS } from 'oidc-provider'

/**
 * Eigen's OIDC provider (ADR-0001). Every enabled feature is configured here.
 *
 * Still on dev defaults: in-memory storage (piece 3) and the built-in dev
 * login screens (step 4). It logs a warning for each.
 */
export function createProvider(issuer: string, { jwks }: { jwks?: JWKS } = {}) {
  // ADR-0006. An https issuer is a real deployment: dev keys there would mean
  // tokens signed with a key published in the library's source code.
  if (!jwks && issuer.startsWith('https:')) {
    throw new Error('JWKS is not set. Generate one with `npm run keygen` (ADR-0006).')
  }

  const provider = new Provider(issuer, {
    // Private keys. The library publishes only the public halves at /jwks.
    // Undefined = its dev keys (http issuers only, see the check above).
    jwks,
    clientDefaults: {
      // The library defaults to RS256; our keys are ES256 (ADR-0006).
      id_token_signed_response_alg: 'ES256',
    },
  })
  // Railway ends HTTPS at its proxy and forwards plain http. Trust its
  // X-Forwarded-Proto/Host so endpoint URLs come out as https://accounts...
  provider.proxy = true
  return provider
}
