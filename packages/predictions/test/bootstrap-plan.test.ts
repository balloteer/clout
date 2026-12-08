import assert from 'node:assert/strict'
import test from 'node:test'
import {
  bootstrapTimeline,
  calibratePredictionTarget,
  judgeDemoCaller,
  predictionFeedPostIds,
  predictionIdentityHash,
  predictionQuestion,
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

test('bootstrap keeps every prediction type open throughout judging', () => {
  const now = 1_000_000
  assert.deepEqual(bootstrapTimeline(now, 0), {
    close: now + 30 * 24 * 60 * 60,
    observationSeconds: 2 * 24 * 60 * 60,
    grace: 900,
    challenge: 900,
  })
  assert.equal(bootstrapTimeline(now, 1).close, now + 30 * 24 * 60 * 60)
  assert.equal(bootstrapTimeline(now, 2).close, now + 30 * 24 * 60 * 60)
  assert.equal(bootstrapTimeline(now, 2).observationSeconds, 20 * 60)
  assert.equal(bootstrapTimeline(now, 3).observationSeconds, 2 * 60 * 60)
  assert.equal(bootstrapTimeline(now, 4).observationSeconds, 2 * 24 * 60 * 60)
  assert.throws(() => bootstrapTimeline(now, -1), /Invalid/)
})

test('prediction coverage includes every active feed post exactly once', () => {
  assert.equal(predictionFeedPostIds.length, 59)
  assert.equal(new Set(predictionFeedPostIds).size, predictionFeedPostIds.length)
  assert.deepEqual(predictionFeedPostIds.slice(0, 3), [
    'youtube-_72h8SbCgqE',
    'youtube-UW2tv5OOpgI',
    'youtube-HKdAMTdCcwA',
  ])
  assert.equal(predictionFeedPostIds.at(-1), 'sample-050')
})

test('target calibration is deterministic, bounded and centered in its uncertainty band', () => {
  const input = {
    postId: 'post-1',
    metric: 'uniqueLikers' as const,
    observationSeconds: 14_400,
    baseline: {
      source: 'clout-test-snapshot',
      windowSeconds: 14_400,
      eligibleAudience: 24,
      uniqueLikers: 9,
      uniqueCommenters: 3,
      qualifiedBackers: 2,
    },
  }
  const first = calibratePredictionTarget(input)
  assert.deepEqual(calibratePredictionTarget(input), first)
  assert.equal(first.version, 'clout-target-v1')
  assert.ok(first.target >= first.lowerBound)
  assert.ok(first.target <= first.upperBound)
  assert.ok(first.target <= first.projectedEligibleAudience)
  assert.equal(
    predictionQuestion(first.metric, first.target),
    `Will ${first.target} verified Seekers like this?`,
  )
})

test('calibration uses a predictive band and deterministic post variation', () => {
  const baseline = {
    source: 'clout-test-snapshot',
    windowSeconds: 86_400,
    eligibleAudience: 20,
    uniqueLikers: 7,
    uniqueCommenters: 3,
    qualifiedBackers: 2,
  }
  const first = calibratePredictionTarget({
    postId: 'post-1',
    metric: 'momentum',
    observationSeconds: 86_400,
    baseline,
  })
  const second = calibratePredictionTarget({
    postId: 'post-2',
    metric: 'momentum',
    observationSeconds: 86_400,
    baseline,
  })
  assert.notEqual(first.deterministicOffsetBps, second.deterministicOffsetBps)
  assert.ok(first.deterministicOffsetBps >= -2_000 && first.deterministicOffsetBps <= 2_000)
  assert.ok(first.target >= first.lowerBound && first.target <= first.upperBound)
  assert.equal(predictionQuestion('qualifiedBackers', 6), 'Will 6 verified Seekers back this post?')
})

test('calibration rejects impossible or untraceable baseline signals', () => {
  const baseline = {
    source: 'clout-test-snapshot',
    windowSeconds: 60,
    eligibleAudience: 4,
    uniqueLikers: 5,
    uniqueCommenters: 1,
    qualifiedBackers: 1,
  }
  assert.throws(
    () =>
      calibratePredictionTarget({
        postId: 'post-1',
        metric: 'uniqueLikers',
        observationSeconds: 60,
        baseline,
      }),
    /exceeds the eligible audience/,
  )
  assert.throws(
    () =>
      calibratePredictionTarget({
        postId: 'post-1',
        metric: 'uniqueLikers',
        observationSeconds: 60,
        baseline: { ...baseline, source: '', uniqueLikers: 1 },
      }),
    /baseline.source is required/,
  )
})
