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
        const u = new URL(uri)
        // Web apps: their origin. Native apps (ADR-0005) return to a custom
        // scheme (com.indicestech.marketx:/oauth), whose origin is "null":
        // allow the scheme itself, or Chrome blocks the hop back into the app.
        origins.add(u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : u.protocol)
      } catch {
        // not a URL; oidc-provider rejects the client anyway
      }
    }
  }
  const formAction = ["'self'", ...origins].join(' ')
  // Each app's logo (client logo_uri), shown on its sign-in screens: the exact
  // https URL only, not the app's whole site.
  const logos = clients
    .map((c) => c.logo_uri)
    .filter((u): u is string => typeof u === 'string' && u.startsWith('https://') && !/[\s;,']/.test(u))
  const csp = [
    "default-src 'none'",
    // Allows no script by itself. It must exist, though: when someone signs in
    // as a different account over an existing session, oidc-provider ends the
    // old session with a self-submitting form and adds that one script's
    // sha256 to THIS directive. With no script-src the hash had nowhere to go,
    // the form never submitted, and sign-in hung on a blank page.
    "script-src 'report-sample'",
    "style-src 'self'",
    ["img-src 'self' data:", ...logos].join(' '),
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
