import express from 'express'
import type { JWKS } from 'oidc-provider'
import { createProvider } from './oidc.ts'

/** Eigen over HTTP: /health plus the OIDC provider. */
export function createApp({ issuer, jwks }: { issuer: string; jwks?: JWKS }) {
  const app = express()

  app.get('/health', (_req, res) => {
    res.json({ ok: true })
  })

  // Last: the provider answers every path it doesn't know with its own 404.
  // No global body parsers before it: it reads request bodies itself.
  app.use(createProvider(issuer, { jwks }).callback())

  return app
}
