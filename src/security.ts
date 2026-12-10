import type { NextFunction, Request, Response } from 'express'
import type { ClientMetadata } from 'oidc-provider'

/**
 * Browser-side protections for every response (ADR-0007).
 *
 * - CSP: no scripts at all, styles only from /assets, no framing (stops
 *   clickjacking the password form), forms may only post to Eigen.
 *   form-action also governs where a form's redirects may go, so the apps'
 *   redirect URIs must be listed or Chrome blocks the hop back to the app.
 * - Referrer-Policy: reset links carry a secret in the URL; never leak it.
 * - no-store: sign-in pages and their answers must not be cached.
 */
export function securityHeaders(issuer: string, clients: ClientMetadata[]) {
  const origins = new Set<string>()
  for (const c of clients) {
    for (const uri of [...(c.redirect_uris ?? []), ...((c.post_logout_redirect_uris as string[]) ?? [])]) {
      try {
        origins.add(new URL(uri).origin)
      } catch {
        // custom-scheme URIs (com.indicestech.marketx:/...) have no web origin
      }
    }
  }
  const formAction = ["'self'", ...origins].join(' ')
  const csp = [
    "default-src 'none'",
    "style-src 'self'",
    "img-src 'self' data:",
    `form-action ${formAction}`,
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join('; ')
  const https = issuer.startsWith('https:')

  return (_req: Request, res: Response, next: NextFunction) => {
    res.set({
      'Content-Security-Policy': csp,
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cache-Control': 'no-store',
      ...(https ? { 'Strict-Transport-Security': 'max-age=63072000; includeSubDomains' } : {}),
    })
    next()
  }
}

/**
 * Refuses form posts that a browser marks as coming from another site
 * (cross-site request forgery). For Eigen's own forms only: the provider's
 * /token is called server-to-server by apps and has its own client checks.
 */
export function sameOriginPosts(issuer: string) {
  const allowed = new URL(issuer).origin
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'POST') return next()
    const origin = req.get('origin')
    const site = req.get('sec-fetch-site')
    if ((origin && origin !== allowed && origin !== 'null') || site === 'cross-site') {
      return void res.status(403).send('Forbidden')
    }
    next()
  }
}
