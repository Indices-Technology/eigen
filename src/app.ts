import express from 'express'

/**
 * Eigen over HTTP. Only /health for now; the OIDC provider mounts here at
 * step 3 of the plan in README.md.
 */
export function createApp() {
  const app = express()

  app.get('/health', (_req, res) => {
    res.json({ ok: true })
  })

  return app
}
