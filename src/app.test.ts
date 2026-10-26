import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { createApp } from './app.ts'

test('health', async (t) => {
  const server = createApp().listen(0)
  t.after(() => server.close())
  const res = await fetch(`http://localhost:${(server.address() as AddressInfo).port}/health`)
  assert.deepEqual(await res.json(), { ok: true })
})
