import assert from 'node:assert/strict'
import test from 'node:test'
import type { Address, SignatureBytes, Transaction } from '@solana/kit'
import { assertWalletPreservedTransaction } from './transaction-signature-policy'

const owner = '11111111111111111111111111111111' as Address
const gatekeeper = 'SysvarRent111111111111111111111111111111111' as Address
const bytes = (value: number) => new Uint8Array(64).fill(value) as SignatureBytes
const transaction = (message: number[], signatures: Record<Address, SignatureBytes | null>) =>
  ({ messageBytes: new Uint8Array(message), signatures }) as unknown as Transaction

test('wallet may add its signature while preserving the server gatekeeper signature', () => {
  const input = transaction([1, 2, 3], { [owner]: null, [gatekeeper]: bytes(7) })
  const output = transaction([1, 2, 3], { [owner]: bytes(8), [gatekeeper]: bytes(7) })
  assert.equal(assertWalletPreservedTransaction(input, output), output)
})

test('wallet response fails before persistence if it strips or replaces a prior signature', () => {
  const input = transaction([1, 2, 3], { [owner]: null, [gatekeeper]: bytes(7) })
  assert.throws(
    () =>
      assertWalletPreservedTransaction(
        input,
        transaction([1, 2, 3], { [owner]: bytes(8), [gatekeeper]: null }),
      ),
    /preserve.*gatekeeper/i,
  )
  assert.throws(
    () =>
      assertWalletPreservedTransaction(
        input,
        transaction([1, 2, 3], { [owner]: bytes(8), [gatekeeper]: bytes(9) }),
      ),
    /preserve.*gatekeeper/i,
  )
})

test('wallet response fails before persistence if the message changes or any signature is missing', () => {
  const input = transaction([1, 2, 3], { [owner]: null, [gatekeeper]: bytes(7) })
  assert.throws(
    () =>
      assertWalletPreservedTransaction(
        input,
        transaction([1, 2, 4], { [owner]: bytes(8), [gatekeeper]: bytes(7) }),
      ),
    /different.*message/i,
  )
  assert.throws(() =>
    assertWalletPreservedTransaction(
      input,
      transaction([1, 2, 3], { [owner]: null, [gatekeeper]: bytes(7) }),
    ),
  )
})
