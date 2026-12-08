import { assertIsFullySignedTransaction, type Address, type Transaction } from '@solana/kit'

function equalBytes(left: ArrayLike<number>, right: ArrayLike<number>) {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index++) if (left[index] !== right[index]) return false
  return true
}

/**
 * A wallet may add its own signature, but it may not change the bound message or
 * strip/replace a gatekeeper signature the API already attached.
 */
export function assertWalletPreservedTransaction(input: Transaction, output: Transaction) {
  if (!equalBytes(input.messageBytes, output.messageBytes))
    throw new Error('The wallet returned a different prediction transaction message.')
  for (const [address, signature] of Object.entries(input.signatures)) {
    if (!signature) continue
    const returned = output.signatures[address as Address]
    if (!returned || !equalBytes(signature, returned))
      throw new Error('The wallet did not preserve the prediction gatekeeper signature.')
  }
  assertIsFullySignedTransaction(output)
  return output
}
