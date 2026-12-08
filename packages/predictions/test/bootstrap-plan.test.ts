import assert from 'node:assert/strict'
import test from 'node:test'
import {
  bootstrapTimeline,
  judgeDemoCaller,
  predictionIdentityHash,
  shouldInitializeMissingConfig,
  sourcePostPublisher,
  sourcePublisherWalletIdentity,
} from '../scripts/bootstrap-plan.js'

test('source publisher is frozen as creator while the verified Seeker stays eligible to call', () => {
  assert.equal(judgeDemoCaller.wallet, 'FHGzadSUagqtU7tFerCuP8xsRyDq6njPgx5992NfPXim')
  assert.equal(judgeDemoCaller.sgtMint, '2PcHkY7ccsfLGbx6pRADdThFB9NN2qvWo7EKDqEiXV6y')
  assert.equal(
    predictionIdentityHash(judgeDemoCaller.sgtMint),
    '2232a30b193972713f3f37acd54b6f218beda062533489db7a343d0509a4285f',
  )
  assert.equal(sourcePostPublisher.wallet, 'HDXHbGGRibekDCYGHABe16PAzKJWezgbwBniG37KBHGp')
  assert.equal(sourcePublisherWalletIdentity, 'wallet:HDXHbGGRibekDCYGHABe16PAzKJWezgbwBniG37KBHGp')
  assert.equal(
    predictionIdentityHash(sourcePublisherWalletIdentity),
    '1a06fa2fb4d65e65ee64a8f834100ee27aaea9f3827e1d549f2399dbe1842a91',
  )
  assert.notEqual(judgeDemoCaller.wallet, sourcePostPublisher.wallet)
})

test('a fresh deployed program initializes only when its config PDA is missing in run mode', () => {
  assert.equal(shouldInitializeMissingConfig('run', { code: 'ACCOUNT_NOT_FOUND' }), true)
  assert.equal(shouldInitializeMissingConfig('verify', { code: 'ACCOUNT_NOT_FOUND' }), false)
  assert.equal(shouldInitializeMissingConfig('run', { code: 'WRONG_NETWORK' }), false)
})

test('bootstrap exposes a judge market and two time-compressed demo states', () => {
  const now = 1_000_000
  assert.deepEqual(bootstrapTimeline(now, 0), {
    close: now + 30 * 24 * 60 * 60,
    observationSeconds: 2 * 24 * 60 * 60,
    grace: 900,
    challenge: 900,
  })
  assert.equal(bootstrapTimeline(now, 1).close, now + 45 * 60)
  assert.equal(bootstrapTimeline(now, 2).close, now + 2 * 60 * 60)
  assert.equal(bootstrapTimeline(now, 2).observationSeconds, 20 * 60)
  assert.throws(() => bootstrapTimeline(now, 3), /Invalid/)
})
