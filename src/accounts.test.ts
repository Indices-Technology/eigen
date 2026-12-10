import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeIdentifier } from './accounts.ts'

test('identifiers normalize to how accounts are stored', () => {
  assert.deepEqual(normalizeIdentifier('  Ada@Example.COM '), { email: 'ada@example.com' })
  assert.deepEqual(normalizeIdentifier('0801 234 5678'), { phone: '+2348012345678' })
  assert.deepEqual(normalizeIdentifier('+2348012345678'), { phone: '+2348012345678' })
  assert.deepEqual(normalizeIdentifier('+44 20 7946 0958'), { phone: '+442079460958' })
  assert.equal(normalizeIdentifier('12345'), null)
  assert.equal(normalizeIdentifier("' or 1=1 --"), null)
})
