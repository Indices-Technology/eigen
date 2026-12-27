import pg from 'pg'
import { createApp } from './app.ts'
import { cleanup } from './cleanup.ts'
import { configFromEnv } from './config.ts'
import { initSentry } from './sentry.ts'

// Errors to Sentry, only when SENTRY_DSN is set (src/sentry.ts).
if (process.env.SENTRY_DSN) initSentry(process.env.SENTRY_DSN)

// The app's pool may use Neon's -pooler URL: nothing here relies on
// per-connection state. Migrations and tests must not (see .env.example).
const db = process.env.DATABASE_URL ? new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 10 }) : undefined
const config = configFromEnv(process.env, db)

const port = Number(process.env.PORT) || 4200
createApp(config).listen(port, () => {
  console.log(`Eigen listening on :${port} as ${config.issuer}`)
})

// Expired codes, sessions and counters, hourly. Safe on every instance at
// once: the deletes are idempotent.
if (db) {
  const run = () => cleanup(db).catch((err) => console.error('[cleanup]', err.message))
  setInterval(run, 60 * 60 * 1000).unref()
  run()
}
