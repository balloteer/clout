import { createHash } from 'node:crypto'

export const judgeDemoCaller = {
  wallet: 'FHGzadSUagqtU7tFerCuP8xsRyDq6njPgx5992NfPXim',
  sgtMint: '2PcHkY7ccsfLGbx6pRADdThFB9NN2qvWo7EKDqEiXV6y',
  label: 'Judge demo caller',
  role: 'judge-demo-caller-not-market-creator',
} as const

export const sourcePostPublisher = {
  wallet: 'HDXHbGGRibekDCYGHABe16PAzKJWezgbwBniG37KBHGp',
  label: 'Source post publisher',
  role: 'source-publisher-and-market-creator',
} as const

// The source publisher has no SGT. This names the wallet-backed identity used by
// the demo market without representing it as an SGT mint.
export const sourcePublisherWalletIdentity = `wallet:${sourcePostPublisher.wallet}` as const

export function predictionIdentityHash(identity: string) {
  return createHash('sha256').update('clout:sgt-identity:v1\0').update(identity).digest('hex')
}

export function bootstrapTimeline(now: number, index: number) {
  if (!Number.isSafeInteger(now) || now < 0 || ![0, 1, 2].includes(index))
    throw new Error('Invalid bootstrap timeline input.')
  return index === 0
    ? { close: now + 30 * 24 * 60 * 60, observationSeconds: 2 * 24 * 60 * 60, grace: 900, challenge: 900 }
    : index === 1
      ? { close: now + 45 * 60, observationSeconds: 4 * 60 * 60, grace: 300, challenge: 300 }
      : { close: now + 2 * 60 * 60, observationSeconds: 20 * 60, grace: 60, challenge: 60 }
}

export function shouldInitializeMissingConfig(mode: string, error: unknown) {
  return (
    mode === 'run' &&
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'ACCOUNT_NOT_FOUND'
  )
}
