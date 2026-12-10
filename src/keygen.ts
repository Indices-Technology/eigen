import { generateKeyPairSync, randomBytes } from 'node:crypto'

/**
 * A new ES256 signing key as a private JWK (ADR-0006). The kid is left out:
 * oidc-provider derives it as the RFC 7638 thumbprint.
 *
 *   npm run keygen     prints JWKS= and COOKIE_KEYS= lines for .env or Railway
 */
export function generateSigningKey() {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  return { ...privateKey.export({ format: 'jwk' }), alg: 'ES256', use: 'sig' }
}

if (import.meta.main) {
  console.log(`JWKS=${JSON.stringify({ keys: [generateSigningKey()] })}`)
  console.log(`COOKIE_KEYS=${randomBytes(32).toString('base64url')}`)
}
