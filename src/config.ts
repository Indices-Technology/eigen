import type { ClientMetadata, JWKS } from 'oidc-provider'
import type { Db } from './accounts.ts'
import type { MessagingConfig } from './messaging.ts'

export interface EigenConfig extends MessagingConfig {
  issuer: string
  /** Private signing keys (ADR-0006). */
  jwks?: JWKS
  db?: Db
  /** The apps allowed to sign people in through Eigen. */
  clients?: ClientMetadata[]
  /** Secrets that sign Eigen's cookies; first signs, all verify (rotation). */
  cookieKeys?: string[]
  /** `server` is for tests only (a fake Google); production uses accounts.google.com. */
  google?: { clientId: string; clientSecret: string; server?: string }
  /**
   * Proxies in front of Eigen that append to X-Forwarded-For. Railway alone:
   * 1. Cloudflare proxied (orange cloud) in front of Railway: 2. Wrong values
   * either let callers fake their IP or put everyone behind one IP in rate limits.
   */
  trustProxyHops?: number
}

/**
 * What a real (https) deployment must have. Each missing piece would be a
 * silent hole, so Eigen refuses to start instead.
 */
export function assertProductionReady(c: EigenConfig) {
  if (!c.issuer.startsWith('https:')) return
  const missing = [
    !c.jwks && 'JWKS (npm run keygen; ADR-0006)',
    !c.db && 'DATABASE_URL',
    !c.cookieKeys?.length && 'COOKIE_KEYS (npm run keygen)',
    !c.whatsapp && 'WHATSAPP_ACCESS_TOKEN / WHATSAPP_PHONE_NUMBER_ID',
    !c.email && 'RESEND_API_KEY / EMAIL_FROM',
  ].filter(Boolean)
  if (missing.length) throw new Error(`Not configured for production: ${missing.join(', ')}.`)
}

/** Reads the environment. Never echoes values: several hold secrets. */
export function configFromEnv(env: NodeJS.ProcessEnv, db?: Db): EigenConfig {
  const json = (name: string) => {
    if (!env[name]) return undefined
    try {
      return JSON.parse(env[name]!)
    } catch {
      throw new Error(`${name} is not valid JSON (see .env.example).`)
    }
  }
  if (!env.ISSUER) throw new Error('ISSUER is not set (see .env.example, ADR-0003)')
  return {
    issuer: env.ISSUER,
    jwks: json('JWKS'),
    db,
    clients: json('CLIENTS'),
    cookieKeys: env.COOKIE_KEYS?.split(',').map((k) => k.trim()).filter(Boolean),
    google: env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
      ? { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET }
      : undefined,
    whatsapp: env.WHATSAPP_ACCESS_TOKEN && env.WHATSAPP_PHONE_NUMBER_ID
      ? {
          token: env.WHATSAPP_ACCESS_TOKEN,
          phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID,
          template: env.WHATSAPP_OTP_TEMPLATE || 'marketx_verification',
          language: env.WHATSAPP_OTP_LANGUAGE || 'en_US',
        }
      : undefined,
    email: env.RESEND_API_KEY && env.EMAIL_FROM ? { resendApiKey: env.RESEND_API_KEY, from: env.EMAIL_FROM } : undefined,
    trustProxyHops: hops(env.TRUST_PROXY_HOPS),
  }
}

/** Wrong hops = every visitor shares the proxy's IP in the rate limits, or can fake theirs. */
function hops(raw: string | undefined) {
  const n = Number(raw ?? 1)
  if (!Number.isInteger(n) || n < 0 || n > 5) throw new Error('TRUST_PROXY_HOPS must be a whole number 0-5 (1 on Railway, 2 behind proxied Cloudflare)')
  return n
}
