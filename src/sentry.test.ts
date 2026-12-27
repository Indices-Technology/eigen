import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { gunzipSync } from 'node:zlib'
import type { AddressInfo } from 'node:net'
import * as Sentry from '@sentry/node'
import { initSentry } from './sentry.ts'

// The real Eigen Sentry setup against a fake Sentry: an error logged the way
// Eigen logs everything (console.error) arrives, and nothing that identifies a
// person or a request goes with it.
test('sentry: console.error reaches Sentry with no request or user data', async (t) => {
  const received: string[] = []
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const raw = Buffer.concat(chunks)
      received.push((req.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw).toString())
      res.end('{}')
    })
  })
  await new Promise<void>((r) => server.listen(0, r))
  t.after(() => server.close())
  const port = (server.address() as AddressInfo).port

  initSentry(`http://publickey@localhost:${port}/1`)
  t.after(() => Sentry.close())
  // A request context, as during a real route error. Values built at runtime:
  // Sentry also sends a few source lines around the error, and those must not
  // be what makes this check pass or fail.
  const cookie = ['sess', 'ion=', 'c00kie'].join('')
  const query = ['tok', 'en=', 'qu3ry'].join('')
  Sentry.getIsolationScope().setSDKProcessingMetadata({
    normalizedRequest: { url: `https://accounts.example/x?${query}`, headers: { cookie } },
  })
  const email = ['a', '@', 'b.test'].join('')
  const ip = [10, 9, 8, 7].join('.')
  Sentry.getIsolationScope().setUser({ id: 'u1', email, ip_address: ip })
  console.error('[eigen]', new Error('boom from a route'))
  await Sentry.flush(5000)

  const all = received.join('\n')
  assert.match(all, /boom from a route/, 'the error arrives')
  assert.match(all, /"type":"Error"/, 'as an exception with a stack, not just text')
  for (const leak of [cookie, query, email, ip, '"request":', '"user":']) {
    assert.ok(!all.includes(leak), `must not send ${leak}`)
  }
})
