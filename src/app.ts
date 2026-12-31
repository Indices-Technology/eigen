import express from 'express'
import { accountRoutes } from './account.ts'
import type { EigenConfig } from './config.ts'
import { deletionRoutes } from './deletion.ts'
import { googleReturn, interactions } from './interactions.ts'
import { createProvider } from './oidc.ts'
import { CSS } from './pages.ts'
import { LIMITS, hit } from './rateLimit.ts'
import { sameOriginPosts, securityHeaders } from './security.ts'

/** Eigen over HTTP: health, assets, its own screens, then the OIDC provider. */
export function createApp(config: EigenConfig) {
  const app = express()
  const provider = createProvider(config)

  // Client IPs for rate limits come from X-Forwarded-For, trusting exactly
  // the proxies we run behind (config.ts, trustProxyHops).
  app.set('trust proxy', config.trustProxyHops ?? 1)
  app.disable('x-powered-by')
  app.use(securityHeaders(config.issuer, config.clients ?? []))

  app.get('/health', (_req, res) => {
    res.json({ ok: true })
  })
  app.get('/assets/eigen.css', (_req, res) => {
    res.type('css').set('Cache-Control', 'public, max-age=3600').send(CSS)
  })

  // Per-IP ceilings on starting a sign-in and on the token endpoint
  // (code exchange and refresh).
  const perIp = (limit: (typeof LIMITS)[keyof typeof LIMITS]): express.RequestHandler => async (req, res, next) => {
    if (!config.db) return next()
    try {
      const v = await hit(config.db, limit, req.ip ?? 'unknown')
      if (!v.allowed) return void res.status(429).set('Retry-After', String(v.retryAfter)).json({ error: 'rate_limited' })
      next()
    } catch (err) {
      next(err)
    }
  }
  app.route('/auth').get(perIp(LIMITS.authIp)).post(perIp(LIMITS.authIp)) // not /auth/:uid resumes
  app.post('/token', perIp(LIMITS.tokenIp))

  const guard = sameOriginPosts(config.issuer)
  app.use('/interaction', guard, interactions(provider, config))
  app.get('/callback/google', googleReturn(provider, config))
  app.use(deletionRoutes(config)) // app-to-app, client credentials; not a browser form
  app.use(guard, accountRoutes(provider, config))

  // Last: the provider answers every path it doesn't know with its own 404.
  // No global body parsers before it: it reads request bodies itself.
  app.use(provider.callback())

  // Errors in our routes: log, never show internals.
  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('[eigen]', err)
    res.status(500).send('Something went wrong. Go back to the app and try again.')
  })

  return app
}
