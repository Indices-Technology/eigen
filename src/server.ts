import { createApp } from './app.ts'

const issuer = process.env.ISSUER
if (!issuer) throw new Error('ISSUER is not set (see .env.example, ADR-0003)')

// ADR-0006. A JSON Web Key Set of private signing keys, from `npm run keygen`.
let jwks
try {
  jwks = process.env.JWKS ? JSON.parse(process.env.JWKS) : undefined
} catch {
  // Never echo the value: it is the private key.
  throw new Error('JWKS is not valid JSON. Regenerate it with `npm run keygen`.')
}

const port = Number(process.env.PORT) || 4200
createApp({ issuer, jwks }).listen(port, () => {
  console.log(`Eigen listening on :${port} as ${issuer}`)
})
